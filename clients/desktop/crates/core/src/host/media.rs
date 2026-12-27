//! The sound and video of Apps ([`crate::media`]): which session and account
//! they play with, what ends that, and what the player asks the instance.

use super::{Host, HostApps, Shell, State};
use crate::apps::{AppDescription, data as app_data};
use crate::media;
use crate::media::calls::{Caller, Surface};
use crate::media::center::{self, Grant, MediaCenter, Owner, Player};
use serde_json::{Value, json};
use std::path::PathBuf;
use std::sync::{Arc, Weak};
use std::time::Duration;

/// How long the instance has to say whether an App may still play, before
/// its next item plays without that word.
const GRANT_DEADLINE: Duration = Duration::from_secs(5);
/// How long the player has to stop, before a sign-out goes on without it.
const STOP_DEADLINE: Duration = Duration::from_secs(5);

/// One App's call of `hatch.native.media.*`.
pub struct MediaCall {
    pub app_id: String,
    pub surface: Surface,
    pub name: &'static str,
    pub args: Value,
}

impl<S: Shell> Host<S> {
    /// Apps play from now on: `player` runs jobs on the center made with
    /// what this returns. Set once, before [`Host::launch`].
    pub fn serve_media(self: &Arc<Self>, player: Arc<dyn Player>) -> Arc<dyn center::Host> {
        let _ = self.media.set(player);
        Arc::new(MediaHost(Arc::downgrade(self)))
    }

    pub(super) fn media_job(&self, job: impl FnOnce(&mut MediaCenter) + Send + 'static) {
        if let Some(player) = self.media.get() {
            player.run(Box::new(job));
        }
    }

    /// Answers a call of an App that runs with the session `token` on
    /// `origin` and saves in `directory`.
    pub(super) fn media_call(
        &self,
        origin: &str,
        token: &str,
        directory: PathBuf,
        call: MediaCall,
        reply: Box<dyn FnOnce(Value) + Send>,
    ) {
        let caller = Caller {
            owner: Owner {
                origin: origin.to_owned(),
                directory,
                app_id: call.app_id,
            },
            token: token.to_owned(),
            surface: call.surface,
        };
        self.media_job(move |center| reply(center.answer(&caller, call.name, &call.args)));
    }

    /// The directory of the account signed in to `origin`.
    pub(super) fn account_directory(&self, state: &mut State, origin: &str) -> Option<PathBuf> {
        let apps: &HostApps = self.apps.get()?;
        // Nothing plays with a session nobody read, and reading it may wait
        // on the user.
        if !state.store.has_read_session(origin) {
            return None;
        }
        let user = state.store.session(origin)?.user.id;
        let storage = state.store.app_storage(origin)?;
        Some(app_data::account_dir(&apps.data, &storage, &user))
    }

    /// What plays for the account of `directory` on `origin` stops, its
    /// place kept there. `false` when the player did not say so in time: it
    /// may still write there.
    pub(super) async fn stop_media(&self, origin: &str, directory: Option<PathBuf>) -> bool {
        let (Some(_), Some(directory)) = (self.media.get(), directory) else {
            return true;
        };
        let (done, stopped) = tokio::sync::oneshot::channel();
        let origin = origin.to_owned();
        self.media_job(move |center| {
            center.leave_account(&origin, &directory);
            let _ = done.send(());
        });
        matches!(
            tokio::time::timeout(STOP_DEADLINE, stopped).await,
            Ok(Ok(()))
        )
    }
}

/// The player's view of the host.
struct MediaHost<S: Shell>(Weak<Host<S>>);

impl<S: Shell> center::Host for MediaHost<S> {
    fn is_current(&self, origin: &str, token: &str) -> bool {
        let Some(host) = self.0.upgrade() else {
            return false;
        };
        let mut state = host.state();
        // One that was not read is not one an App runs with, and reading it
        // may wait on the user.
        state.signing_out.as_deref() != Some(origin)
            && state.store.has_read_session(origin)
            && state
                .store
                .session(origin)
                .is_some_and(|session| session.token == token)
    }

