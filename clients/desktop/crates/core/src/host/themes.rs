//! The themes the signed-in instance is drawn in (`docs/app-native-runtime.md`,
//! "Themes in the native hosts"): the user's own, which the platform UI is
//! drawn in, and that of each native App, which is the user's own until they
//! give the App another. A session of an App gets its App's theme and hears
//! when that one changes; the window goes with the App that fills it.

use super::{EngineId, Host, Role, Shell, State, Tell};
use crate::apps::{data as app_data, is_app_id};
use crate::contract::THEME_EVENT;
use crate::ground::Ground;
use crate::instance::NativeTheme;
use crate::notices::ThemeChange;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Arc;
use tokio::sync::OnceCell;

/// Whose theme: an App's, by its id, or the user's own.
pub(super) type Whose = Option<String>;

#[derive(Default)]
pub(super) struct Themes {
    /// The instance the running engine is signed in to.
    origin: Option<String>,
    /// The session of it `kept` was read with, by its token.
    session: Option<String>,
    kept: HashMap<Whose, NativeTheme>,
    /// Reads begun, and of each theme the latest one that was kept: an older
    /// read that ends later is neither kept nor sent.
    reads: u64,
    latest: HashMap<Whose, u64>,
    /// The reads under way, by session token, that others wait for.
    reading: HashMap<(String, Whose), Arc<OnceCell<Option<NativeTheme>>>>,
    /// The App that fills the window, as the platform UI says.
    shown: Whose,
    /// Held by each task that reads one: how many run is what tests wait on.
    tasks: Arc<()>,
}

impl Themes {
    /// An engine starts on `origin`, or as the picker: what was read of
    /// another instance goes, and no App shows yet.
    pub(super) fn engine_starts(&mut self, origin: Option<&str>) {
        self.shown = None;
        if self.origin.as_deref() != origin {
            self.origin = origin.map(str::to_owned);
            self.session = None;
            self.kept.clear();
        }
    }

    /// The instance was removed from this device.
    pub(super) fn forget(&mut self, origin: &str) {
        if self.origin.as_deref() == Some(origin) {
            self.session = None;
            self.kept.clear();
        }
    }

    #[cfg(test)]
    pub(super) fn reading_now(&self) -> usize {
        Arc::strong_count(&self.tasks) - 1
    }

    /// Who reads a theme or waits for one that is being read.
    #[cfg(test)]
    pub(super) fn waiting_now(&self) -> usize {
        let cells = self.reading.values();
        cells.map(|it| Arc::strong_count(it) - 1).sum()
    }

    #[cfg(test)]
    pub(super) fn is_empty(&self) -> bool {
        self.kept.is_empty()
    }
}

impl<S: Shell> Host<S> {
    /// Whose theme the platform UI is drawn in: in the application of one
    /// App, that App's.
    fn own(&self) -> Whose {
        self.info.app.as_ref().map(|app| app.id.clone())
    }

    /// Where the last answer for an App is kept, for its next start: with
    /// what the user's Apps saved, which a sign-out deletes.
    fn theme_file(&self, state: &mut State, origin: &str, whose: &Whose) -> Option<PathBuf> {
        let app = whose.as_deref().filter(|id| is_app_id(id))?;
        Some(self.themes_dir(state, origin)?.join(format!("{app}.json")))
    }

    fn themes_dir(&self, state: &mut State, origin: &str) -> Option<PathBuf> {
        let user = state.store.session(origin)?.user.id;
        let storage = state.store.app_storage(origin)?;
        let account = app_data::account_dir(&self.apps.get()?.data, &storage, &user);
        Some(account.join(app_data::THEMES))
    }

    /// The theme read last with `origin`'s session, now or in a run before;
    /// none once the engine of another instance runs.
    fn kept(&self, state: &mut State, origin: &str, whose: &Whose) -> Option<NativeTheme> {
        if state.themes.origin.as_deref() != Some(origin) {
            return None;
        }
        let session = Some(state.store.session(origin)?.token);
        if state.themes.session != session {
            state.themes.kept.clear();
            state.themes.session = session;
        }
        if let Some(theme) = state.themes.kept.get(whose) {
            return Some(theme.clone());
        }
        let file = std::fs::read(self.theme_file(state, origin, whose)?).ok()?;
        let theme = NativeTheme::of(serde_json::from_slice(&file).ok()?)?;
        state.themes.kept.insert(whose.clone(), theme.clone());
        Some(theme)
    }

