//! The servers the Apps have on this device ([`crate::apps::device_http`])
//! and what the user allowed them: the platform UI's calls for both, and the
//! question itself.

use super::links::{Asking, name};
use super::{EngineEvents, EngineId, Host, Reply, Role, Shell, State};
use crate::apps::consent::{Answer, Answered};
use crate::apps::device_http::check::Access;
use crate::apps::sessions::{AppSessions, Asks, Reachable};
use crate::contract::{
    CONSENTS_LIST, CONSENTS_WITHDRAW, SERVERS_CHANGED, SERVERS_MINOR, SERVERS_RESTART_MINOR,
};
use serde_json::{Value, json};
use std::sync::Arc;

/// The question whether an App may do something, in the user's language.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConsentQuestion {
    pub title: String,
    pub message: String,
    /// The two buttons.
    pub allow: &'static str,
    pub decline: &'static str,
}

/// The languages it is asked in, those of the platform UI.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Tongue {
    English,
    Chinese,
}

impl Tongue {
    /// The one of a language tag, if it is one of them.
    fn of(tag: &str) -> Option<Self> {
        let mut parts = tag.split(['-', '_']);
        match parts.next()?.to_ascii_lowercase().as_str() {
            "en" => Some(Self::English),
            // The UI has simplified Chinese alone.
            "zh" if !parts.any(|part| ["Hant", "TW", "HK", "MO"].contains(&part)) => {
                Some(Self::Chinese)
            }
            _ => None,
        }
    }
}

/// `instance` where the user has several: which one the App is on.
fn question(asks: &Asks, instance: Option<&str>, tongue: Tongue) -> ConsentQuestion {
    let name = &asks.name;
    let (title, mut message, on, allow, decline) = match tongue {
        Tongue::English => {
            let name = if name.is_empty() { "This App" } else { name };
            let (title, message) = match asks.access {
                Access::Link => (
                    format!("Let “{name}” answer devices that have its link?"),
                    format!(
                        "{name} wants to answer requests from devices that have its link, on \
                         the networks this device is connected to. Others on the network may \
                         be able to read what is sent."
                    ),
                ),
                Access::Open => (
                    format!("Let “{name}” answer everyone on the network?"),
                    format!(
                        "{name} wants to answer anyone on the networks this device is \
                         connected to, without a key. Others on the network may be able to \
                         read what is sent."
                    ),
                ),
            };
            let on = instance.map(|instance| format!("This App is on {instance}."));
            (title, message, on, "Allow", "Don’t Allow")
        }
        Tongue::Chinese => {
            let name = if name.is_empty() {
                "此 App".to_owned()
            } else {
                format!("“{name}”")
            };
            let (title, message) = match asks.access {
                Access::Link => (
                    format!("允许{name}回答持有其链接的设备？"),
                    format!(
                        "{name}想在此设备连接的网络上，回答持有其链接的设备发来的请求。\
                         同一网络中的其他人可能会看到传输的内容。"
                    ),
                ),
                Access::Open => (
                    format!("允许{name}回答网络中的所有人？"),
                    format!(
                        "{name}想回答此设备连接的网络中的任何人，无需密钥。\
                         同一网络中的其他人可能会看到传输的内容。"
                    ),
                ),
            };
            let on = instance.map(|instance| format!("{name}是 {instance} 上的 App。"));
            (title, message, on, "允许", "不允许")
        }
    };
    if let Some(on) = on {
        message.push_str("\n\n");
        message.push_str(&on);
    }
    ConsentQuestion {
        title,
        message,
        allow,
        decline,
    }
}

impl<S: Shell> Host<S> {
    /// Whether Apps can have a server on this device: not in the application
    /// of one App, which has no page to take back what the user allowed.
    pub(super) fn has_servers(&self) -> bool {
        let apps = self.apps.get();
        self.info.app.is_none() && apps.is_some_and(|apps| apps.runner.networks().is_some())
    }

    /// Whether they can now: only under a platform UI that shows them.
    pub(super) fn serves(&self, state: &State) -> bool {
        self.serves_under(state.ui_minor)
    }

    /// Whether they can under a platform UI of contract `minor`.
    pub(super) fn serves_under(&self, minor: Option<u64>) -> bool {
        minor.is_some_and(|minor| minor >= u64::from(SERVERS_MINOR)) && self.has_servers()
    }

    /// `engine` said hello: the Apps whose servers went on in the background
    /// start again, if its UI can show an App it did not open.
    pub(super) fn restart_servers(self: &Arc<Self>, engine: EngineId) {
        let sessions = {
            let mut state = self.state();
            let shows = state
                .ui_minor
                .is_some_and(|minor| minor >= u64::from(SERVERS_RESTART_MINOR));
            let origin = match &state.engine {
                Some((id, Role::SignedIn { origin })) if *id == engine => origin.clone(),
                _ => return,
            };
            let apps = self.apps.get().filter(|_| shows && self.has_servers());
            apps.and_then(|apps| self.sessions_for(&mut state, apps, engine, &origin))
        };
        if let Some(sessions) = sessions {
            sessions.restart_servers();
        }
    }