    fn grant(&self, owner: &Owner, token: &str, answer: Box<dyn FnOnce(Grant) + Send>) {
        let Some(host) = self.0.upgrade() else {
            return;
        };
        let (owner, token) = (owner.clone(), token.to_owned());
        host.runtime.clone().spawn(async move {
            let body = json!({ "id": owner.app_id });
            let asked = host
                .instances
                .answer(&owner.origin, &token, "AppService/GetApp", &body);
            let said = match tokio::time::timeout(GRANT_DEADLINE, asked).await {
                Ok(Some((status, body))) => Said::read(status, &body),
                _ => Said::Grant(Grant::Unknown),
            };
            answer(match said {
                Said::Grant(grant) => grant,
                Said::Refused => {
                    host.ask_session(&owner.origin, &token);
                    Grant::Unknown
                }
            });
        });
    }

    fn refused(&self, origin: &str, token: &str) {
        if let Some(host) = self.0.upgrade() {
            host.ask_session(origin, token);
        }
    }

    fn tell(&self, owner: &Owner, state: &Value, each_second: bool) {
        let Some(host) = self.0.upgrade() else {
            return;
        };
        let sessions = host.state().apps.as_ref().map(|(_, its)| its.clone());
        if let Some(sessions) = sessions {
            sessions.media_changed(owner, state, each_second);
        }
    }
}

/// What `GetApp` says of an App that plays.
#[derive(Debug, PartialEq)]
enum Said {
    Grant(Grant),
    /// It refused the session.
    Refused,
}

impl Said {
    /// Only the instance's own word takes the grant away: a proxy's 404 has
    /// no Connect code.
    fn read(status: u16, body: &Value) -> Self {
        let text = |at: &str| body.pointer(at).and_then(Value::as_str);
        if (200..300).contains(&status) {
            return Self::Grant(match AppDescription::read(body) {
                Some(app) if app.archived || !app.native_grants.holds(media::CAPABILITY) => {
                    Grant::Gone
                }
                Some(_) => Grant::Held,
                None => Grant::Unknown,
            });
        }
        let details = body.get("details").and_then(Value::as_array);
        let archived = details.into_iter().flatten().any(|detail| {
            detail.pointer("/debug/code").and_then(Value::as_str) == Some("APP_ARCHIVED")
        });
        match text("/code") {
            Some("not_found" | "permission_denied") => Self::Grant(Grant::Gone),
            Some("unauthenticated") => Self::Refused,
            Some(_) if archived => Self::Grant(Grant::Gone),
            _ => Self::Grant(Grant::Unknown),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_instances_word_takes_the_grant_away() {
        let app = |grants: Value, archived: bool| {
            json!({ "resource": { "view": {
                "id": "a1", "slug": "a", "name": "A",
                "status": if archived { "archived" } else { "active" },
                "frontend": { "runtime": "native", "nativeGrants": grants },
            } } })
        };
        let media = || json!([{ "capability": "media", "params": {} }]);
        let widget = json!([{ "capability": "widget", "params": {} }]);
        let archived = json!({ "code": "failed_precondition",
            "details": [{ "debug": { "code": "APP_ARCHIVED" } }] });
        for (status, body, said) in [
            (200, app(media(), false), Said::Grant(Grant::Held)),
            (200, app(widget, false), Said::Grant(Grant::Gone)),
            (200, app(media(), true), Said::Grant(Grant::Gone)),
            (200, json!({}), Said::Grant(Grant::Unknown)),
            (
                404,
                json!({ "code": "not_found" }),
                Said::Grant(Grant::Gone),
            ),
            (404, Value::Null, Said::Grant(Grant::Unknown)),
            (400, archived, Said::Grant(Grant::Gone)),
            (403, Value::Null, Said::Grant(Grant::Unknown)),
            (401, json!({ "code": "unauthenticated" }), Said::Refused),
            (
                503,
                json!({ "code": "unavailable" }),
                Said::Grant(Grant::Unknown),
            ),
        ] {
            assert_eq!(Said::read(status, &body), said, "{status} {body}");
        }
    }
}
