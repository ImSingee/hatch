//! Whose App sessions run: those of an account, whoever needs them first.
//! There is never a second set for one account, as both would write the same
//! App storage. The platform UI shows the account of its instance; the others
//! have no UI, and run what needs none, as an action does.

use super::downloads::Heard;
use super::media::MediaCall;
use super::{
    APPS_CLOSED, APPS_NAVIGATE, EngineId, Host, HostApps, Role, Shell, State, WIDGETS_REFRESHABLE,
    WIDGETS_REFRESHED, WIDGETS_STARTED,
};
use crate::apps::bridge::WidgetReport;
use crate::apps::consent::{Answer, Answered};
use crate::apps::data as app_data;
use crate::apps::packages::AppPackages;
use crate::apps::sessions::{Account, AccountEvents, AppSessions, Asks, Ended, Leaves, Reachable};
use crate::downloads::{Download, Stop};
use crate::ground::Ground;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, Weak};

/// The platform UI's engine that shows an account's Apps, while one does.
#[derive(Clone, Default)]
struct ShownBy(Arc<Mutex<Option<EngineId>>>);

impl ShownBy {
    fn get(&self) -> Option<EngineId> {
        *self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn set(&self, engine: EngineId) {
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = Some(engine);
    }
}

struct OfAccount {
    origin: String,
    shown_by: ShownBy,
    sessions: Arc<AppSessions>,
}

/// The App sessions there are, by account: an instance has one at a time.
/// Those of the instance the running engine shows are that engine's.
#[derive(Default)]
pub(super) struct Accounts(Vec<OfAccount>);

impl Accounts {
    /// Those `engine` shows.
    pub fn of_engine(&self, engine: EngineId) -> Option<Arc<AppSessions>> {
        let mut all = self.0.iter();
        all.find(|it| it.shown_by.get() == Some(engine))
            .map(|it| it.sessions.clone())
    }

    /// Those a platform UI shows.
    pub fn shown(&self) -> Option<Arc<AppSessions>> {
        let mut all = self.0.iter();
        all.find(|it| it.shown_by.get().is_some())
            .map(|it| it.sessions.clone())
    }

    pub fn all(&self) -> Vec<Arc<AppSessions>> {
        self.0.iter().map(|it| it.sessions.clone()).collect()
    }

    fn of(&self, origin: &str) -> Option<&OfAccount> {
        self.0.iter().find(|it| it.origin == origin)
    }

    /// Takes those of `origin` off the list, for the caller to end.
    pub fn take(&mut self, origin: &str) -> Option<Arc<AppSessions>> {
        let at = self.0.iter().position(|it| it.origin == origin)?;
        Some(self.0.swap_remove(at).sessions)
    }

    /// The account of `origin` is signed out here, or another one signs in.
    pub fn end(&mut self, origin: &str) {
        if let Some(sessions) = self.take(origin) {
            sessions.end_all(Ended::SignedOut);
        }
    }

    /// [`Self::end`], unless a platform UI shows them: they end as it does.
    pub fn end_unshown(&mut self, origin: &str) {
        if self
            .of(origin)
            .is_some_and(|it| it.shown_by.get().is_none())
        {
            self.end(origin);
        }
    }

    /// `engine` takes the window, for `origin` or as the picker: what the one
    /// before it showed ends with that one. What runs for `origin` without a
    /// UI goes on, and is `engine`'s from here on.
    pub fn show(&mut self, engine: EngineId, origin: Option<&str>) {
        self.0.retain(|it| {
            let ends = it.shown_by.get().is_some();
            if ends {
                it.sessions.end_all(Ended::SignedOut);
            }
            !ends
        });
        if let Some(it) = origin.and_then(|origin| self.of(origin)) {
            it.shown_by.set(engine);
            it.sessions.read_preferences();
        }
    }
}

impl<S: Shell> Host<S> {
    /// The App sessions of `engine`, made if it has none: while it runs
    /// signed in to `origin`, with no sign-out under way.
    pub(super) fn sessions_for(
        self: &Arc<Self>,
        state: &mut State,
        apps: &HostApps,
        engine: EngineId,
        origin: &str,
    ) -> Option<Arc<AppSessions>> {
        if state.engine.as_ref().map(|(id, _)| *id) != Some(engine)
            || state.signing_out.as_deref() == Some(origin)
        {
            return None;
        }
        if let Some(sessions) = state.accounts.of_engine(engine) {
            // They may be older than the UI's hello, which tells what it
            // can do: a menu bar action makes them too.
            sessions.offer(self.offered(state.ui_minor));
            return Some(sessions);
        }
        self.make_sessions(state, apps, Some(engine), origin)
    }

