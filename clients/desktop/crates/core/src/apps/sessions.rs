//! The App sessions of one signed-in account (`apps.open`, `apps.attach`,
//! `apps.close`, `apps.closed`): which run, which go when the limit needs a
//! place or an App waited off screen long enough, and what each is made of.
//! The platform layer ([`Runner`]) runs and shows them; every session ends
//! with the platform UI's engine that shows them, or with the account's
//! session where none does ([`AppSessions::end_all`]).
//!
//! The Desk's widgets run as sessions of their own, one per placement,
//! counted apart from the Apps: the UI runs them only while the Desk shows,
//! so none takes an App's place or waits off screen, and they end only when
//! the UI closes them or the engine stops.

mod actions;
mod serving;
pub use actions::{ACTION_DEADLINE, ACTION_ENGINES, ACTION_YIELD, Act, Acted, Unacted, Why};
pub use serving::{Asks, Reachable};

use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::time::Instant;
use tokio::sync::{Notify, watch};

use super::bridge::{
    AppScope, Bridge, BridgeShell, Navigated, Refusal, ServerCall, THEME_EVENT, UPDATE_EVENT,
    VISIBILITY_EVENT, WIDGET_REFRESH_EVENT, WIDGET_UNITS_EVENT, WidgetReport, server_access,
    session_over,
};
use super::catalog::Acts;
use super::consent::Answered;
use super::device::{DEVICE_CALLS, Pick, Picked, Share, Unpicked, Wanted};
use super::device_http::net::Places;
use super::fullscreen::{Entered, Refused};
use super::ledger::{LIMIT, RunLedger};
use super::packages::{AppPackages, InUse, InstanceAppSource, Opened, RunningPackage, describe};
use super::web::{Scope, WebHandoff, app_page};
use super::{
    AppDescription, OpenFailure, OpenRequest, Runtime, WidgetOpen, WidgetUnits, catalog, data,
    nsh_app_id,
};
use crate::downloads::{Download, Stop};
use crate::ground::Ground;
use crate::host::media::MediaCall;
use crate::instance::{Instances, NativeTheme};
use crate::media::{self, calls::Surface, center::Owner};
use crate::pages::{self, Place};

/// The JS heap of an App's engine, as on iOS (`EngineSetup`).
pub const NATIVE_HEAP_BYTES: usize = 96 * 1024 * 1024;
/// The JS heap of a widget's engine: a Desk runs up to [`WIDGET_LIMIT`].
pub const WIDGET_HEAP_BYTES: usize = 32 * 1024 * 1024;

/// The most widget sessions that run at once, those starting among them.
pub const WIDGET_LIMIT: usize = 12;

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
    /// The calls its bridge answers ([`catalog::host_calls`]).
    pub calls: Vec<&'static str>,
    /// Whose sound and video its pictures show, where the App may play.
    pub media: Option<Owner>,
    /// `host.params`: `platform`, `route`, `packageBuild`, the `theme` its
    /// first frame draws in, a widget's `surface` and `units`, and what an engine that shows nothing is for:
    /// `surface` and what [`Acts::param`] names.
    pub params: Map<String, Value>,
    /// The App's or the placement's own storage (NSH's data directory).
    pub storage: PathBuf,
    /// Where its engine keeps caches (downloaded images).
    pub cache: PathBuf,
    pub heap_bytes: usize,
    pub bridge: Arc<Bridge>,
    /// What it is drawn on until it draws.
    pub ground: Ground,
}

/// A web session to start: a view of its own, signed in with `handoff` and
/// kept on what `scope` covers, showing `page` (an address).
pub struct WebStart {
    pub session: String,
    /// Whose its dialogs are.
    pub name: String,
    pub origin: String,
    pub handoff: WebHandoff,
    pub scope: Scope,
    pub page: String,
}

/// How a start ended: `Ok` once the session runs (a web App's page
/// loaded), or why it did not.
pub type Started = Box<dyn FnOnce(Result<(), OpenFailure>) + Send>;

/// Which App leaves full screen ([`Runner::leave_fullscreen`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Leaves<'a> {
    /// Whichever it is.
    Any,
    /// The one in this session.
    If(&'a str),
    /// Any but the one in this session.
    Unless(&'a str),
}

impl Leaves<'_> {
    pub fn means(self, session: &str) -> bool {
        match self {
            Self::Any => true,
            Self::If(this) => this == session,
            Self::Unless(this) => this != session,
        }
    }
}

/// The platform layer's side: it runs, shows and stops sessions on its UI
/// thread. Every call returns at once.
pub trait Runner: Send + Sync + 'static {
    /// The runtimes this platform shows.
    fn runtimes(&self) -> &[Runtime];
    /// Starts a session, after every start and stop asked for before. Only
    /// queues it: `started` is called later, from no caller of this.
    fn start_native(&self, start: NativeStart, started: Started);
    /// As [`Self::start_native`].
    fn start_web(&self, start: WebStart, started: Started);
    /// Stops a session and lets its view go, in the same order; one that
    /// ended changes nothing.
    fn stop(&self, session: &str);
    /// Moves a session's view into the `HatchAppSurface` component of
    /// `view_id`, waiting for that component if it has not got its id yet;
    /// `false` when the session does not run.
    fn attach(&self, session: &str, view_id: &str, reply: Box<dyn FnOnce(bool) + Send>);
    /// Sends a native session's engine an event.
    fn send(&self, session: &str, name: &str, data: Value);
    /// A native session is drawn on another ground: what the system draws in
    /// it goes dark or light with it.
    fn set_ground(&self, session: &str, ground: Ground);
    /// Whether an App can be full screen on this platform
    /// ([`super::fullscreen`]).
    fn has_fullscreen(&self) -> bool {
        false
    }
    /// The App in `session` enters full screen, or leaves it.
    fn fullscreen(&self, _session: &str, enter: bool, reply: Box<dyn FnOnce(Entered) + Send>) {
        reply(if enter { Err(Refused::Failed) } else { Ok(()) });
    }
    /// The App that is full screen leaves it, if `which` means that one.
    fn leave_fullscreen(&self, _which: Leaves<'_>) {}
    /// Has the user pick files for the App in `session`, in a dialog of the
    /// system's over it. One the user has not answered goes with the session,
    /// and as the App leaves the screen.
    fn pick(&self, _session: &str, _pick: Pick, reply: Box<dyn FnOnce(Picked) + Send>) {
        reply(Err(Unpicked::Failed));
    }
    /// Whether the system has a share sheet.
    fn has_share(&self) -> bool {
        false
    }
    /// Offers something to share in the system's share sheet over the App in
    /// `session` if it is still `wanted`, and says whether it shows.
    fn share(
        &self,
        _session: &str,
        _share: Share,
        _wanted: Wanted,
        reply: Box<dyn FnOnce(Result<(), Unpicked>) + Send>,
    ) {
        reply(Err(Unpicked::Failed));
    }
    /// Tells this device's networks, where Apps may have a server on it
    /// ([`super::device_http`]); `None` where they may not.
    fn networks(&self) -> Option<Places> {
        None
    }
    /// A server listens now, or the last one closed: until then the app may
    /// not be put to sleep.
    fn serves(&self, _serves: bool) {}
    /// Calls `done` once every start and stop asked for before it has
    /// finished: a stopped engine has written back what it saved. A runner
    /// whose stops finish before they return calls it at once.
    fn settle(&self, done: Box<dyn FnOnce() + Send>) {
        done();
    }
}

/// What the sessions tell the platform UI that shows them, if one does, and
/// ask of it.
pub trait AccountEvents: Send + Sync + 'static {
    /// The host ended `session` (`apps.closed`).
    fn closed(&self, session: &str, reason: Ended);
    /// The App `app_id` is about to start, and will ask for its theme.
    fn theme_ahead(&self, app_id: &str);
    /// The ground of the App's theme, or of a card in it for a widget, as far
    /// as it is known.
    fn ground(&self, app_id: &str, widget: bool) -> Ground;
    /// The theme the App starts in, as far as it is known.
    fn known_theme(&self, app_id: &str) -> Option<Value>;
    /// The App's theme for the signed-in user.
    fn theme(&self, app_id: &str, reply: Box<dyn FnOnce(Option<Value>) + Send>);
    /// A call was refused the session: it may have ended.
    fn unauthorized(&self);
    /// `session`'s App asked to open the App `slug` (`apps.navigate`).
    fn navigate(&self, session: &str, slug: &str, route: &str);
    /// What a widget session says (`widgets.*`).
    fn widget(&self, session: &str, report: WidgetReport);
    /// An App that saves in `directory` calls `hatch.native.media.*`.
    fn media(&self, directory: &Path, call: MediaCall, reply: Box<dyn FnOnce(Value) + Send>);
    /// Opens a link outside; `false` when nothing takes it.
    fn open_link(&self, url: &str) -> bool;
    /// Puts text on the clipboard; whether it is there.
    fn copy(&self, text: &str) -> bool;
    /// A new directory for a file to share; see [`BridgeShell`].
    fn begin_share(&self) -> Option<PathBuf>;
    /// Begins a file for the Downloads folder; see [`BridgeShell`].
    fn begin_save(&self, stop: Stop) -> Option<Download>;
    fn end_save(
        &self,
        download: Download,
        name: Option<String>,
        ended: Result<(), String>,
        heard: Box<dyn FnOnce(Result<(), String>) + Send>,
    );
    fn stop_save(&self, id: u64);
    /// Asks the user of this device whether an App may do something, by a
    /// question of a number no other has; not while another one shows.
    fn ask(&self, question: u64, asks: Asks, answer: Answered);
    /// That question goes away unanswered, if it still shows: the user left
    /// the App.
    fn unask(&self, question: u64);
    /// The Apps that have a server now (`servers.changed`).
    fn servers(&self, servers: &[Reachable]);
}

