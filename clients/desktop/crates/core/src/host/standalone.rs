//! What the host does differently in the application of one App
//! ([`HostInfo::app`]): it keeps the App's instance alone, runs the built-in
//! platform UI, whose `hello` names the App, and hands every link to
//! anything else to the Hatch it belongs to. And how Hatch itself makes such
//! an application, opens it and removes it, for the platform UI
//! (`standalone.*`).
//!
//! [`HostInfo::app`]: super::HostInfo::app

use super::{Host, Reply, Role, Shell, error};
use crate::applications::{Applications, Trouble};
use crate::apps::packages::describe;
use crate::apps::{OpenFailure, is_app_id};
use crate::contract::{STANDALONE_CREATE, STANDALONE_GET, STANDALONE_OPEN};
use crate::links::{self, Link};
use crate::standalone::{LastSlug, StandaloneApp};
use crate::store::Session;
use serde_json::{Value, json};
use std::path::PathBuf;
use std::sync::Arc;

/// The codes `standalone.create` and `standalone.remove` add to those of
/// `apps.open`.
const RUNNING: &str = "running";
const NOT_WRITABLE: &str = "not_writable";
const NOT_SIGNED: &str = "not_signed";
const FAILED: &str = "failed";

fn refused(trouble: Trouble) -> Value {
    let (code, why) = match trouble {
        Trouble::Running => (RUNNING, "it is still open".to_owned()),
        Trouble::NotWritable(why) => (NOT_WRITABLE, why),
        Trouble::Unsigned(why) => (NOT_SIGNED, why),
        Trouble::Failed(why) => (FAILED, why),
    };
    log::warn!("hatch: the application of an App: {code}: {why}");
    error(code, &why)
}

impl<S: Shell> Host<S> {
    /// Saves the App's instance, the only one this application has, and
    /// keeps the App's slug in `slug_file`. Before [`Self::launch`] and any
    /// link.
    pub fn keep_to_the_app(&self, slug_file: PathBuf) {
        let Some(app) = &self.info.app else { return };
        let mut state = self.state();
        state.last_slug = LastSlug::read(&slug_file, app);
        let _ = self.slug_file.set(slug_file);
        if !state.store.contains(&app.origin)
            && let Err(why) = state.store.add(&app.origin)
        {
            log::warn!("hatch: the App's instance was not saved: {why}");
        }
    }

    /// Makes applications of one App with `applications` from now on: set
    /// once, before [`Self::launch`]. An application makes none itself.
    pub fn serve_applications(&self, applications: Arc<dyn Applications>) {
        if self.info.app.is_none() {
            let _ = self.applications.set(applications);
        }
    }

    /// The `standalone.*` calls, about an App of `origin`: the engine's own
    /// instance. What the application is made of comes from the instance,
    /// never from the UI.
    pub(super) fn application(
        self: &Arc<Self>,
        name: &str,
        origin: &str,
        data: &Value,
        reply: Reply,
    ) {
        let Some(applications) = self.applications.get().cloned() else {
            reply(Err(format!("{name} is not handled here")));
            return;
        };
        let id = data.get("appId").and_then(Value::as_str);
        let Some(id) = id.filter(|id| is_app_id(id)).map(str::to_owned) else {
            reply(Ok(error(OpenFailure::NOT_FOUND, "Not an App.")));
            return;
        };
        let origin = origin.to_owned();
        let changing = self.changing.clone();
        match name {
            STANDALONE_GET => {
                self.runtime.spawn_blocking(move || {
                    reply(Ok(json!({ "made": applications.made(&origin, &id) })));
                });
            }
            STANDALONE_OPEN => {
                self.runtime.spawn_blocking(move || {
                    reply(Ok(json!({ "opened": applications.open(&origin, &id) })));
                });
            }
            STANDALONE_CREATE => {
                let host = self.clone();
                self.runtime.spawn(async move {
                    let signed_in = Role::SignedIn {
                        origin: origin.clone(),
                    };
                    let Some(session) = host.session_of(&signed_in) else {
                        return reply(Ok(OpenFailure::signed_out().answer()));
                    };
                    let (app, icon) = match host.material(&session, &id).await {
                        Ok(material) => material,
                        Err(why) => {
                            log::warn!("hatch: no application of App {id}: {why}");
                            if why.session_refused
                                && let Some(check) = host.ask_session(&origin, &session.token)
                            {
                                let _ = check.await;
                            }
                            return reply(Ok(why.answer()));
                        }
                    };
                    host.runtime.spawn_blocking(move || {
                        let _turn = changing.lock().unwrap_or_else(|e| e.into_inner());
                        reply(Ok(match applications.make(&app, icon.as_deref()) {
                            Ok(()) => json!({ "made": true }),
                            Err(trouble) => refused(trouble),
                        }));
                    });
                });
            }
            _ => {
                self.runtime.spawn_blocking(move || {
                    let _turn = changing.lock().unwrap_or_else(|e| e.into_inner());
                    reply(Ok(match applications.remove(&origin, &id) {
                        Ok(signed_out) => json!({ "signedOut": signed_out }),
                        Err(trouble) => refused(trouble),
                    }));
                });
            }
        }
    }