    fn keep(&self, state: &mut State, origin: &str, whose: &Whose, theme: &NativeTheme) {
        state.themes.kept.insert(whose.clone(), theme.clone());
        let Some(file) = self.theme_file(state, origin, whose) else {
            return;
        };
        // One that is not whole does not read, and is read anew.
        let written = file
            .parent()
            .map_or(Ok(()), std::fs::create_dir_all)
            .and_then(|()| std::fs::write(&file, theme.answer().to_string()));
        if let Err(error) = written {
            log::warn!("hatch: an App's theme was not kept: {error}");
        }
    }

    /// The Apps a theme is kept for that neither run nor show, nor are being
    /// read: a change reads the others again.
    fn idle_apps(&self, state: &mut State, origin: &str) -> HashSet<String> {
        let mut drawn: HashSet<Whose> = state
            .themes
            .reading
            .keys()
            .map(|(_, w)| w.clone())
            .collect();
        drawn.extend([self.own(), state.themes.shown.clone()]);
        if let Some(sessions) = state.accounts.shown() {
            drawn.extend(sessions.native_apps().into_iter().map(Some));
        }
        let files = self.themes_dir(state, origin).map(std::fs::read_dir);
        let files = files.into_iter().flatten().flatten().flatten();
        let kept = files.filter_map(|file| Some(file.path().file_stem()?.to_str()?.to_owned()));
        let kept = kept.chain(state.themes.kept.keys().flatten().cloned());
        kept.filter(|app| !drawn.contains(&Some(app.clone())))
            .collect()
    }

    /// The user has another theme, and so has each App they gave none: what
    /// was read of the Apps before is not what they start in now.
    fn forget_apps(&self, state: &mut State, origin: &str) {
        for app in self.idle_apps(state, origin) {
            let whose = Some(app);
            state.themes.kept.remove(&whose);
            let Some(file) = self.theme_file(state, origin, &whose) else {
                continue;
            };
            if let Err(error) = std::fs::remove_file(&file)
                && error.kind() != std::io::ErrorKind::NotFound
            {
                log::warn!("hatch: an App may open in its last theme: {error}");
            }
        }
    }

    /// Draws what the system draws of the window: around an App that fills
    /// it in that App's theme, else in the user's. What the platform UI
    /// shows meanwhile (menus, toasts) stays in the user's.
    pub(super) fn draw_ground(&self, state: &mut State) {
        let origin = match &state.engine {
            Some((_, Role::SignedIn { origin })) => Some(origin.clone()),
            _ => None,
        };
        let (window, content) = match origin {
            Some(origin) => {
                let content = self.kept(state, &origin, &self.own());
                let shown = state.themes.shown.clone();
                let window = shown.and_then(|app| self.kept(state, &origin, &Some(app)));
                (window.or_else(|| content.clone()), content)
            }
            None => (None, None),
        };
        let ground = |theme: Option<NativeTheme>| theme.map(|t| t.ground()).unwrap_or_default();
        self.shell.show_ground(ground(window), ground(content));
    }

    /// `hatch.theme.get` of the platform UI.
    pub(super) fn theme_get(self: &Arc<Self>, origin: String, reply: super::Reply) {
        let host = self.clone();
        // The envelope of `docs/app-native-runtime.md` ("Host bridge").
        self.theme_of(
            origin,
            host.own(),
            Box::new(move |theme| match theme {
                Some(theme) => reply(Ok(json!({ "ok": true, "theme": theme }))),
                None => reply(Err("the theme is not available".into())),
            }),
        );
    }