/// The signed-in account the sessions run for.
pub struct Account {
    pub origin: String,
    pub token: String,
    /// The account's App storage on this instance: `<App id>/` each, and
    /// the widgets' ([`data::WIDGETS`]).
    pub storage: PathBuf,
    /// The engines' caches.
    pub cache: PathBuf,
    /// `macos`, `windows`: what an App's page and engine are told.
    pub platform: String,
    /// The native capabilities this host implements ([`catalog`]), until
    /// [`AppSessions::offer`] says otherwise.
    pub offered: Vec<&'static str>,
    /// In the application of one App: it runs until the application ends,
    /// on screen or not.
    pub stays: bool,
    /// The room for engines without a window, which all accounts share.
    pub action_room: Arc<tokio::sync::Semaphore>,
}

/// What runs in one session at a time: an App, one Desk placement of one of
/// its widgets, one open of a page of the instance, or an action of an App,
/// which nobody sees.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum Runs {
    App(String),
    Widget {
        app_id: String,
        /// The widget's id in the App's manifest, and the placement.
        widget_id: String,
        placement: String,
    },
    /// By its number, a later page's being higher, and the place in the
    /// ledger, which no App has: `page:<n>`.
    Page {
        number: u64,
        place: String,
    },
    /// Of the App with this id, while it is not open.
    Action(String),
}

/// What a native session is started for.
enum Purpose<'a> {
    App {
        route: &'a str,
        /// [`Serving::changes`] before the App was described.
        ///
        /// [`Serving::changes`]: serving::Serving::changes
        changes: u64,
    },
    Widget {
        surface: &'a str,
        widget: &'a WidgetOpen,
    },
    Action {
        acts: &'static Acts,
        action: Value,
        request_id: String,
        answer: tokio::sync::oneshot::Sender<Value>,
    },
}

impl Runs {
    fn of(request: &OpenRequest) -> Self {
        let app_id = request.app_id.clone();
        match &request.widget {
            None => Self::App(app_id),
            Some(widget) => Self::Widget {
                app_id,
                widget_id: widget.widget_id.clone(),
                placement: widget.instance_id.clone(),
            },
        }
    }

    /// The place it takes in the ledger: an App's id, or a page's own; a
    /// widget takes none, nor does an action.
    fn place(&self) -> Option<&str> {
        match self {
            Self::App(place) | Self::Page { place, .. } => Some(place),
            Self::Widget { .. } | Self::Action(_) => None,
        }
    }

    fn is_widget(&self) -> bool {
        matches!(self, Self::Widget { .. })
    }

    /// The App it is of; none for a page of the instance.
    fn app_id(&self) -> Option<&str> {
        match self {
            Self::App(app_id) | Self::Widget { app_id, .. } | Self::Action(app_id) => Some(app_id),
            Self::Page { .. } => None,
        }
    }
}

struct Running {
    runs: Runs,
    runtime: Runtime,
    /// A native session's package assets, kept while it runs.
    _assets: Option<InUse>,
    /// The package a native session runs, and its build.
    package: Option<RunningPackage>,
    build: Option<u64>,
    /// While it is there, so is the session, to its bridge.
    alive: Option<watch::Sender<()>>,
    /// False until its start ended well.
    started: bool,
    /// The UI showed it: it drops a page the user left while it opened.
    attached: bool,
    /// The user saw it, now or before.
    shown: bool,
    /// Where the user is in a page of the instance, once it shows.
    at: Option<String>,
    /// The kinds of action an open App takes.
    answers: Vec<&'static Acts>,
    /// The actions its App was given and has not answered, by request: a
    /// session that ends answers none.
    waits: HashMap<String, actions::Waits>,
    /// An open App that may have a server on this device.
    serves: Option<serving::Serves>,
}

/// An open's result, once it has one.
type Opening = tokio::sync::watch::Receiver<Option<Result<String, OpenFailure>>>;

/// The open under way for an App or a widget, which later opens of it
/// share: listed until this drops.
struct Shared<'a> {
    sessions: &'a AppSessions,
    runs: &'a Runs,
}

impl Drop for Shared<'_> {
    fn drop(&mut self) {
        self.sessions.state().opening.remove(self.runs);
    }
}

struct State {
    /// The native capabilities an App opened now can use here.
    offered: Vec<&'static str>,
    running: HashMap<String, Running>,
    /// The Apps and widgets being opened.
    opening: HashMap<Runs, Opening>,
    /// The Apps an engine acts for, or is about to, and how it is told to
    /// give up.
    acting: HashMap<String, Arc<Notify>>,
    /// An App's actions run one after the other.
    turns: HashMap<String, Arc<tokio::sync::Mutex<()>>>,
    /// The Apps that start, or run, for their servers alone: nobody opened
    /// them.
    unasked: HashSet<String>,
    /// The Apps that started, and which of them goes first.
    ledger: RunLedger,
    /// The reads of the user's preferences so far, and the last one whose
    /// answer the ledger has.
    preferences: (u64, u64),
    visible: HashSet<String>,
    /// The App each session was opened for, also one that ended: what an App
    /// plays goes on then, and in a version of it that may play no more,
    /// until the user closes it.
    apps: HashMap<String, String>,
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
    /// An engine that acted for an App is gone.
    acted: Notify,
    serving: serving::Serving,
    /// [`ACTION_DEADLINE`] and [`ACTION_YIELD`], shorter in tests.
    action_deadline: std::sync::atomic::AtomicU64,
    action_yield: std::sync::atomic::AtomicU64,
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

impl State {
    /// Whether the user sees `session`, or just opened the App it runs: not
    /// one that runs for its server alone. `None` for one that ended.
    fn leads(&self, session: &str) -> Option<bool> {
        let running = self.running.get(session)?;
        let opened = matches!(&running.runs, Runs::App(app) if !self.unasked.contains(app));
        let opening = !running.shown && opened;
        Some(opening || self.visible.contains(session))
    }

    /// The session `runs` runs in.
    fn session_of(&self, runs: &Runs) -> Option<String> {
        self.running
            .iter()
            .find(|(_, r)| r.runs == *runs && r.started)
            .map(|(id, _)| id.clone())
    }

    /// The widgets that run or are being opened.
    fn widgets(&self) -> usize {
        let opening = self.opening.keys();
        let running = self.running.values().map(|r| &r.runs);
        opening
            .chain(running.filter(|runs| !self.opening.contains_key(runs)))
            .filter(|runs| runs.is_widget())
            .count()
    }

    /// Takes `session` off the list, and its App from the ledger: what it
    /// ran, if it was there.
    fn remove(&mut self, session: &str) -> Option<Runs> {
        let removed = self.running.remove(session)?.runs;
        if let Some(app) = removed.place() {
            self.ledger.stop(app);
            self.unasked.remove(app);
        }
        Some(removed)
    }

    /// The sessions of the Apps and pages in `apps`, none of a widget.
    fn sessions_of(&self, apps: &[String]) -> Vec<String> {
        self.running
            .iter()
            .filter(|(_, r)| {
                r.runs
                    .place()
                    .is_some_and(|app| apps.iter().any(|a| a == app))
            })
            .map(|(id, _)| id.clone())
            .collect()
    }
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
        let mut ledger = RunLedger::new(LIMIT);
        if account.stays {
            ledger.keep_off_screen();
        }
        let serving = serving::Serving::new(&account, &runtime, runner.networks());
        let sessions = Arc::new(Self {
            serving,
            state: Mutex::new(State {
                offered: account.offered.clone(),
                running: HashMap::new(),
                opening: HashMap::new(),
                acting: HashMap::new(),
                turns: HashMap::new(),
                unasked: HashSet::new(),
                starts: 0,
                ledger,
                preferences: (0, 0),
                visible: HashSet::new(),
                apps: HashMap::new(),
                next: 0,
            }),
            account,
            instances,
            runtime: runtime.clone(),
            packages,
            runner,
            events,
            ended: AtomicBool::new(false),
            wake: Notify::new(),
            settle: Notify::new(),
            ending: Notify::new(),
            acted: Notify::new(),
            action_deadline: (ACTION_DEADLINE.as_millis() as u64).into(),
            action_yield: (ACTION_YIELD.as_millis() as u64).into(),
            start_deadline: (START_DEADLINE.as_millis() as u64).into(),
            settle_deadline: (SETTLE_DEADLINE.as_millis() as u64).into(),
        });
        sessions.read_preferences();
        runtime.spawn(Self::stop_waiting(Arc::downgrade(&sessions)));
        let revocations = sessions.packages.revocations();
        runtime.spawn(Self::end_revoked(Arc::downgrade(&sessions), revocations));
        sessions
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The native capabilities an App opened from now on can use here.
    pub fn offer(&self, offered: Vec<&'static str>) {
        self.state().offered = offered;
    }

    fn is_ended(&self) -> bool {
        self.ended.load(Ordering::SeqCst)
    }

    /// When the next App off screen ends, if any is to.
    #[cfg(test)]
    pub fn next_end(&self) -> Option<Instant> {
        self.state().ledger.stop_waiting(Instant::now()).1
    }

    pub fn runs(&self, session: &str) -> bool {
        self.state().running.contains_key(session)
    }

    /// The running sessions' ids.
    pub fn sessions(&self) -> Vec<String> {
        self.state().running.keys().cloned().collect()
    }

    // ---- the UI's calls ----

    /// `apps.open`'s answer.
    pub async fn open(self: &Arc<Self>, request: OpenRequest) -> Value {
        self.answer(self.open_session(request, true).await)
    }

    /// `apps.open`'s answer for the page of the instance at `path`, which
    /// [`crate::pages::opens`] allowed: a session of its own each time, so a
    /// page never shows another's address. It takes a place as an App does.
    pub async fn open_page(self: &Arc<Self>, path: &str) -> Value {
        self.answer(self.start_page(path).await)
    }

    fn answer(&self, opened: Result<String, OpenFailure>) -> Value {
        match opened {
            Ok(session) => json!({ "sessionId": session, "presentation": "embedded" }),
            Err(failure) => {
                log::info!("hatch: an App or a page did not open: {failure}");
                if failure.session_refused {
                    self.events.unauthorized();
                }
                failure.answer()
            }
        }
    }