    /// What an application of App `id` is made of, as the instance has it
    /// now: only an App that opens in this host gets one.
    async fn material(
        &self,
        session: &Session,
        id: &str,
    ) -> Result<(StandaloneApp, Option<Vec<u8>>), OpenFailure> {
        let Session { origin, token, .. } = session;
        let found = describe(&self.instances, origin, token, id)
            .await
            .and_then(|found| found.runtime().map(|_| found))?;
        let app = StandaloneApp {
            origin: origin.clone(),
            id: found.app_id,
            name: match found.name.trim() {
                "" => found.slug.clone(),
                name => name.to_owned(),
            },
            slug: found.slug,
        };
        if app.id != id || !app.valid() {
            return Err(OpenFailure::new(OpenFailure::NOT_FOUND, "Not an App."));
        }
        let icon = match &found.icon_path {
            None => None,
            // Its monogram instead would be another application to the
            // system, which asks the user to sign in again.
            Some(path) => match self.instances.app_icon(origin, token, path, 256).await {
                Ok(icon) => Some(icon),
                Err(why) => {
                    let message = format!("The App's icon could not be read: {why}.");
                    return Err(match why.code.as_str() {
                        // No other try gives one.
                        "not_found" | "permission_denied" | "invalid_argument" => {
                            OpenFailure::new(FAILED, message)
                        }
                        _ => OpenFailure {
                            message,
                            ..why.into()
                        },
                    });
                }
            },
        };
        Ok((app, icon))
    }

    /// Opens a link in the application of `app`: the App itself here, `/`
    /// (what brings an app to the front) nowhere, anything else in Hatch.
    pub(super) fn open_for_app(self: &Arc<Self>, app: &StandaloneApp, link: Link) {
        let mut state = self.state();
        if app.opens(&link, state.slug_now()) {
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
    /// for it under a slug it had before may turn out to be another App's,
    /// which has that slug since: Hatch opens it, and the UI leaves its
    /// route alone.
    pub(super) fn app_is_now(self: &Arc<Self>, app: &StandaloneApp, slug: &str) {
        let guessed = {
            let mut state = self.state();
            let known = state.app_slug.replace(slug.to_owned());
            if known.or(state.last_slug.take()).as_deref() != Some(slug)
                && let Some(file) = self.slug_file.get()
            {
                LastSlug::of(app, slug).write(file);
            }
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
        if app.opens(&home, self.state().slug_now()) {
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

    /// The menu of the application of one App: this App's details in Hatch,
    /// by its id, which they need to remove the application of an App that is
    /// gone.
    pub(super) fn show_in_hatch(self: &Arc<Self>) {
        let Some(app) = &self.info.app else { return };
        self.hand_to_hatch(&links::write(
            &app.origin,
            &format!("/app/{}/manage", app.id),
        ));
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
