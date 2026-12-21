//! The App sessions of one signed-in engine (`apps.open`, `apps.attach`,
//! `apps.close`, `apps.closed`): which run, which go when the limit needs a
//! place or an App waited off screen long enough, and what each is made of.
//! The platform layer ([`Runner`]) runs and shows them; every session ends
//! with the engine that opened it ([`AppSessions::end_all`]).

use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::time::Instant;
use tokio::sync::Notify;

use super::bridge::{AppScope, Bridge, BridgeShell, THEME_EVENT, UPDATE_EVENT, VISIBILITY_EVENT};
use super::ledger::{LIMIT, RunLedger};
use super::packages::{AppPackages, InstanceAppSource, describe};
use super::web::{WebHandoff, app_page};
use super::{OpenFailure, OpenRequest, Runtime, catalog, nsh_app_id};
use crate::instance::Instances;

/// The JS heap of an App's engine, as on iOS (`EngineSetup`).
pub const NATIVE_HEAP_BYTES: usize = 96 * 1024 * 1024;

/// How long a runner has to start a session once its package or handoff
/// is in hand (a web App's page to load): within the two minutes the UI
/// waits for `apps.open`. A start that never ends would keep the App's
/// place, and every later open of it, taken.
pub const START_DEADLINE: std::time::Duration = std::time::Duration::from_secs(60);

/// How long a sign-out waits for the runner to stop the engines.
const SETTLE_DEADLINE: std::time::Duration = std::time::Duration::from_secs(10);

/// An open between its reservation and the runner's answer: what
/// [`AppSessions::settled`] waits for.
struct Starting<'a>(&'a AppSessions);

impl Drop for Starting<'_> {
    fn drop(&mut self) {
        self.0.state().starts -= 1;
        self.0.settle.notify_waiters();
    }
}

/// Why the host ended a session (`apps.closed`'s `reason`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ended {
    Closed,
    Crashed,
    Evicted,
    SignedOut,
}

impl Ended {
    pub fn as_str(self) -> &'static str {
        match self {
            Ended::Closed => "closed",
            Ended::Crashed => "crashed",
            Ended::Evicted => "evicted",
            Ended::SignedOut => "signed_out",
        }
    }
}

/// A native session to start: its package, grant, launch parameters,
/// directories and bridge.
pub struct NativeStart {
    pub session: String,
    pub nsh_app_id: String,
    pub name: String,
    pub loaded: nsh_engine::LoadedPackage,
    /// NSH's capabilities JSON ([`catalog::grant`]).
    pub grant: Value,
    /// `host.params`: `platform`, `route`, `packageBuild`.
    pub params: Map<String, Value>,
    /// The App's own storage (NSH's data directory).
    pub storage: PathBuf,
    /// Where its engine keeps caches (downloaded images).
    pub cache: PathBuf,
    pub heap_bytes: usize,
    pub bridge: Arc<Bridge>,
}

/// A web session to start: a view of its own, signed in with `handoff` and
/// kept on `target`, showing `page`.
pub struct WebStart {
    pub session: String,
    pub name: String,
    pub origin: String,
    pub handoff: WebHandoff,
    pub target: String,
    pub page: String,
}

/// How a start ended: `Ok` once the session runs (a web App's page
/// loaded), or why it did not.
pub type Started = Box<dyn FnOnce(Result<(), OpenFailure>) + Send>;

/// The platform layer's side: it runs, shows and stops sessions on its UI
/// thread. Every call returns at once.
pub trait Runner: Send + Sync + 'static {
    /// The runtimes this platform shows.
    fn runtimes(&self) -> &[Runtime];
    fn start_native(&self, start: NativeStart, started: Started);
    fn start_web(&self, start: WebStart, started: Started);
    /// Stops a session and lets its view go; one that ended changes
    /// nothing.
    fn stop(&self, session: &str);
    /// Moves a session's view into the `HatchAppSurface` component of
    /// `view_id`, waiting for that component if it has not got its id yet;
    /// `false` when the session does not run.
    fn attach(&self, session: &str, view_id: &str, reply: Box<dyn FnOnce(bool) + Send>);
    /// Sends a native session's engine an event.
    fn send(&self, session: &str, name: &str, data: Value);
    /// Calls `done` once every start and stop asked for before it has
    /// finished: a stopped engine has written back what it saved. A runner
    /// whose stops finish before they return calls it at once.
    fn settle(&self, done: Box<dyn FnOnce() + Send>) {
        done();
    }
}

