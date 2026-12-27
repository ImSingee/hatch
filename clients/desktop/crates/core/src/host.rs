//! The host side of the platform UI's contract: which engine runs, what
//! each engine may ask, the instance picker's calls, device sign-in, sign-out
//! and the switches between engines (`docs/platform-ui-host.md`).
//!
//! The platform layer ([`Shell`]) starts and stops engines and talks to the
//! system; this module decides. An engine's role is fixed by how the host
//! started it ([`Role`]), never by what it asks or which copy it runs: only
//! the engine started as the picker gets the picker's calls, and a signed-in
//! engine gets the session of its own instance alone ("One instance per
//! engine").

mod announcements;
mod downloads;
mod fullscreen;
mod links;
pub(crate) mod media;
mod menu;
mod menu_bar;
mod notifications;
mod serving;
mod standalone;
mod updates;
use downloads::Heard;
pub use downloads::{Download, Stop};
pub use links::{Agreed, Question};
pub use menu::MenuCommand;
pub use menu_bar::MenuBar;
pub use serving::ConsentQuestion;
pub use updates::{Ending, UpdateItem};

use self::media::MediaCall;

use crate::applications::Applications;
use crate::apps::bridge::{MAX_REQUEST_ID, WidgetReport};
use crate::apps::consent::{Answer, Answered};
use crate::apps::sessions::{
    Account, AccountEvents, AppSessions, Asks, Ended, Leaves, Reachable, Runner,
};
use crate::apps::{
    OpenFailure, OpenRequest, Runtime, WidgetUnits, data as app_data, packages::AppPackages,
};
use crate::contract::*;
use crate::downloads::Folders;
use crate::ground::Ground;
use crate::instance::{BeginError, Instances, MAX_SIGN_IN, Poll, Probe, StatusError, User};
use crate::links::Link;
use crate::media::center::Player;
use crate::menu_bar::MenuBarItem;
use crate::notices::{Followed, Notice, Withdraw};
use crate::origin::instance_origin;
use crate::pages;
use crate::standalone::StandaloneApp;
use crate::store::{InstanceStore, Session};
use crate::ui_package::PackageInfo;
use crate::ui_packages::{ChosenPackage, InstanceSource, PlatformUiPackages, Refreshed};
use crate::updates::Updates;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, Weak};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::Notify;

/// How long a sign-out or a removal waits for the instance to revoke the
/// session: less than the UI waits for the answer (30 seconds).
pub const REVOKE_DEADLINE: Duration = Duration::from_secs(20);
/// How long a sign-out takes in all, clearly less than the UI waits: what
/// the engines took to stop comes off the wait for the instance.
const SIGN_OUT_DEADLINE: Duration = Duration::from_secs(25);
/// The foreground session check runs at most this often.
const FOREGROUND_CHECK_GAP: Duration = Duration::from_secs(15);
/// What a slow-down adds to the polling interval.
const SLOW_DOWN: Duration = Duration::from_secs(5);
/// A failed package and trust check is tried again this long after, then
/// twice as long each time, at most [`LONGEST_RETRY`] ("Revocation").
const FIRST_RETRY: Duration = Duration::from_secs(5);
const LONGEST_RETRY: Duration = Duration::from_secs(60);
/// How long the instance's package has to call `hello` before the host
/// counts it as failed to start ("Fallback").
pub const START_TIMEOUT: Duration = Duration::from_secs(20);

/// How long a sign-out begun `spent` ago waits for the instance to revoke
/// the session: what is left of `whole`, and always a little.
fn revoke_deadline(whole: Duration, spent: Duration) -> Duration {
    whole
        .saturating_sub(spent)
        .clamp(whole / 5, REVOKE_DEADLINE)
}

/// Whether an engine is sent a theme that is the one it has.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Tell {
    Always,
    IfChanged,
}

/// What an engine was started for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Role {
    /// The built-in copy with no session: the instance picker.
    Picker,
    /// The platform UI of one instance, signed in.
    SignedIn { origin: String },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct EngineId(pub u64);

/// An engine the host asks the platform layer to start.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EngineStart {
    pub id: EngineId,
    pub role: Role,
    /// For a signed-in engine, the name of its instance's storage
    /// ([`InstanceStore::storage`]); `None` for the picker.
    pub storage: Option<String>,
    /// The instance's package, verified, when the engine runs it; `None`
    /// for the built-in copy, which the picker always runs.
    pub package: Option<Arc<ChosenPackage>>,
}

/// The platform layer: engines, windows and the system.
pub trait Shell: Send + Sync + 'static {
    /// Stops the engine running now, if any, and starts `start`'s. Called
    /// after the call that caused the switch was answered, in the order of
    /// the engines' ids, while the host holds its state: it must not call
    /// the host back, and hands the work to the platform layer's UI thread.
    fn start_engine(&self, start: EngineStart);
    /// Sends event `name` to `engine`, if it still runs. It must not call the
    /// host back, which may hold its state.
    fn send(&self, engine: EngineId, name: &str, data: Value);
    /// Draws the window's own parts (the title bar) on `ground`, the one the
    /// engine shown is drawn on. Called in the order of the changes while the
    /// host holds its state: it must not call the host back.
    fn show_ground(&self, ground: Ground);
    /// Opens `url` in the system's browser (or mail, phone) app.
    fn open_url(&self, url: &str) -> bool;
    /// Puts `text` on the clipboard, in place of what is there; whether it
    /// is there now. Called on the platform layer's UI thread.
    fn copy(&self, text: &str) -> bool;
    /// Shows `question` in a dialog of the app, and answers whether the
    /// user agreed (`false` when nothing could show). It must not wait for
    /// the answer.
    fn ask(&self, question: Question, answer: Agreed);
    /// Asks the user whether they allow an App something, in a dialog of the
    /// app: an App says when, so no key and no click counts that they may
    /// have meant for the App. It must not wait for the answer. `id` is this
    /// question's alone.
    fn ask_consent(&self, _id: u64, _question: ConsentQuestion, answer: Answered) {
        answer(Answer::Unanswered);
    }
    /// The languages the user prefers on this device, best first.
    fn languages(&self) -> Vec<String> {
        Vec::new()
    }
    /// The question `id` of [`Self::ask_consent`] goes away unanswered, if it
    /// still shows: another one may by now.
    fn unask_consent(&self, _id: u64) {}
    /// Deletes what the host kept under a removed instance's storage name
    /// ([`EngineStart::storage`]): the platform UI's storage. The list no
    /// longer names it, so what stays is deleted at the next start. (The
    /// host forgets the instance's packages and trust itself.)
    fn forget_instance(&self, storage: &str);
    /// Marks `file` as one from the network, so the system checks what it
    /// opens. It is not in the Downloads folder under its name yet.
    fn mark_download(&self, file: &Path);
    /// A download is in the Downloads folder, as `file`: the system hears of
    /// it, as of a browser's.
    fn downloaded(&self, file: &Path);
    /// Shows `notice` in the system's notifications, in place of one of the
    /// same notification, asking the user's permission if nobody did yet. A
    /// press of it comes back as [`Host::notice_pressed`], also in a later
    /// run. Called, as [`Self::withdraw`] is, in the order of the changes
    /// while the host holds its state: it must not call the host back.
    fn notify(&self, notice: Notice);
    /// Takes away the notices `which` names, those of earlier runs and
    /// those that still wait for the permission included.
    fn withdraw(&self, which: Withdraw);
    /// Draws `items` in the menu bar, in place of all it drew before: an
    /// item of the same place is changed where it is, also while its menu is
    /// open. A press comes back as [`Host::menu_bar_pressed`], and an item
    /// the user dragged out as [`Host::set_menu_bar_item`]. Called in the
    /// order of the changes while the host holds its state: it must not call
    /// the host back.
    fn show_menu_bar(&self, items: Vec<MenuBarItem>);
    /// Hands a `hatch:` link to the Hatch this application of one App
    /// belongs to, starting it if it does not run; whether it was told.
    fn open_in_hatch(&self, link: &str) -> bool;
    /// Brings the app's window to the front, from behind the browser the
    /// user signed in with.
    fn come_forward(&self);
    /// Quits the app, as the user would from its menu. It must not wait for
    /// that.
    fn quit(&self);
}

/// The answer to a call: a value, or a refusal with its message.
pub type Reply = Box<dyn FnOnce(Result<Value, String>) + Send>;

/// The instances' copies of the platform UI ("The instance's package").
pub struct UiPackages {
    pub cache: Arc<PlatformUiPackages>,
    /// [`START_TIMEOUT`], shorter in tests.
    pub start_timeout: Duration,
}

/// What the host runs Apps with, where the platform runs
/// them; without it `hello` lists no App capability and every App call is
/// refused.
pub struct HostApps {
    pub runner: Arc<dyn Runner>,
    /// What Apps save ([`app_data`]): `<instance storage>/accounts/...`.
    pub data: PathBuf,
    /// The instances' App packages: `<instance storage>/<App id>/` each.
    pub packages: PathBuf,
}

