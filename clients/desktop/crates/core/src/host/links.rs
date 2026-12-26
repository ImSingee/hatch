//! The links the user opens (`docs/platform-ui-host.md`, "Links"): which
//! engine gets one, and the switch to the instance it names.

use super::{Host, Role, Shell, State};
use crate::apps::sessions::Leaves;
use crate::contract::LINK_OPEN;
use crate::links::{self, Link};
use serde_json::json;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// How long a link waits for a signed-in engine: long enough to sign in,
/// not so long that it opens out of the blue.
const LIFETIME: Duration = Duration::from_secs(300);

/// What the host asks or tells the user in a dialog of its own.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Question {
    pub title: String,
    pub message: String,
    /// The button that agrees, beside the one that does not; `None` tells
    /// and asks nothing.
    pub accept: Option<String>,
    /// The other button (`None`: Cancel).
    pub decline: Option<String>,
    /// It comes while the user does something else, so no key they are
    /// typing may agree to it.
    pub sudden: bool,
}

impl Question {
    /// Tells `message`, and asks nothing.
    pub fn tell(title: String, message: String) -> Self {
        Self {
            title,
            message,
            accept: None,
            decline: None,
            sudden: false,
        }
    }

    /// Asks what the user just asked for, beside Cancel.
    pub fn confirm(title: String, message: String, accept: &str) -> Self {
        Self {
            accept: Some(accept.into()),
            ..Self::tell(title, message)
        }
    }
}

/// Called with whether the user agreed, on any thread.
pub type Agreed = Box<dyn FnOnce(bool) + Send>;

struct Waiting {
    /// The instance whose engine gets it (`None`: the next signed-in one).
    instance: Option<String>,
    path: String,
    since: Instant,
}

/// Whose dialog shows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Asking {
    /// About a link, or something else the user just did.
    User,
    /// About the app's update: it came by itself and may stand for hours.
    Update,
}

/// The one link waiting for an engine that listens; a newer one replaces
/// it.
#[derive(Default)]
pub(super) struct Opens {
    waiting: Option<Waiting>,
    /// A link that came before the first engine started, and whether
    /// another instance than shown asks first.
    early: Option<(Link, bool)>,
    /// A dialog of the host shows: another one is not stacked on it.
    pub(super) asking: Option<Asking>,
    /// The last link that opens on another instance and came while the
    /// dialog about the update showed, and whether it asks first.
    pub(super) later: Option<(Link, bool)>,
}

impl Opens {
    pub(super) fn put(&mut self, instance: Option<String>, path: String) {
        self.waiting = Some(Waiting {
            instance,
            path,
            since: Instant::now(),
        });
    }

    /// The link for an engine of `origin`, taken; one that waited too long
    /// is dropped.
    fn take(&mut self, origin: &str, now: Instant) -> Option<String> {
        self.waiting
            .take_if(|waiting| now.duration_since(waiting.since) > LIFETIME);
        self.waiting
            .take_if(|waiting| {
                waiting
                    .instance
                    .as_deref()
                    .is_none_or(|named| named == origin)
            })
            .map(|waiting| waiting.path)
    }

    /// The instance shown gives way to the picker: what waited for its
    /// engine opens nowhere else.
    pub(super) fn left_instance(&mut self) {
        self.waiting.take_if(|waiting| waiting.instance.is_some());
    }
}

/// The instance as the picker names it: host and port.
pub(super) fn name(origin: &str) -> &str {
    origin.split_once("://").map_or(origin, |(_, host)| host)
}

impl State {
    /// The instance on the screen, or on its way there; `None` once its
    /// sign-out began.
    pub(super) fn shown(&self) -> Option<String> {
        match &self.engine {
            Some((_, Role::SignedIn { origin })) if self.signing_out.as_ref() != Some(origin) => {
                Some(origin.clone())
            }
            _ => None,
        }
    }
}

impl<S: Shell> Host<S> {
    /// Opens a `hatch:` link the user opened outside the platform UI: one
    /// the system or a web App handed the host. Any thread.
    pub fn open_link(self: &Arc<Self>, value: &str) {
        match links::parse(value) {
            Some(link) => self.open(link),
            None => log::warn!("hatch: ignored a link this app cannot open"),
        }
    }

    /// A link that came before the first engine, once it started.
    pub(super) fn open_early(self: &Arc<Self>) {
        let early = self.state().opens.early.take();
        if let Some((link, asks)) = early {
            self.open_link_from(link, asks);
        }
    }

    pub(super) fn open(self: &Arc<Self>, link: Link) {
        self.open_link_from(link, true);
    }