    /// `asked`: the user asked for it, rather than its server.
    async fn open_session(
        self: &Arc<Self>,
        request: OpenRequest,
        asked: bool,
    ) -> Result<String, OpenFailure> {
        if self.is_ended() {
            return Err(OpenFailure::signed_out());
        }
        if request.surface != "app" && request.widget.is_none() {
            return Err(OpenFailure::new(
                OpenFailure::UNSUPPORTED_RUNTIME,
                format!("This app shows no {} surface.", request.surface),
            ));
        }
        let runs = Runs::of(&request);
        // Open is idempotent: the running session, or the start of it under
        // way. A widget is admitted as it is asked for: of a Desk that
        // opens more than the limit at once, the extra ones are refused.
        let (opened, shared) = tokio::sync::watch::channel(None);
        let under_way = {
            let mut state = self.state();
            let runs_now = state.session_of(&runs);
            let under_way = state.opening.get(&runs).cloned();
            if let Runs::App(app) = &runs {
                if asked {
                    state.unasked.remove(app);
                } else if runs_now.is_none() && under_way.is_none() {
                    state.unasked.insert(app.clone());
                }
            }
            if let Some(session) = runs_now {
                return Ok(session);
            }
            if under_way.is_none() {
                if runs.is_widget() && state.widgets() >= WIDGET_LIMIT {
                    return Err(OpenFailure::new(
                        OpenFailure::TOO_MANY,
                        "Too many widgets run at once.",
                    ));
                }
                state.opening.insert(runs.clone(), shared);
            }
            under_way
        };
        if let Some(mut under_way) = under_way {
            let result = under_way.wait_for(Option::is_some).await;
            return match result.as_deref() {
                Ok(Some(result)) => result.clone(),
                _ => Err(OpenFailure::new(
                    OpenFailure::PACKAGE_UNAVAILABLE,
                    "The App did not open.",
                )),
            };
        }
        let listed = Shared {
            sessions: self,
            runs: &runs,
        };
        if let Runs::App(app_id) = &runs {
            self.take_over(app_id).await;
        }
        let result = self.start_session(&request, &runs).await;
        // Off the list first: an open that comes now finds the session, or
        // starts anew.
        drop(listed);
        let _ = opened.send(Some(result.clone()));
        result
    }

    /// Starts a session of the App or widget `request` names.
    async fn start_session(
        self: &Arc<Self>,
        request: &OpenRequest,
        runs: &Runs,
    ) -> Result<String, OpenFailure> {
        let (origin, token) = (&self.account.origin, &self.account.token);
        let changes = self.serving.changes();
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
        let widget = request.widget.as_ref();
        match runtime {
            Runtime::Web if widget.is_some() => Err(OpenFailure::new(
                OpenFailure::UNSUPPORTED_RUNTIME,
                "The platform UI shows a web App's widget itself.",
            )),
            Runtime::Native => {
                self.events.theme_ahead(&app.app_id);
                let opened = self.package(&app).await?;
                let purpose = match widget {
                    None => Purpose::App {
                        route: &request.route,
                        changes,
                    },
                    Some(widget) => Purpose::Widget {
                        surface: &request.surface,
                        widget,
                    },
                };
                self.run_native(runs, opened, request.name.clone(), purpose)
                    .await
            }
            Runtime::Web => {
                let (target, page) =
                    app_page(origin, &app.slug, &request.route, &self.account.platform)
                        .ok_or_else(|| {
                            OpenFailure::new(OpenFailure::NOT_FOUND, "The App has no plain slug.")
                        })?;
                let name = request.name.clone().unwrap_or(app.name.clone());
                self.start_web(runs, name, Scope::App { target }, page)
                    .await
            }
        }
    }

    /// The live package of `app`, verified.
    async fn package(&self, app: &AppDescription) -> Result<Opened, OpenFailure> {
        let source = InstanceAppSource {
            instances: &self.instances,
            origin: &self.account.origin,
            token: &self.account.token,
        };
        self.packages.open(&app.app_id, app, &source).await
    }

    /// Starts a native session of the App `opened` for `purpose`.
    async fn run_native(
        self: &Arc<Self>,
        runs: &Runs,
        opened: Opened,
        name: Option<String>,
        purpose: Purpose<'_>,
    ) -> Result<String, OpenFailure> {
        let live = opened.app.clone();
        let deployment = live.deployment_id.clone().unwrap_or_default();
        let offered = self.state().offered.clone();
        let offered = match purpose {
            Purpose::Action { .. } => catalog::for_action(&offered),
            _ => offered,
        };
        let scope = AppScope::new(&live.app_id, &deployment, live.native_grants.clone())
            .ok_or_else(|| OpenFailure::new(OpenFailure::NOT_FOUND, "Not a plain App id."))?
            .offering(offered);
        let widget = matches!(purpose, Purpose::Widget { .. });
        let scope = match purpose {
            Purpose::App { .. } => scope.for_app(self.runner.has_share()),
            Purpose::Widget { .. } => scope.for_widget(),
            Purpose::Action { .. } => scope,
        };
        let mut calls: Vec<&'static str> = catalog::host_calls(widget).collect();
        if scope.device {
            calls.extend(DEVICE_CALLS);
        }
        let answers: Vec<_> = match purpose {
            Purpose::Action { acts, .. } => vec![acts],
            _ => scope.answers().collect(),
        };
        calls.extend(answers.iter().map(|acts| acts.done));
        if scope.fills_screen() {
            calls.extend([catalog::FULLSCREEN_ENTER, catalog::FULLSCREEN_EXIT]);
        }
        let plays = scope.plays_media();
        if plays {
            calls.extend(media::CALLS);
        }
        let mut access = None;
        if scope.has_server() {
            calls.extend(catalog::SERVER_CALLS);
            access = server_access(&live.native_grants);
        }
        let build = opened.loaded.app.build;
        let session = self.reserve(runs, Runtime::Native, Some(&opened))?;
        let _starting = Starting(self);
        // What came before the session was listed did not find it
        // (`end_revoked`).
        if *self.packages.revocations().borrow() != opened.revocations
            && self.revoked(opened.running).await
        {
            self.close(&session);
            return Err(OpenFailure::new(
                OpenFailure::PACKAGE_UNAVAILABLE,
                "The App's package was revoked as it opened.",
            ));
        }
        let shell: Arc<dyn BridgeShell> = Arc::new(SessionShell {
            sessions: Arc::downgrade(self),
            session: session.clone(),
            app_id: live.app_id.clone(),
            build,
        });
        let (alive, ends) = watch::channel(());
        if let Some(running) = self.state().running.get_mut(&session) {
            running.alive = Some(alive);
        }
        let bridge = Bridge::new(
            scope,
            self.account.origin.clone(),
            self.account.token.clone(),
            self.instances.http(&self.account.origin).clone(),
            self.runtime.clone(),
            shell,
            ends,
        );
        let name = name.unwrap_or_else(|| live.name.clone());
        let mut params = Map::new();
        params.insert("platform".into(), json!(self.account.platform));
        params.insert("packageBuild".into(), json!(build));
        let mut route = "";
        let mut storage = self.account.storage.join(&live.app_id);
        let mut heap_bytes = NATIVE_HEAP_BYTES;
        let mut grant = catalog::grant(&live.native_grants, widget);
        let mut restarts = false;
        match purpose {
            Purpose::App { route: at, changes } => {
                route = at;
                if self.serving.changes() == changes {
                    // What the user allowed before the grant ended is over.
                    self.granted(&live.app_id, server_access(&live.native_grants));
                }
                restarts = access.is_some() && self.serving.is_to_restart(&live.app_id);
                let stands = {
                    let mut state = self.state();
                    // A change from here on finds the session.
                    let stands = self.serving.changes() == changes;
                    if let Some(running) = state.running.get_mut(&session) {
                        running.answers = answers;
                        running.serves = access.map(|access| {
                            let access = stands.then_some(access);
                            self.serving.serves(&live.app_id, &live.name, access)
                        });
                    }
                    stands
                };
                if !stands {
                    self.check_grant(&live.app_id).await;
                }
            }
            Purpose::Widget { surface, widget } => {
                params.insert("surface".into(), json!(surface));
                params.insert("units".into(), widget.units.json());
                let widgets = self.account.storage.join(data::WIDGETS);
                storage = widgets.join(&live.app_id).join(&widget.instance_id);
                heap_bytes = WIDGET_HEAP_BYTES;
            }
            Purpose::Action {
                acts,
                action,
                request_id,
                answer,
            } => {
                params.insert("surface".into(), json!(acts.surface));
                params.insert(acts.param.into(), action);
                grant = catalog::action_grant(&live.native_grants, acts.done);
                // Before it starts: it may answer at once.
                if let Some(running) = self.state().running.get_mut(&session) {
                    let waits = actions::Waits { acts, answer };
                    running.waits.insert(request_id, waits);
                }
            }
        }
        params.insert("route".into(), json!(route));
        // An App that asks for it (`hatch.theme.get`) has drawn before it hears.
        if let Some(theme) = self.events.known_theme(&live.app_id) {
            params.insert("theme".into(), theme);
        }
        if let Runs::App(app_id) = runs
            && self.is_unwanted(app_id)
        {
            self.close(&session);
            return Err(OpenFailure::new(
                OpenFailure::PACKAGE_UNAVAILABLE,
                "The App's server is not to start again.",
            ));
        }
        let start = NativeStart {
            session: session.clone(),
            nsh_app_id: nsh_app_id(&live.app_id),
            name,
            loaded: opened.loaded,
            grant,
            calls,
            media: plays.then(|| self.owner(&live.app_id)),
            params,
            storage,
            cache: self.account.cache.clone(),
            heap_bytes,
            bridge,
            ground: self.events.ground(&live.app_id, widget),
        };
        let (tx, rx) = tokio::sync::oneshot::channel();
        self.unless_ended(&session, || {
            self.runner.start_native(
                start,
                Box::new(move |result| {
                    let _ = tx.send(result);
                }),
            );
        });
        let started = self.started(&session, self.wait_start(rx).await).await;
        let unasked = matches!(runs, Runs::App(app) if self.state().unasked.contains(app));
        if started.is_ok() && (restarts || unasked) {
            self.await_server(&session, &live.app_id);
        }
        started
    }

