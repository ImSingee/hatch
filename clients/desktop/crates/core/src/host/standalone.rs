//! What the host does differently in the application of one App
//! ([`HostInfo::app`]): it keeps the App's instance alone, runs the built-in
//! platform UI, whose `hello` names the App, and hands every link to
//! anything else to the Hatch it belongs to.
//!
//! [`HostInfo::app`]: super::HostInfo::app

use super::{Host, Shell};
use crate::links::{self, Link};
use crate::standalone::StandaloneApp;
use std::sync::Arc;

impl<S: Shell> Host<S> {
    /// Saves the App's instance, the only one this application has. Before
    /// [`Self::launch`].
    pub fn keep_to_the_app(&self) {
        let Some(app) = &self.info.app else { return };
        let mut state = self.state();
        if !state.store.contains(&app.origin)
            && let Err(why) = state.store.add(&app.origin)
        {
            log::warn!("hatch: the App's instance was not saved: {why}");
        }
    }

    /// Opens a link in the application of `app`: the App itself here, `/`
    /// (what brings an app to the front) nowhere, anything else in Hatch.
    pub(super) fn open_for_app(self: &Arc<Self>, app: &StandaloneApp, link: Link) {
        let mut state = self.state();
        if app.opens(&link, state.app_slug.as_deref()) {
            if state.app_slug.is_none() {
                state.guessed = Some(link.clone());
            }
            // Whoever signs in next is on this instance.
            state.opens.put(None, link.path);
            drop(state);
            self.deliver_link();
            return;
        }
        drop(state);
        if link.path != "/" {
            self.hand_over(app, &link);
        }
    }

    /// The UI opens the App, whose slug is `slug` now. A link that was taken
    /// for it under the slug the application was made with may turn out to
    /// be another App's, which has that slug since: Hatch opens it, and the
    /// UI leaves its route alone.
    pub(super) fn app_is_now(self: &Arc<Self>, app: &StandaloneApp, slug: &str) {
        let guessed = {
            let mut state = self.state();
            state.app_slug = Some(slug.to_owned());
            state.guessed.take()
        };
        if let Some(link) = guessed.filter(|link| !app.opens(link, Some(slug))) {
            self.hand_over(app, &link);
        }
    }

    fn hand_over(self: &Arc<Self>, app: &StandaloneApp, link: &Link) {
        let origin = link.instance.as_deref().unwrap_or(&app.origin);
        self.hand_to_hatch(&links::write(origin, &link.path));
    }

    /// An App of `origin` asked to open the App `slug` at `route`: whether
    /// that is another one than this application's, which Hatch opens.
    pub(super) fn leaves_for(self: &Arc<Self>, origin: &str, slug: &str, route: &str) -> bool {
        let Some(app) = &self.info.app else {
            return false;
        };
        let link = |route: &str| Link {
            instance: Some(origin.to_owned()),
            path: match route {
                "" => format!("/app/{slug}"),
                route => format!("/app/{slug}#{route}"),
            },
        };
        let home = link("");
        if app.opens(&home, self.state().app_slug.as_deref()) {
            return false;
        }
        // A route no link can carry gives way to the App's home.
        let there = links::write(origin, &link(route).path);
        let there = match links::parse(&there) {
            Some(_) => there,
            None => links::write(origin, &home.path),
        };
        self.hand_to_hatch(&there);
        true
    }

    /// The menu of the application of one App: this App's details in Hatch.
    pub(super) fn show_in_hatch(self: &Arc<Self>) {
        let Some(app) = &self.info.app else { return };
        let slug = self.state().app_slug.clone();
        let slug = slug.as_deref().unwrap_or(&app.slug);
        self.hand_to_hatch(&links::write(&app.origin, &format!("/app/{slug}/manage")));
    }

    fn hand_to_hatch(self: &Arc<Self>, link: &str) {
        if !self.shell.open_in_hatch(link) {
            self.tell(
                "Could not open Hatch".into(),
                "This opens in the Hatch app. Open it once, then try again.",
            );
        }
    }
}