/// What the sessions tell the engine that opened them, and ask of it.
pub trait AccountEvents: Send + Sync + 'static {
    /// The host ended `session` (`apps.closed`).
    fn closed(&self, session: &str, reason: Ended);
    /// The signed-in user's theme.
    fn theme(&self, reply: Box<dyn FnOnce(Option<Value>) + Send>);
    /// The instance refused the session.
    fn unauthorized(&self);
}

/// The signed-in account the sessions run for.
pub struct Account {
    pub origin: String,
    pub token: String,
    /// The account's App storage on this instance: `<App id>/` each.
    pub storage: PathBuf,
    /// The engines' caches.
    pub cache: PathBuf,
    /// `macos`, `windows`: what an App's page and engine are told.
    pub platform: String,
}

struct Running {
    app_id: String,
    runtime: Runtime,
    /// The live build a native session runs.
    build: Option<u64>,
    /// False until its start ended well.
    started: bool,
}

struct State {
    running: HashMap<String, Running>,
    ledger: RunLedger,
    visible: HashSet<String>,
    next: u64,
    /// Opens between their reservation and the runner's answer.
    starts: usize,
}

pub struct AppSessions {
    account: Account,
    instances: Instances,
    runtime: tokio::runtime::Handle,
    packages: Arc<AppPackages>,
    runner: Arc<dyn Runner>,
    events: Arc<dyn AccountEvents>,
    state: Mutex<State>,
    ended: AtomicBool,
    wake: Notify,
    /// An open's start finished.
    settle: Notify,
    /// The sessions ended ([`Self::end_all`]).
    ending: Notify,
    /// [`START_DEADLINE`], shorter in tests.
    start_deadline: std::sync::atomic::AtomicU64,
    /// [`SETTLE_DEADLINE`], shorter in tests.
    settle_deadline: std::sync::atomic::AtomicU64,
}