    /// Starts a session of the instance's page at `path`.
    async fn start_page(self: &Arc<Self>, path: &str) -> Result<String, OpenFailure> {
        if self.is_ended() {
            return Err(OpenFailure::signed_out());
        }
        if !self.runner.runtimes().contains(&Runtime::Web) {
            return Err(OpenFailure::new(
                OpenFailure::UNSUPPORTED_RUNTIME,
                "This device shows no web pages.",
            ));
        }
        let runs = {
            let mut state = self.state();
            state.next += 1;
            // A colon is in no App's id.
            Runs::Page {
                number: state.next,
                place: format!("page:{}", state.next),
            }
        };
        let page = format!("{}{path}", self.account.origin);
        self.start_web(&runs, "Hatch".into(), Scope::Pages, page)
            .await
    }

    /// Starts a session in a web view, signed in with a handoff of its own.
    async fn start_web(
        self: &Arc<Self>,
        runs: &Runs,
        name: String,
        scope: Scope,
        page: String,
    ) -> Result<String, OpenFailure> {
        let origin = &self.account.origin;
        let answer = self
            .instances
            .unary(
                origin,
                &self.account.token,
                "AuthService/CreateHandoff",
                &json!({}),
            )
            .await?;
        let handoff = WebHandoff::read(origin, &answer).ok_or_else(|| {
            OpenFailure::new(
                OpenFailure::PACKAGE_UNAVAILABLE,
                "The sign-in handoff is invalid.",
            )
        })?;
        let session = self.reserve(runs, Runtime::Web, None)?;
        let _starting = Starting(self);
        let start = WebStart {
            session: session.clone(),
            name,
            origin: origin.clone(),
            handoff,
            scope,
            page,
        };
        let (tx, rx) = tokio::sync::oneshot::channel();
        self.unless_ended(&session, || {
            self.runner.start_web(
                start,
                Box::new(move |result| {
                    let _ = tx.send(result);
                }),
            );
        });
        self.started(&session, self.wait_start(rx).await).await
    }

    /// Has the runner `start` a session if it is still listed. Under the
    /// lock, as [`Self::take_off`]: the runner, which keeps the order, never
    /// starts one whose stop is over.
    fn unless_ended(&self, session: &str, start: impl FnOnce()) {
        let state = self.state();
        if state.running.contains_key(session) {
            start();
        }
    }

    /// Takes `session` off the list and stops it: what it ran, if it was
    /// there. One step under the lock, so whoever finds it gone starts after
    /// its stop: the account's next sessions use the same storage.
    fn take_off(&self, state: &mut State, session: &str) -> Option<Runs> {
        let runs = state.remove(session)?;
        self.runner.stop(session);
        Some(runs)
    }

    /// Lists a session of `runs` that is about to start, under a new id.
    /// It takes no other App's place until it runs ([`Self::started`]).
    fn reserve(
        &self,
        runs: &Runs,
        runtime: Runtime,
        native: Option<&Opened>,
    ) -> Result<String, OpenFailure> {
        let mut state = self.state();
        if self.is_ended() {
            return Err(OpenFailure::signed_out());
        }
        state.next += 1;
        let session = format!("s{}-{}", state.next, random_suffix());
        state.starts += 1;
        if let Runs::App(id) = runs {
            state.apps.insert(session.clone(), id.clone());
        }
        state.running.insert(
            session.clone(),
            Running {
                runs: runs.clone(),
                runtime,
                _assets: native.map(|opened| opened.in_use.clone()),
                package: native.map(|opened| opened.running.clone()),
                build: native.map(|opened| opened.loaded.app.build),
                alive: None,
                started: false,
                attached: false,
                shown: false,
                at: None,
                answers: Vec::new(),
                waits: HashMap::new(),
                serves: None,
            },
        );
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
    /// engine signed out or the UI closed it meanwhile. Only an App that
    /// runs (never a widget) takes a place, and the Apps the limit stops for it end now: a
    /// start that failed cost no other App its session.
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
        let mut guard = self.state();
        let state = &mut *guard;
        let listed = if self.is_ended() {
            None
        } else {
            state.running.get_mut(session)
        };
        let result = match (result, listed) {
            (Ok(()), Some(running)) => {
                running.started = true;
                let victims = match running.runs.place() {
                    Some(app) => state.ledger.start(app, Instant::now()),
                    None => vec![],
                };
                let evicted = state.sessions_of(&victims);
                for id in &evicted {
                    self.take_off(state, id);
                }
                for app in &victims {
                    state.unasked.remove(app);
                }
                drop(guard);
                for app in &victims {
                    self.serving.over(app);
                }
                self.serving.left();
                for id in evicted {
                    self.tell_ended(&id, Ended::Evicted);
                }
                self.wake.notify_one();
                return Ok(session.to_owned());
            }
            (result, _) => result,
        };
        self.take_off(state, session);
        drop(guard);
        self.serving.left();
        Err(match result {
            Err(failure) => failure,
            Ok(()) if self.is_ended() => OpenFailure::signed_out(),
            Ok(()) => OpenFailure::new(
                OpenFailure::PACKAGE_UNAVAILABLE,
                "The App was closed while it opened.",
            ),
        })
    }

    /// `apps.attach`.
    pub fn attach(&self, session: &str, view_id: &str, reply: Box<dyn FnOnce(bool) + Send>) {
        let runs = match self.state().running.get_mut(session) {
            Some(running) if running.started => {
                running.attached = true;
                Some(running.runs.is_widget())
            }
            _ => None,
        };
        let Some(widget) = runs else {
            reply(false);
            return;
        };
        // The UI shows it, which nobody would see behind another App.
        if !widget {
            self.runner.leave_fullscreen(Leaves::Unless(session));
        }
        self.runner.attach(session, view_id, reply);
    }

    /// `apps.close`: ends a session the UI closed (no `apps.closed`).
    pub fn close(&self, session: &str) {
        let removed = self.take_off(&mut self.state(), session);
        if let Some(runs) = removed {
            self.app_over(&runs);
            self.serving.left();
            self.tell_servers();
        }
    }

    /// What `session` runs, as its sound and video tell it apart.
    fn media_surface(&self, session: &str) -> Option<Surface> {
        let state = self.state();
        let in_front = state.leads(session)?;
        Some(match state.running.get(session)?.runs {
            Runs::App(_) => Surface::App { in_front },
            Runs::Widget { .. } => Surface::Widget,
            Runs::Page { .. } | Runs::Action(_) => Surface::Headless,
        })
    }

    /// Whose sound and video the user ends who closes `session`, also once
    /// it ended.
    pub(crate) fn player_of(&self, session: &str) -> Option<Owner> {
        let app_id = self.state().apps.get(session).cloned()?;
        Some(self.owner(&app_id))
    }

    fn owner(&self, app_id: &str) -> Owner {
        Owner {
            origin: self.account.origin.clone(),
            directory: self.account.storage.clone(),
            app_id: app_id.to_owned(),
        }
    }

    /// The engines of `owner`'s App hear what it plays: every one of them,
    /// or for each second that passes only those the user sees.
    pub(crate) fn media_changed(&self, owner: &Owner, state: &Value, each_second: bool) {
        if owner.origin != self.account.origin || owner.directory != self.account.storage {
            return;
        }
        let hears: Vec<String> = {
            let sessions = self.state();
            let its = |running: &Running| match &running.runs {
                Runs::App(id) | Runs::Action(id) => *id == owner.app_id,
                Runs::Widget { app_id, .. } => *app_id == owner.app_id,
                Runs::Page { .. } => false,
            };
            let hears = sessions.running.iter().filter(|(id, running)| {
                running.runtime == Runtime::Native
                    && its(running)
                    && (!each_second || sessions.visible.contains(*id))
            });
            hears.map(|(id, _)| id.clone()).collect()
        };
        for session in hears {
            let data = json!({ "state": state });
            self.runner.send(&session, media::EVENT, data);
        }
    }

    /// What ran as `runs` ended, and does not start again with Hatch.
    fn app_over(&self, runs: &Runs) {
        if let Runs::App(app) = runs {
            self.serving.over(app);
        }
    }

    /// `widgets.units`: a widget session's card spans `units` now.
    pub fn widget_units(&self, session: &str, units: WidgetUnits) {
        self.tell_widget(session, WIDGET_UNITS_EVENT, units.json());
    }

    /// `widgets.refresh`: the user refreshed a widget session.
    pub fn widget_refresh(&self, session: &str, request_id: &str) {
        let data = json!({ "requestId": request_id });
        self.tell_widget(session, WIDGET_REFRESH_EVENT, data);
    }

    fn tell_widget(&self, session: &str, event: &str, data: Value) {
        let runs = self
            .state()
            .running
            .get(session)
            .is_some_and(|r| r.started && r.runs.is_widget());
        if runs {
            self.runner.send(session, event, data);
        }
    }

    // ---- the host's and the platform's ----

    /// The host ends `session` for `reason`, and tells the UI. Of one that
    /// is still starting the UI knows nothing: its open fails.
    pub fn end(&self, session: &str, reason: Ended) {
        let (told, removed) = {
            let mut state = self.state();
            let told = state.running.get(session).map(|running| {
                // Nor does it know of an action's engine.
                running.started && !matches!(running.runs, Runs::Action(_))
            });
            (told, self.take_off(&mut state, session))
        };
        if let Some(runs) = removed {
            self.app_over(&runs);
        }
        self.serving.left();
        self.tell_servers();
        if told == Some(true) {
            self.tell_ended(session, reason);
        }
    }

    /// The view of the page in `session` is at `url`. The way in and a file
    /// the page asks for are no place the user is at.
    pub fn page_at(&self, session: &str, url: &str) {
        if pages::place(url, &self.account.origin) != Place::Page {
            return;
        }
        if let Some(running) = self.state().running.get_mut(session)
            && matches!(running.runs, Runs::Page { .. })
        {
            running.at = Some(url.to_owned());
        }
    }

