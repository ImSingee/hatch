//! The signed-in instance's notifications as the system's
//! (`docs/platform-ui-host.md`, "Notifications on the desktop"): follows the
//! platform events while its engine runs, and opens what the user presses.
//! The same events say when the user's theme changed, and the Apps' items in
//! the menu bar.

use super::{
    Checks, EngineId, FIRST_RETRY, Host, LONGEST_RETRY, Role, Shell, State, Tell, menu_bar,
};
use crate::contract::{MAX_URL, OPENABLE_SCHEMES};
use crate::instance::StatusError;
use crate::links::{self, Link};
use crate::notices::{
    Changes, EventLines, Followed, LISTED, Reader, Tag, ThemeChange, Withdraw, changes_grants,
    changes_menu_bar, changes_theme, read_position,
};
use crate::store::Session;
use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;
use tokio::time::Instant;

/// How long a change waits before it is dealt with: long enough for the UI
/// to say the user is reading it, and for a burst to come together.
pub(super) const SETTLE: Duration = Duration::from_secs(2);
/// A connection that says nothing for this long is given up: the instance
/// sends a heartbeat every 20 seconds.
const IDLE: Duration = Duration::from_secs(50);

impl State {
    /// What waits to try again does so now.
    pub(super) fn nudge(&self) {
        for checks in [&self.checks, &self.follower].into_iter().flatten() {
            checks.nudge.notify_one();
        }
    }
}

impl<S: Shell> Host<S> {
    /// Follows `origin`'s events while `engine` runs, in place of what
    /// followed them before.
    pub(super) fn follow_events(
        self: &Arc<Self>,
        state: &mut State,
        engine: EngineId,
        origin: &str,
    ) {
        let followed = self.info.notifications
            || self.menu_bar.get().is_some()
            || self.has_servers()
            || self.locale.get().is_some();
        if !followed {
            return;
        }
        let checks = Arc::new(Checks::default());
        if let Some(before) = state.follower.replace(checks.clone()) {
            before.cancel.cancel();
        }
        let host = self.clone();
        let origin = origin.to_owned();
        self.runtime.spawn(async move {
            tokio::select! {
                biased;
                _ = checks.cancel.cancelled() => {}
                _ = host.keep_following(engine, &origin, &checks) => {}
            }
        });
    }

    /// The user leaves `origin`: nothing of it stays on the screen, and a
    /// later sign-in begins anew.
    pub(super) fn forget_notices(&self, state: &mut State, origin: &str) {
        state.followed.remove(origin);
        if self.info.notifications {
            self.shell.withdraw(Withdraw::Instance(origin.to_owned()));
        }
    }

    /// Connects again whenever the connection ends, waiting longer each
    /// time it fails, until the session is refused.
    async fn keep_following(self: &Arc<Self>, engine: EngineId, origin: &str, checks: &Checks) {
        let mut delay = FIRST_RETRY;
        // Outlives a connection: what it said and was not dealt with yet.
        let mut changes = Changes::default();
        loop {
            let Some(session) = self.state().store.session(origin) else {
                return;
            };
            let ended = tokio::select! {
                biased;
                // What the old connection would have said comes with the
                // new one, as "anything may have changed".
                _ = checks.network.notified() => continue,
                ended = self.follow_once(engine, origin, &session, &mut changes) => ended,
            };
            match ended {
                // Without the session, the next round is the last.
                Err(StatusError::Unauthorized) => {
                    if let Some(check) = self.ask_session(origin, &session.token) {
                        let _ = check.await;
                    }
                    if self.state().store.session(origin).is_none() {
                        return;
                    }
                }
                Err(_) => self.menu_bar_offline(),
                // It worked until it ended.
                Ok(()) => delay = FIRST_RETRY,
            }
            tokio::select! {
                _ = checks.nudge.notified() => {}
                _ = tokio::time::sleep(delay) => {}
            }
            delay = (delay * 2).min(LONGEST_RETRY);
        }
    }