    /// The App sessions of the account signed in to `origin`, made if there
    /// are none, whether or not a platform UI shows that instance: for what
    /// needs no UI. `None` without a session there. Not for the UI thread:
    /// the credential store may wait on the user.
    pub fn account_sessions(self: &Arc<Self>, origin: &str) -> Option<Arc<AppSessions>> {
        let apps = self.apps.get()?;
        // Without the lock, as in [`Self::switch_to`].
        let read = self.state().store.session_read(origin);
        if let Some(read) = read {
            let done = read.run();
            self.state().store.keep_session_read(done);
        }
        let mut state = self.state();
        if !state.store.has_read_session(origin) {
            return None;
        }
        match &state.engine {
            Some((engine, Role::SignedIn { origin: shown })) if shown == origin => {
                let engine = *engine;
                self.sessions_for(&mut state, apps, engine, origin)
            }
            _ if state.signing_out.as_deref() == Some(origin) => None,
            _ => match state.accounts.of(origin) {
                Some(it) => Some(it.sessions.clone()),
                None => self.make_sessions(&mut state, apps, None, origin),
            },
        }
    }

    /// `engine`: the one that shows them.
    fn make_sessions(
        self: &Arc<Self>,
        state: &mut State,
        apps: &HostApps,
        engine: Option<EngineId>,
        origin: &str,
    ) -> Option<Arc<AppSessions>> {
        let session = state.store.session(origin)?;
        let storage = state.store.storage(origin)?;
        let cache = self.packages.as_ref()?.cache.clone();
        let account_dir = self.account_directory(state, origin)?;
        let account = Account {
            origin: origin.to_owned(),
            token: session.token.clone(),
            cache: account_dir.join(app_data::CACHE),
            storage: account_dir,
            platform: self.info.platform.clone(),
            offered: self.offered(engine.and(state.ui_minor)),
            stays: self.info.app.is_some(),
            action_room: self.action_room.clone(),
        };
        let shown_by = ShownBy::default();
        if let Some(engine) = engine {
            shown_by.set(engine);
        }
        let events = Arc::new(Events {
            host: Arc::downgrade(self),
            shown_by: shown_by.clone(),
            origin: origin.to_owned(),
            token: session.token,
        });
        let sessions = AppSessions::new(
            account,
            self.instances.clone(),
            self.runtime.clone(),
            Arc::new(AppPackages::new(
                apps.packages.join(&storage),
                &storage,
                cache,
            )),
            apps.runner.clone(),
            events,
        );
        state.accounts.0.push(OfAccount {
            origin: origin.to_owned(),
            shown_by,
            sessions: sessions.clone(),
        });
        Some(sessions)
    }
}

/// What an account's App sessions tell the platform UI that shows them, and
/// ask of the user in front of it. Without a UI nobody hears it, and nobody is
/// asked.
pub(super) struct Events<S: Shell> {
    pub host: Weak<Host<S>>,
    shown_by: ShownBy,
    pub origin: String,
    /// The session the Apps run with.
    token: String,
}

impl<S: Shell> Events<S> {
    /// Sends the UI that shows the Apps the event `name`.
    pub fn send(&self, name: &str, data: Value) {
        if let (Some(host), Some(engine)) = (self.host.upgrade(), self.shown_by.get()) {
            host.shell.send(engine, name, data);
        }
    }
}

impl<S: Shell> AccountEvents for Events<S> {
    fn closed(&self, session: &str, reason: Ended) {
        let closed = json!({ "sessionId": session, "reason": reason.as_str() });
        self.send(APPS_CLOSED, closed);
    }