    /// The address of the page of the instance the UI shows, also while the
    /// window is closed or minimized: the one opened last, as it shows one
    /// at a time and closes each it leaves.
    pub fn page_open(&self) -> Option<String> {
        let state = self.state();
        let pages = state.running.values().filter(|running| running.attached);
        let last = pages.filter_map(|running| match &running.runs {
            Runs::Page { number, .. } => Some((*number, running.at.clone())),
            _ => None,
        });
        last.max_by_key(|(number, _)| *number)?.1
    }

    /// `session` was taken off the list: the UI hears why.
    fn tell_ended(&self, session: &str, reason: Ended) {
        log::info!("hatch: App session {session} ended ({})", reason.as_str());
        self.events.closed(session, reason);
    }

    /// Ends every session, and opens none from now on: the engine that
    /// showed them stopped, or the account is signed out.
    pub fn end_all(&self, reason: Ended) {
        self.ended.store(true, Ordering::SeqCst);
        self.serving.end();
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
                .filter_map(|(_, r)| r.runs.place().map(str::to_owned))
                .collect();
            state.ledger.set_visible(&apps, Instant::now());
            let changed = state
                .running
                .iter()
                .filter(|(_, r)| r.runtime == Runtime::Native && r.started)
                .filter(|(id, _)| sessions.contains(*id) != state.visible.contains(*id))
                .map(|(id, _)| (id.clone(), sessions.contains(id)))
                .collect();
            for (_, seen) in state
                .running
                .iter_mut()
                .filter(|(id, _)| sessions.contains(*id))
            {
                seen.shown = true;
            }
            state.visible = sessions.clone();
            changed
        };
        for (session, visible) in changed {
            self.runner
                .send(&session, VISIBILITY_EVENT, json!({ "visible": visible }));
        }
        self.serve_visible(sessions);
        self.wake.notify_one();
    }

    /// The Apps with a native session: each is drawn in a theme.
    pub fn native_apps(&self) -> HashSet<String> {
        let state = self.state();
        let natives = state.running.values();
        natives
            .filter(|r| r.runtime == Runtime::Native)
            .filter_map(|r| r.runs.app_id().map(str::to_owned))
            .collect()
    }

    /// The theme of the App `app_id` changed: its native sessions hear it.
    pub fn theme_changed(&self, app_id: &str, theme: &NativeTheme) {
        let natives: Vec<(String, bool)> = self
            .state()
            .running
            .iter()
            .filter(|(_, r)| r.runtime == Runtime::Native && r.runs.app_id() == Some(app_id))
            .map(|(id, r)| (id.clone(), r.runs.is_widget()))
            .collect();
        for (session, widget) in natives {
            let ground = if widget { theme.card() } else { theme.ground() };
            self.runner.set_ground(&session, ground);
            self.runner
                .send(&session, THEME_EVENT, json!({ "theme": theme.theme() }));
        }
    }

    /// Reads what the user set for their Apps: as these are made, and again
    /// as a platform UI takes them over and as Hatch comes to the front.
    pub fn read_preferences(self: &Arc<Self>) {
        let mut state = self.state();
        state.preferences.0 += 1;
        let reads = Self::read_background_minutes(Arc::downgrade(self), state.preferences.0);
        drop(state);
        self.runtime.spawn(reads);
    }