fn random_suffix() -> String {
    let mut bytes = [0u8; 6];
    getrandom::fill(&mut bytes).expect("the system has randomness");
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

impl AppSessions {
    pub fn new(
        account: Account,
        instances: Instances,
        runtime: tokio::runtime::Handle,
        packages: Arc<AppPackages>,
        runner: Arc<dyn Runner>,
        events: Arc<dyn AccountEvents>,
    ) -> Arc<Self> {
        let sessions = Arc::new(Self {
            account,
            instances,
            runtime: runtime.clone(),
            packages,
            runner,
            events,
            state: Mutex::new(State {
                running: HashMap::new(),
                starts: 0,
                ledger: RunLedger::new(LIMIT),
                visible: HashSet::new(),
                next: 0,
            }),
            ended: AtomicBool::new(false),
            wake: Notify::new(),
            settle: Notify::new(),
            ending: Notify::new(),
            start_deadline: (START_DEADLINE.as_millis() as u64).into(),
            settle_deadline: (SETTLE_DEADLINE.as_millis() as u64).into(),
        });
        runtime.spawn(Self::read_background_minutes(Arc::downgrade(&sessions)));
        runtime.spawn(Self::stop_waiting(Arc::downgrade(&sessions)));
        sessions
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn is_ended(&self) -> bool {
        self.ended.load(Ordering::SeqCst)
    }

    /// The running sessions' ids.
    pub fn sessions(&self) -> Vec<String> {
        self.state().running.keys().cloned().collect()
    }

    // ---- the UI's calls ----

    /// `apps.open`'s answer.
    pub async fn open(self: &Arc<Self>, request: OpenRequest) -> Value {
        match self.open_session(request).await {
            Ok(session) => json!({ "sessionId": session, "presentation": "embedded" }),
            Err(failure) => {
                log::info!("hatch: an App did not open: {failure}");
                if failure.session_refused {
                    self.events.unauthorized();
                }
                failure.answer()
            }
        }
    }

    async fn open_session(self: &Arc<Self>, request: OpenRequest) -> Result<String, OpenFailure> {
        if self.is_ended() {
            return Err(OpenFailure::signed_out());
        }
        if request.surface != "app" {
            return Err(OpenFailure::new(
                OpenFailure::UNSUPPORTED_RUNTIME,
                "This app does not show widgets yet.",
            ));
        }
        // Open is idempotent: the App's running session.
        if let Some(session) = self.session_of(&request.app_id) {
            return Ok(session);
        }
        let (origin, token) = (&self.account.origin, &self.account.token);
        let app = describe(&self.instances, origin, token, &request.app_id).await?;
        if app.app_id != request.app_id {
            return Err(OpenFailure::new(
                OpenFailure::NOT_FOUND,
                "The instance described another App.",
            ));
        }
        let runtime = app.runtime()?;
        if !self.runner.runtimes().contains(&runtime) {
            return Err(OpenFailure::new(
                OpenFailure::UNSUPPORTED_RUNTIME,
                "This app cannot show this App's frontend.",
            ));
        }
        match runtime {
            Runtime::Native => {
                let source = InstanceAppSource {
                    instances: &self.instances,
                    origin,
                    token,
                };
                let opened = self.packages.open(&request.app_id, &app, &source).await?;
                let live = opened.app;
                let deployment = live.deployment_id.clone().unwrap_or_default();
                let scope = AppScope::new(&live.app_id, &deployment, live.native_grants.clone())
                    .ok_or_else(|| {
                        OpenFailure::new(OpenFailure::NOT_FOUND, "Not a plain App id.")
                    })?;
                let build = opened.loaded.app.build;
                let session = self.reserve(&live.app_id, Runtime::Native, Some(build))?;
                let _starting = Starting(self);
                let shell: Arc<dyn BridgeShell> = Arc::new(SessionShell {
                    sessions: Arc::downgrade(self),
                    session: session.clone(),
                    app_id: live.app_id.clone(),
                    build,
                });
                let bridge = Bridge::new(
                    scope,
                    origin.clone(),
                    token.clone(),
                    self.instances.http(origin).clone(),
                    self.runtime.clone(),
                    shell,
                );
                let mut params = Map::new();
                params.insert("platform".into(), json!(self.account.platform));
                params.insert("route".into(), json!(request.route));
                params.insert("packageBuild".into(), json!(build));
                let start = NativeStart {
                    session: session.clone(),
                    nsh_app_id: nsh_app_id(&live.app_id),
                    name: request.name.clone().unwrap_or(live.name.clone()),
                    loaded: opened.loaded,
                    grant: catalog::grant(&live.native_grants),
                    params,
                    storage: self.account.storage.join(&live.app_id),
                    cache: self.account.cache.clone(),
                    heap_bytes: NATIVE_HEAP_BYTES,
                    bridge,
                };
                let (tx, rx) = tokio::sync::oneshot::channel();
                self.runner.start_native(
                    start,
                    Box::new(move |result| {
                        let _ = tx.send(result);
                    }),
                );
                self.started(&session, self.wait_start(rx).await).await
            }
            Runtime::Web => {
                let answer = self
                    .instances
                    .unary(origin, token, "AuthService/CreateHandoff", &json!({}))
                    .await?;
                let handoff = WebHandoff::read(origin, &answer).ok_or_else(|| {
                    OpenFailure::new(
                        OpenFailure::PACKAGE_UNAVAILABLE,
                        "The sign-in handoff is invalid.",
                    )
                })?;
                let (target, page) =
                    app_page(origin, &app.slug, &request.route, &self.account.platform)
                        .ok_or_else(|| {
                            OpenFailure::new(OpenFailure::NOT_FOUND, "The App has no plain slug.")
                        })?;
                let session = self.reserve(&app.app_id, Runtime::Web, None)?;
                let _starting = Starting(self);
                let start = WebStart {
                    session: session.clone(),
                    name: request.name.clone().unwrap_or(app.name.clone()),
                    origin: origin.clone(),
                    handoff,
                    target,
                    page,
                };
                let (tx, rx) = tokio::sync::oneshot::channel();
                self.runner.start_web(
                    start,
                    Box::new(move |result| {
                        let _ = tx.send(result);
                    }),
                );
                self.started(&session, self.wait_start(rx).await).await
            }
        }
    }

    /// Takes a place for a session of `app_id`: a new id, and the Apps the
    /// limit stops for it.
    fn reserve(
        &self,
        app_id: &str,
        runtime: Runtime,
        build: Option<u64>,
    ) -> Result<String, OpenFailure> {
        let (session, evicted) = {
            let mut state = self.state();
            if self.is_ended() {
                return Err(OpenFailure::signed_out());
            }
            // Another open of the App got there first (the UI waits for
            // its own, but a late one may still arrive).
            if state.running.values().any(|r| r.app_id == app_id) {
                return Err(OpenFailure::new(
                    OpenFailure::PACKAGE_UNAVAILABLE,
                    "The App is opening already.",
                ));
            }
            state.next += 1;
            let session = format!("s{}-{}", state.next, random_suffix());
            let victims = state.ledger.start(app_id, Instant::now());
            let evicted: Vec<String> = state
                .running
                .iter()
                .filter(|(_, r)| victims.contains(&r.app_id))
                .map(|(id, _)| id.clone())
                .collect();
            for id in &evicted {
                state.running.remove(id);
            }
            state.starts += 1;
            state.running.insert(
                session.clone(),
                Running {
                    app_id: app_id.to_owned(),
                    runtime,
                    build,
                    started: false,
                },
            );
            (session, evicted)
        };
        for id in evicted {
            log::info!("hatch: App session {id} ends for another (evicted)");
            self.runner.stop(&id);
            self.events.closed(&id, Ended::Evicted);
        }
        self.wake.notify_one();
        Ok(session)
    }

    /// The runner's answer to a start, or a failure once
    /// [`START_DEADLINE`] passed without one.
    async fn wait_start(
        &self,
        rx: tokio::sync::oneshot::Receiver<Result<(), OpenFailure>>,
    ) -> Result<Result<(), OpenFailure>, tokio::sync::oneshot::error::RecvError> {
        let deadline = std::time::Duration::from_millis(self.start_deadline.load(Ordering::SeqCst));
        let ending = self.ending.notified();
        tokio::pin!(ending);
        ending.as_mut().enable();
        if self.is_ended() {
            return Ok(Err(OpenFailure::signed_out()));
        }
        tokio::select! {
            result = tokio::time::timeout(deadline, rx) => match result {
                Ok(result) => result,
                Err(_) => Ok(Err(OpenFailure::new(
                    OpenFailure::PACKAGE_UNAVAILABLE,
                    "The App did not start in time.",
                ))),
            },
            () = ending => Ok(Err(OpenFailure::signed_out())),
        }
    }

    /// Once the sessions ended ([`Self::end_all`]): waits until no start
    /// is under way and the runner finished every stop, so the engines
    /// wrote back what they saved and nothing writes to their storage any
    /// more. A sign-out moves the storage aside only then: `false` when
    /// the runner did not say so within [`SETTLE_DEADLINE`], and an engine
    /// may still write.
    pub async fn settled(&self) -> bool {
        loop {
            let finished = self.settle.notified();
            tokio::pin!(finished);
            finished.as_mut().enable();
            if self.state().starts == 0 {
                break;
            }
            finished.await;
        }
        let (tx, rx) = tokio::sync::oneshot::channel();
        self.runner.settle(Box::new(move || {
            let _ = tx.send(());
        }));
        let deadline =
            std::time::Duration::from_millis(self.settle_deadline.load(Ordering::SeqCst));
        // A callback the runner dropped without calling says nothing about
        // its engines.
        let stopped = matches!(tokio::time::timeout(deadline, rx).await, Ok(Ok(())));
        if !stopped {
            log::warn!("hatch: the App engines were not seen to stop");
        }
        stopped
    }

    #[cfg(test)]
    pub(crate) fn account(&self) -> &Account {
        &self.account
    }

    #[cfg(test)]
    pub(crate) fn set_settle_deadline(&self, deadline: std::time::Duration) {
        self.settle_deadline
            .store(deadline.as_millis() as u64, Ordering::SeqCst);
    }

    #[cfg(test)]
    pub(crate) fn set_start_deadline(&self, deadline: std::time::Duration) {
        self.start_deadline
            .store(deadline.as_millis() as u64, Ordering::SeqCst);
    }

    /// The start of `session` ended with `result`: it runs, unless the
    /// engine signed out or the UI closed it meanwhile.
    async fn started(
        &self,
        session: &str,
        result: Result<Result<(), OpenFailure>, tokio::sync::oneshot::error::RecvError>,
    ) -> Result<String, OpenFailure> {
        let result = result.unwrap_or_else(|_| {
            Err(OpenFailure::new(
                OpenFailure::PACKAGE_UNAVAILABLE,
                "The app closed.",
            ))
        });
        let mut state = self.state();
        let still = state.running.contains_key(session) && !self.is_ended();
        match (result, still) {
            (Ok(()), true) => {
                if let Some(running) = state.running.get_mut(session) {
                    running.started = true;
                }
                Ok(session.to_owned())
            }
            (result, _) => {
                if let Some(running) = state.running.remove(session) {
                    state.ledger.stop(&running.app_id);
                }
                drop(state);
                self.runner.stop(session);
                Err(match result {
                    Err(failure) => failure,
                    Ok(()) if self.is_ended() => OpenFailure::signed_out(),
                    Ok(()) => OpenFailure::new(
                        OpenFailure::PACKAGE_UNAVAILABLE,
                        "The App was closed while it opened.",
                    ),
                })
            }
        }
    }

    fn session_of(&self, app_id: &str) -> Option<String> {
        self.state()
            .running
            .iter()
            .find(|(_, r)| r.app_id == app_id && r.started)
            .map(|(id, _)| id.clone())
    }

    /// `apps.attach`.
    pub fn attach(&self, session: &str, view_id: &str, reply: Box<dyn FnOnce(bool) + Send>) {
        let runs = self.state().running.get(session).is_some_and(|r| r.started);
        if !runs {
            reply(false);
            return;
        }
        self.runner.attach(session, view_id, reply);
    }

    /// `apps.close`: ends a session the UI closed (no `apps.closed`).
    pub fn close(&self, session: &str) {
        let removed = {
            let mut state = self.state();
            let removed = state.running.remove(session);
            if let Some(running) = &removed {
                state.ledger.stop(&running.app_id);
            }
            removed
        };
        if removed.is_some() {
            self.runner.stop(session);
        }
    }

    // ---- the host's and the platform's ----

    /// The host ends `session` for `reason`, and tells the UI.
    pub fn end(&self, session: &str, reason: Ended) {
        let removed = {
            let mut state = self.state();
            let removed = state.running.remove(session);
            if let Some(running) = &removed {
                state.ledger.stop(&running.app_id);
            }
            removed
        };
        if removed.is_some() {
            log::info!("hatch: App session {session} ended ({})", reason.as_str());
            self.runner.stop(session);
            self.events.closed(session, reason);
        }
    }

    /// Ends every session, and opens none from now on: the engine that
    /// opened them stopped.
    pub fn end_all(&self, reason: Ended) {
        self.ended.store(true, Ordering::SeqCst);
        self.wake.notify_one();
        // Starts under way give up now rather than at their deadline.
        self.ending.notify_waiters();
        let sessions: Vec<String> = self.state().running.keys().cloned().collect();
        for session in sessions {
            self.end(&session, reason);
        }
    }

    /// The sessions on screen now, as the platform sees them: a change is
    /// the session's `hatch.visibility`, and starts or ends its time off
    /// screen.
    pub fn set_visible(&self, sessions: &HashSet<String>) {
        let changed: Vec<(String, bool)> = {
            let mut state = self.state();
            let apps: HashSet<String> = state
                .running
                .iter()
                .filter(|(id, _)| sessions.contains(*id))
                .map(|(_, r)| r.app_id.clone())
                .collect();
            state.ledger.set_visible(&apps, Instant::now());
            let changed = state
                .running
                .iter()
                .filter(|(_, r)| r.runtime == Runtime::Native && r.started)
                .filter(|(id, _)| sessions.contains(*id) != state.visible.contains(*id))
                .map(|(id, _)| (id.clone(), sessions.contains(id)))
                .collect();
            state.visible = sessions.clone();
            changed
        };
        for (session, visible) in changed {
            self.runner
                .send(&session, VISIBILITY_EVENT, json!({ "visible": visible }));
        }
        self.wake.notify_one();
    }

    /// The user's theme changed: the native sessions hear it.
    pub fn theme_changed(&self, theme: &Value) {
        let natives: Vec<String> = self
            .state()
            .running
            .iter()
            .filter(|(_, r)| r.runtime == Runtime::Native)
            .map(|(id, _)| id.clone())
            .collect();
        for session in natives {
            self.runner
                .send(&session, THEME_EVENT, json!({ "theme": theme }));
        }
    }

    async fn read_background_minutes(sessions: Weak<Self>) {
        let Some(this) = sessions.upgrade() else {
            return;
        };
        let answer = this
            .instances
            .unary(
                &this.account.origin,
                &this.account.token,
                "PreferenceService/GetDeskPreferences",
                &json!({}),
            )
            .await;
        if let Some(minutes) = answer.ok().as_ref().and_then(super::background_minutes) {
            this.state().ledger.set_background_minutes(minutes);
            this.wake.notify_one();
        }
    }

    /// Ends the sessions that waited off screen for the background minutes,
    /// until the engine stops.
    async fn stop_waiting(sessions: Weak<Self>) {
        loop {
            let Some(this) = sessions.upgrade() else {
                return;
            };
            if this.is_ended() {
                return;
            }
            let wake = this.wake.notified();
            let (expired, next) = {
                let mut state = this.state();
                let (apps, next) = state.ledger.stop_waiting(Instant::now());
                let expired: Vec<String> = state
                    .running
                    .iter()
                    .filter(|(_, r)| apps.contains(&r.app_id))
                    .map(|(id, _)| id.clone())
                    .collect();
                (expired, next)
            };
            for session in expired {
                this.end(&session, Ended::Closed);
            }
            // Held while waiting: `end_all` wakes the loop, which then returns.
            match next {
                Some(next) => {
                    let at = tokio::time::Instant::from_std(next);
                    tokio::select! {
                        _ = tokio::time::sleep_until(at) => {}
                        _ = wake => {}
                    }
                }
                None => wake.await,
            }
        }
    }
}

/// A native session's side of its bridge.
struct SessionShell {
    sessions: Weak<AppSessions>,
    session: String,
    app_id: String,
    build: u64,
}

impl BridgeShell for SessionShell {
    fn theme(&self, reply: Box<dyn FnOnce(Option<Value>) + Send>) {
        match self.sessions.upgrade() {
            Some(sessions) => sessions.events.theme(reply),
            None => reply(None),
        }
    }

    fn unauthorized(&self) {
        if let Some(sessions) = self.sessions.upgrade() {
            sessions.events.unauthorized();
        }
    }

    /// The App hears of a newer build, once one is live.
    fn deployment_stale(&self) {
        let Some(sessions) = self.sessions.upgrade() else {
            return;
        };
        let (session, app_id, build) = (self.session.clone(), self.app_id.clone(), self.build);
        let weak = self.sessions.clone();
        sessions.runtime.spawn(async move {
            let Some(sessions) = weak.upgrade() else {
                return;
            };
            let live = describe(
                &sessions.instances,
                &sessions.account.origin,
                &sessions.account.token,
                &app_id,
            )
            .await;
            let runs = sessions
                .state()
                .running
                .get(&session)
                .is_some_and(|r| r.build == Some(build));
            if let Ok(live) = live
                && live.package_build.is_some_and(|live| live != build)
                && runs
            {
                sessions.runner.send(&session, UPDATE_EVENT, json!({}));
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_server::{Reply as Answer, StubInstance};
    use std::sync::mpsc;
    use std::time::Duration;

    /// Holds every start until the test ends it.
    #[derive(Default)]
    struct HeldRunner {
        starts: Mutex<Vec<(String, Started)>>,
        stopped: Mutex<Vec<String>>,
        drops_settle: AtomicBool,
    }

    impl Runner for HeldRunner {
        fn settle(&self, done: Box<dyn FnOnce() + Send>) {
            if !self.drops_settle.load(Ordering::SeqCst) {
                done();
            }
        }
        fn runtimes(&self) -> &[Runtime] {
            &[Runtime::Web]
        }
        fn start_native(&self, _: NativeStart, _: Started) {
            unreachable!("a web App")
        }
        fn start_web(&self, start: WebStart, started: Started) {
            self.starts.lock().unwrap().push((start.session, started));
        }
        fn stop(&self, session: &str) {
            self.stopped.lock().unwrap().push(session.to_owned());
        }
        fn attach(&self, _: &str, _: &str, reply: Box<dyn FnOnce(bool) + Send>) {
            reply(true);
        }
        fn send(&self, _: &str, _: &str, _: Value) {}
    }

    #[derive(Default)]
    struct Events {
        closed: Mutex<Vec<(String, Ended)>>,
        unauthorized: AtomicBool,
    }

    impl AccountEvents for Events {
        fn closed(&self, session: &str, reason: Ended) {
            let mut closed = self.closed.lock().unwrap();
            closed.push((session.to_owned(), reason));
        }
        fn theme(&self, reply: Box<dyn FnOnce(Option<Value>) + Send>) {
            reply(None);
        }
        fn unauthorized(&self) {
            self.unauthorized.store(true, Ordering::SeqCst);
        }
    }

    struct Fixture {
        sessions: Arc<AppSessions>,
        runner: Arc<HeldRunner>,
        events: Arc<Events>,
        runtime: tokio::runtime::Runtime,
        stub: StubInstance,
        _dir: tempfile::TempDir,
    }

    /// Sessions signed in to a stub instance serving web App `notes`.
    fn fixture() -> Fixture {
        let stub = StubInstance::start();
        let origin = stub.origin();
        stub.route(
            "POST /api/rpc/hatch.platform.v1.AppService/GetApp",
            Answer::json(
                200,
                json!({ "resource": { "view": {
                    "id": "notes", "slug": "notes", "name": "Notes",
                    "currentDeploymentId": "d1", "frontend": { "runtime": "web" },
                } } }),
            ),
        );
        stub.route(
            "POST /api/rpc/hatch.platform.v1.AuthService/CreateHandoff",
            Answer::json(
                200,
                json!({
                    "url": format!("{origin}/api/auth/handoffs/consume"),
                    "ticket": "ticket-0123456789abcdef",
                    "completionUrl": format!("{origin}/api/auth/handoffs/complete"),
                }),
            ),
        );
        let dir = tempfile::tempdir().unwrap();
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .unwrap();
        let ui = Arc::new(crate::ui_packages::tests::packages(dir.path()));
        let (runner, events) = (Arc::new(HeldRunner::default()), Arc::new(Events::default()));
        let sessions = AppSessions::new(
            Account {
                origin: origin.clone(),
                token: "t1".into(),
                storage: dir.path().join("data"),
                cache: dir.path().join("cache"),
                platform: "macos".into(),
            },
            Instances::new("HatchDesktopTest/0"),
            runtime.handle().clone(),
            Arc::new(AppPackages::new(dir.path().join("packages"), "entry", ui)),
            runner.clone(),
            events.clone(),
        );
        Fixture {
            sessions,
            runner,
            events,
            runtime,
            stub,
            _dir: dir,
        }
    }

    /// A runner that drops the callback has not said its engines stopped.
    #[test]
    fn a_dropped_settle_callback_is_not_a_stop() {
        let fx = fixture();
        assert!(fx.runtime.block_on(fx.sessions.settled()));
        fx.runner.drops_settle.store(true, Ordering::SeqCst);
        assert!(!fx.runtime.block_on(fx.sessions.settled()));
    }

    /// An open the instance answers with 401 tells the host the session
    /// ended, as an App's own call does; another failure does not.
    #[test]
    fn a_session_refused_while_an_app_opens_is_reported() {
        for method in ["AppService/GetApp", "AuthService/CreateHandoff"] {
            for (status, refused) in [(503, false), (401, true)] {
                let fx = fixture();
                fx.stub.route(
                    &format!("POST /api/rpc/hatch.platform.v1.{method}"),
                    Answer::json(status, json!({})),
                );
                let request = OpenRequest::read(&json!({ "appId": "notes" })).unwrap();
                let answer = fx.runtime.block_on(fx.sessions.open(request));
                assert_eq!(answer["error"]["code"], OpenFailure::PACKAGE_UNAVAILABLE);
                assert_eq!(fx.events.unauthorized.load(Ordering::SeqCst), refused);
            }
        }
    }

    /// A running App's call the instance answers with 401 tells the host
    /// the session ended; another failure does not.
    #[test]
    fn a_session_refused_to_a_running_app_is_reported() {
        let app = "01m8f6110hdf7rm7hbgrh239ae";
        for (status, refused) in [(503, false), (401, true)] {
            let fx = fixture();
            fx.stub.route(
                &format!("POST /api/app/{app}/rpc/a.v1.Notes/List"),
                Answer::json(status, json!({})),
            );
            let bridge = Bridge::new(
                AppScope::new(
                    app,
                    "01m8f614x5k3kz5pm9xfydbvnf",
                    catalog::NativeGrants::default(),
                )
                .unwrap(),
                fx.stub.origin(),
                "t1".into(),
                reqwest::Client::new(),
                fx.runtime.handle().clone(),
                Arc::new(SessionShell {
                    sessions: Arc::downgrade(&fx.sessions),
                    session: "s1".into(),
                    app_id: app.into(),
                    build: 1,
                }),
            );
            let (tx, rx) = mpsc::channel();
            bridge.call(
                "hatch.rpc",
                &json!({ "service": "a.v1.Notes", "method": "List", "message": {} }),
                Box::new(move |answer| {
                    let _ = tx.send(answer);
                }),
            );
            let answer = rx.recv_timeout(Duration::from_secs(20)).unwrap();
            assert_eq!(answer["ok"], false);
            assert_eq!(fx.events.unauthorized.load(Ordering::SeqCst), refused);
        }
    }

    /// A start the runner never ends gives up the App's place in time,
    /// and stops what the runner made.
    #[test]
    fn a_start_that_never_ends_is_given_up() {
        let fx = fixture();
        fx.sessions.set_start_deadline(Duration::from_millis(200));
        let request = OpenRequest::read(&json!({ "appId": "notes" })).unwrap();
        let answer = fx.runtime.block_on(fx.sessions.open(request));
        assert_eq!(answer["error"]["code"], OpenFailure::PACKAGE_UNAVAILABLE);
        let (session, _never) = fx.runner.starts.lock().unwrap().pop().unwrap();
        assert!(fx.runner.stopped.lock().unwrap().contains(&session));
        assert!(fx.sessions.sessions().is_empty());
    }

    /// A start that ends after the engine signed out never becomes a
    /// session: it is stopped, and the open answers as signed out.
    #[test]
    fn a_start_that_ends_after_the_sign_out_is_stopped() {
        let fx = fixture();
        let (sessions, runner, runtime) = (&fx.sessions, &fx.runner, &fx.runtime);
        let request = OpenRequest::read(&json!({ "appId": "notes", "surface": "app" })).unwrap();
        let (tx, rx) = mpsc::channel();
        {
            let sessions = sessions.clone();
            runtime.spawn(async move {
                let _ = tx.send(sessions.open(request).await);
            });
        }
        let deadline = Instant::now() + Duration::from_secs(20);
        while runner.starts.lock().unwrap().is_empty() {
            assert!(Instant::now() < deadline, "the App did not start");
            std::thread::sleep(Duration::from_millis(10));
        }
        sessions.end_all(Ended::SignedOut);
        let (session, started) = runner.starts.lock().unwrap().pop().unwrap();
        started(Ok(()));
        let answer = rx.recv_timeout(Duration::from_secs(20)).unwrap();
        assert_eq!(answer["error"]["code"], OpenFailure::PACKAGE_UNAVAILABLE);
        assert!(runner.stopped.lock().unwrap().contains(&session));
        assert!(sessions.sessions().is_empty());
        // No App opens once signed out.
        let again = OpenRequest::read(&json!({ "appId": "notes" })).unwrap();
        let answer = runtime.block_on(sessions.open(again));
        assert_eq!(answer["error"]["code"], OpenFailure::PACKAGE_UNAVAILABLE);
    }
}
