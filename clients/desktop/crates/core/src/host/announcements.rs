//! Tells the platform UI what the central server announces
//! ([`crate::announcements`], contract 1.9): every engine, the picker's too,
//! once after its `hello` and again whenever what shows changes. The host
//! asks the server while the window is in view, and never tells the user
//! that it could not.

use super::{EngineId, Host, Shell, State, now_ms};
use crate::announcements::{Announcements, Answer, Feed, Source};
use crate::contract::{ANNOUNCEMENTS_CHANGED, ANNOUNCEMENTS_MINOR};
use crate::store::write_private;
use std::future::{Future, pending};
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

/// The longest wait before the clock is read again: the user may set it, and
/// a sleeping computer stops the timers.
const LONGEST_WAIT: u64 = 5 * 60 * 1000;

#[derive(Default)]
pub(super) struct Announced {
    /// `None` in an app built without a server.
    feed: Option<Feed>,
    /// The engine that hears of changes: it said `hello`, and its UI knows
    /// announcements.
    pub(super) engine: Option<EngineId>,
}

impl<S: Shell> Host<S> {
    /// Shows `announcements` from now on: set once, before
    /// [`Self::launch`]. Without it the host asks no server and lists no
    /// `announcements`.
    pub fn serve_announcements(&self, announcements: Announcements) {
        self.state().announced.feed = Some(announcements.feed);
        let _ = self.announcements.set(Arc::new(announcements.source));
    }

    /// `engine` said `hello` with the contract's `minor`: it hears what
    /// shows now. Under the caller's lock, so no change overtakes it.
    pub(super) fn greet_announcements(&self, state: &mut State, engine: EngineId, minor: u64) {
        let announced = &mut state.announced;
        let Some(feed) = &mut announced.feed else {
            return;
        };
        if minor < ANNOUNCEMENTS_MINOR {
            return;
        }
        announced.engine = Some(engine);
        feed.refresh(now_ms());
        self.shell.send(engine, ANNOUNCEMENTS_CHANGED, feed.event());
    }

    /// Asks the server from the launch on, and follows the clock.
    pub(super) fn follow_announcements(self: &Arc<Self>) {
        let Some(source) = self.announcements.get().cloned() else {
            return;
        };
        let host = self.clone();
        self.runtime.spawn(async move {
            type Asking = Pin<Box<dyn Future<Output = Result<Answer, String>> + Send>>;
            let mut asking: Option<Asking> = None;
            loop {
                // Before the state is read, so no change of the window is
                // missed.
                let window = host.settled.notified();
                let wait = {
                    let mut state = host.state();
                    let now = now_ms();
                    let in_view = !state.files.hidden;
                    let Announced { feed, engine } = &mut state.announced;
                    let Some(feed) = feed else { return };
                    if feed.refresh(now)
                        && let Some(engine) = *engine
                    {
                        host.shell.send(engine, ANNOUNCEMENTS_CHANGED, feed.event());
                    }
                    if in_view && asking.is_none() && feed.due_at(now) <= now {
                        let (source, etag) = (source.clone(), feed.etag(now));
                        asking = Some(Box::pin(async move { source.ask(etag).await }));
                    }
                    let next = [
                        asking.is_none().then(|| feed.due_at(now)),
                        feed.next_change(now),
                    ];
                    let next = next.into_iter().flatten().min().unwrap_or(u64::MAX);
                    in_view.then(|| next.saturating_sub(now).clamp(1, LONGEST_WAIT))
                };
                tokio::select! {
                    answer = async {
                        match &mut asking {
                            Some(asking) => asking.await,
                            None => pending().await,
                        }
                    } => {
                        asking = None;
                        host.take_announcements(&source, answer).await;
                    }
                    () = window => {}
                    () = async {
                        match wait {
                            Some(wait) => tokio::time::sleep(Duration::from_millis(wait)).await,
                            // Out of view nothing shows, and nobody asks.
                            None => pending().await,
                        }
                    } => {}
                }
            }
        });
    }

    async fn take_announcements(&self, source: &Arc<Source>, answer: Result<Answer, String>) {
        let taken = match &mut self.state().announced.feed {
            Some(feed) => feed.take(answer, now_ms()),
            None => return,
        };
        match taken {
            Ok(kept) => {
                let source = source.clone();
                let written =
                    tokio::task::spawn_blocking(move || write_private(&source.file, &kept)).await;
                if let Ok(Err(why)) = written {
                    log::warn!("hatch: the announcements were not kept: {why}");
                }
            }
            Err(why) => log::warn!("hatch: no announcements from the central server: {why}"),
        }
    }
}