    async fn read_background_minutes(sessions: Weak<Self>, read: u64) {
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
            let mut state = this.state();
            // An older answer may come after a newer one.
            if read < state.preferences.1 {
                return;
            }
            state.preferences.1 = read;
            state.ledger.set_background_minutes(minutes);
            drop(state);
            this.wake.notify_one();
        }
    }

    /// Ends the sessions whose package the instance took back, each time it
    /// takes something back, until the engine stops: a revoked package must
    /// not keep the user's session. The UI offers to open the App again, and
    /// that open says why it is refused, or takes the package signed again.
    async fn end_revoked(sessions: Weak<Self>, mut revocations: watch::Receiver<u64>) {
        while let Some(this) = sessions.upgrade() {
            let ending = this.ending.notified();
            tokio::pin!(ending);
            ending.as_mut().enable();
            if this.is_ended() {
                return;
            }
            tokio::select! {
                () = ending => return,
                changed = revocations.changed() => if changed.is_err() {
                    return;
                }
            }
            let mut running: HashMap<RunningPackage, Vec<String>> = HashMap::new();
            for (session, runs) in &this.state().running {
                if let Some(package) = &runs.package {
                    let sessions = running.entry(package.clone()).or_default();
                    sessions.push(session.clone());
                }
            }
            for (package, sessions) in running {
                if this.revoked(package).await {
                    for session in sessions {
                        this.end(&session, Ended::Closed);
                    }
                }
            }
        }
    }

    /// [`AppPackages::revoked`], off the async threads.
    async fn revoked(&self, package: RunningPackage) -> bool {
        let packages = self.packages.clone();
        let checked = self
            .runtime
            .spawn_blocking(move || packages.revoked(&package));
        checked.await.unwrap_or(true)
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
                (state.sessions_of(&apps), next)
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

impl SessionShell {
    /// Runs `tell` while the session is listed, whether or not its open has
    /// answered yet.
    fn tell(&self, tell: impl FnOnce(&AppSessions)) {
        let Some(sessions) = self.sessions.upgrade() else {
            return;
        };
        let listed = sessions.state().running.contains_key(&self.session);
        if listed {
            tell(&sessions);
        }
    }
}

impl BridgeShell for SessionShell {
    fn theme(&self, reply: Box<dyn FnOnce(Option<Value>) + Send>) {
        match self.sessions.upgrade() {
            Some(sessions) => sessions.events.theme(&self.app_id, reply),
            None => reply(None),
        }
    }

    fn unauthorized(&self) {
        if let Some(sessions) = self.sessions.upgrade() {
            sessions.events.unauthorized();
        }
    }

    /// An App the user does not see would pull them out of what they do, so
    /// it is refused; one that was not shown yet may, as when it moves on at
    /// once: they just opened it. A widget has no such start, nor has an App
    /// that runs for its server alone.
    fn navigate(&self, slug: &str, route: &str) -> Navigated {
        let Some(sessions) = self.sessions.upgrade() else {
            return Navigated::Ended;
        };
        match sessions.state().leads(&self.session) {
            None => return Navigated::Ended,
            Some(false) => return Navigated::NotInFront,
            Some(true) => {}
        }
        sessions.events.navigate(&self.session, slug, route);
        Navigated::Opened
    }

    fn action_done(&self, acts: &'static Acts, request_id: &str, answer: Value) -> bool {
        self.sessions
            .upgrade()
            .is_some_and(|sessions| sessions.answered(&self.session, acts, request_id, answer))
    }

    /// Only the App itself has a place in the window to leave.
    fn fullscreen(&self, enter: bool, reply: Box<dyn FnOnce(Entered) + Send>) {
        let sessions = self.sessions.upgrade().filter(|sessions| {
            let state = sessions.state();
            let running = state.running.get(&self.session);
            running.is_some_and(|running| matches!(running.runs, Runs::App(_)))
        });
        match sessions {
            Some(sessions) => sessions.runner.fullscreen(&self.session, enter, reply),
            None if enter => reply(Err(Refused::NotInFront)),
            None => reply(Ok(())),
        }
    }

    /// An App that starts to play is in front as one that opens another is
    /// ([`Self::navigate`]).
    fn media(&self, name: &'static str, args: Value, reply: Box<dyn FnOnce(Value) + Send>) {
        let sessions = self.sessions.upgrade();
        let surface = sessions
            .as_ref()
            .and_then(|sessions| sessions.media_surface(&self.session));
        let (Some(sessions), Some(surface)) = (sessions, surface) else {
            return reply(Refusal::new("unavailable", "The App's session ended.").envelope());
        };
        let call = MediaCall {
            app_id: self.app_id.clone(),
            surface,
            name,
            args,
        };
        let directory = &sessions.account.storage;
        sessions.events.media(directory, call, reply);
    }

    /// One the user has not seen yet is not on screen, unlike in
    /// [`Self::navigate`]: a dialog would come out of nowhere.
    fn on_screen(&self) -> bool {
        self.sessions.upgrade().is_some_and(|sessions| {
            let state = sessions.state();
            state.running.contains_key(&self.session) && state.visible.contains(&self.session)
        })
    }

    fn send(&self, event: &str, data: Value) {
        self.tell(|sessions| sessions.runner.send(&self.session, event, data));
    }

    fn pick(&self, pick: Pick, reply: Box<dyn FnOnce(Picked) + Send>) {
        match self.sessions.upgrade() {
            Some(sessions) => sessions.runner.pick(&self.session, pick, reply),
            None => reply(Err(Unpicked::NotInFront)),
        }
    }

    fn open_link(&self, url: &str) -> bool {
        let sessions = self.sessions.upgrade();
        sessions.is_some_and(|sessions| sessions.events.open_link(url))
    }

    fn copy(&self, text: &str) -> bool {
        let sessions = self.sessions.upgrade();
        sessions.is_some_and(|sessions| sessions.events.copy(text))
    }

    fn share(
        &self,
        share: Share,
        wanted: Wanted,
        reply: Box<dyn FnOnce(Result<(), Unpicked>) + Send>,
    ) {
        match self.sessions.upgrade() {
            Some(sessions) => sessions.runner.share(&self.session, share, wanted, reply),
            None => reply(Err(Unpicked::NotInFront)),
        }
    }

    fn begin_share(&self) -> Option<PathBuf> {
        self.sessions.upgrade()?.events.begin_share()
    }

    fn begin_save(&self, stop: Stop) -> Option<Download> {
        self.sessions.upgrade()?.events.begin_save(stop)
    }

    fn end_save(
        &self,
        download: Download,
        name: Option<String>,
        ended: Result<(), String>,
        heard: Box<dyn FnOnce(Result<(), String>) + Send>,
    ) {
        if let Some(sessions) = self.sessions.upgrade() {
            sessions.events.end_save(download, name, ended, heard);
        }
    }

    fn stop_save(&self, id: u64) {
        if let Some(sessions) = self.sessions.upgrade() {
            sessions.events.stop_save(id);
        }
    }

    fn server(&self, call: ServerCall, reply: Box<dyn FnOnce(Value) + Send>) {
        match self.sessions.upgrade() {
            Some(sessions) => sessions.serve(&self.session, &self.app_id, call, reply),
            None => reply(session_over()),
        }
    }

    fn report(&self, report: WidgetReport) {
        self.tell(|sessions| sessions.events.widget(&self.session, report));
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
    mod actions;
    mod device;
    mod fullscreen;
    mod media;
    mod serving;

    use super::*;
    use crate::apps::device_http::net::Place;
    use crate::test_server::{Reply as Answer, StubInstance};
    use std::net::Ipv4Addr;
    use std::sync::mpsc;
    use std::time::Duration;

    /// Holds every start until the test ends it.
    #[derive(Default)]
    struct HeldRunner {
        starts: Mutex<Vec<(String, Started)>>,
        /// What each web session was for, and its first address.
        webs: Mutex<Vec<(Scope, String)>>,
        natives: Mutex<Vec<(NativeStart, Started)>>,
        stopped: Mutex<Vec<String>>,
        /// The events each session was sent.
        sent: Mutex<Vec<(String, String, Value)>>,
        drops_settle: AtomicBool,
        /// Which session entered full screen or left it, and what was to
        /// leave.
        full: Mutex<Vec<String>>,
        /// Whether some server listens, at each change.
        serves: Mutex<Vec<bool>>,
    }

    impl Runner for HeldRunner {
        fn networks(&self) -> Option<Places> {
            let here = Place::new(Ipv4Addr::LOCALHOST, Ipv4Addr::BROADCAST);
            Some(Box::new(move || vec![here]))
        }
        fn serves(&self, serves: bool) {
            self.serves.lock().unwrap().push(serves);
        }
        fn settle(&self, done: Box<dyn FnOnce() + Send>) {
            if !self.drops_settle.load(Ordering::SeqCst) {
                done();
            }
        }
        fn runtimes(&self) -> &[Runtime] {
            &[Runtime::Web, Runtime::Native]
        }
        fn start_native(&self, start: NativeStart, started: Started) {
            self.natives.lock().unwrap().push((start, started));
        }
        fn start_web(&self, start: WebStart, started: Started) {
            let mut webs = self.webs.lock().unwrap();
            webs.push((start.scope, start.page));
            self.starts.lock().unwrap().push((start.session, started));
        }
        fn stop(&self, session: &str) {
            self.stopped.lock().unwrap().push(session.to_owned());
        }
        fn attach(&self, _: &str, _: &str, reply: Box<dyn FnOnce(bool) + Send>) {
            reply(true);
        }
        fn set_ground(&self, _: &str, _: Ground) {}
        fn send(&self, session: &str, name: &str, data: Value) {
            let mut sent = self.sent.lock().unwrap();
            sent.push((session.to_owned(), name.to_owned(), data));
        }
        fn fullscreen(&self, session: &str, enter: bool, reply: Box<dyn FnOnce(Entered) + Send>) {
            let mut full = self.full.lock().unwrap();
            full.push(format!("{session} {enter}"));
            reply(if enter {
                Err(Refused::NeedsTouch)
            } else {
                Ok(())
            });
        }
        fn leave_fullscreen(&self, which: Leaves<'_>) {
            self.full.lock().unwrap().push(format!("{which:?}"));
        }
    }

    #[derive(Default)]
    struct Events {
        closed: Mutex<Vec<(String, Ended)>>,
        unauthorized: AtomicBool,
        reports: Mutex<Vec<(String, WidgetReport)>>,
        media: Mutex<Vec<String>>,
        /// The links opened and the texts copied.
        handed: Mutex<Vec<String>>,
        asks: Mutex<Vec<(u64, Asks, Answered)>>,
        unasked: Mutex<Vec<u64>>,
        servers: Mutex<Vec<Reachable>>,
        /// Runs once, right before an engine starts.
        about_to_start: Mutex<Option<Box<dyn FnOnce() + Send>>>,
    }

    impl AccountEvents for Events {
        fn closed(&self, session: &str, reason: Ended) {
            let mut closed = self.closed.lock().unwrap();
            closed.push((session.to_owned(), reason));
        }
        fn theme_ahead(&self, _: &str) {}
        fn ground(&self, _: &str, _: bool) -> Ground {
            if let Some(happens) = self.about_to_start.lock().unwrap().take() {
                happens();
            }
            Ground::default()
        }
        fn known_theme(&self, _: &str) -> Option<Value> {
            None
        }
        fn theme(&self, _: &str, reply: Box<dyn FnOnce(Option<Value>) + Send>) {
            reply(None);
        }
        fn unauthorized(&self) {
            self.unauthorized.store(true, Ordering::SeqCst);
        }
        fn navigate(&self, _: &str, _: &str, _: &str) {}
        fn widget(&self, session: &str, report: WidgetReport) {
            let mut reports = self.reports.lock().unwrap();
            reports.push((session.to_owned(), report));
        }
        fn media(&self, _: &Path, call: MediaCall, reply: Box<dyn FnOnce(Value) + Send>) {
            let mut media = self.media.lock().unwrap();
            media.push(format!("{} {} {:?}", call.app_id, call.name, call.surface));
            reply(json!({ "ok": true }));
        }
        fn open_link(&self, url: &str) -> bool {
            self.handed.lock().unwrap().push(url.to_owned());
            true
        }
        fn copy(&self, text: &str) -> bool {
            self.handed.lock().unwrap().push(text.to_owned());
            true
        }
        fn begin_share(&self) -> Option<PathBuf> {
            None
        }
        fn begin_save(&self, _: Stop) -> Option<Download> {
            None
        }
        fn end_save(
            &self,
            _: Download,
            _: Option<String>,
            _: Result<(), String>,
            _: Box<dyn FnOnce(Result<(), String>) + Send>,
        ) {
        }
        fn stop_save(&self, _: u64) {}
        fn ask(&self, question: u64, asks: Asks, answer: Answered) {
            self.asks.lock().unwrap().push((question, asks, answer));
        }
        fn unask(&self, question: u64) {
            self.unasked.lock().unwrap().push(question);
        }
        fn servers(&self, servers: &[Reachable]) {
            *self.servers.lock().unwrap() = servers.to_vec();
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
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .unwrap();
        sessions_in(tempfile::tempdir().unwrap(), stub, runtime)
    }

    /// The sessions of an engine that starts, with what the ones of before
    /// left in `dir`.
    fn sessions_in(
        dir: tempfile::TempDir,
        stub: StubInstance,
        runtime: tokio::runtime::Runtime,
    ) -> Fixture {
        let origin = stub.origin();
        let ui = Arc::new(crate::ui_packages::tests::packages(dir.path()));
        let (runner, events) = (Arc::new(HeldRunner::default()), Arc::new(Events::default()));
        let sessions = AppSessions::new(
            Account {
                origin,
                token: "t1".into(),
                storage: dir.path().join("data"),
                cache: dir.path().join("cache"),
                platform: "macos".into(),
                offered: vec![
                    catalog::MENU_BAR,
                    crate::media::CAPABILITY,
                    catalog::FULLSCREEN,
                    catalog::DEVICE_HTTP,
                    catalog::ACTIONS,
                ],
                stays: false,
                action_room: Arc::new(tokio::sync::Semaphore::new(ACTION_ENGINES)),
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

    /// The answers to two reads may come the other way round.
    #[test]
    fn an_older_answer_does_not_replace_newer_preferences() {
        let fx = fixture();
        let read = "POST /api/rpc/hatch.platform.v1.PreferenceService/GetDeskPreferences";
        let minutes = |count: u32| {
            Answer::json(
                200,
                json!({ "preferences": { "backgroundAppMinutes": count } }),
            )
        };
        let wait = |what: &str, done: &dyn Fn() -> bool| {
            let deadline = Instant::now() + Duration::from_secs(20);
            while !done() {
                assert!(Instant::now() < deadline, "{what}");
                std::thread::sleep(Duration::from_millis(10));
            }
        };
        wait("no first read", &|| fx.stub.queries(read).len() == 1);
        let now = Instant::now();
        fx.sessions.state().ledger.start("notes", now);
        let ends_after =
            |count: u64| fx.sessions.next_end() == Some(now + Duration::from_secs(count * 60));

        let gate = crate::test_server::Gate::new();
        fx.stub.route(read, minutes(1).gated(&gate));
        fx.sessions.read_preferences();
        gate.wait_reached();
        fx.stub.route(read, minutes(30));
        fx.sessions.read_preferences();
        wait("not the newer ones", &|| ends_after(30));
        gate.open();
        std::thread::sleep(Duration::from_millis(300));
        assert!(ends_after(30));
    }

    /// A runner that drops the callback has not said its engines stopped.
    #[test]
    fn a_dropped_settle_callback_is_not_a_stop() {
        let fx = fixture();
        assert!(fx.runtime.block_on(fx.sessions.settled()));
        fx.runner.drops_settle.store(true, Ordering::SeqCst);
        assert!(!fx.runtime.block_on(fx.sessions.settled()));
    }

    /// An open answered with 401 is reported to the host, as an App's own
    /// call is; another failure is not.
    #[test]
    fn a_session_refused_while_an_app_opens_is_reported() {
        for method in ["AppService/GetApp", "AuthService/CreateHandoff"] {
            for (status, refused) in [(503, false), (401, true)] {
                let fx = fixture();
                fx.stub.route(
                    &format!("POST /api/rpc/hatch.platform.v1.{method}"),
                    Answer::json(status, json!({})),
                );
                let request =
                    OpenRequest::read(&json!({ "appId": "notes", "surface": "app" })).unwrap();
                let answer = fx.runtime.block_on(fx.sessions.open(request));
                assert_eq!(answer["error"]["code"], OpenFailure::PACKAGE_UNAVAILABLE);
                assert_eq!(fx.events.unauthorized.load(Ordering::SeqCst), refused);
            }
        }
    }

    /// A running App's call answered with 401 is reported to the host;
    /// another failure is not.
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
                watch::channel(()).1,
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

    impl Fixture {
        /// Serves web App `id` and asks to open it: what the open answers.
        fn open(&self, id: &str) -> mpsc::Receiver<Value> {
            self.stub.route(
                "POST /api/rpc/hatch.platform.v1.AppService/GetApp",
                Answer::json(
                    200,
                    json!({ "resource": { "view": {
                        "id": id, "slug": id, "name": id,
                        "currentDeploymentId": "d1", "frontend": { "runtime": "web" },
                    } } }),
                ),
            );
            self.ask(json!({ "appId": id, "surface": "app" }))
        }

        /// Asks to open `request`: what the open answers.
        fn ask(&self, request: Value) -> mpsc::Receiver<Value> {
            let request = OpenRequest::read(&request).unwrap();
            let (tx, rx) = mpsc::channel();
            let sessions = self.sessions.clone();
            self.runtime.spawn(async move {
                let _ = tx.send(sessions.open(request).await);
            });
            rx
        }

        /// The one start under way, once the runner has it.
        fn start(&self) -> (String, Started) {
            let deadline = Instant::now() + Duration::from_secs(20);
            loop {
                if let Some(start) = self.runner.starts.lock().unwrap().pop() {
                    return start;
                }
                assert!(Instant::now() < deadline, "the App did not start");
                std::thread::sleep(Duration::from_millis(10));
            }
        }

        /// Asks to open placement `placement` of App `id`'s widget `todo`.
        fn widget(&self, id: &str, placement: &str) -> mpsc::Receiver<Value> {
            self.ask(json!({
                "appId": id, "surface": "widget:todo", "route": "/ignored",
                "widget": { "instanceId": placement, "units": { "w": 4, "h": 2 } },
            }))
        }

        /// Ends the next native start well: what it was given.
        fn start_native(&self) -> NativeStart {
            let deadline = Instant::now() + Duration::from_secs(20);
            loop {
                let next = self.runner.natives.lock().unwrap().pop();
                if let Some((start, started)) = next {
                    started(Ok(()));
                    return start;
                }
                assert!(Instant::now() < deadline, "nothing started");
                std::thread::sleep(Duration::from_millis(10));
            }
        }

        /// The Apps that hold a place.
        fn places(&self, ids: &[String]) -> Vec<String> {
            let state = self.sessions.state();
            let held = ids.iter().filter(|id| state.ledger.is_running(id));
            held.cloned().collect()
        }
    }

    fn answer(rx: &mpsc::Receiver<Value>) -> Value {
        rx.recv_timeout(Duration::from_secs(20)).expect("an answer")
    }

    /// A start the runner never ends gives up in time, takes no place, and
    /// what the runner made is stopped.
    #[test]
    fn a_start_that_never_ends_is_given_up() {
        let fx = fixture();
        fx.sessions.set_start_deadline(Duration::from_millis(200));
        let opened = fx.open("notes");
        let (session, _never) = fx.start();
        assert_eq!(
            answer(&opened)["error"]["code"],
            OpenFailure::PACKAGE_UNAVAILABLE
        );
        assert!(fx.runner.stopped.lock().unwrap().contains(&session));
        assert!(fx.sessions.sessions().is_empty());
        assert!(fx.places(&["notes".into()]).is_empty());
    }

    /// One off the list is stopped already: sessions made from then on may
    /// use its storage, and the runner starts them after that stop.
    #[test]
    fn what_is_off_the_list_is_stopped() {
        let fx = fixture();
        let ends: [fn(&AppSessions, &str); 2] = [
            |sessions, session| sessions.close(session),
            |sessions, session| sessions.end(session, Ended::Closed),
        ];
        for ends in ends {
            let opened = fx.open("notes");
            fx.start().1(Ok(()));
            let id = answer(&opened)["sessionId"].as_str().unwrap().to_owned();
            // What follows the removal waits for this.
            let told = fx.sessions.serving.told.lock().unwrap();
            let ending = {
                let (sessions, id) = (fx.sessions.clone(), id.clone());
                std::thread::spawn(move || ends(&sessions, &id))
            };
            let deadline = Instant::now() + Duration::from_secs(20);
            while fx.sessions.sessions().contains(&id) {
                assert!(Instant::now() < deadline, "it does not end");
                std::thread::sleep(Duration::from_millis(1));
            }
            let stopped = fx.runner.stopped.lock().unwrap().contains(&id);
            drop(told);
            ending.join().unwrap();
            assert!(stopped);
        }
    }

    /// A session that ended before its engine started starts none: its stop
    /// is over, and the account's next sessions use the same storage.
    #[test]
    fn what_ended_before_its_engine_started_starts_none() {
        let fx = fixture();
        crate::trust::tests::Keys::new().serve_app(&fx.stub, "notes", 4);
        let sessions = Arc::downgrade(&fx.sessions);
        let ends = move || sessions.upgrade().unwrap().end_all(Ended::SignedOut);
        *fx.events.about_to_start.lock().unwrap() = Some(Box::new(ends));
        let opened = fx.ask(json!({ "appId": "notes", "surface": "app" }));
        assert_eq!(
            answer(&opened)["error"]["code"],
            OpenFailure::PACKAGE_UNAVAILABLE
        );
        assert!(fx.events.about_to_start.lock().unwrap().is_none());
        assert!(fx.runner.natives.lock().unwrap().is_empty());
    }

    /// An open of an App that is starting waits for that start and answers
    /// its session; once it failed, the next open starts anew.
    #[test]
    fn an_open_of_an_app_that_is_starting_shares_the_start() {
        let fx = fixture();
        for ends_well in [false, true] {
            let first = fx.open("notes");
            let (session, started) = fx.start();
            let second = fx.open("notes");
            // Long enough for a start of its own to reach the runner.
            assert!(second.recv_timeout(Duration::from_millis(300)).is_err());
            assert!(fx.runner.starts.lock().unwrap().is_empty());
            started(if ends_well {
                Ok(())
            } else {
                Err(OpenFailure::new(OpenFailure::UNSUPPORTED_RUNTIME, "no"))
            });
            for opened in [answer(&first), answer(&second)] {
                if ends_well {
                    assert_eq!(opened["sessionId"], json!(session));
                } else {
                    assert_eq!(opened["error"]["code"], OpenFailure::UNSUPPORTED_RUNTIME);
                }
            }
        }
    }

    /// Every open of a page is a session of its own, in a view for the
    /// instance's pages; it takes a place as an App does, and at the limit
    /// the App the user came from is the last to go.
    #[test]
    fn a_page_opens_anew_each_time_and_takes_an_apps_place() {
        let fx = fixture();
        let mut apps = vec![];
        for n in 0..LIMIT {
            let opened = fx.open(&format!("app{n}"));
            let (session, started) = fx.start();
            started(Ok(()));
            answer(&opened);
            apps.push(session);
        }
        // The first App is the one the user came from.
        fx.sessions.set_visible(&HashSet::from([apps[0].clone()]));
        fx.sessions.set_visible(&HashSet::new());
        let mut pages = vec![];
        for _ in 0..2 {
            let (tx, rx) = mpsc::channel();
            let sessions = fx.sessions.clone();
            fx.runtime.spawn(async move {
                let _ = tx.send(sessions.open_page("/passkeys?x=1#y").await);
            });
            let (session, started) = fx.start();
            started(Ok(()));
            assert_eq!(answer(&rx)["sessionId"], json!(session));
            pages.push(session);
        }
        assert_ne!(pages[0], pages[1]);
        assert_eq!(fx.sessions.page_open(), None);
        let at = format!("{}/passkeys/add", fx.stub.origin());
        fx.sessions.page_at(&pages[1], &at);
        assert_eq!(fx.sessions.page_open(), None, "the UI shows none yet");
        for page in &pages {
            fx.sessions
                .attach(page, "v1", Box::new(|shown| assert!(shown)));
        }
        fx.sessions
            .page_at(&apps[0], "https://a.example.com/app/app0");
        let file = format!("{}/api/app/app0/download", fx.stub.origin());
        fx.sessions.page_at(&pages[1], &file);
        // The one opened before it, on its way out.
        fx.sessions
            .page_at(&pages[0], &format!("{}/passkeys/more", fx.stub.origin()));
        // With the window closed too: none of them is on screen.
        assert_eq!(fx.sessions.page_open(), Some(at));
        fx.sessions.end(&pages[0], Ended::Closed);
        fx.sessions.end(&pages[1], Ended::Closed);
        assert_eq!(fx.sessions.page_open(), None);
        let webs = fx.runner.webs.lock().unwrap();
        let page = (Scope::Pages, format!("{}/passkeys?x=1#y", fx.stub.origin()));
        assert_eq!(webs[LIMIT..], [page.clone(), page]);
        assert!(matches!(webs[0].0, Scope::App { .. }));
        assert_eq!(
            *fx.events.closed.lock().unwrap(),
            [
                (apps[1].clone(), Ended::Evicted),
                (apps[2].clone(), Ended::Evicted),
                (pages[0].clone(), Ended::Closed),
                (pages[1].clone(), Ended::Closed)
            ]
        );
        assert!(fx.sessions.sessions().contains(&apps[0]));
    }

    /// At the limit an App ends for another only once that one runs: one
    /// that does not start costs no session.
    #[test]
    fn an_app_ends_for_another_only_once_that_one_started() {
        let fx = fixture();
        let apps: Vec<String> = (0..LIMIT).map(|n| format!("app{n}")).collect();
        let mut first = String::new();
        for id in &apps {
            let opened = fx.open(id);
            let (session, started) = fx.start();
            started(Ok(()));
            assert_eq!(answer(&opened)["sessionId"], json!(session));
            if first.is_empty() {
                first = session;
            }
        }
        for ends_well in [false, true] {
            let opened = fx.open("notes");
            let (_, started) = fx.start();
            assert_eq!(fx.places(&apps), apps);
            assert!(fx.events.closed.lock().unwrap().is_empty());
            started(if ends_well {
                Ok(())
            } else {
                Err(OpenFailure::new(OpenFailure::PACKAGE_UNAVAILABLE, "no"))
            });
            assert_eq!(answer(&opened)["sessionId"].is_string(), ends_well);
            if !ends_well {
                assert!(fx.events.closed.lock().unwrap().is_empty());
            }
        }
        assert_eq!(
            *fx.events.closed.lock().unwrap(),
            [(first.clone(), Ended::Evicted)]
        );
        assert!(fx.runner.stopped.lock().unwrap().contains(&first));
        assert_eq!(fx.places(&apps), apps[1..]);
        assert_eq!(fx.sessions.sessions().len(), LIMIT);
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
        let again = OpenRequest::read(&json!({ "appId": "notes", "surface": "app" })).unwrap();
        let answer = runtime.block_on(sessions.open(again));
        assert_eq!(answer["error"]["code"], OpenFailure::PACKAGE_UNAVAILABLE);
    }

    /// The Desk's widgets run beside the Apps: one session and one storage
    /// per placement, a limit of their own, and no end of an App ends one.
    #[test]
    fn widgets_run_apart_from_the_apps_and_from_each_other() {
        let fx = fixture();
        let keys = crate::trust::tests::Keys::new();
        keys.serve_app(&fx.stub, "notes", 4);
        let session = |answer: Value| answer["sessionId"].as_str().expect("runs").to_owned();
        let opened = fx.ask(json!({ "appId": "notes", "surface": "app", "route": "/a" }));
        let started = fx.start_native();
        let app = session(answer(&opened));
        assert_eq!(started.heap_bytes, NATIVE_HEAP_BYTES);
        assert_eq!(started.params["route"], "/a");
        assert!(!started.params.contains_key("surface"));
        assert_eq!(
            started.calls,
            [&catalog::HOST_CALLS[..], &DEVICE_CALLS].concat()
        );
        let app_storage = started.storage;

        // As many as run at once, all asked for together.
        let asked: Vec<_> = (0..WIDGET_LIMIT)
            .map(|n| fx.widget("notes", &format!("p{n}")))
            .collect();
        // The first is asked for twice: the two share one session.
        let again = fx.widget("notes", "p0");
        let mut storages = HashSet::new();
        for _ in 0..WIDGET_LIMIT {
            let start = fx.start_native();
            assert_eq!(start.heap_bytes, WIDGET_HEAP_BYTES);
            assert_eq!(start.params["surface"], "widget:todo");
            assert_eq!(start.params["units"], json!({ "w": 4, "h": 2 }));
            assert_eq!(start.params["route"], "");
            let host = start.grant["host"].as_array().unwrap();
            for call in catalog::WIDGET_HOST_CALLS {
                assert!(start.calls.contains(&call) && host.contains(&json!(call)));
            }
            storages.insert(start.storage);
        }
        assert_eq!(storages.len(), WIDGET_LIMIT);
        // Inside the account's directory, which a sign-out moves aside.
        let account = app_storage.parent().unwrap();
        assert!(storages.iter().all(|s| s.starts_with(account)));
        assert!(storages.iter().all(|s| !s.starts_with(&app_storage)));
        let widgets: Vec<String> = asked.iter().map(|rx| session(answer(rx))).collect();
        assert_eq!(session(answer(&again)), widgets[0]);

        let refused = answer(&fx.widget("notes", "more"));
        assert_eq!(refused["error"]["code"], OpenFailure::TOO_MANY);
        // Apps still open, and one that takes another's place, or whose
        // time off screen ran out, takes no widget with it. A widget on
        // screen does not put its App there.
        fx.sessions.set_visible(&widgets.iter().cloned().collect());
        for n in 1..=LIMIT {
            let opened = fx.open(&format!("app{n}"));
            fx.start().1(Ok(()));
            session(answer(&opened));
        }
        assert_eq!(
            *fx.events.closed.lock().unwrap(),
            [(app.clone(), Ended::Evicted)]
        );
        keys.serve_app(&fx.stub, "notes", 4);
        let opened = fx.ask(json!({ "appId": "notes", "surface": "app" }));
        fx.start_native();
        let app = session(answer(&opened));
        fx.sessions.close(&widgets[0]);
        assert_eq!(fx.places(&["notes".into()]), ["notes"]);
        fx.sessions.end(&app, Ended::Closed);
        let running = fx.sessions.sessions();
        assert!(widgets[1..].iter().all(|w| running.contains(w)));

        // The one closed left room; opens that fail take none, and a web
        // App's widget is the platform UI's to show.
        fx.stub.route(
            "POST /api/rpc/hatch.platform.v1.AppService/GetApp",
            Answer::json(
                200,
                json!({ "resource": { "view": {
                    "id": "site", "slug": "site", "name": "Site",
                    "currentDeploymentId": "d1", "frontend": { "runtime": "web" },
                } } }),
            ),
        );
        let handoffs = || {
            let requests = fx.stub.requests();
            requests
                .iter()
                .filter(|r| r.ends_with("CreateHandoff"))
                .count()
        };
        let before = handoffs();
        for _ in 0..2 {
            let refused = answer(&fx.widget("site", "web"));
            assert_eq!(refused["error"]["code"], OpenFailure::UNSUPPORTED_RUNTIME);
        }
        assert_eq!(handoffs(), before);
        keys.serve_app(&fx.stub, "notes", 4);
        let opened = fx.widget("notes", "more");
        fx.start_native();
        session(answer(&opened));
    }

    /// A list that names a package ends the App and the widgets that run
    /// it, and no other, as soon as another App's open brings it.
    #[test]
    fn a_revoked_package_ends_the_sessions_that_run_it() {
        let fx = fixture();
        let keys = crate::trust::tests::Keys::new();
        let session = |answer: Value| answer["sessionId"].as_str().expect("runs").to_owned();
        let trust = |sequence, named: &[&str]| {
            let root = &keys.trust(None).roots[0];
            let list = keys.revoke(sequence, named).to_json();
            let trust = json!({ "trust": {
                "initialized": true,
                "roots": [{ "keyId": root.key_id, "publicKey": root.public_key }],
                "revocations": { "signed": list },
            } });
            fx.stub.route(
                "POST /api/rpc/hatch.platform.v1.AppService/GetAppRuntimeTrust",
                Answer::json(200, trust),
            );
        };
        let ask = |id: &str| fx.ask(json!({ "appId": id, "surface": "app" }));
        // Opens it with that list in force.
        let open = |id: &str, build, sequence, named: &[&str]| {
            keys.serve_app(&fx.stub, id, build);
            trust(sequence, named);
            let opened = ask(id);
            fx.start_native();
            session(answer(&opened))
        };
        let identity = |id: &str| {
            let file = fx._dir.path().join(format!("packages/{id}/4.nshpkg"));
            nsh_package::identity(&std::fs::read(file).unwrap()).unwrap()
        };
        let closed = || fx.events.closed.lock().unwrap().clone();

        let notes = open("notes", 4, 1, &[]);
        let opened = fx.widget("notes", "p1");
        fx.start_native();
        let widget = session(answer(&opened));
        let other = open("other", 4, 2, &["00"]);
        // Two lists since, and none names it.
        std::thread::sleep(Duration::from_millis(200));
        assert_eq!(closed(), []);

        // One that is starting ends unheard, and its open fails.
        keys.serve_app(&fx.stub, "slow", 4);
        trust(3, &[]);
        let slow = ask("slow");
        let deadline = Instant::now() + Duration::from_secs(20);
        let (start, started) = loop {
            if let Some(start) = fx.runner.natives.lock().unwrap().pop() {
                break start;
            }
            assert!(Instant::now() < deadline, "nothing started");
            std::thread::sleep(Duration::from_millis(10));
        };
        let (first, second) = (identity("notes"), identity("slow"));
        let third = open("third", 4, 4, &[&first, &second]);
        while closed().len() < 2 || !fx.runner.stopped.lock().unwrap().contains(&start.session) {
            assert!(Instant::now() < deadline, "{:?}", closed());
            std::thread::sleep(Duration::from_millis(10));
        }
        started(Ok(()));
        let refused = answer(&slow);
        assert_eq!(
            refused["error"]["code"],
            OpenFailure::PACKAGE_UNAVAILABLE,
            "{refused}"
        );
        let mut ended = closed();
        ended.sort_by(|a, b| a.0.cmp(&b.0));
        let mut expected = [(notes, Ended::Closed), (widget, Ended::Closed)];
        expected.sort_by(|a, b| a.0.cmp(&b.0));
        assert_eq!(ended, expected);
        let mut runs = fx.sessions.sessions();
        runs.sort();
        let mut expected = [other, third];
        expected.sort();
        assert_eq!(runs, expected);

        // Opened again, it runs a package the list does not name.
        let again = open("notes", 5, 4, &[&first, &second]);
        assert_eq!(fx.sessions.sessions().len(), 3);
        // A dropped root takes back what it signed.
        crate::trust::tests::Keys::new().serve_app(&fx.stub, "new", 4);
        let opened = ask("new");
        fx.start_native();
        let new = session(answer(&opened));
        while fx.sessions.sessions() != [new.clone()] {
            assert!(Instant::now() < deadline, "{:?}", closed());
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(closed().contains(&(again, Ended::Closed)));
    }

    /// A widget may say it started before its open has answered: the UI
    /// keeps what it hears until then.
    #[test]
    fn a_widget_that_starts_before_its_open_answers_is_heard() {
        let fx = fixture();
        crate::trust::tests::Keys::new().serve_app(&fx.stub, "notes", 4);
        let opened = fx.widget("notes", "p1");
        let deadline = Instant::now() + Duration::from_secs(20);
        let (start, started) = loop {
            if let Some(start) = fx.runner.natives.lock().unwrap().pop() {
                break start;
            }
            assert!(Instant::now() < deadline, "nothing started");
            std::thread::sleep(Duration::from_millis(10));
        };
        start
            .bridge
            .call("hatch.theme.get", &Value::Null, Box::new(|_| {}));
        assert_eq!(
            *fx.events.reports.lock().unwrap(),
            [(start.session.clone(), WidgetReport::Started)]
        );
        started(Ok(()));
        assert_eq!(answer(&opened)["sessionId"], json!(start.session));
    }
}