    /// Only for a UI: it is kept for the instance on screen alone.
    fn theme_ahead(&self, app_id: &str) {
        if let (Some(host), Some(engine)) = (self.host.upgrade(), self.shown_by.get()) {
            host.app_theme_ahead(engine, &self.origin, app_id);
        }
    }

    fn ground(&self, app_id: &str, widget: bool) -> Ground {
        self.host
            .upgrade()
            .map(|host| host.app_ground(&self.origin, app_id, widget))
            .unwrap_or_default()
    }

    fn known_theme(&self, app_id: &str) -> Option<Value> {
        let theme = self.host.upgrade()?.app_starts_in(&self.origin, app_id)?;
        Some(theme.theme().clone())
    }

    fn theme(&self, app_id: &str, reply: Box<dyn FnOnce(Option<Value>) + Send>) {
        match self.host.upgrade() {
            Some(host) => host.theme_of(self.origin.clone(), Some(app_id.to_owned()), reply),
            None => reply(None),
        }
    }

    fn navigate(&self, session: &str, slug: &str, route: &str) {
        if self.shown_by.get().is_some()
            && let Some(host) = self.host.upgrade()
            && !host.leaves_for(&self.origin, slug, route)
        {
            host.uncover(Leaves::If(session));
            let to = json!({ "sessionId": session, "slug": slug, "route": route });
            self.send(APPS_NAVIGATE, to);
        }
    }

    fn widget(&self, session: &str, report: WidgetReport) {
        let (event, data) = match report {
            WidgetReport::Started => (WIDGETS_STARTED, json!({ "sessionId": session })),
            WidgetReport::Refreshable(supported) => (
                WIDGETS_REFRESHABLE,
                json!({ "sessionId": session, "supported": supported }),
            ),
            WidgetReport::Refreshed { request_id, ok } => (
                WIDGETS_REFRESHED,
                json!({ "sessionId": session, "requestId": request_id, "ok": ok }),
            ),
        };
        self.send(event, data);
    }

    fn media(&self, directory: &Path, call: MediaCall, reply: Box<dyn FnOnce(Value) + Send>) {
        if let Some(host) = self.host.upgrade() {
            let directory = directory.to_owned();
            host.media_call(&self.origin, &self.token, directory, call, reply);
        }
    }

    fn open_link(&self, url: &str) -> bool {
        let host = self.host.upgrade();
        host.is_some_and(|host| host.shell.open_url(url))
    }

    fn copy(&self, text: &str) -> bool {
        let host = self.host.upgrade();
        host.is_some_and(|host| host.shell.copy(text))
    }

    fn begin_share(&self) -> Option<PathBuf> {
        self.host.upgrade()?.begin_share(&self.origin)
    }

    fn begin_save(&self, stop: Stop) -> Option<Download> {
        self.host.upgrade()?.begin_download(&self.origin, stop)
    }

    fn end_save(
        &self,
        download: Download,
        name: Option<String>,
        ended: Result<(), String>,
        heard: Heard,
    ) {
        if let Some(host) = self.host.upgrade() {
            host.end_download_for(download, name, ended, Some(heard));
        }
    }

    fn stop_save(&self, id: u64) {
        if let Some(host) = self.host.upgrade() {
            host.stop_download(id);
        }
    }

    fn ask(&self, question: u64, asks: Asks, answer: Answered) {
        match self.shown_by.get() {
            Some(_) => self.ask_consent(question, &asks, answer),
            None => answer(Answer::Unanswered),
        }
    }

    fn unask(&self, question: u64) {
        if let Some(host) = self.host.upgrade() {
            host.shell.unask_consent(question);
        }
    }

    fn servers(&self, servers: &[Reachable]) {
        self.tell_servers(servers);
    }

    /// A call for an App was refused with 401.
    fn unauthorized(&self) {
        if let Some(host) = self.host.upgrade() {
            host.ask_session(&self.origin, &self.token);
        }
    }
}
