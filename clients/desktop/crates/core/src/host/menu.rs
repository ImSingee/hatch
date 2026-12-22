//! What the app's menu asks of the host. Its sections go the way of a
//! `hatch:` link the user opened (contract 1.6), so they wait for an engine
//! that starts and never open on an instance the user is leaving.

use super::{Host, Question, Role, Shell};
use crate::links::Link;
use std::sync::Arc;

/// What a menu item does on the signed-in instance.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MenuCommand {
    Desk,
    Agent,
    Apps,
    Notifications,
    /// Me, which holds the settings.
    Settings,
    /// The instance's own page, in the browser.
    OpenOnWeb,
    ChooseInstance,
    SignOut,
}

impl MenuCommand {
    /// The page of the section it shows.
    fn page(self) -> Option<&'static str> {
        Some(match self {
            // Not `/`: that is how a browser page brings the app back.
            Self::Desk => "/dashboard",
            Self::Agent => "/agent",
            Self::Apps => "/apps",
            Self::Notifications => "/notifications",
            Self::Settings => "/more",
            Self::OpenOnWeb | Self::ChooseInstance | Self::SignOut => return None,
        })
    }

    /// The minor contract version whose UI opens [`Self::page`].
    fn since(self) -> u32 {
        if self == Self::Settings { 8 } else { 6 }
    }
}

impl<S: Shell> Host<S> {
    /// Whether the menu's commands do anything: an instance is shown.
    pub fn takes_menu(&self) -> bool {
        self.state().shown().is_some()
    }

    /// Does what a menu item asks, on the instance shown. Any thread.
    pub fn menu(self: &Arc<Self>, command: MenuCommand) {
        let (engine, origin, ui) = {
            let state = self.state();
            let (Some((engine, Role::SignedIn { .. })), Some(origin)) =
                (state.engine.clone(), state.shown())
            else {
                return;
            };
            // `None`: the built-in copy, which is as new as the host.
            let ui = state.running.as_ref().map(|running| running.host_api.1);
            (engine, origin, ui)
        };
        if let Some(page) = command.page() {
            if ui.is_some_and(|minor| minor < command.since()) {
                // The Web has its settings elsewhere.
                let page = if command == MenuCommand::Settings {
                    "/settings"
                } else {
                    page
                };
                self.shell.open_url(&format!("{origin}{page}"));
                return;
            }
            self.open(Link {
                instance: None,
                path: page.into(),
            });
            return;
        }
        match command {
            MenuCommand::OpenOnWeb => {
                self.shell.open_url(&format!("{origin}/"));
            }
            MenuCommand::ChooseInstance => {
                self.start_from(Some(engine), Role::Picker);
            }
            MenuCommand::SignOut => {
                let question = Question::confirm(
                    format!("Sign out of {}?", super::links::name(&origin)),
                    "You will be signed out on this device, and every open App closes.".into(),
                    "Sign Out",
                );
                let host = self.clone();
                self.ask(question, move |agreed| {
                    if agreed {
                        let told = host.clone();
                        // Its engine may have changed since: then it says so.
                        host.sign_out(
                            engine,
                            origin,
                            Box::new(move |answer| told.menu_signed_out(answer)),
                        );
                    }
                });
            }
            _ => {}
        }
    }

    fn menu_signed_out(self: &Arc<Self>, answer: Result<serde_json::Value, String>) {
        let why = match &answer {
            Ok(answer) => answer
                .pointer("/error/message")
                .and_then(serde_json::Value::as_str),
            Err(why) => Some(why.as_str()),
        };
        if let Some(why) = why {
            self.tell("Could not sign out".into(), why);
        }
    }
}