    /// One connection, until it ends; an error when nothing came of it.
    async fn follow_once(
        self: &Arc<Self>,
        engine: EngineId,
        origin: &str,
        session: &Session,
        changes: &mut Changes,
    ) -> Result<(), StatusError> {
        let (settle, bar_settle) = {
            let state = self.state();
            let bar = state.bar.settle.unwrap_or(menu_bar::SETTLE);
            (state.settle, bar)
        };
        let mut events = self.instances.events(session).await?;
        let mut lines = EventLines::default();
        let mut heard = Instant::now();
        let mut due: Option<Instant> = None;
        // The menu bar's items are read beside this loop: one that fails or
        // takes long keeps nothing from the notifications.
        let mut bar_due: Option<Instant> = None;
        let mut bar_read = None;
        let mut bar_retry = FIRST_RETRY;
        let mut dealt = false;
        loop {
            if bar_read.is_none() && bar_due.take_if(|due| *due <= Instant::now()).is_some() {
                bar_read = Some(Box::pin(self.read_menu_bar(engine, session)));
            }
            // One read at a time: what is due meanwhile follows it.
            let bar_wait = bar_due.filter(|_| bar_read.is_none());
            let wait = [due, bar_wait].into_iter().flatten();
            let wait = wait.fold(heard + IDLE, Instant::min);
            tokio::select! {
                answered = async { bar_read.as_mut().expect("it is read").await },
                    if bar_read.is_some() =>
                {
                    bar_read = None;
                    if answered? {
                        bar_retry = FIRST_RETRY;
                        dealt = true;
                    } else {
                        let again = Instant::now() + bar_retry;
                        bar_due = Some(bar_due.map_or(again, |due| due.min(again)));
                        bar_retry = (bar_retry * 2).min(LONGEST_RETRY);
                    }
                }
                chunk = events.chunk() => {
                    let Some(new) = chunk.ok().flatten().and_then(|chunk| lines.push(&chunk)) else {
                        break;
                    };
                    heard = Instant::now();
                    if self.info.notifications {
                        for event in &new {
                            changes.take(event, &session.user.id);
                        }
                    }
                    if self.menu_bar.get().is_some() && new.iter().any(changes_menu_bar) {
                        // Also in place of a later try.
                        let soon = heard + bar_settle;
                        bar_due = Some(bar_due.map_or(soon, |due| due.min(soon)));
                    }
                    if new.iter().any(changes_grants) {
                        self.check_grants(engine, origin);
                        self.app_actions_changed(session);
                    }
                    let mut themes: HashSet<_> = new
                        .iter()
                        .filter_map(|event| changes_theme(event, &session.user.id))
                        .collect();
                    if themes.contains(&ThemeChange::All) {
                        themes.retain(|change| *change == ThemeChange::All);
                    }
                    for change in &themes {
                        self.refresh_themes(change, Tell::IfChanged);
                    }
                    if due.is_none() && !changes.is_empty() {
                        due = Some(heard + settle);
                    }
                }
                _ = tokio::time::sleep_until(wait) => {
                    let now = Instant::now();
                    if due.take_if(|due| *due <= now).is_some() {
                        self.deal(engine, session, changes).await?;
                        *changes = Changes::default();
                        dealt = true;
                        // The stream waited meanwhile.
                        heard = Instant::now();
                    } else if bar_wait.is_none_or(|due| due > now) {
                        // Silent for too long.
                        break;
                    }
                }
            }
        }
        if dealt {
            Ok(())
        } else {
            Err(StatusError::Unavailable)
        }
    }

    /// Shows and takes away what `changes` call for.
    async fn deal(
        &self,
        engine: EngineId,
        session: &Session,
        changes: &Changes,
    ) -> Result<(), StatusError> {
        let list = if changes.needs_list() {
            Some(self.instances.notifications(session, LISTED).await?)
        } else {
            None
        };
        // Read after the list, so what the user read meanwhile counts.
        let read = self.instances.notifications_read(session).await?;
        let read = read_position(&read).ok_or(StatusError::Unavailable)?;
        // Under the lock: a sign-out that begins now takes away what shows
        // here, and one that began before keeps it from showing.
        let mut state = self.state();
        let runs = matches!(&state.engine, Some((id, Role::SignedIn { .. })) if *id == engine);
        // A refused session ends before its engine does.
        let kept = state.store.session(&session.origin);
        let held = kept.is_some_and(|kept| kept.token == session.token);
        if !runs || !held || state.shown().as_deref() != Some(&session.origin) {
            return Ok(());
        }
        let reader = Reader {
            origin: &session.origin,
            user: &session.user.id,
            app: self.info.app.as_ref().map(|app| app.id.as_str()),
        };
        let (after, outcome) = Followed::deal(
            state.followed.get(&session.origin),
            changes,
            list.as_deref(),
            &read,
            &reader,
        );
        if let Some(after) = after {
            state.followed.insert(session.origin.clone(), after);
        }
        for which in outcome.withdraw {
            self.shell.withdraw(which);
        }
        for notice in outcome.show {
            self.shell.notify(notice);
        }
        Ok(())
    }

    /// The user pressed the notice `tag` names, which may have started the
    /// app: opens its link, or the notification itself. Whether it shows in
    /// the app's window. Any thread.
    pub fn notice_pressed(self: &Arc<Self>, tag: &Tag) -> bool {
        match press(tag) {
            // The App's own application shows the App: the notification has
            // its page in Hatch.
            Press::Itself(_) if self.info.app.is_some() => true,
            Press::Itself(link) => {
                self.open_link_from(link, false);
                true
            }
            Press::Page(link, named) => {
                self.open_link_from(link, named);
                true
            }
            Press::Outside(url) => {
                self.shell.open_url(&url);
                false
            }
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Press {
    /// The notification's own page.
    Itself(Link),
    /// A page, and whether the notification's own link names an instance:
    /// its sender's word, so another one than shown asks first.
    Page(Link, bool),
    Outside(String),
}

/// What pressing `tag`'s notice opens, as on the phones (`TapAction` in
/// `clients/ios/HatchShellCore`), except that only the schemes the platform UI
/// opens leave the app: the link is its sender's.
fn press(tag: &Tag) -> Press {
    let on_instance = |path: String| {
        Press::Page(
            Link {
                instance: Some(tag.origin.clone()),
                path,
            },
            false,
        )
    };
    let itself = || {
        Press::Itself(Link {
            instance: Some(tag.origin.clone()),
            path: format!("/notifications/log/{}", tag.position.id),
        })
    };
    let Some(url) = tag.url.as_deref().filter(|url| url.len() <= MAX_URL) else {
        return itself();
    };
    if links::is_link(url) {
        return match links::parse(url) {
            Some(Link {
                instance: None,
                path,
            }) => on_instance(path),
            Some(link) => Press::Page(link, true),
            None => itself(),
        };
    }
    let Ok(parsed) = url::Url::parse(url) else {
        return itself();
    };
    if !OPENABLE_SCHEMES.contains(&parsed.scheme()) {
        return itself();
    }
    // The instance's own address: in the app where the UI has the page.
    if parsed.origin().ascii_serialization() == tag.origin
        && let Some(link) =
            links::parse(&format!("hatch:/{}", &parsed[url::Position::BeforePath..]))
        && link.instance.is_none()
        && links::has_screen(&link.path)
    {
        return on_instance(link.path);
    }
    Press::Outside(parsed.into())
}