    /// The theme of `whose` on `origin`: the one read for its session, else
    /// read now. An App whose theme does not read is drawn in the user's.
    pub(super) fn theme_of(
        self: &Arc<Self>,
        origin: String,
        whose: Whose,
        reply: Box<dyn FnOnce(Option<Value>) + Send>,
    ) {
        let kept = self.kept(&mut self.state(), &origin, &whose);
        if let Some(theme) = kept {
            reply(Some(theme.theme().clone()));
            return;
        }
        let host = self.clone();
        let task = self.state().themes.tasks.clone();
        self.runtime.spawn(async move {
            let _task = task;
            let read = host.read_once(&origin, whose, None).await;
            let theme = read.or_else(|| host.kept(&mut host.state(), &origin, &host.own()));
            reply(theme.map(|theme| theme.theme().clone()));
        });
    }

    /// An App is about to start: its theme is read while its package is
    /// checked, so that it starts with what the user has now.
    pub(super) fn app_theme_ahead(self: &Arc<Self>, engine: EngineId, origin: &str, app_id: &str) {
        let (host, origin) = (self.clone(), origin.to_owned());
        let whose = Some(app_id.to_owned());
        let task = self.state().themes.tasks.clone();
        self.runtime.spawn(async move {
            let _task = task;
            let to = Some((engine, Tell::IfChanged));
            host.read_once(&origin, whose, to).await;
        });
    }

    /// The theme an App starts in: its own as far as it is known, else the
    /// user's.
    pub(super) fn app_starts_in(&self, origin: &str, app_id: &str) -> Option<NativeTheme> {
        let mut state = self.state();
        self.kept(&mut state, origin, &Some(app_id.to_owned()))
            .or_else(|| self.kept(&mut state, origin, &self.own()))
    }

    /// What an App, or its widget on a card, is drawn on until it draws.
    pub(super) fn app_ground(&self, origin: &str, app_id: &str, widget: bool) -> Ground {
        self.app_starts_in(origin, app_id)
            .map(|theme| if widget { theme.card() } else { theme.ground() })
            .unwrap_or_default()
    }

    /// `hatch.host.theme.shown`: the App that fills the window, or none.
    pub(super) fn theme_shown(self: &Arc<Self>, engine: EngineId, origin: &str, data: &Value) {
        let app = data["appId"].as_str().filter(|id| is_app_id(id));
        let mut state = self.state();
        state.themes.shown = app.map(str::to_owned);
        self.draw_ground(&mut state);
        let unknown = app.filter(|app| {
            let whose = Some((*app).to_owned());
            self.kept(&mut state, origin, &whose).is_none()
        });
        drop(state);
        // Drawn once it is read.
        if let Some(app) = unknown {
            self.app_theme_ahead(engine, origin, app);
        }
    }

    /// The user may have changed themes: here (`tell`), or elsewhere (a page
    /// of the instance in this app, the web, another device), as the
    /// instance said, or while the app was in the background. Reads the ones
    /// `change` may be about, first those drawn now, and sends those that
    /// changed to what is drawn in them.
    pub(super) fn refresh_themes(self: &Arc<Self>, change: &ThemeChange, tell: Tell) {
        let own = self.own();
        let (engine, origin, sessions, shown) = {
            let state = self.state();
            match &state.engine {
                Some((engine, Role::SignedIn { origin }))
                    if state.signing_out.as_ref() != Some(origin) =>
                {
                    (
                        *engine,
                        origin.clone(),
                        state.accounts.of_engine(*engine),
                        state.themes.shown.clone(),
                    )
                }
                _ => return,
            }
        };
        let mut read = vec![];
        match change {
            ThemeChange::Of(app) => read.push(Some(app.clone())),
            ThemeChange::All => {
                read.push(own.clone());
                let mut drawn = sessions.map(|s| s.native_apps()).unwrap_or_default();
                drawn.extend(shown);
                read.extend(drawn.into_iter().map(Some).filter(|app| *app != own));
            }
        }
        for whose in read {
            let (host, origin) = (self.clone(), origin.clone());
            let all = whose == own && matches!(change, ThemeChange::All);
            let tell = if whose == own { tell } else { Tell::IfChanged };
            let (task, had) = {
                let mut state = self.state();
                let had = self.kept(&mut state, &origin, &whose);
                (state.themes.tasks.clone(), had)
            };
            self.runtime.spawn(async move {
                let _task = task;
                let now = host.read_theme(&origin, whose, Some((engine, tell))).await;
                // Another theme of the user's made it forget the other Apps'.
                if !all || had.is_none() || now != had {
                    return;
                }
                let idle = {
                    let mut state = host.state();
                    // The user left the instance meanwhile.
                    if state.themes.origin.as_ref() != Some(&origin) {
                        return;
                    }
                    host.idle_apps(&mut state, &origin)
                };
                for app in idle {
                    let to = Some((engine, Tell::IfChanged));
                    host.read_theme(&origin, Some(app), to).await;
                }
            });
        }
    }