    /// The network changed, or is gone (`lost`), whether or not another one
    /// is there: who could reach an App before may not be who can now. Any
    /// thread.
    pub fn path_changed(&self, lost: bool) {
        if let Some(sessions) = self.sessions_now() {
            sessions.network_changed(lost);
        }
    }

    fn sessions_now(&self) -> Option<Arc<AppSessions>> {
        let state = self.state();
        state.apps.as_ref().map(|(_, sessions)| sessions.clone())
    }

    /// The language the UI shows itself in: the one the user picked, or the
    /// first of the device's that it has.
    fn tongue(&self) -> Tongue {
        let device = || {
            let languages = self.shell.languages();
            languages.iter().find_map(|tag| Tongue::of(tag))
        };
        let picked = self.language().map(|tag| Tongue::of(&tag));
        picked.unwrap_or_else(device).unwrap_or(Tongue::English)
    }

    /// Some App of the instance changed: what they are granted is read
    /// again, also of those the user allowed something before this run: by
    /// the time one opens, a grant that ended may be back.
    pub(super) fn check_grants(self: &Arc<Self>, engine: EngineId, origin: &str) {
        let sessions = {
            let mut state = self.state();
            let apps = self.apps.get().filter(|_| self.has_servers());
            apps.and_then(|apps| self.sessions_for(&mut state, apps, engine, origin))
        };
        if let Some(sessions) = sessions {
            self.runtime
                .spawn(async move { sessions.check_grants().await });
        }
    }

    /// `consents.*` and `servers.stop`.
    pub(super) fn servers_call(
        self: &Arc<Self>,
        engine: EngineId,
        origin: &str,
        name: &str,
        data: &Value,
        reply: Reply,
    ) {
        let sessions = {
            let mut state = self.state();
            let apps = self.apps.get().filter(|_| self.has_servers());
            apps.and_then(|apps| self.sessions_for(&mut state, apps, engine, origin))
        };
        let Some(sessions) = sessions else {
            reply(Err(format!("{name} is not handled here")));
            return;
        };
        let field = |name: &str| data.get(name).and_then(Value::as_str).map(str::to_owned);
        match name {
            CONSENTS_LIST => {
                self.runtime.spawn_blocking(move || {
                    reply(match sessions.consents() {
                        Ok(consents) => {
                            let consents = consents.iter().map(|consent| {
                                json!({
                                    "appId": consent.app_id,
                                    "capability": consent.capability,
                                    "at": consent.at,
                                })
                            });
                            Ok(json!({ "consents": consents.collect::<Vec<_>>() }))
                        }
                        // Not none: the page says that it does not know.
                        Err(why) => Err(why),
                    });
                });
            }
            CONSENTS_WITHDRAW => {
                let (Some(app), Some(capability)) = (field("appId"), field("capability")) else {
                    reply(Err(format!("{name} needs {{ appId, capability }}")));
                    return;
                };
                self.runtime.spawn_blocking(move || {
                    let withdrawn = sessions.withdraw_consent(&app, &capability);
                    reply(Ok(json!({ "withdrawn": withdrawn })));
                });
            }
            _ => {
                let Some(session) = field("sessionId") else {
                    reply(Err(format!("{name} needs {{ sessionId }}")));
                    return;
                };
                sessions.stop_server(&session);
                reply(Ok(Value::Null));
            }
        }
    }
}

impl<S: Shell> EngineEvents<S> {
    pub(super) fn ask_consent(&self, id: u64, asks: &Asks, answered: Answered) {
        let Some(host) = self.host.upgrade() else {
            return answered(Answer::Unanswered);
        };
        let tongue = host.tongue();
        let question = {
            let mut state = host.state();
            if state.opens.asking.is_some() || state.files.telling {
                drop(state);
                // Not later: the user may look at something else then.
                return answered(Answer::Unanswered);
            }
            state.opens.asking = Some(Asking::User);
            let several = state.store.list().len() > 1;
            question(asks, several.then(|| name(&self.origin)), tongue)
        };
        let asked = host.clone();
        host.shell.ask_consent(
            id,
            question,
            Box::new(move |answer| {
                asked.state().opens.asking = None;
                asked.settled.notify_waiters();
                answered(answer);
            }),
        );
    }

    pub(super) fn tell_servers(&self, servers: &[Reachable]) {
        let servers = servers.iter().map(|it| {
            json!({
                "sessionId": it.session,
                "appId": it.app,
                "reachable": it.reachable,
                "reason": it.reason,
            })
        });
        let servers = json!({ "servers": servers.collect::<Vec<_>>() });
        if let Some(host) = self.host.upgrade() {
            host.shell.send(self.engine, SERVERS_CHANGED, servers);
        }
    }
}