/// How the host names itself in `hello`.
#[derive(Debug, Clone)]
pub struct HostInfo {
    pub name: String,
    pub version: String,
    pub platform: String,
    /// Whether the system hands this app `hatch:` links.
    pub links: bool,
    /// Whether [`Shell::notify`] shows anything: the host then follows the
    /// signed-in instance's notifications.
    pub notifications: bool,
    /// The one App this process is the application of
    /// (`host/standalone.rs`); `None` for Hatch itself.
    pub app: Option<StandaloneApp>,
}

/// A cancellation a sleeping task wakes up for.
#[derive(Default)]
struct Cancel {
    cancelled: AtomicBool,
    notify: Notify,
}

impl Cancel {
    fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        self.notify.notify_waiters();
    }
    fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }
    /// Returns once cancelled.
    async fn cancelled(&self) {
        let notified = self.notify.notified();
        if self.is_cancelled() {
            return;
        }
        notified.await;
    }
    /// Sleeps `duration` unless cancelled first; whether it was cancelled.
    async fn sleep(&self, duration: Duration) -> bool {
        let notified = self.notify.notified();
        if self.is_cancelled() {
            return true;
        }
        tokio::select! {
            _ = tokio::time::sleep(duration) => self.is_cancelled(),
            _ = notified => true,
        }
    }
}

/// The background checks of a signed-in engine's package and trust: ended
/// with the engine, asked for again at once by `nudge`.
#[derive(Default)]
struct Checks {
    cancel: Cancel,
    nudge: Notify,
    /// The network changed: a connection made before may be dead without
    /// having ended.
    network: Notify,
}

struct Attempt {
    id: String,
    origin: String,
    cancel: Arc<Cancel>,
}

struct State {
    store: InstanceStore,
    engine: Option<(EngineId, Role)>,
    next_engine: u64,
    attempt: Option<Attempt>,
    next_attempt: u64,
    /// The theme of the signed-in instance, once read: its origin, the
    /// session it was read with, and the theme.
    theme: Option<(String, String, Value)>,
    /// Theme reads begun, and the latest of them whose theme was kept: an
    /// older read that ends later is neither kept nor sent.
    theme_reads: u64,
    theme_kept: u64,
    last_check: Option<Instant>,
    /// Tokens refused this run, so a refusal is acted on once.
    refused: Vec<String>,
    /// Tokens the instance is being asked about.
    asking: Vec<String>,
    /// The instance's package the engine runs (`None`: the built-in copy).
    running: Option<PackageInfo>,
    /// The engine whose package has not called `hello` yet.
    watch: Option<EngineId>,
    /// The engine that said `hello`, while it runs: events reach its UI.
    listening: Option<EngineId>,
    /// The contract minor that UI said in `hello`.
    ui_minor: Option<u64>,
    opens: links::Opens,
    /// In an application of one App: the slug the UI last opened it under.
    app_slug: Option<String>,
    /// The one it had in the run before.
    last_slug: Option<String>,
    /// The link the App got under a slug it had before, until the UI said
    /// the one it has now.
    guessed: Option<Link>,
    files: downloads::Running,
    update: updates::Update,
    announced: announcements::Announced,
    /// The checks of the signed-in engine's package and trust.
    checks: Option<Arc<Checks>>,
    /// The signed-in engine's follower of the notifications.
    follower: Option<Arc<Checks>>,
    /// What was shown of each instance's notifications, by origin, while
    /// the user stays signed in there.
    followed: HashMap<String, Followed>,
    bar: menu_bar::Bar,
    /// [`notifications::SETTLE`], shorter in tests.
    settle: Duration,
    /// The App sessions of the signed-in engine, once it opened one.
    apps: Option<(EngineId, Arc<AppSessions>)>,
    /// An App is full screen: it covers the platform UI.
    covered: bool,
    /// The instance a sign-out is under way for: until it forgot the
    /// token, no engine gets the session, and no sign-in to it and no App
    /// open begins ("Signing out").
    signing_out: Option<String>,
    /// [`SIGN_OUT_DEADLINE`], shorter in tests.
    sign_out_deadline: Duration,
}

impl State {
    /// In an application of one App: the slug the App has, as far as known.
    fn slug_now(&self) -> Option<&str> {
        self.app_slug.as_deref().or(self.last_slug.as_deref())
    }
}

pub struct Host<S: Shell> {
    shell: S,
    instances: Instances,
    runtime: tokio::runtime::Handle,
    info: HostInfo,
    packages: Option<UiPackages>,
    apps: OnceLock<HostApps>,
    downloads: OnceLock<Folders>,
    /// The applications of one App, and the turn to change them.
    applications: OnceLock<Arc<dyn Applications>>,
    changing: Arc<Mutex<()>>,
    /// In an application of one App: the file with its `last_slug`.
    slug_file: OnceLock<PathBuf>,
    /// The Apps' items in the menu bar, and the turn to look which of them
    /// the applications draw.
    menu_bar: OnceLock<MenuBar>,
    /// Runs jobs on the player of the Apps' sound and video.
    media: OnceLock<Arc<dyn Player>>,
    looking: Mutex<()>,
    updates: OnceLock<Arc<Updates>>,
    announcements: OnceLock<Arc<crate::announcements::Source>>,
    /// The window came into view, or a dialog of the host ended: the next
    /// one may show.
    settled: Notify,
    state: Mutex<State>,
}

pub(crate) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or_default()
}