    /// The same as [`Self::read_theme`], once for all that ask while it is
    /// under way: a Desk may start many widgets of one App.
    async fn read_once(
        &self,
        origin: &str,
        whose: Whose,
        to: Option<(EngineId, Tell)>,
    ) -> Option<NativeTheme> {
        let (key, cell) = {
            let mut state = self.state();
            let key = (state.store.session(origin)?.token, whose.clone());
            let cell = state.themes.reading.entry(key.clone()).or_default();
            (key, cell.clone())
        };
        let theme = cell
            .get_or_init(|| self.read_theme(origin, whose, to))
            .await
            .clone();
        let reading = &mut self.state().themes.reading;
        if reading.get(&key).is_some_and(|now| Arc::ptr_eq(now, &cell)) {
            reading.remove(&key);
        }
        theme
    }

    /// Reads a theme, and sends it to what is drawn in it: the engine `to`
    /// names while that one runs, for the user's own, and the App's
    /// sessions, for an App's. A read is kept and sent only if no read begun
    /// after it was: themes arrive in the order they were asked for, and one
    /// that comes too late gives the theme kept since. One that ends after
    /// its session did is dropped: nothing is drawn in it now. One of an
    /// instance not on screen is only answered, to an App that runs without a
    /// platform UI.
    pub(super) async fn read_theme(
        &self,
        origin: &str,
        whose: Whose,
        to: Option<(EngineId, Tell)>,
    ) -> Option<NativeTheme> {
        let (session, read) = {
            let mut state = self.state();
            state.themes.reads += 1;
            (state.store.session(origin)?, state.themes.reads)
        };
        let theme = self
            .instances
            .native_theme(&session.origin, &session.token, whose.as_deref())
            .await
            .ok()?;
        let mut state = self.state();
        if state.store.session(origin).map(|now| now.token) != Some(session.token) {
            return None;
        }
        if state.themes.origin.as_deref() != Some(origin) {
            return Some(theme);
        }
        let had = self.kept(&mut state, origin, &whose);
        if state.themes.latest.get(&whose).is_some_and(|l| read < *l) {
            return had;
        }
        state.themes.latest.insert(whose.clone(), read);
        let changed = had.as_ref() != Some(&theme);
        if changed {
            self.keep(&mut state, origin, &whose, &theme);
        }
        // An engine of the instance that started since may have been
        // given the theme before this one: it hears of the change
        // whichever engine this was read for.
        let engine = match &state.engine {
            Some((id, Role::SignedIn { origin: shown })) if shown == origin => Some(*id),
            _ => None,
        };
        let told = match to {
            Some((asked, Tell::Always)) if engine == Some(asked) => true,
            Some(_) => changed,
            None => changed && had.is_some(),
        };
        let Some(engine) = engine else {
            return Some(theme);
        };
        let own = whose == self.own();
        if own && changed && had.is_some() {
            self.forget_apps(&mut state, origin);
        }
        if own || whose == state.themes.shown {
            self.draw_ground(&mut state);
        }
        // Under the lock, so a later read cannot be sent first.
        if told && own {
            let event = json!({ "theme": theme.theme() });
            self.shell.send(engine, THEME_EVENT, event);
        }
        if told
            && let Some(app) = &whose
            && let Some(sessions) = state.accounts.of_engine(engine)
        {
            sessions.theme_changed(app, &theme);
        }
        Some(theme)
    }
}