    /// Opens `link`; one for another instance than shown `asks` first,
    /// unless it is the host's own word that the user means that one.
    pub(super) fn open_link_from(self: &Arc<Self>, link: Link, asks: bool) {
        if let Some(app) = &self.info.app {
            self.open_for_app(app, link);
            return;
        }
        let mut state = self.state();
        if state.engine.is_none() {
            state.opens.early = Some((link, asks));
            return;
        }
        let shown = state.shown();
        let Link { instance, path } = link;
        let origin = match instance {
            Some(origin) if shown.as_ref() != Some(&origin) => origin,
            _ => {
                // `hatch://` alone is how the browser's approval page
                // brings the app back: it takes no other link's place, and
                // with no instance shown it opens nothing.
                if path == "/" && (shown.is_none() || state.opens.waiting.is_some()) {
                    return;
                }
                state.opens.put(shown, path);
                drop(state);
                self.deliver_link();
                return;
            }
        };
        // From the list alone: the session is read once the user agreed,
        // since the read may wait on them (a Keychain prompt).
        let signed_in = state
            .store
            .listed(&origin)
            .is_some_and(|listed| listed.user.is_some() && !listed.expired);
        if state.opens.asking == Some(Asking::Update) {
            let link = Link {
                instance: Some(origin),
                path,
            };
            state.opens.later = Some((link, asks));
            return;
        }
        drop(state);
        if !signed_in {
            self.not_signed_in(&origin);
            return;
        }
        let host = self.clone();
        let to = origin.clone();
        let switch = move || {
            let runtime = host.runtime.clone();
            runtime.spawn_blocking(move || host.open_on(&to, path));
        };
        if !asks {
            switch();
            return;
        }
        let question = Question::confirm(
            format!("Open on {}?", name(&origin)),
            "This link is for another instance you're signed in to.".into(),
            "Open",
        );
        self.ask(question, move |agreed| {
            if agreed {
                switch();
            }
        });
    }

    /// Shows `origin` in place of the instance shown, and the link there.
    fn open_on(self: &Arc<Self>, origin: &str, path: String) {
        let Err(refused) = self.switch_to(None, origin, Some(path)) else {
            return;
        };
        if refused.pointer("/error/code") == Some(&json!("not_saved")) {
            self.tell(
                format!("Could not open {}", name(origin)),
                "Hatch could not save the instance list.",
            );
        } else {
            self.not_signed_in(origin);
        }
    }

    fn not_signed_in(self: &Arc<Self>, origin: &str) {
        self.tell(
            format!("Not signed in to {}", name(origin)),
            "Sign in to that instance in Hatch, then open the link again.",
        );
    }

    pub(super) fn tell(self: &Arc<Self>, title: String, message: &str) {
        self.ask(Question::tell(title, message.into()), |_| {});
    }

    /// Asks, unless a dialog about another link still shows: a page that
    /// opens links again and again cannot pile them up.
    pub(super) fn ask(
        self: &Arc<Self>,
        question: Question,
        answered: impl FnOnce(bool) + Send + 'static,
    ) {
        {
            let asking = &mut self.state().opens.asking;
            if asking.is_some() {
                log::warn!("hatch: ignored a link while a dialog about another shows");
                return;
            }
            *asking = Some(Asking::User);
        }
        let host = self.clone();
        self.shell.ask(
            question,
            Box::new(move |agreed| {
                host.state().opens.asking = None;
                host.settled.notify_waiters();
                answered(agreed);
            }),
        );
    }

    /// Hands the waiting link to the running engine, if it is one the link
    /// may open on and it said `hello` (NSH keeps the event until the UI
    /// listens for it).
    pub(super) fn deliver_link(&self) {
        let mut state = self.state();
        let Some(engine) = state.listening else {
            return;
        };
        let Some(origin) = state.shown() else {
            return;
        };
        let Some(path) = state.opens.take(&origin, Instant::now()) else {
            return;
        };
        drop(state);
        self.uncover(Leaves::Any);
        self.shell.send(engine, LINK_OPEN, json!({ "path": path }));
    }

    /// Leaves `path` for `origin`'s engine, which the caller starts next;
    /// whether that instance is shown already, so nothing needs to start.
    pub(super) fn leave_link(state: &mut State, origin: &str, path: String) -> bool {
        state.opens.put(Some(origin.to_owned()), path);
        state.shown().as_deref() == Some(origin)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_link_that_waited_too_long_opens_nothing() {
        let mut opens = Opens::default();
        opens.put(None, "/agent/c1".into());
        let since = opens.waiting.as_ref().unwrap().since;
        let late = since + LIFETIME + Duration::from_secs(1);
        assert_eq!(opens.take("https://a.example.com", late), None);
        assert_eq!(opens.take("https://a.example.com", since), None);
    }
}
