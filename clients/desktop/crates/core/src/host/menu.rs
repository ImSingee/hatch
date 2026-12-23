//! What the app's menu asks of the host. Its sections go the way of a
//! `hatch:` link the user opened (contract 1.6), so they wait for an engine
//! that starts and never open on an instance the user is leaving. What is
//! about the page on screen is the UI's to do (contract 1.11).

use super::{Host, Question, Role, Shell};
use crate::contract::{COMMAND, COMMANDS_MINOR};
use crate::links::Link;
use serde_json::json;
use std::sync::Arc;

/// What a menu item does on the signed-in instance.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MenuCommand {
    Desk,
    Agent,
    /// The Agent, where a chat starts; it starts none.
    NewChat,
    Apps,
    Notifications,
    /// Me, which holds the settings.
    Settings,
    /// What the back button of the page on screen does.
    Back,
    /// The page on screen, in the browser.
    OpenInBrowser,
    /// What the sidebar's own button does (macOS).
    ToggleSidebar,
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
            Self::Agent | Self::NewChat => "/agent",
            Self::Apps => "/apps",
            Self::Notifications => "/notifications",
            Self::Settings => "/more",
            Self::Back
            | Self::OpenInBrowser
            | Self::ToggleSidebar
            | Self::OpenOnWeb
            | Self::ChooseInstance
            | Self::SignOut => return None,
        })
    }

    /// Its name in the contract, for one the UI does (1.11).
    fn asked_of_ui(self) -> Option<&'static str> {
        Some(match self {
            Self::Back => "back",
            Self::OpenInBrowser => "openInBrowser",
            Self::ToggleSidebar => "toggleSidebar",
            _ => return None,
        })
    }

    /// The minor contract version whose UI opens [`Self::page`].
    fn since(self) -> u32 {
        if self == Self::Settings { 8 } else { 6 }
    }
}

impl<S: Shell> Host<S> {
    /// Whether `command` does anything: an instance is shown, whose UI does
    /// what is its to do.
    pub fn takes(&self, command: MenuCommand) -> bool {
        let state = self.state();
        // `None`: the built-in copy, which is as new as the host.
        let ui = state.running.as_ref().map(|running| running.host_api.1);
        state.shown().is_some()
            && (command.asked_of_ui().is_none()
                || (state.listening.is_some() && ui.is_none_or(|minor| minor >= COMMANDS_MINOR)))
    }

    /// Does what a menu item asks, on the instance shown. Any thread.
    pub fn menu(self: &Arc<Self>, command: MenuCommand) {
        if let Some(asked) = command.asked_of_ui() {
            if self.takes(command) {
                self.ask_ui(command, asked);
            }
            return;
        }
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

    fn ask_ui(&self, command: MenuCommand, asked: &str) {
        let (engine, apps) = {
            let state = self.state();
            (state.listening, state.apps.clone())
        };
        // The UI knows where a page of the instance opened, not where the
        // user went in it.
        if command == MenuCommand::OpenInBrowser
            && let Some(page) = apps.and_then(|(_, sessions)| sessions.page_shown())
        {
            self.shell.open_url(&page);
        } else if let Some(engine) = engine {
            self.shell
                .send(engine, COMMAND, json!({ "command": asked }));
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
