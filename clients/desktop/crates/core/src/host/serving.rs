//! The servers the Apps have on this device ([`crate::apps::device_http`])
//! and what the user allowed them: the platform UI's calls for both, and the
//! question itself.

use super::links::{Asking, name};
use super::{EngineEvents, EngineId, Host, Reply, Role, Shell, State};
use crate::apps::consent::{Answer, Answered};
use crate::apps::sessions::{AppSessions, ConsentQuestion, Reachable};
use crate::contract::{
    CONSENTS_LIST, CONSENTS_WITHDRAW, SERVERS_CHANGED, SERVERS_MINOR, SERVERS_RESTART_MINOR,
};
use serde_json::{Value, json};
use std::sync::Arc;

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

    /// Some App of the instance changed: what they are granted is read
    /// again.
    pub(super) fn check_grants(&self, engine: EngineId) {
        if let Some(sessions) = self.apps_of(engine) {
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
    pub(super) fn ask_consent(&self, mut question: ConsentQuestion, answered: Answered) {
        let Some(host) = self.host.upgrade() else {
            return answered(Answer::Unanswered);
        };
        {
            let mut state = host.state();
            if state.opens.asking.is_some() || state.files.telling {
                drop(state);
                // Not later: the user may look at something else then.
                return answered(Answer::Unanswered);
            }
            state.opens.asking = Some(Asking::User);
            if state.store.list().len() > 1 {
                question.message.push_str("\n\nThis App is on ");
                question.message.push_str(name(&self.origin));
                question.message.push('.');
            }
        }
        let asked = host.clone();
        host.shell.ask_consent(
            question,
            Box::new(move |answer| {
                asked.state().opens.asking = None;
                asked.settled.notify_waiters();
                answered(answer);
            }),
        );
    }

    pub(super) fn tell_servers(&self, servers: &[Reachable]) {
        let servers = servers.iter().map(
            |it| json!({ "sessionId": it.session, "appId": it.app, "reachable": it.reachable }),
        );
        let servers = json!({ "servers": servers.collect::<Vec<_>>() });
        if let Some(host) = self.host.upgrade() {
            host.shell.send(self.engine, SERVERS_CHANGED, servers);
        }
    }
}
