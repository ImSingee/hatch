//! An App alone in the window, full screen: what offers it, what makes it
//! give way to the platform UI, and what the UI and the host's own dialogs
//! hear of it. The platform keeps the rules ([`crate::apps::fullscreen`]).

use super::{Host, Shell, State};
use crate::apps::catalog;
use crate::apps::sessions::Leaves;
use crate::contract::{COVERED, COVERED_MINOR};
use serde_json::json;
use std::sync::Arc;

impl<S: Shell> Host<S> {
    /// The native capabilities an App can use here. Full screen only over a
    /// platform UI that hears it is covered: an older one would mark what
    /// comes meanwhile as read.
    pub(super) fn offered(&self, state: &State) -> Vec<&'static str> {
        let hears = state
            .ui_minor
            .is_some_and(|minor| minor >= u64::from(COVERED_MINOR));
        let shows = |apps: &super::HostApps| apps.runner.has_fullscreen();
        catalog::implemented(
            self.menu_bar.get().is_some(),
            self.media.get().is_some(),
            hears && self.apps.get().is_some_and(shows),
            self.serves(state),
        )
    }

    /// The App that is full screen gives way, if `which` means it: the
    /// platform UI is about to show something.
    pub(super) fn uncover(&self, which: Leaves<'_>) {
        if let Some(apps) = self.apps.get() {
            apps.runner.leave_fullscreen(which);
        }
    }

    /// An App covers the platform UI, or no longer does. Any thread.
    pub fn apps_covered(self: &Arc<Self>, covered: bool) {
        {
            let mut state = self.state();
            state.covered = covered;
            if let Some(engine) = state.listening {
                self.shell
                    .send(engine, COVERED, json!({ "covered": covered }));
            }
        }
        if !covered {
            // The dialogs that waited.
            self.settled.notify_waiters();
            self.tell_failed();
        }
    }
}
