//! A Hatch the system started for a shortcut: it shows nothing, starts no
//! platform UI and no App's server, looks for no update, and ends once it was
//! not used for a while. The user may bring it out at any time: from there on
//! it is Hatch as they start it.

use super::{Host, Shell};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::Notify;

/// How long it stays after the last use.
const STAYS: Duration = Duration::from_secs(120);

/// The part of the state that says who uses the process.
#[derive(Default)]
pub(super) struct Uses {
    /// The [`Use`]s there are.
    now: usize,
    quiet: Option<Quiet>,
    /// It ends: nothing begins any more.
    ending: bool,
    /// [`STAYS`], shorter in tests.
    pub stays: Option<Duration>,
    /// Told once the user brought it out.
    appeared: Arc<Notify>,
}

struct Quiet {
    /// When it was used last.
    last: Instant,
}

impl Uses {
    /// Whether nobody used the quiet Hatch for long enough.
    fn is_over(&self) -> bool {
        let stays = self.stays.unwrap_or(STAYS);
        let quiet = self.quiet.as_ref();
        self.now == 0 && !self.ending && quiet.is_some_and(|it| it.last.elapsed() >= stays)
    }
}

#[cfg(test)]
impl Uses {
    /// As if the last use was `by` longer ago.
    pub fn age(&mut self, by: Duration) {
        let quiet = self.quiet.as_mut().unwrap();
        quiet.last = quiet.last.checked_sub(by).unwrap();
    }
}

/// Someone uses the host for a shortcut: a run with its questions, a list, a
/// search. A quiet Hatch does not end while there is one.
pub struct Use<S: Shell>(Arc<Host<S>>);

impl<S: Shell> Drop for Use<S> {
    fn drop(&mut self) {
        let host = &self.0;
        let mut state = host.state();
        state.uses.now -= 1;
        if state.uses.now > 0 {
            return;
        }
        host.shell.in_use(false);
        if let Some(quiet) = &mut state.uses.quiet {
            quiet.last = Instant::now();
            let stays = state.uses.stays.unwrap_or(STAYS);
            host.end_after(stays);
        }
    }
}

impl<S: Shell> Host<S> {
    /// In place of [`Self::launch`] when the system started Hatch for a
    /// shortcut.
    pub fn start_quietly(self: &Arc<Self>) {
        let mut state = self.state();
        let last = Instant::now();
        state.uses.quiet = Some(Quiet { last });
        let stays = state.uses.stays.unwrap_or(STAYS);
        self.end_after(stays);
    }

    /// Begins a use; `None` when Hatch is about to end. Any thread.
    pub fn begin_use(self: &Arc<Self>) -> Option<Use<S>> {
        let mut state = self.state();
        if state.uses.ending {
            return None;
        }
        state.uses.now += 1;
        if state.uses.now == 1 {
            self.shell.in_use(true);
        }
        Some(Use(self.clone()))
    }

    fn end_after(self: &Arc<Self>, stays: Duration) {
        // It need not live for this.
        let host = Arc::downgrade(self);
        self.runtime.spawn(async move {
            tokio::time::sleep(stays).await;
            if let Some(host) = host.upgrade()
                && host.state().uses.is_over()
            {
                host.shell.unused();
            }
        });
    }

    /// Whether the quiet Hatch ends now: then nothing begins any more, and
    /// the caller quits. On the UI thread, where the window appears too, so
    /// that it is one or the other.
    pub fn may_end(&self) -> bool {
        let mut state = self.state();
        let ends = state.uses.is_over();
        state.uses.ending |= ends;
        ends
    }

    /// The user brings a quiet Hatch out: it ends by itself no more, and the
    /// caller shows the window, then calls [`Self::launch`]. What runs for a
    /// shortcut goes on.
    pub fn appear(&self) {
        let mut state = self.state();
        state.uses.quiet = None;
        state.uses.appeared.notify_waiters();
    }

    /// Ends once Hatch is no quiet one: at once if it never was.
    pub(super) async fn appeared(&self) {
        let appeared = self.state().uses.appeared.clone();
        loop {
            let now = appeared.notified();
            tokio::pin!(now);
            now.as_mut().enable();
            if self.state().uses.quiet.is_none() {
                return;
            }
            now.await;
        }
    }
}