pub(crate) fn random_id() -> String {
    let mut bytes = [0u8; 9];
    getrandom::fill(&mut bytes).expect("the system has randomness");
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn error(code: &str, message: &str) -> Value {
    json!({ "error": { "code": code, "message": message } })
}

fn listed(entry: crate::store::Listed) -> Value {
    json!({
        "origin": entry.origin,
        "user": entry.user.as_ref().map(User::to_json),
        "expired": entry.expired,
    })
}

/// Why an approved sign-in was not kept.
enum NotKept {
    /// Its time ran out.
    Late,
    /// The list or the credential store refused it.
    Unsaved(String),
}

/// The contract minor the UI says in `hello`.
fn ui_minor(data: &Value) -> Option<u64> {
    data.pointer("/contract/minor").and_then(Value::as_u64)
}

fn origin_of(data: &Value) -> Option<String> {
    data.get("origin")
        .and_then(Value::as_str)
        .and_then(instance_origin)
}

impl<S: Shell> Host<S> {
    pub fn new(
        shell: S,
        instances: Instances,
        runtime: tokio::runtime::Handle,
        store: InstanceStore,
        info: HostInfo,
        packages: Option<UiPackages>,
    ) -> Arc<Self> {
        Arc::new(Self {
            shell,
            instances,
            runtime,
            info,
            packages,
            apps: OnceLock::new(),
            downloads: OnceLock::new(),
            applications: OnceLock::new(),
            changing: Arc::default(),
            slug_file: OnceLock::new(),
            menu_bar: OnceLock::new(),
            media: OnceLock::new(),
            looking: Mutex::default(),
            updates: OnceLock::new(),
            announcements: OnceLock::new(),
            settled: Notify::new(),
            state: Mutex::new(State {
                store,
                engine: None,
                next_engine: 0,
                attempt: None,
                next_attempt: 0,
                theme: None,
                theme_reads: 0,
                theme_kept: 0,
                last_check: None,
                refused: Vec::new(),
                asking: Vec::new(),
                running: None,
                watch: None,
                listening: None,
                ui_minor: None,
                opens: links::Opens::default(),
                app_slug: None,
                last_slug: None,
                guessed: None,
                files: downloads::Running::default(),
                update: updates::Update::default(),
                announced: announcements::Announced::default(),
                checks: None,
                follower: None,
                followed: HashMap::new(),
                bar: menu_bar::Bar::default(),
                settle: notifications::SETTLE,
                apps: None,
                covered: false,
                signing_out: None,
                sign_out_deadline: SIGN_OUT_DEADLINE,
            }),
        })
    }

    /// Runs Apps with `apps` from now on: set once, before [`Self::launch`]
    /// (the platform's runner may need the host first). Only with the
    /// instances' packages, whose trust stores the Apps' packages share.
    pub fn serve_apps(&self, apps: HostApps) {
        if self.packages.is_some() {
            let _ = self.apps.set(apps);
        }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn shell(&self) -> &S {
        &self.shell
    }

    /// The role of `engine`, while it is the one running.
    pub fn role(&self, engine: EngineId) -> Option<Role> {
        match &self.state().engine {
            Some((id, role)) if *id == engine => Some(role.clone()),
            _ => None,
        }
    }

    /// The engine running now.
    pub fn current(&self) -> Option<(EngineId, Role)> {
        self.state().engine.clone()
    }

    /// The language the user picked, as the UI last posted it: kept while
    /// anyone is signed in to a saved instance.
    pub fn language(&self) -> Option<String> {
        self.state().store.language().map(str::to_owned)
    }

    /// Starts the first engine: the instance used last when its session
    /// lives, else the picker. Asks the credential store first, without
    /// the lock: it may wait on the user (the Keychain's "allow access"
    /// prompt), and the window and the foreground check must not wait with
    /// it. The platform calls this off its UI thread, once the window
    /// shows.
    pub fn launch(self: &Arc<Self>) {
        let startup = self.state().store.startup();
        let started = startup.run();
        let role = {
            let mut state = self.state();
            state.store.finish_startup(started);
            if let Some(apps) = self.apps.get() {
                // A sign-out that stopped before it moved the Apps' data
                // aside: the list says signed out, so it goes now.
                for (origin, storage) in state.store.signed_out_storages() {
                    if let Err(why) = app_data::move_aside(&apps.data, &storage) {
                        log::warn!("hatch: {why}");
                        state.store.renew_app_storage(&origin);
                    }
                }
                // What one that could not move it left behind.
                let left = state.store.left_app_storages();
                let left: Vec<_> = left.iter().map(|name| apps.data.join(name)).collect();
                let data = apps.data.clone();
                self.runtime.spawn_blocking(move || {
                    for left in left {
                        app_data::delete(&left);
                    }
                    app_data::delete_forgotten(&data);
                });
            }
            // Only what the read found: asking again here would wait on
            // the user under the lock.
            match state.store.current().map(str::to_owned) {
                Some(origin) if state.store.has_read_session(&origin) => Role::SignedIn { origin },
                _ => Role::Picker,
            }
        };
        self.start(role);
        self.finish_sign_outs();
        self.open_early();
        self.follow_updates();
        self.follow_announcements();
    }

    /// Asks the instances to revoke the sessions of sign-outs that stopped
    /// before they did, once each: whatever they answer, this device keeps
    /// the session no longer.
    fn finish_sign_outs(self: &Arc<Self>) {
        for (unrevoked, read) in self.state().store.unrevoked() {
            let host = self.clone();
            self.runtime.spawn(async move {
                // The read may wait on the user.
                let token = host.runtime.spawn_blocking(move || read.run()).await;
                if let Ok(Some(token)) = token {
                    let origin = unrevoked.origin();
                    if !host.instances.revoke(origin, &token, REVOKE_DEADLINE).await {
                        log::warn!("hatch: {origin} did not revoke the session signed out of");
                    }
                }
                host.state().store.finish_revoke(&unrevoked);
            });
        }
    }

    /// Stops the running engine and starts one for `role`.
    fn start(self: &Arc<Self>, role: Role) {
        self.start_from(None, role);
    }

    /// [`Self::start`], if `from` is still the engine running (`None`:
    /// whichever runs); whether it started.
    fn start_from(self: &Arc<Self>, from: Option<EngineId>, role: Role) -> bool {
        self.start_locked(&mut self.state(), from, role)
    }

    /// [`Self::start_from`] under a lock the caller holds, so what it
    /// checked still holds when the engine starts.
    fn start_locked(
        self: &Arc<Self>,
        state: &mut State,
        from: Option<EngineId>,
        role: Role,
    ) -> bool {
        // The shell hears of the start under the same lock that numbered
        // it, so starts reach it in the order the host made them.
        {
            if from.is_some_and(|from| state.engine.as_ref().map(|(id, _)| *id) != Some(from)) {
                return false;
            }
            // An engine rebuilt while its instance signs out (a refresh
            // that found the package revoked) starts the picker: the
            // sign-out's own start would no longer find the engine it
            // replaces.
            let role = match role {
                Role::SignedIn { origin } if state.signing_out.as_deref() == Some(&origin) => {
                    Role::Picker
                }
                role => role,
            };
            let storage = match &role {
                Role::Picker => None,
                Role::SignedIn { origin } => match state.store.storage(origin) {
                    Some(storage) => Some(storage),
                    None => {
                        log::warn!("hatch: {origin} is not saved, and does not start");
                        return false;
                    }
                },
            };
            state.next_engine += 1;
            let id = EngineId(state.next_engine);
            // A sign-in belongs to the picker that began it.
            if let Some(attempt) = state.attempt.take() {
                attempt.cancel.cancel();
            }
            if !matches!(&role, Role::SignedIn { origin } if state.theme.as_ref().is_some_and(|(o, _, _)| o == origin))
            {
                state.theme = None;
            }
            let ground = state.theme.as_ref().map(|(_, _, theme)| Ground::of(theme));
            self.shell.show_ground(ground.unwrap_or_default());
            // The instance's package if one on this device passes every
            // check, else the built-in copy: the network is not waited for.
            let package = match (&storage, &self.packages) {
                // An instance's copy may be one that shows the Desk
                // whatever the host says.
                (Some(storage), Some(packages)) if self.info.app.is_none() => {
                    packages.cache.choose(storage)
                }
                _ => None,
            };
            for checks in [state.checks.take(), state.follower.take()]
                .into_iter()
                .flatten()
            {
                checks.cancel.cancel();
            }
            // Every App session ends with the engine that opened them.
            if let Some((_, sessions)) = state.apps.take() {
                sessions.end_all(Ended::SignedOut);
            }
            state.running = package.as_ref().map(|chosen| chosen.info.clone());
            state.watch = package.is_some().then_some(id);
            state.listening = None;
            state.ui_minor = None;
            state.covered = false;
            state.announced.engine = None;
            if role == Role::Picker {
                state.opens.left_instance();
            }
            state.engine = Some((id, role.clone()));
            self.show_menu_bar(state);
            match &package {
                Some(chosen) => log::info!(
                    "hatch: engine {} starts {:?} on the instance's platform UI {}",
                    id.0,
                    role,
                    chosen.info.version
                ),
                None => log::info!("hatch: engine {} starts {:?}", id.0, role),
            }
            self.shell.start_engine(EngineStart {
                id,
                role: role.clone(),
                storage: storage.clone(),
                package: package.clone(),
            });
            if let Role::SignedIn { origin } = &role {
                self.follow_events(state, id, origin);
            }
            // Each open of an App brings the trust it is checked with.
            if self.info.app.is_none()
                && let (Role::SignedIn { origin }, Some(storage), Some(packages)) =
                    (role, storage, &self.packages)
            {
                let checks = Arc::new(Checks::default());
                state.checks = Some(checks.clone());
                if package.is_some() {
                    let host = self.clone();
                    let (checks, timeout) = (checks.clone(), packages.start_timeout);
                    self.runtime.spawn(async move {
                        if !checks.cancel.sleep(timeout).await {
                            host.package_failed(id, "it did not call hello in time");
                        }
                    });
                }
                self.runtime
                    .spawn(self.clone().check_packages(id, origin, storage, checks));
            }
        }
        true
    }

    // ---- the instance's package ----

    /// Checks the instance's package and trust while `engine` runs: at once,
    /// again [`FIRST_RETRY`] after a check that failed and then at most
    /// [`LONGEST_RETRY`] apart, and at once when nudged ([`Self::foreground`],
    /// [`Self::network_changed`]).
    /// A newer package runs from the next start; a revocation of the
    /// package that runs restarts the engine at once.
    async fn check_packages(
        self: Arc<Self>,
        engine: EngineId,
        origin: String,
        storage: String,
        checks: Arc<Checks>,
    ) {
        let mut delay = FIRST_RETRY;
        loop {
            // A switch wins over a check that ends at the same time: what
            // the check would write belongs to an engine that stopped.
            let reached = tokio::select! {
                biased;
                _ = checks.cancel.cancelled() => return,
                reached = self.check_packages_once(engine, &origin, &storage) => reached,
            };
            let wait = if reached {
                delay = FIRST_RETRY;
                None
            } else {
                let wait = delay;
                delay = (delay * 2).min(LONGEST_RETRY);
                Some(wait)
            };
            let trust_changed = self.packages.as_ref().map(|p| p.cache.trust_changed());
            tokio::select! {
                biased;
                _ = checks.cancel.cancelled() => return,
                _ = checks.nudge.notified() => {}
                // An App's open applied newer material: the running
                // package is checked against it.
                _ = async {
                    match trust_changed {
                        Some(changed) => changed.notified().await,
                        None => std::future::pending().await,
                    }
                } => {}
                _ = async {
                    match wait {
                        Some(wait) => tokio::time::sleep(wait).await,
                        None => std::future::pending().await,
                    }
                } => {}
            }
        }
    }

    /// One check; whether it reached the instance.
    async fn check_packages_once(
        self: &Arc<Self>,
        engine: EngineId,
        origin: &str,
        storage: &str,
    ) -> bool {
        let Some(packages) = &self.packages else {
            return true;
        };
        let (token, running) = {
            let mut state = self.state();
            if state.engine.as_ref().map(|(id, _)| *id) != Some(engine) {
                return true;
            }
            if state.signing_out.as_deref() == Some(origin) {
                return true;
            }
            let Some(session) = state.store.session(origin) else {
                return true;
            };
            (session.token, state.running.clone())
        };
        let source = InstanceSource {
            instances: &self.instances,
            origin,
            token: &token,
        };
        match packages
            .cache
            .refresh(storage, &source, running.as_ref())
            .await
        {
            Ok(Refreshed::Revoked) => {
                log::warn!("hatch: {origin} revoked the platform UI that runs; restarting");
                self.start_from(
                    Some(engine),
                    Role::SignedIn {
                        origin: origin.to_owned(),
                    },
                );
                true
            }
            Ok(found) => {
                log::info!("hatch: {origin}'s platform UI package: {found:?}");
                true
            }
            Err(why) => {
                log::info!("hatch: {origin}'s platform UI package was not checked: {why}");
                false
            }
        }
    }

    /// The contract minor the running UI said in `hello`, `None` before it and
    /// for one that said none: what a UI older than this host does not know is
    /// held back by it ("Contract version"). Nothing is yet.
    pub fn ui_minor(&self) -> Option<u64> {
        self.state().ui_minor
    }

    /// The UI called `hello`: it hears of the announcements and takes the
    /// link waiting for it. The
    /// instance's package started, unless it asked for a contract this host
    /// does not serve (it refuses the host).
    fn hello_received(self: &Arc<Self>, engine: EngineId, data: &Value) {
        let major = data.pointer("/contract/major").and_then(Value::as_u64);
        let minor = ui_minor(data);
        {
            let mut state = self.state();
            if state.engine.as_ref().map(|(id, _)| *id) != Some(engine) {
                return;
            }
            let served = major.is_some_and(|major| {
                (u64::from(CONTRACT_MIN)..=u64::from(CONTRACT_MAX)).contains(&major)
            });
            if served || state.watch != Some(engine) {
                state.watch = None;
                state.listening = Some(engine);
                state.ui_minor = minor;
                self.show_menu_bar(&mut state);
                self.greet_announcements(&mut state, engine);
                drop(state);
                self.deliver_link();
                return;
            }
        }
        self.package_failed(engine, "it refused this host's contract");
    }

    /// `engine` failed to start the instance's package: the package is
    /// refused, and a new engine runs the built-in copy.
    fn package_failed(self: &Arc<Self>, engine: EngineId, why: &str) {
        let (role, storage, sha256) = {
            let mut state = self.state();
            if state.watch != Some(engine) {
                return;
            }
            state.watch = None;
            let Some((_, role)) = state.engine.clone() else {
                return;
            };
            let Role::SignedIn { origin } = &role else {
                return;
            };
            let Some(storage) = state.store.storage(origin) else {
                return;
            };
            let Some(running) = state.running.clone() else {
                return;
            };
            (role, storage, running.sha256)
        };
        log::warn!(
            "hatch: the instance's platform UI did not start ({why}); running the built-in copy"
        );
        if let Some(packages) = &self.packages {
            packages.cache.refuse(&storage, &sha256);
        }
        self.start_from(Some(engine), role);
    }

    /// The UI's calls and posts. A call from an engine that no longer runs,
    /// or that its role does not allow, is refused as one the host does not
    /// handle.
    pub fn call(self: &Arc<Self>, engine: EngineId, name: &str, data: Value, reply: Reply) {
        let Some(role) = self.role(engine) else {
            reply(Err("this engine has stopped".into()));
            return;
        };
        let handled: &[&str] = match role {
            Role::Picker => &PICKER_HANDLED,
            Role::SignedIn { .. } => &SIGNED_IN_HANDLED,
        };
        if !handled.contains(&name) || (self.info.app.is_some() && NOT_STANDALONE.contains(&name)) {
            reply(Err(format!("{name} is not handled here")));
            return;
        }
        match (name, &role) {
            (HELLO, _) => {
                reply(Ok(self.hello(&role, ui_minor(&data))));
                self.hello_received(engine, &data);
            }
            (SESSION_GET, _) => {
                let session = self.session_of(&role);
                reply(Ok(session.map(|s| session_json(&s)).unwrap_or(Value::Null)));
            }
            (SESSION_EXPIRED, Role::SignedIn { origin }) => {
                reply(Ok(Value::Null));
                self.session_refused(origin, &data);
            }
            (URL_OPEN, Role::SignedIn { .. })
                if data.get("mode").and_then(Value::as_str) == Some(DOWNLOAD_MODE)
                    && self.downloads.get().is_some() =>
            {
                let url = data.get("url").and_then(Value::as_str).unwrap_or_default();
                self.download_file(self.session_of(&role), url, reply);
            }
            (URL_OPEN, _) => reply(self.open_url(&data)),
            (THEME_GET, Role::SignedIn { origin }) => self.theme_get(origin.clone(), reply),
            // No instance, no theme: the library keeps its built-in one.
            (THEME_GET, Role::Picker) => reply(Ok(json!({ "ok": true, "theme": null }))),
            // The platform UI draws its own title and keeps its own route.
            (NAV_SET_TITLE | NAV_SET_ROUTE, _) => reply(Ok(json!({ "ok": true }))),
            // The flat envelope every App host call answers with
            // (`docs/app-native-runtime.md`).
            (NAV_OPEN, _) => reply(Ok(json!({
                "ok": false,
                "code": "unimplemented",
                "message": "The platform UI opens Apps itself.",
            }))),
            (THEME_CHANGED, Role::SignedIn { origin }) => {
                reply(Ok(Value::Null));
                self.theme_changed(engine, origin.clone());
            }
            (LANGUAGE_CHANGED, Role::SignedIn { .. }) => {
                reply(Ok(Value::Null));
                let language = data.get("language").and_then(Value::as_str);
                self.state().store.set_language(language);
            }
            (SESSION_SIGN_OUT, Role::SignedIn { origin }) => {
                self.sign_out(engine, origin.clone(), reply)
            }
            (INSTANCES_CHOOSE, Role::SignedIn { .. }) => {
                reply(Ok(json!({ "opened": true })));
                self.start_from(Some(engine), Role::Picker);
            }
            (INSTANCES_LIST, _) => reply(Ok(self.list())),
            (INSTANCES_ADD, _) => self.add(data, reply),
            (INSTANCES_REMOVE, _) => self.remove(data, reply),
            (INSTANCES_SELECT, _) => {
                // The session is read off the engine's thread: the read may
                // wait on the user (a keychain prompt).
                let host = self.clone();
                self.runtime
                    .spawn_blocking(move || reply(Ok(host.select(engine, &data))));
            }
            (APPS_OPEN, Role::SignedIn { origin }) => self.apps_open(engine, origin, &data, reply),
            (APPS_ATTACH, Role::SignedIn { .. }) => self.apps_attach(engine, &data, reply),
            (APPS_CLOSE, Role::SignedIn { .. }) => {
                if let (Some(sessions), Some(session)) = (
                    self.apps_of(engine),
                    data.get("sessionId").and_then(Value::as_str),
                ) {
                    sessions.close(session);
                    // Its sound goes on when only its engine ends.
                    if data.get("byUser") == Some(&Value::Bool(true))
                        && let Some(owner) = sessions.player_of(session)
                    {
                        self.media_job(move |center| center.stop(&owner));
                    }
                }
                reply(Ok(Value::Null));
            }
            (WIDGETS_UNITS | WIDGETS_REFRESH, Role::SignedIn { .. }) => {
                self.widgets_post(engine, name, &data);
                reply(Ok(Value::Null));
            }
            (
                STANDALONE_GET | STANDALONE_CREATE | STANDALONE_OPEN | STANDALONE_REMOVE,
                Role::SignedIn { origin },
            ) => self.application(name, origin, &data, reply),
            (CONSENTS_LIST | CONSENTS_WITHDRAW | SERVERS_STOP, Role::SignedIn { origin }) => {
                self.servers_call(engine, origin, name, &data, reply);
            }
            (MENU_BAR_GET | MENU_BAR_SET | MENU_BAR_LOGIN, Role::SignedIn { origin }) => {
                self.menu_bar_call(name, origin, &data, reply);
            }
            (SIGN_IN_BEGIN, _) => self.begin_sign_in(engine, data, reply),
            (SIGN_IN_CANCEL, _) => {
                reply(Ok(Value::Null));
                if let Some(id) = data.get("attemptId").and_then(Value::as_str) {
                    self.cancel_sign_in(id);
                }
            }
            _ => reply(Err(format!("{name} is not handled here"))),
        }
    }

    /// The answer to a UI of contract `minor`.
    fn hello(&self, role: &Role, minor: Option<u64>) -> Value {
        let mut capabilities: Vec<&str> = match role {
            Role::Picker => PICKER_CAPABILITIES.to_vec(),
            Role::SignedIn { .. } => SIGNED_IN_CAPABILITIES.to_vec(),
        };
        if self.info.app.is_some() {
            capabilities.retain(|capability| *capability != "instances.choose");
        }
        if matches!(role, Role::SignedIn { .. })
            && let Some(apps) = self.apps.get()
        {
            capabilities.extend(APPS_CAPABILITIES);
            let runtimes = apps.runner.runtimes();
            // A page needs a web view, as a web App does.
            if runtimes.contains(&Runtime::Web) && self.info.app.is_none() {
                capabilities.push(PAGES_CAPABILITY);
            }
            if runtimes.contains(&Runtime::Native) && self.info.app.is_none() {
                capabilities.push(WIDGETS_CAPABILITY);
            }
        }
        if matches!(role, Role::SignedIn { .. }) {
            capabilities.push(COMMANDS_CAPABILITY);
        }
        if matches!(role, Role::SignedIn { .. }) && self.info.links {
            capabilities.push(LINKS_CAPABILITY);
        }
        if matches!(role, Role::SignedIn { .. }) && self.downloads.get().is_some() {
            capabilities.push(DOWNLOADS_CAPABILITY);
        }
        if matches!(role, Role::SignedIn { .. }) && self.applications.get().is_some() {
            capabilities.push(STANDALONE_CAPABILITY);
        }
        if matches!(role, Role::SignedIn { .. })
            && self.menu_bar.get().is_some()
            && self.info.app.is_none()
        {
            capabilities.push(MENU_BAR_CAPABILITY);
        }
        if matches!(role, Role::SignedIn { .. }) && self.serves_under(minor) {
            capabilities.extend(SERVERS_CAPABILITIES);
        }
        if self.announcements.get().is_some() {
            capabilities.push(ANNOUNCEMENTS_CAPABILITY);
        }
        let mut hello = json!({
            "contract": { "min": CONTRACT_MIN, "max": CONTRACT_MAX },
            "host": {
                "name": self.info.name,
                "version": self.info.version,
                "platform": self.info.platform,
            },
            "capabilities": capabilities,
            "language": self.language(),
        });
        if let Some(app) = &self.info.app {
            hello["app"] = json!(app);
        }
        hello
    }

    /// A signed-in engine's session: its own instance's, never another's.
    fn session_of(&self, role: &Role) -> Option<Session> {
        match role {
            Role::Picker => None,
            Role::SignedIn { origin } => {
                let mut state = self.state();
                if state.signing_out.as_ref() == Some(origin) {
                    return None;
                }
                state.store.session(origin)
            }
        }
    }

    fn open_url(&self, data: &Value) -> Result<Value, String> {
        let url = data
            .get("url")
            .and_then(Value::as_str)
            .filter(|url| url.len() <= MAX_URL)
            .and_then(|url| url::Url::parse(url).ok())
            .filter(|url| OPENABLE_SCHEMES.contains(&url.scheme()))
            .ok_or("not a link this host opens")?;
        Ok(json!({ "opened": self.shell.open_url(url.as_str()) }))
    }

    // ---- sessions ----

    /// A request of the UI was refused `data.token`.
    fn session_refused(self: &Arc<Self>, origin: &str, data: &Value) {
        let Some(token) = data.get("token").and_then(Value::as_str) else {
            return;
        };
        // The UI writes the origin as the URL standard does; compare it so.
        if data
            .get("origin")
            .and_then(Value::as_str)
            .and_then(instance_origin)
            .as_deref()
            != Some(origin)
        {
            return;
        }
        self.ask_session(origin, token);
    }

    /// `origin` refused `token`: that session ends, whichever instance shows.
    fn expire(self: &Arc<Self>, origin: &str, token: &str) {
        let shown = {
            let mut state = self.state();
            if state.refused.iter().any(|refused| refused == token) {
                return;
            }
            let directory = self.account_directory(&mut state, origin);
            if !state.store.expire(origin, token) {
                return;
            }
            if let Some(directory) = directory {
                let origin = origin.to_owned();
                self.media_job(move |center| center.ended(&origin, &directory));
            }
            state.refused.push(token.to_owned());
            self.forget_notices(&mut state, origin);
            self.forget_menu_bar(&mut state, origin);
            // Also when what asked is an engine the user left: they may
            // have come back to the instance.
            match &state.engine {
                Some((shown, Role::SignedIn { origin: its })) if its == origin => Some(*shown),
                _ => None,
            }
        };
        log::warn!("hatch: {origin} refused the session");
        let Some(engine) = shown else {
            return;
        };
        // The engine hears its session ended, then gives way to the picker:
        // unless the user went elsewhere meanwhile.
        self.shell.send(engine, SESSION_CHANGED, Value::Null);
        self.start_from(Some(engine), Role::Picker);
    }

    /// The network came back: the package and trust checks run at once
    /// rather than at their next retry, so a revocation applies as soon as
    /// the instance can be reached ("Revocation"). Any thread.
    pub fn network_changed(&self) {
        let state = self.state();
        state.nudge();
        if let Some(follower) = &state.follower {
            follower.network.notify_waiters();
        }
    }

    /// Checks the signed-in session when the app comes back to the
    /// foreground.
    pub fn foreground(self: &Arc<Self>) {
        {
            let mut state = self.state();
            // A list write that failed is tried again.
            state.store.flush();
            // So are the package and trust checks, and a lost connection to
            // the platform events.
            state.nudge();
        }
        self.check_session();
        self.refresh_theme();
        self.check_login_item();
    }

    /// Asks the running engine's instance whether its session lives, at
    /// most once per [`FOREGROUND_CHECK_GAP`]; the check, if one started.
    fn check_session(self: &Arc<Self>) -> Option<tokio::task::JoinHandle<()>> {
        let session = {
            let mut state = self.state();
            let Some((_, Role::SignedIn { origin })) = state.engine.clone() else {
                return None;
            };
            if state
                .last_check
                .is_some_and(|last| last.elapsed() < FOREGROUND_CHECK_GAP)
            {
                return None;
            }
            state.last_check = Some(Instant::now());
            state.store.session(&origin)?
        };
        self.ask_session(&session.origin, &session.token)
    }

    /// Asks `origin` whether the session of `token` lives, and ends it if
    /// refused. Only that answer ends one: a 401 to anything else may be an
    /// App's backend's or a proxy's own, and only makes the host ask. The
    /// check, if one started: a token is asked about once at a time.
    fn ask_session(
        self: &Arc<Self>,
        origin: &str,
        token: &str,
    ) -> Option<tokio::task::JoinHandle<()>> {
        {
            let mut state = self.state();
            let kept = state.store.session(origin);
            if kept.is_none_or(|kept| kept.token != token)
                || state.asking.iter().any(|asking| asking == token)
            {
                return None;
            }
            state.asking.push(token.to_owned());
        }
        let (host, origin, token) = (self.clone(), origin.to_owned(), token.to_owned());
        Some(self.runtime.spawn(async move {
            let answer = host.instances.session_user(&origin, &token).await;
            host.state().asking.retain(|asking| *asking != token);
            if answer == Err(StatusError::Unauthorized) {
                host.expire(&origin, &token);
            }
        }))
    }

    /// `session.signOut`, in the order of "Signing out": blocks at once,
    /// ends the engine's App sessions, moves what Apps saved for the
    /// instance aside, revokes and forgets the session, answers, and then
    /// deletes what it moved aside.
    fn sign_out(self: &Arc<Self>, engine: EngineId, origin: String, reply: Reply) {
        // 1. Blocks at once: no engine gets the session, and no sign-in to
        // the instance and no App open begins, until the token is
        // forgotten.
        let (sessions, directory) = {
            let mut state = self.state();
            if state.engine.as_ref().map(|(id, _)| *id) != Some(engine) {
                drop(state);
                reply(Err("this engine has stopped".into()));
                return;
            }
            if state.signing_out.is_some() {
                drop(state);
                reply(Ok(error("not_signed_out", "Hatch is signing out already.")));
                return;
            }
            state.signing_out = Some(origin.clone());
            self.forget_notices(&mut state, &origin);
            self.forget_menu_bar(&mut state, &origin);
            let directory = self.account_directory(&mut state, &origin);
            (state.apps.take().map(|(_, sessions)| sessions), directory)
        };
        self.stop_downloads(&origin);
        // 2. Every App session of the engine ends (`signed_out`).
        if let Some(sessions) = &sessions {
            sessions.end_all(Ended::SignedOut);
        }
        let host = self.clone();
        let begun = Instant::now();
        self.runtime.spawn(async move {
            // ...and has stopped: a stopping engine writes back what it
            // saved, which would put the directory back after the rename.
            let settled = match sessions {
                Some(sessions) => sessions.settled().await,
                None => true,
            };
            // So does the player, which outlives them.
            let settled = host.stop_media(&origin, directory).await && settled;
            // The list says signed out before anything moves aside: an app
            // that stops from here comes back signed out, and its launch
            // moves aside what is left ([`Self::launch`]), so it is never
            // signed in with its Apps' data gone.
            let (token, forgotten, storage) = {
                let mut state = host.state();
                let token = state.store.session(&origin).map(|s| s.token);
                let storage = state.store.app_storage(&origin);
                (token, state.store.forget(&origin), storage)
            };
            let unrevoked = forgotten.unrevoked.clone();
            let revoke = async |token: &Option<String>| match token {
                Some(token) => {
                    let whole = host.state().sign_out_deadline;
                    let deadline = revoke_deadline(whole, begun.elapsed());
                    host.instances.revoke(&origin, token, deadline).await
                }
                None => true,
            };
            // Neither the list nor the credential store let go of the
            // session: only the instance's revocation ends it. Without it,
            // the session is put back with what its Apps saved, and the UI
            // says it could not sign out.
            let revoked_first = if forgotten.held {
                None
            } else {
                let revoked = revoke(&token).await;
                if !revoked {
                    log::warn!("hatch: {origin} did not revoke the session");
                    let mut state = host.state();
                    state.store.restore(forgotten);
                    state.signing_out = None;
                    // The follower may have looked for the session meanwhile,
                    // and ended.
                    if matches!(&state.engine, Some((id, _)) if *id == engine) {
                        host.follow_events(&mut state, engine, &origin);
                    }
                    drop(state);
                    host.deliver_link();
                    reply(Ok(error(
                        "not_signed_out",
                        "Hatch could not forget the session on this device, and the instance did not answer.",
                    )));
                    return;
                }
                Some(revoked)
            };
            // 3. What Apps saved for the instance (every account's) moves
            // aside in one rename. A failure here never skips the rest. An
            // engine that has not stopped may still write there. What stays
            // is met by no later sign-in, and the next launch deletes it.
            let aside = match (host.apps.get(), &storage) {
                (Some(apps), Some(storage)) => {
                    let moved = if settled {
                        app_data::move_aside(&apps.data, storage)
                    } else {
                        Err(format!("the Apps of {origin} did not stop in time"))
                    };
                    moved.unwrap_or_else(|why| {
                        log::warn!("hatch: {why}; the next launch deletes what they saved");
                        host.state().store.renew_app_storage(&origin);
                        None
                    })
                }
                _ => None,
            };
            // 4. This device's push registration (none yet),
            // then the session on the instance; offline, it is forgotten
            // anyway.
            let revoked = match revoked_first {
                Some(revoked) => revoked,
                None => revoke(&token).await,
            };
            if !revoked {
                log::warn!("hatch: {origin} did not revoke the session");
            }
            {
                let mut state = host.state();
                if let Some(unrevoked) = &unrevoked {
                    state.store.finish_revoke(unrevoked);
                }
                if state.signing_out.as_ref() == Some(&origin) {
                    state.signing_out = None;
                }
            }
            host.shell.send(engine, SESSION_CHANGED, Value::Null);
            reply(Ok(json!({ "signedOut": true })));
            host.start_from(Some(engine), Role::Picker);
            // 5. What moved aside goes in the background (each launch
            // deletes what is left).
            if let Some(aside) = aside {
                host.runtime
                    .spawn_blocking(move || app_data::delete(&aside));
            }
        });
    }

    // ---- App sessions ----

    /// `apps.open`: the engine's sessions open the App or the page, and are
    /// made on its first open.
    fn apps_open(self: &Arc<Self>, engine: EngineId, origin: &str, data: &Value, reply: Reply) {
        enum Asked {
            App(OpenRequest),
            Page(String),
        }
        let Some(apps) = self.apps.get() else {
            reply(Err(format!("{APPS_OPEN} is not handled here")));
            return;
        };
        let request = if data.get("surface").and_then(Value::as_str) == Some(PAGE_SURFACE) {
            let path = data.get("path").and_then(Value::as_str);
            path.filter(|path| pages::opens(path, origin))
                .map(|path| Asked::Page(path.to_owned()))
        } else {
            OpenRequest::read(data).map(Asked::App)
        };
        let Some(request) = request else {
            reply(Ok(OpenFailure::new(
                OpenFailure::NOT_FOUND,
                "Neither an App nor a page this host opens.",
            )
            .answer()));
            return;
        };
        let request = match (&self.info.app, request) {
            (None, request) => request,
            (Some(own), Asked::App(request)) if own.id == request.app_id => {
                if let Some(slug) = &request.slug {
                    self.app_is_now(own, slug);
                }
                Asked::App(request)
            }
            (Some(_), _) => {
                reply(Ok(OpenFailure::new(
                    OpenFailure::NOT_FOUND,
                    "This application runs one App.",
                )
                .answer()));
                return;
            }
        };
        let sessions = {
            let mut state = self.state();
            self.sessions_for(&mut state, apps, engine, origin)
        };
        let Some(sessions) = sessions else {
            reply(Ok(OpenFailure::signed_out().answer()));
            return;
        };
        self.runtime.spawn(async move {
            reply(Ok(match request {
                Asked::App(request) => sessions.open(request).await,
                Asked::Page(path) => sessions.open_page(&path).await,
            }));
        });
    }

    /// The App sessions of `engine`, made if it has none: while it runs
    /// signed in to `origin`, with no sign-out under way.
    fn sessions_for(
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
        if let Some((id, sessions)) = &state.apps
            && *id == engine
        {
            // They may be older than the UI's hello, which tells what it
            // can do: a menu bar action makes them too.
            sessions.offer(self.offered(state));
            return Some(sessions.clone());
        }
        let session = state.store.session(origin)?;
        let storage = state.store.storage(origin)?;
        let data = state.store.app_storage(origin)?;
        let cache = self.packages.as_ref()?.cache.clone();
        let account_dir = app_data::account_dir(&apps.data, &data, &session.user.id);
        let account = Account {
            origin: origin.to_owned(),
            token: session.token.clone(),
            cache: account_dir.join(app_data::CACHE),
            storage: account_dir,
            platform: self.info.platform.clone(),
            offered: self.offered(state),
            stays: self.info.app.is_some(),
        };
        let events = Arc::new(EngineEvents {
            host: Arc::downgrade(self),
            engine,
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
        state.apps = Some((engine, sessions.clone()));
        Some(sessions)
    }

    /// The App sessions of `engine`, if it opened any.
    fn apps_of(&self, engine: EngineId) -> Option<Arc<AppSessions>> {
        self.state()
            .apps
            .as_ref()
            .filter(|(id, _)| *id == engine)
            .map(|(_, sessions)| sessions.clone())
    }

    fn apps_attach(&self, engine: EngineId, data: &Value, reply: Reply) {
        let field = |name: &str| data.get(name).and_then(Value::as_str);
        let (Some(sessions), Some(session), Some(view)) =
            (self.apps_of(engine), field("sessionId"), field("viewId"))
        else {
            reply(Ok(json!({ "attached": false })));
            return;
        };
        sessions.attach(
            session,
            view,
            Box::new(move |attached| reply(Ok(json!({ "attached": attached })))),
        );
    }

    /// `widgets.units` and `widgets.refresh`, posts: one that names no
    /// running widget session changes nothing.
    fn widgets_post(&self, engine: EngineId, name: &str, data: &Value) {
        let (Some(sessions), Some(session)) = (
            self.apps_of(engine),
            data.get("sessionId").and_then(Value::as_str),
        ) else {
            return;
        };
        if name == WIDGETS_UNITS {
            if let Some(units) = data.get("units").and_then(WidgetUnits::read) {
                sessions.widget_units(session, units);
            }
        } else if let Some(id) = data
            .get("requestId")
            .and_then(Value::as_str)
            .filter(|id| (1..=MAX_REQUEST_ID).contains(&id.len()))
        {
            sessions.widget_refresh(session, id);
        }
    }

    /// The platform ended App session `session` itself (its page crashed,
    /// a web App landed on the sign-in page): the UI hears why. Any thread.
    pub fn app_ended(&self, session: &str, reason: Ended) {
        let apps = self.state().apps.clone();
        if let Some((_, sessions)) = apps {
            sessions.end(session, reason);
        }
    }

    /// The page of the instance in `session` moved to `url`. Any thread.
    pub fn page_at(&self, session: &str, url: &str) {
        let apps = self.state().apps.clone();
        if let Some((_, sessions)) = apps {
            sessions.page_at(session, url);
        }
    }

    /// The App sessions on screen now, as the platform sees them. Any
    /// thread.
    pub fn apps_visible(&self, visible: &HashSet<String>) {
        let apps = self.state().apps.clone();
        if let Some((_, sessions)) = apps {
            sessions.set_visible(visible);
        }
    }

    // ---- the theme ----

    fn theme_get(self: &Arc<Self>, origin: String, reply: Reply) {
        // The envelope of `docs/app-native-runtime.md` ("Host bridge").
        self.theme_of(
            origin,
            Box::new(move |theme| match theme {
                Some(theme) => reply(Ok(json!({ "ok": true, "theme": theme }))),
                None => reply(Err("the theme is not available".into())),
            }),
        );
    }

    /// The user's theme on `origin`, if it was read for its session.
    fn known_theme(&self, origin: &str) -> Option<Value> {
        let mut state = self.state();
        let token = state.store.session(origin)?.token;
        let (of, session, theme) = state.theme.as_ref()?;
        (of == origin && *session == token).then(|| theme.clone())
    }

    /// The user's theme on `origin`: the one read for its session, else
    /// read now.
    fn theme_of(self: &Arc<Self>, origin: String, reply: Box<dyn FnOnce(Option<Value>) + Send>) {
        if let Some(theme) = self.known_theme(&origin) {
            reply(Some(theme));
            return;
        }
        let host = self.clone();
        self.runtime.spawn(async move {
            reply(host.read_theme(&origin, None).await);
        });
    }

    fn theme_changed(self: &Arc<Self>, engine: EngineId, origin: String) {
        let host = self.clone();
        self.runtime.spawn(async move {
            host.read_theme(&origin, Some((engine, Tell::Always))).await;
        });
    }

    /// The user may have changed their theme elsewhere (a page of the
    /// instance in this app, the web, another device): the instance said so,
    /// or the app came back to the foreground.
    fn refresh_theme(self: &Arc<Self>) {
        let (engine, origin) = {
            let state = self.state();
            match &state.engine {
                Some((engine, Role::SignedIn { origin }))
                    if state.signing_out.as_ref() != Some(origin) =>
                {
                    (*engine, origin.clone())
                }
                _ => return,
            }
        };
        let host = self.clone();
        self.runtime.spawn(async move {
            host.read_theme(&origin, Some((engine, Tell::IfChanged)))
                .await;
        });
    }

    /// Reads the user's theme, and sends it to the engine `to` names while
    /// that one runs, and to its App sessions. A read is kept and sent only
    /// if no read begun after it was: themes reach the engine in the order
    /// they were asked for, and one that comes too late gives the theme
    /// kept since. One that ends after its session did is dropped: it is
    /// not the user's now.
    async fn read_theme(&self, origin: &str, to: Option<(EngineId, Tell)>) -> Option<Value> {
        let (session, read) = {
            let mut state = self.state();
            state.theme_reads += 1;
            (state.store.session(origin)?, state.theme_reads)
        };
        let theme = self
            .instances
            .native_theme(&session.origin, &session.token)
            .await
            .ok()?;
        let mut state = self.state();
        if state.store.session(origin).map(|now| now.token) != Some(session.token.clone()) {
            return None;
        }
        let had = state
            .theme
            .as_ref()
            .filter(|(o, t, _)| o == origin && *t == session.token)
            .map(|(_, _, theme)| theme.clone());
        if read < state.theme_kept {
            return had;
        }
        state.theme_kept = read;
        let changed = had.as_ref() != Some(&theme);
        state.theme = Some((origin.to_owned(), session.token, theme.clone()));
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
        if engine.is_some() {
            self.shell.show_ground(Ground::of(&theme));
        }
        if let Some(engine) = engine.filter(|_| told) {
            // Under the lock, so a later read cannot be sent first.
            self.shell
                .send(engine, THEME_EVENT, json!({ "theme": theme.clone() }));
            // The engine's App sessions hear it too.
            if let Some((id, sessions)) = &state.apps
                && *id == engine
            {
                sessions.theme_changed(&theme);
            }
        }
        Some(theme)
    }

    // ---- the picker ----

    fn list(&self) -> Value {
        let state = self.state();
        json!({
            "instances": state.store.list().into_iter().map(listed).collect::<Vec<_>>(),
            "current": state.store.current(),
        })
    }

    fn add(self: &Arc<Self>, data: Value, reply: Reply) {
        let Some(origin) = origin_of(&data) else {
            reply(Ok(error("invalid_origin", "Not an instance address.")));
            return;
        };
        if let Some(known) = self.state().store.listed(&origin) {
            reply(Ok(json!({ "instance": listed(known) })));
            return;
        }
        let host = self.clone();
        self.runtime.spawn(async move {
            let answer = match host.instances.probe(&origin).await {
                Probe::Hatch => match host.state().store.add(&origin) {
                    Ok(entry) => json!({ "instance": listed(entry) }),
                    Err(failure) => {
                        log::warn!("hatch: {failure}");
                        error(
                            "not_saved",
                            "Hatch could not save the instance on this device.",
                        )
                    }
                },
                Probe::Unreachable => error("unreachable", "No answer from the instance."),
                Probe::NotHatch => error("not_hatch", "Not a Hatch instance."),
            };
            reply(Ok(answer));
        });
    }

    fn remove(self: &Arc<Self>, data: Value, reply: Reply) {
        let Some(origin) = origin_of(&data) else {
            reply(Ok(json!({ "removed": false })));
            return;
        };
        // Gone from this device first, before any request: while the
        // instance takes its time, no picker can select it or sign in to
        // it, and adding it again starts afresh.
        let (token, storage, app_storage, directory) = {
            let mut state = self.state();
            if !state.store.contains(&origin) {
                drop(state);
                reply(Ok(json!({ "removed": false })));
                return;
            }
            if state.attempt.as_ref().is_some_and(|a| a.origin == origin)
                && let Some(attempt) = state.attempt.take()
            {
                attempt.cancel.cancel();
            }
            let token = state.store.any_token(&origin);
            let directory = self.account_directory(&mut state, &origin);
            let storage = state.store.storage(&origin);
            let app_storage = state.store.app_storage(&origin);
            // The list decides: a failure leaves it saved, storage and all,
            // to be removed again.
            if let Err(failure) = state.store.remove(&origin) {
                drop(state);
                log::warn!("hatch: {origin} was not removed: {failure}");
                reply(Err(format!("{origin} was not removed")));
                return;
            }
            if state.theme.as_ref().is_some_and(|(o, _, _)| *o == origin) {
                state.theme = None;
            }
            self.forget_notices(&mut state, &origin);
            self.forget_menu_bar(&mut state, &origin);
            if let Some(storage) = &storage {
                state.bar.forget(storage);
            }
            (token, storage, app_storage, directory)
        };
        self.stop_downloads(&origin);
        // Named by no entry now, and never again: an origin saved again
        // gets storage of its own.
        if let Some(storage) = storage {
            self.shell.forget_instance(&storage);
            if let Some(packages) = &self.packages {
                packages.cache.remove(&storage);
            }
            // What its Apps saved and cached, and their packages; what
            // stays is deleted at the next start, named by no entry.
            if let Some(apps) = self.apps.get() {
                let mut dirs = vec![apps.data.join(&storage), apps.packages.join(&storage)];
                dirs.extend(app_storage.map(|name| apps.data.join(name)));
                let (host, origin) = (self.clone(), origin.clone());
                self.runtime.spawn(async move {
                    // What plays writes its place there until it stops.
                    host.stop_media(&origin, directory).await;
                    let delete = move || dirs.iter().for_each(|dir| app_data::delete(dir));
                    let _ = tokio::task::spawn_blocking(delete).await;
                });
            }
        }
        let host = self.clone();
        self.runtime.spawn(async move {
            if let Some(token) = token
                && !host
                    .instances
                    .revoke(&origin, &token, REVOKE_DEADLINE)
                    .await
            {
                log::warn!("hatch: {origin} did not revoke the session it is removed with");
            }
            reply(Ok(json!({ "removed": true })));
        });
    }

    fn select(self: &Arc<Self>, engine: EngineId, data: &Value) -> Value {
        let Some(origin) = origin_of(data) else {
            return error("not_found", "Not saved.");
        };
        match self.switch_to(Some(engine), &origin, None) {
            Ok(()) => json!({ "selected": true }),
            Err(refused) => refused,
        }
    }

    /// Makes a signed-in instance current and starts it in place of `from`
    /// (`None`: whichever engine runs), under one lock: a removal cannot
    /// come between the answer and the switch it promises. The engine gets
    /// `link`, a path on the instance, once it listens; one that runs
    /// already is not started again. Not on the UI thread.
    fn switch_to(
        self: &Arc<Self>,
        from: Option<EngineId>,
        origin: &str,
        link: Option<String>,
    ) -> Result<(), Value> {
        // An instance this run has not opened yet: its session is read
        // first, without the lock, since the read may wait on the user.
        let read = self.state().store.session_read(origin);
        if let Some(read) = read {
            let done = read.run();
            self.state().store.keep_session_read(done);
        }
        let mut state = self.state();
        // The read may have waited on the user while another engine took
        // the window: a stopped picker's choice saves nothing.
        if from.is_some() && state.engine.as_ref().map(|(id, _)| *id) != from {
            return Err(error("stopped", "This screen was replaced."));
        }
        if !state.store.contains(origin) {
            return Err(error("not_found", "Not saved."));
        }
        if state.signing_out.as_deref() == Some(origin) {
            return Err(error("signed_out", "Sign in first."));
        }
        // Only what the read found: asking again would wait under the lock.
        if !state.store.has_read_session(origin) {
            return Err(error("signed_out", "Sign in first."));
        }
        if let Err(failure) = state.store.use_instance(origin) {
            log::warn!("hatch: {origin} could not be made the current instance: {failure}");
            return Err(error(
                "not_saved",
                "Hatch could not save the instance list.",
            ));
        }
        if let Some(path) = link
            && Self::leave_link(&mut state, origin, path)
        {
            drop(state);
            self.deliver_link();
            return Ok(());
        }
        let origin = origin.to_owned();
        self.start_locked(&mut state, from, Role::SignedIn { origin });
        Ok(())
    }

    fn cancel_sign_in(&self, id: &str) {
        let mut state = self.state();
        if state.attempt.as_ref().is_some_and(|a| a.id == id)
            && let Some(attempt) = state.attempt.take()
        {
            attempt.cancel.cancel();
        }
    }

    fn begin_sign_in(self: &Arc<Self>, engine: EngineId, data: Value, reply: Reply) {
        let Some(origin) = origin_of(&data) else {
            reply(Ok(error("not_found", "Not saved.")));
            return;
        };
        let (id, cancel) = {
            let mut state = self.state();
            if !state.store.contains(&origin) {
                drop(state);
                reply(Ok(error("not_found", "Not saved.")));
                return;
            }
            if state.signing_out.as_ref() == Some(&origin) {
                drop(state);
                reply(Ok(error(
                    "refused",
                    "Hatch is still signing out of the instance.",
                )));
                return;
            }
            // One sign-in at a time: a new one gives up the one before.
            if let Some(previous) = state.attempt.take() {
                previous.cancel.cancel();
            }
            state.next_attempt += 1;
            let id = format!("sign-in-{}-{}", state.next_attempt, random_id());
            let cancel = Arc::new(Cancel::default());
            state.attempt = Some(Attempt {
                id: id.clone(),
                origin: origin.clone(),
                cancel: cancel.clone(),
            });
            (id, cancel)
        };
        let host = self.clone();
        self.runtime.spawn(async move {
            let code = host.instances.device_code(&origin).await;
            if cancel.is_cancelled() {
                reply(Ok(error("cancelled", "The sign-in was given up.")));
                return;
            }
            let code = match code {
                Ok(code) => code,
                Err(failure) => {
                    host.cancel_sign_in(&id);
                    reply(Ok(match failure {
                        BeginError::Unreachable => {
                            error("unreachable", "No answer from the instance.")
                        }
                        BeginError::Unavailable => {
                            error("unavailable", "The instance cannot serve now.")
                        }
                        BeginError::Refused => {
                            error("refused", "The instance did not start a sign-in.")
                        }
                        BeginError::OtherOrigin => error(
                            "other_origin",
                            "The instance knows itself by another address.",
                        ),
                    }));
                    return;
                }
            };
            // One deadline: the one the UI is told is the one kept.
            let started = Instant::now();
            let expires_at = now_ms() + code.expires_in.as_millis() as u64;
            reply(Ok(json!({
                "attemptId": id,
                "userCode": code.user_code,
                "verificationUrl": code.verification_url,
                "expiresAt": expires_at,
            })));
            let deadline = code.expires_in.min(MAX_SIGN_IN);
            host.follow(
                &id,
                &origin,
                engine,
                &code.device_code,
                code.interval,
                started,
                deadline,
                &cancel,
            )
            .await;
        });
    }

    /// Polls until the user approves, declines or the request expires, then
    /// checks the session and the instance's host contract before it keeps
    /// the session.
    #[allow(clippy::too_many_arguments)]
    async fn follow(
        self: &Arc<Self>,
        id: &str,
        origin: &str,
        engine: EngineId,
        device_code: &str,
        interval: Duration,
        started: Instant,
        deadline: Duration,
        cancel: &Cancel,
    ) {
        let mut interval = interval;
        loop {
            let left = deadline.saturating_sub(started.elapsed());
            if left.is_zero() {
                break;
            }
            if cancel.sleep(interval.min(left)).await {
                return;
            }
            if started.elapsed() >= deadline {
                break;
            }
            // A poll under way runs to its answer: a session the instance
            // issued as the user cancelled is revoked, never left behind.
            let poll = self.instances.device_poll(origin, device_code).await;
            if cancel.is_cancelled() {
                if let Poll::Approved(token) = poll {
                    self.revoke_later(origin, token);
                }
                return;
            }
            match poll {
                Poll::Pending | Poll::Unavailable => continue,
                Poll::SlowDown => {
                    interval += SLOW_DOWN;
                    continue;
                }
                Poll::Denied => return self.ended(id, engine, "denied"),
                Poll::Expired => return self.ended(id, engine, "expired"),
                Poll::Failed => return self.ended(id, engine, "failed"),
                Poll::Approved(token) => {
                    let late = move || started.elapsed() >= deadline;
                    return self.approved(id, origin, engine, token, cancel, late).await;
                }
            }
        }
        self.ended(id, engine, "expired");
    }

    async fn approved(
        self: &Arc<Self>,
        id: &str,
        origin: &str,
        engine: EngineId,
        token: String,
        cancel: &Cancel,
        late: impl Fn() -> bool,
    ) {
        use NotKept::{Late, Unsaved};
        // After each answer, before it is used: a cancelled attempt ends
        // quietly (the UI gave it up), one past the time the UI was given
        // ends `expired`. Either way the session is not kept.
        let over = || {
            if cancel.is_cancelled() {
                Some(None)
            } else if late() {
                Some(Some("expired"))
            } else {
                None
            }
        };
        if let Some(outcome) = over() {
            return self.not_kept(id, origin, engine, token, outcome);
        }
        let user = self.instances.session_user(origin, &token).await;
        if let Some(outcome) = over() {
            return self.not_kept(id, origin, engine, token, outcome);
        }
        let Ok(user) = user else {
            return self.not_kept(id, origin, engine, token, Some("failed"));
        };
        // An instance whose platform UI needs another host contract: the
        // session goes before anything uses it.
        let major = self.instances.platform_ui_major(origin, &token).await;
        if let Some(outcome) = over() {
            return self.not_kept(id, origin, engine, token, outcome);
        }
        if let Some(major) = major {
            if major > CONTRACT_MAX as i64 {
                return self.not_kept(id, origin, engine, token, Some("too_new"));
            }
            if major < CONTRACT_MIN as i64 {
                return self.not_kept(id, origin, engine, token, Some("too_old"));
            }
        }
        let saved = {
            let mut state = self.state();
            if state.attempt.as_ref().map(|a| a.id.as_str()) != Some(id) {
                // Cancelled or replaced while it was checked.
                Err(None)
            } else if late() {
                // The time ran out while another call held the state.
                Err(Some(Late))
            } else {
                state.attempt = None;
                let directory = self.account_directory(&mut state, origin);
                match state.store.sign_in(origin, &token, user) {
                    Ok(previous) => {
                        state.refused.retain(|refused| *refused != token);
                        Ok((previous, directory))
                    }
                    Err(failure) => Err(Some(Unsaved(failure))),
                }
            }
        };
        match saved {
            Ok((previous, directory)) => {
                // What played with the session this one replaces.
                self.stop_media(origin, directory).await;
                if let Some(previous) = previous {
                    self.revoke_later(origin, previous);
                }
                self.shell.send(
                    engine,
                    SIGN_IN_ENDED,
                    json!({ "attemptId": id, "outcome": "signed_in" }),
                );
                self.start_from(
                    Some(engine),
                    Role::SignedIn {
                        origin: origin.to_owned(),
                    },
                );
                // The browser's page opens Hatch itself, not one of its
                // applications.
                if self.info.app.is_some() {
                    self.shell.come_forward();
                }
            }
            Err(None) => self.revoke_later(origin, token),
            Err(Some(Late)) => {
                self.revoke_later(origin, token);
                self.ended(id, engine, "expired");
            }
            Err(Some(Unsaved(failure))) => {
                log::warn!("hatch: the session for {origin} could not be kept: {failure}");
                self.revoke_later(origin, token);
                self.ended(id, engine, "failed");
            }
        }
    }

    /// Revokes a session a sign-in did not keep, and ends the sign-in with
    /// `outcome` (`None`: the UI gave it up, and hears nothing).
    fn not_kept(
        &self,
        id: &str,
        origin: &str,
        engine: EngineId,
        token: String,
        outcome: Option<&str>,
    ) {
        self.revoke_later(origin, token);
        if let Some(outcome) = outcome {
            self.ended(id, engine, outcome);
        }
    }

    fn ended(&self, id: &str, engine: EngineId, outcome: &str) {
        {
            let mut state = self.state();
            if state.attempt.as_ref().is_some_and(|a| a.id == id) {
                state.attempt = None;
            }
        }
        self.shell.send(
            engine,
            SIGN_IN_ENDED,
            json!({ "attemptId": id, "outcome": outcome }),
        );
    }

    fn revoke_later(&self, origin: &str, token: String) {
        let instances = self.instances.clone();
        let origin = origin.to_owned();
        self.runtime.spawn(async move {
            instances.revoke(&origin, &token, REVOKE_DEADLINE).await;
        });
    }
}

fn session_json(session: &Session) -> Value {
    json!({
        "origin": session.origin,
        "token": session.token,
        "user": session.user.to_json(),
    })
}

/// What an engine's App sessions tell it, and ask of it.
struct EngineEvents<S: Shell> {
    host: Weak<Host<S>>,
    engine: EngineId,
    origin: String,
    /// The session the Apps run with.
    token: String,
}

impl<S: Shell> AccountEvents for EngineEvents<S> {
    fn closed(&self, session: &str, reason: Ended) {
        if let Some(host) = self.host.upgrade() {
            host.shell.send(
                self.engine,
                APPS_CLOSED,
                json!({ "sessionId": session, "reason": reason.as_str() }),
            );
        }
    }

    fn known_theme(&self) -> Option<Value> {
        self.host.upgrade()?.known_theme(&self.origin)
    }

    fn theme(&self, reply: Box<dyn FnOnce(Option<Value>) + Send>) {
        match self.host.upgrade() {
            Some(host) => host.theme_of(self.origin.clone(), reply),
            None => reply(None),
        }
    }

    fn navigate(&self, session: &str, slug: &str, route: &str) {
        if let Some(host) = self.host.upgrade()
            && !host.leaves_for(&self.origin, slug, route)
        {
            host.uncover(Leaves::If(session));
            host.shell.send(
                self.engine,
                APPS_NAVIGATE,
                json!({ "sessionId": session, "slug": slug, "route": route }),
            );
        }
    }

    fn widget(&self, session: &str, report: WidgetReport) {
        let Some(host) = self.host.upgrade() else {
            return;
        };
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
        host.shell.send(self.engine, event, data);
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
        self.ask_consent(question, &asks, answer);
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

#[cfg(test)]
mod tests;
