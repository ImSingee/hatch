//! The servers the open Apps have on this device ([`device_http`]): who may
//! have one, by the platform's grant and the user's consent, and what ends
//! it.

use super::{Account, AppSessions, Ended, OpenFailure, OpenRequest, Places, Runner, Runs, State};
use crate::apps::bridge::{Refusal, ServerCall, server_access};
use crate::apps::catalog::{
    DEVICE_HTTP, SERVER_CHANGED_EVENT, SERVER_LEFT_EVENT, SERVER_REQUEST_EVENT,
};
use crate::apps::consent::{self, Answer, Consent, Consents, Decision, Gate};
use crate::apps::device_http::check::Access;
use crate::apps::device_http::keys::{self, Keys};
use crate::apps::device_http::restarts::{self, Restarts};
use crate::apps::device_http::{NONE, Outside, Server, Servers, Wish};
use crate::apps::packages::describe;
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, Weak};
use std::time::{Duration, Instant};
use tokio::sync::{Notify, oneshot};

/// The longest name of an App in a question.
const MAX_NAME: usize = 40;
/// How long an App whose server is to start again has for it.
const RESTART_PATIENCE: Duration = Duration::from_secs(30);
/// How long after a try that failed Hatch starts such an App again: at first,
/// and at most.
const RESTART_RETRY: Duration = Duration::from_secs(5);
const LONGEST_RESTART_RETRY: Duration = Duration::from_secs(300);

/// What the user is asked before an App has a server: whether it may answer
/// those `access` lets in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Asks {
    /// In one plain line; empty when the App has no name one can read.
    pub name: String,
    pub access: Access,
}

/// An App with a server (`servers.changed`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reachable {
    pub session: String,
    pub app: String,
    /// It listens now, rather than waits.
    pub reachable: bool,
    /// What it waits for (`docs/device-http.md`, "Contract").
    pub reason: Option<&'static str>,
}

/// How long something is waited for: shorter in tests.
#[derive(Debug, Clone, Copy)]
pub(super) struct Patience {
    /// An App that starts its server as it opens, until the UI shows it.
    pub shown: Duration,
    /// Until a grant that could not be read is asked for again; then twice
    /// as long each time, at most `longest`.
    pub first: Duration,
    pub longest: Duration,
    /// How long a server goes on while nobody knows whether its grant
    /// stands.
    pub unconfirmed: Duration,
}

pub(super) const PATIENCE: Patience = Patience {
    shown: Duration::from_secs(15),
    first: Duration::from_secs(5),
    longest: Duration::from_secs(60),
    unconfirmed: Duration::from_secs(120),
};

/// The Apps some of whose grants could not be read, since when.
#[derive(Default)]
struct Unread {
    since: HashMap<String, Instant>,
    /// They are asked for again.
    asks: bool,
}

/// What an open App's session needs for a server.
pub(super) struct Serves {
    /// The App's own name, which the instance says, and not whoever opened
    /// it.
    name: String,
    gate: Arc<Gate>,
    /// The access its grant allows now; `None` once that ended.
    access: Option<Access>,
    /// How often the grant ended for each access, by its order: a question
    /// asked before that is none any longer, though the grant returned.
    ends: [u64; 2],
    /// How often the user took back what they allowed: a yes from before
    /// counts no more, though the grant stands.
    taken_back: u64,
    server: Option<Ends>,
    /// The access of the server that went on in the background as Hatch
    /// quit, until the App has started it again.
    restarts: Option<Access>,
}

impl Serves {
    /// Whether the App may start `wish` though the user does not look at it.
    fn restarts(&self, wish: &Wish) -> bool {
        wish.background && Some(wish.access) <= self.restarts
    }

    fn grant(&mut self, access: Option<Access>) {
        for each in [Access::Link, Access::Open] {
            if Some(each) <= self.access && Some(each) > access {
                self.ends[each as usize] += 1;
            }
        }
        self.access = access;
    }
}

/// What the user is asked for: `access`, by a grant that ended `ends` times
/// before, and after they took back what they allowed `taken_back` times.
#[derive(Clone, Copy)]
struct Asked {
    access: Access,
    ends: u64,
    taken_back: u64,
}

/// A server that ends with its session.
struct Ends(Arc<Server>);

impl Drop for Ends {
    fn drop(&mut self) {
        self.0.end();
    }
}

pub(super) struct Serving {
    consents: Arc<Consents>,
    servers: Option<Arc<Servers>>,
    /// Held while a server begins by a consent and a grant, and while either
    /// of them ends: none begins by one that is over.
    turn: Mutex<()>,
    /// What the UI was told last.
    pub(super) told: Mutex<Vec<Reachable>>,
    listening: Arc<Mutex<usize>>,
    /// Some App may have left the screen.
    left: Notify,
    checks: tokio::sync::Mutex<()>,
    check_waits: AtomicBool,
    /// How often some App changed on the instance: a grant read before is
    /// not known to stand.
    changes: AtomicU64,
    /// The Apps held for their servers: they start again with Hatch.
    restarts: Restarts,
    restarted: AtomicBool,
    /// The network changed: what waits to try again tries now.
    retry: Notify,
    /// [`RESTART_PATIENCE`] and [`RESTART_RETRY`], shorter in tests.
    restart_times: Mutex<(Duration, Duration)>,
    unread: Mutex<Unread>,
    pub(super) patience: OnceLock<Patience>,
}

type Reply = Box<dyn FnOnce(Value) + Send>;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

impl Serving {
    pub fn new(
        account: &Account,
        runtime: &tokio::runtime::Handle,
        networks: Option<Places>,
    ) -> Self {
        let keys = || Keys::new(account.storage.join(keys::FILE));
        Self {
            consents: Consents::new(account.storage.join(consent::FILE)),
            servers: networks.map(|places| Servers::new(runtime.clone(), places, keys())),
            turn: Mutex::default(),
            told: Mutex::default(),
            listening: Arc::default(),
            left: Notify::new(),
            checks: tokio::sync::Mutex::default(),
            check_waits: AtomicBool::default(),
            changes: AtomicU64::default(),
            restarts: Restarts::new(account.storage.join(restarts::FILE)),
            restarted: AtomicBool::default(),
            retry: Notify::new(),
            restart_times: Mutex::new((RESTART_PATIENCE, RESTART_RETRY)),
            unread: Mutex::default(),
            patience: OnceLock::new(),
        }
    }

    fn patience(&self) -> Patience {
        self.patience.get().copied().unwrap_or(PATIENCE)
    }

    /// Whether nobody knows for too long whether App `app`'s grant stands.
    fn is_unconfirmed(&self, app: &str) -> bool {
        let since = lock(&self.unread).since.get(app).copied();
        since.is_some_and(|since| since.elapsed() >= self.patience().unconfirmed)
    }

    pub fn changes(&self) -> u64 {
        self.changes.load(Ordering::SeqCst)
    }

    /// For one run of App `app`, which has `access` by its grant; `None`
    /// until that is known.
    pub fn serves(&self, app: &str, name: &str, access: Option<Access>) -> Serves {
        Serves {
            name: name.to_owned(),
            gate: Arc::new(Gate::new(app, self.consents.clone())),
            access,
            ends: [0; 2],
            taken_back: 0,
            server: None,
            restarts: self.restarts.of(app),
        }
    }

    /// Whether App `app` starts again with its server.
    pub fn is_to_restart(&self, app: &str) -> bool {
        self.restarts.of(app).is_some()
    }

    /// App `app` ended.
    pub fn over(&self, app: &str) {
        self.restarts.set(app, None);
    }

    /// Some App may have left the screen, or ended.
    pub fn left(&self) {
        self.left.notify_waiters();
    }

    /// The account's sessions end: what a sign-out moves away is not written
    /// again.
    pub fn end(&self) {
        self.consents.end();
        self.restarts.end();
        if let Some(servers) = &self.servers {
            servers.end();
        }
        self.left();
    }
}

/// What a session's server tells. Called while the server's state is locked,
/// and that of the sessions may be: nothing here waits for either.
struct Tells {
    session: String,
    runner: Arc<dyn Runner>,
    sessions: Weak<AppSessions>,
    runtime: tokio::runtime::Handle,
    /// How many servers listen.
    listening: Arc<Mutex<usize>>,
}

impl Outside for Tells {
    fn request(&self, request: Value) {
        self.runner
            .send(&self.session, SERVER_REQUEST_EVENT, request);
    }

    fn left(&self, id: &str) {
        let left = json!({ "requestId": id });
        self.runner.send(&self.session, SERVER_LEFT_EVENT, left);
    }

    fn silent(&self) {
        let session = self.session.clone();
        self.later(move |sessions| {
            log::warn!("hatch: the App of session {session} does not run; its server ends");
            sessions.stop_server(&session);
        });
    }

    fn changed(&self, state: Value) {
        self.runner.send(&self.session, SERVER_CHANGED_EVENT, state);
        // What it waits for may be another thing.
        self.later(|sessions| sessions.tell_servers());
    }

    fn listens(&self, listens: bool) {
        {
            let mut listening = lock(&self.listening);
            if listens {
                *listening += 1;
            } else {
                *listening -= 1;
            }
            if *listening == usize::from(listens) {
                self.runner.serves(listens);
            }
        }
        self.later(|sessions| sessions.tell_servers());
    }
}

impl Tells {
    /// Once the locks held now are free.
    fn later(&self, tell: impl FnOnce(&AppSessions) + Send + 'static) {
        let sessions = self.sessions.clone();
        self.runtime.spawn(async move {
            if let Some(sessions) = sessions.upgrade() {
                tell(&sessions);
            }
        });
    }
}

fn refused(code: &'static str, message: &str) -> Refusal {
    Refusal::new(code, message)
}

fn not_granted() -> Refusal {
    refused(
        "permission_denied",
        "The App is no longer granted this server.",
    )
}

fn not_consented() -> Refusal {
    refused(
        "not_consented",
        "The user of this device did not allow the App a server.",
    )
}

/// An envelope with the fields of `state`.
fn envelope(state: &Value) -> Value {
    let mut answer = state.clone();
    answer["ok"] = json!(true);
    answer
}

/// The App's name as it may stand in a question: an App says it itself.
pub(super) fn plain(name: &str) -> String {
    let visible = |c: &char| c.is_whitespace() || !(c.is_control() || is_direction(*c));
    let plain: String = name.chars().filter(visible).collect();
    let plain = plain.split_whitespace().collect::<Vec<_>>().join(" ");
    match plain.char_indices().nth(MAX_NAME) {
        Some((end, _)) => format!("{}…", plain[..end].trim_end()),
        None => plain,
    }
}

/// Marks that turn the direction of the text around, the question's too.
fn is_direction(c: char) -> bool {
    matches!(c, '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

impl AppSessions {
    /// What the App in `session` asks of its server.
    pub(super) fn serve(
        self: &Arc<Self>,
        session: &str,
        app_id: &str,
        call: ServerCall,
        reply: Reply,
    ) {
        let server = self.server_of(session);
        if let Some(server) = &server {
            server.heard();
        }
        let said = |said: Result<Value, Refusal>| {
            said.map_or_else(|why| why.envelope(), |state| envelope(&state))
        };
        let answer = match call {
            ServerCall::Start(wish) => {
                let (sessions, session) = (self.clone(), session.to_owned());
                let app_id = app_id.to_owned();
                self.runtime.spawn(async move {
                    reply(said(sessions.start_server(&session, &app_id, wish).await));
                });
                return;
            }
            ServerCall::Status => {
                let mut state = server.map_or_else(|| NONE.clone(), |server| server.said());
                state["restarts"] = json!(self.restarts(session).map(Access::as_str));
                said(Ok(state))
            }
            ServerCall::Stop => {
                self.stop_server(session);
                json!({ "ok": true })
            }
            ServerCall::RenewLink => said(self.renew_link(app_id, server.as_deref())),
            ServerCall::Respond { request_id, answer } => {
                let answered = match (server, answer) {
                    (None, _) => Ok(false),
                    (Some(server), Ok(answer)) => Ok(server.respond(&request_id, answer)),
                    (Some(server), Err(why)) => {
                        server.refuse(&request_id);
                        Err(refused("invalid_argument", &why))
                    }
                };
                match answered {
                    Ok(true) => json!({ "ok": true }),
                    Ok(false) => {
                        let why = format!("No request {request_id} waits for an answer.");
                        refused("not_found", &why).envelope()
                    }
                    Err(why) => why.envelope(),
                }
            }
        };
        reply(answer);
    }

    fn server_of(&self, session: &str) -> Option<Arc<Server>> {
        let state = self.state();
        let serves = state.running.get(session)?.serves.as_ref()?;
        serves.server.as_ref().map(|server| server.0.clone())
    }

    fn renew_link(&self, app_id: &str, server: Option<&Server>) -> Result<Value, Refusal> {
        let _turn = lock(&self.serving.turn);
        let link = Access::Link.consent();
        if !self.serving.consents.allows(app_id, DEVICE_HTTP, &link) {
            return Err(not_consented());
        }
        let failed = |why: String| {
            log::warn!("hatch: could not make a new key for an App's server: {why}");
            refused("failed", "The new key could not be saved.")
        };
        match (server, &self.serving.servers) {
            (Some(server), _) => server.renew().map_err(failed),
            // The next one has it.
            (None, Some(servers)) => servers.renew(app_id).map_err(failed),
            (None, None) => Ok(NONE.clone()),
        }
    }

    async fn start_server(
        self: &Arc<Self>,
        session: &str,
        app_id: &str,
        wish: Wish,
    ) -> Result<Value, Refusal> {
        let over = || refused("unavailable", "The App's session ended.");
        let too_many = || {
            refused(
                "too_many",
                "As many Apps as may answer in the background do.",
            )
        };
        let unseen = || {
            refused(
                "not_in_front",
                "An App starts its server while the user looks at it.",
            )
        };
        // One that may not have it hears so at once.
        let may = || {
            let state = self.state();
            let running = state.running.get(session).ok_or_else(over)?;
            // A widget, or an engine that acts for the App, has no window.
            let serves = running.serves.as_ref().ok_or_else(|| {
                refused(
                    "not_in_front",
                    "Only the open App itself can have a server.",
                )
            })?;
            // The grant may have ended since the App started.
            if Some(wish.access) > serves.access {
                return Err(not_granted());
            }
            if wish.background && !state.ledger.may_hold(app_id) {
                return Err(too_many());
            }
            let asked = Asked {
                access: wish.access,
                ends: serves.ends[wish.access as usize],
                taken_back: serves.taken_back,
            };
            Ok((serves.gate.clone(), plain(&serves.name), asked))
        };
        may()?;
        // Also not again behind the user who just stopped it.
        if !self.may_start_again(session, &wish) && !self.shows(session, app_id).await {
            return Err(unseen());
        }
        let (gate, name, asked) = may()?;
        let access = wish.access;
        let scope = wish.access.consent();
        let ask = async || self.ask(session, asked, Asks { name, access }).await;
        let stands = || self.over(session, asked).is_none();
        match gate.decide(DEVICE_HTTP, &scope, ask, stands).await {
            Decision::Allowed => {}
            Decision::Refused => return Err(not_consented()),
            Decision::NotInFront => {
                return Err(self.over(session, asked).unwrap_or_else(|| {
                    refused(
                        "not_in_front",
                        "The user has to be asked first, and the App is not in front of them.",
                    )
                }));
            }
        }
        let server = {
            let _turn = lock(&self.serving.turn);
            // It may have been taken back since.
            if !self.serving.consents.allows(app_id, DEVICE_HTTP, &scope) {
                return Err(not_consented());
            }
            let server = {
                let mut guard = self.state();
                let state = &mut *guard;
                let seen = state.visible.contains(session);
                let running = state.running.get_mut(session).ok_or_else(over)?;
                let serves = running.serves.as_mut().ok_or_else(over)?;
                if !(seen || serves.restarts(&wish)) {
                    return Err(unseen());
                }
                if Some(wish.access) > serves.access {
                    return Err(not_granted());
                }
                if !state.ledger.hold(app_id, wish.background, Instant::now()) {
                    return Err(too_many());
                }
                let servers = self.serving.servers.as_ref().ok_or_else(over)?;
                let new = || {
                    let tells = Tells {
                        session: session.to_owned(),
                        runner: self.runner.clone(),
                        sessions: Arc::downgrade(self),
                        runtime: self.runtime.clone(),
                        listening: self.serving.listening.clone(),
                    };
                    let tells = Box::new(tells);
                    Ends(Server::new(app_id, servers.clone(), seen, tells))
                };
                serves.restarts = None;
                serves.server.get_or_insert_with(new).0.clone()
            };
            // Before it begins: a server that ends meanwhile is not kept.
            let restarts = wish.background.then_some(wish.access);
            self.keep_restart(session, app_id, restarts);
            server.set_confirmed(!self.serving.is_unconfirmed(app_id));
            server.begin(wish).map(|()| server)
        };
        let started = match server {
            Ok(server) => server.settled().await,
            Err(why) => Err(why),
        };
        self.wake.notify_one();
        self.tell_servers();
        started.map_err(|why| {
            self.release(session);
            refused("failed", &why)
        })
    }

    /// Whether the user looks at the App in `session`: waits for one that was
    /// just opened, which starts its server before the UI shows it. Nobody
    /// comes to look at one that Hatch started again.
    async fn shows(&self, session: &str, app_id: &str) -> bool {
        let until = tokio::time::Instant::now() + self.serving.patience().shown;
        loop {
            let left = self.serving.left.notified();
            tokio::pin!(left);
            left.as_mut().enable();
            {
                let state = self.state();
                if state.visible.contains(session) {
                    return true;
                }
                let running = state.running.get(session);
                let opens = running.is_some_and(|running| !running.shown);
                if !opens || state.unasked.contains(app_id) {
                    return false;
                }
            }
            if self.is_ended() || tokio::time::timeout_at(until, left).await.is_err() {
                return false;
            }
        }
    }

    /// Why a yes to what the App in `session` asked counts no more, if so.
    fn over(&self, session: &str, asked: Asked) -> Option<Refusal> {
        let state = self.state();
        let serves = state.running.get(session)?.serves.as_ref()?;
        if Some(asked.access) > serves.access || serves.ends[asked.access as usize] != asked.ends {
            Some(not_granted())
        } else if serves.taken_back != asked.taken_back {
            Some(not_consented())
        } else {
            None
        }
    }

    /// Asks the user, as long as they look at the App and its grant stands.
    async fn ask(&self, session: &str, asked: Asked, asks: Asks) -> Answer {
        /// The numbers of the questions of all accounts.
        static QUESTIONS: AtomicU64 = AtomicU64::new(0);
        let question = QUESTIONS.fetch_add(1, Ordering::SeqCst);
        let (sender, mut answered) = oneshot::channel();
        let mut sender = Some(sender);
        loop {
            let left = self.serving.left.notified();
            tokio::pin!(left);
            left.as_mut().enable();
            if !self.state().visible.contains(session)
                || self.is_ended()
                || self.over(session, asked).is_some()
            {
                if sender.is_none() {
                    self.events.unask(question);
                }
                return Answer::Unanswered;
            }
            if let Some(sender) = sender.take() {
                let answer = Box::new(move |answer| {
                    let _ = sender.send(answer);
                });
                self.events.ask(question, asks.clone(), answer);
            }
            tokio::select! {
                answer = &mut answered => return answer.unwrap_or(Answer::Unanswered),
                () = left => {}
            }
        }
    }

    /// Ends the server of the App in `session`: it asked for it, or the
    /// user did, in the list of Apps.
    pub fn stop_server(&self, session: &str) {
        if let Some(server) = self.server_of(session) {
            server.stop();
        }
        self.release(session);
        self.tell_servers();
    }

    /// The App in `session` stops off screen as any other again, and does
    /// not start again with Hatch.
    fn release(&self, session: &str) {
        let mut guard = self.state();
        let State {
            running, ledger, ..
        } = &mut *guard;
        let running = running.get_mut(session);
        let app = running.and_then(|running| {
            let serves = running.serves.as_mut()?;
            serves.restarts = None;
            running.runs.place().map(str::to_owned)
        });
        if let Some(app) = &app {
            ledger.hold(app, false, Instant::now());
        }
        drop(guard);
        if let Some(app) = app {
            self.serving.over(&app);
        }
        self.wake.notify_one();
    }

    // ---- starting again with Hatch ----

    /// Starts the Apps whose servers went on in the background as Hatch quit
    /// again, without a window. Once: a UI that shows them is there now.
    pub fn restart_servers(self: &Arc<Self>) {
        let serving = &self.serving;
        if serving.servers.is_none() || serving.restarted.swap(true, Ordering::SeqCst) {
            return;
        }
        let apps = serving.restarts.apps();
        if !apps.is_empty() {
            self.runtime.spawn(self.clone().restart(apps));
        }
    }

    /// The App in `session` starts again with Hatch, with a server of
    /// `access`; `None`: not.
    pub(super) fn keep_restart(&self, session: &str, app_id: &str, access: Option<Access>) {
        self.serving.restarts.set(app_id, access);
        // What ends the session cleared the entry before this, or does after.
        if !self.state().running.contains_key(session) {
            self.serving.over(app_id);
        }
    }

    /// Whether the App in `session` may start `wish` again with Hatch.
    fn may_start_again(&self, session: &str, wish: &Wish) -> bool {
        let state = self.state();
        let serves = state.running.get(session).and_then(|r| r.serves.as_ref());
        serves.is_some_and(|serves| serves.restarts(wish))
    }

    /// The access of the server the App in `session` may start again now.
    fn restarts(&self, session: &str) -> Option<Access> {
        let state = self.state();
        state.running.get(session)?.serves.as_ref()?.restarts
    }

    async fn restart(self: Arc<Self>, mut apps: Vec<String>) {
        let first = lock(&self.serving.restart_times).1;
        let mut wait = first;
        loop {
            let ending = self.ending.notified();
            let network = self.serving.retry.notified();
            tokio::pin!(ending, network);
            ending.as_mut().enable();
            network.as_mut().enable();
            if self.is_ended() {
                return;
            }
            let mut later = Vec::new();
            for app in apps {
                if !self.restart_app(&app).await {
                    later.push(app);
                }
            }
            if later.is_empty() {
                return;
            }
            apps = later;
            tokio::select! {
                () = ending => return,
                // The network that comes with a login changes many times.
                () = network => wait = first,
                () = tokio::time::sleep(wait) => {
                    wait = (wait * 2).min(LONGEST_RESTART_RETRY);
                }
            }
        }
    }

    /// Whether it is settled: App `app_id` runs, or is not to start again in
    /// this run of Hatch.
    async fn restart_app(self: &Arc<Self>, app_id: &str) -> bool {
        // First what it is granted now: an App that may have no server any
        // more does not start for one.
        if !self.check_grant(app_id).await {
            return false;
        }
        if !self.serving.is_to_restart(app_id) {
            return true;
        }
        match self.open_session(OpenRequest::app(app_id), false).await {
            Ok(_) => true,
            Err(why) => {
                log::info!("hatch: an App did not start again for its server: {why}");
                self.state().unasked.remove(app_id);
                // The next run may find another package, or be newer.
                let refused = [
                    OpenFailure::INCOMPATIBLE_PACKAGE,
                    OpenFailure::UNTRUSTED_PACKAGE,
                    OpenFailure::UNSUPPORTED_RUNTIME,
                ];
                refused.contains(&why.code) || !self.serving.is_to_restart(app_id)
            }
        }
    }

    /// Whether App `app_id` starts for its server alone, which it may not
    /// have any more: nobody would see that it runs.
    pub(super) fn is_unwanted(&self, app_id: &str) -> bool {
        let unasked = self.state().unasked.contains(app_id);
        unasked && !self.serving.is_to_restart(app_id)
    }

    /// The App in `session`, whose server is to start again, has a while for
    /// it. One that did not is as any other App; one that nobody opened goes,
    /// also when its server ended meanwhile.
    pub(super) fn await_server(self: &Arc<Self>, session: &str, app_id: &str) {
        let patience = lock(&self.serving.restart_times).0;
        let (sessions, session, app_id) =
            (Arc::downgrade(self), session.to_owned(), app_id.to_owned());
        self.runtime.spawn(async move {
            tokio::time::sleep(patience).await;
            let Some(sessions) = sessions.upgrade() else {
                return;
            };
            let (unseen, began) = {
                let state = sessions.state();
                let Some(running) = state.running.get(&session) else {
                    return;
                };
                let serves = running.serves.as_ref();
                (
                    state.unasked.contains(&app_id) && !running.shown,
                    serves.is_some_and(|serves| serves.restarts.is_none()),
                )
            };
            if unseen && !(began && sessions.serving.is_to_restart(&app_id)) {
                sessions.end(&session, Ended::Closed);
            } else if !began {
                sessions.release(&session);
            }
        });
    }

    #[cfg(test)]
    pub(crate) fn set_restart_times(&self, patience: Duration, retry: Duration) {
        *lock(&self.serving.restart_times) = (patience, retry);
    }

    // ---- what the servers hear and tell ----

    /// The Apps on screen changed.
    pub(super) fn serve_visible(&self, visible: &HashSet<String>) {
        for (session, server) in self.servers() {
            server.set_on_screen(visible.contains(&session));
        }
        self.serving.left();
    }

    /// This device may be in other networks now, or was without one
    /// (`lost`).
    pub fn network_changed(&self, lost: bool) {
        for (_, server) in self.servers() {
            server.network_changed(lost);
        }
        self.serving.retry.notify_waiters();
    }

    fn servers(&self) -> Vec<(String, Arc<Server>)> {
        let state = self.state();
        let servers = state.running.iter().filter_map(|(session, running)| {
            let server = running.serves.as_ref()?.server.as_ref()?;
            Some((session.clone(), server.0.clone()))
        });
        servers.collect()
    }

    /// Tells the UI which Apps have a server, where that changed. One that
    /// only waits for its App to be shown again is none to stop.
    pub(super) fn tell_servers(&self) {
        let mut told = lock(&self.serving.told);
        let mut now: Vec<Reachable> = self
            .servers()
            .into_iter()
            .filter(|(_, server)| server.is_open() || server.wish().is_some_and(|w| w.background))
            .map(|(session, server)| Reachable {
                session,
                app: server.app().to_owned(),
                reachable: server.is_open(),
                reason: server.reason(),
            })
            .collect();
        now.sort_by(|a, b| a.session.cmp(&b.session));
        if *told != now {
            self.events.servers(&now);
            *told = now;
        }
    }

    // ---- consents and grants ----

    /// What the user allowed the Apps on this device.
    pub fn consents(&self) -> Result<Vec<Consent>, String> {
        self.serving.consents.list()
    }

    /// The user takes back what they allowed App `app_id`; whether that is
    /// kept. If not it is over for now, and still in the list.
    pub fn withdraw_consent(&self, app_id: &str, capability: &str) -> bool {
        let _turn = lock(&self.serving.turn);
        if capability == DEVICE_HTTP {
            // First: a yes under way is then either seen here or refused.
            for running in self.state().running.values_mut() {
                if matches!(&running.runs, Runs::App(id) if id == app_id)
                    && let Some(serves) = &mut running.serves
                {
                    serves.taken_back += 1;
                }
            }
            self.serving.left();
        }
        self.end_consent(app_id, capability)
    }

    /// Ends what the user allowed, and with a server the key that let others
    /// in; whether both are kept.
    fn end_consent(&self, app_id: &str, capability: &str) -> bool {
        let consents = &self.serving.consents;
        if capability == DEVICE_HTTP {
            for session in self.sessions_with_server(app_id) {
                self.stop_server(&session);
            }
            self.serving.over(app_id);
            if let Some(servers) = self.serving.servers.clone()
                && let Err(why) = servers.forget(app_id)
            {
                log::warn!("hatch: could not delete the key of an App's server: {why}");
                // The consent goes with the key, or nobody could try again.
                let app = app_id.to_owned();
                consents.suspend(app_id, capability, move || servers.forget(&app).is_ok());
                return false;
            }
        }
        let ended = consents.narrow(app_id, capability, None);
        if let Err(why) = &ended {
            log::warn!("hatch: could not end a consent on the disk: {why}");
        }
        ended.is_ok()
    }

    fn sessions_with_server(&self, app_id: &str) -> Vec<String> {
        let state = self.state();
        let of_app = state.running.iter().filter(|(_, running)| {
            running.serves.is_some() && matches!(&running.runs, Runs::App(id) if id == app_id)
        });
        of_app.map(|(session, _)| session.clone()).collect()
    }

    /// The platform's grant allows App `app_id` a server with `access` now.
    /// What it no longer allows ends, and with it what the user allowed: a
    /// later grant asks them again.
    pub(super) fn granted(&self, app_id: &str, access: Option<Access>) {
        let _turn = lock(&self.serving.turn);
        for running in self.state().running.values_mut() {
            if matches!(&running.runs, Runs::App(id) if id == app_id)
                && let Some(serves) = &mut running.serves
            {
                serves.grant(access);
            }
        }
        lock(&self.serving.unread).since.remove(app_id);
        // A question for more is none any longer.
        self.serving.left();
        let Some(access) = access else {
            self.end_consent(app_id, DEVICE_HTTP);
            return;
        };
        let most = access.consent();
        let narrowed = (self.serving.consents).narrow(app_id, DEVICE_HTTP, Some(&most));
        if let Err(why) = narrowed {
            log::warn!("hatch: could not end a consent on the disk: {why}");
        }
        if self.serving.restarts.of(app_id) > Some(access) {
            self.serving.over(app_id);
        }
        for session in self.sessions_with_server(app_id) {
            let wish = self.server_of(&session).and_then(|server| server.wish());
            if wish.is_some_and(|wish| wish.access > access) {
                self.stop_server(&session);
            }
            if let Some(server) = self.server_of(&session) {
                server.set_confirmed(true);
            }
        }
    }

    /// Asks the instance what the Apps that have a server, or may have one
    /// by the user's consent, are granted now: some App changed there.
    pub async fn check_grants(self: &Arc<Self>) {
        self.serving.changes.fetch_add(1, Ordering::SeqCst);
        if self.serving.servers.is_none() || self.serving.check_waits.swap(true, Ordering::SeqCst) {
            return;
        }
        let _checks = self.serving.checks.lock().await;
        self.serving.check_waits.store(false, Ordering::SeqCst);
        for app_id in self.may_serve() {
            if self.is_ended() {
                return;
            }
            self.ask_grant(&app_id).await;
        }
    }

    /// The open Apps that may have a server, and those the user allowed one.
    fn may_serve(&self) -> BTreeSet<String> {
        let mut apps: BTreeSet<String> = {
            let state = self.state();
            let serving = state.running.values().filter(|r| r.serves.is_some());
            let places = serving.filter_map(|r| r.runs.place().map(str::to_owned));
            places.collect()
        };
        let consents = self.consents().unwrap_or_default();
        apps.extend(consents.into_iter().map(|consent| consent.app_id));
        apps
    }

    /// Asks for one App, which opened while some App changed or is to start
    /// again; whether the instance said.
    pub(super) async fn check_grant(self: &Arc<Self>, app_id: &str) -> bool {
        let _checks = self.serving.checks.lock().await;
        self.ask_grant(app_id).await
    }

    async fn ask_grant(self: &Arc<Self>, app_id: &str) -> bool {
        let (origin, token) = (&self.account.origin, &self.account.token);
        match describe(&self.instances, origin, token, app_id).await {
            Ok(app) if app.app_id == app_id => {
                let lives = app.runtime().is_ok();
                let access = lives.then(|| server_access(&app.native_grants));
                self.granted(app_id, access.flatten());
            }
            Err(why) if why.code == OpenFailure::NOT_FOUND => self.granted(app_id, None),
            _ => {
                self.unread(app_id);
                return false;
            }
        }
        true
    }

    /// Nothing is known of App `app_id`'s grant, and the instance does not
    /// say a second time that it changed: it is asked again until it
    /// answers. A server goes on meanwhile, but not for long.
    fn unread(self: &Arc<Self>, app_id: &str) {
        let patience = self.serving.patience();
        let mut unread = lock(&self.serving.unread);
        if !unread.since.contains_key(app_id) {
            unread.since.insert(app_id.to_owned(), Instant::now());
            let (sessions, app_id) = (Arc::downgrade(self), app_id.to_owned());
            self.runtime.spawn(async move {
                tokio::time::sleep(patience.unconfirmed).await;
                if let Some(sessions) = sessions.upgrade() {
                    sessions.unconfirm(&app_id);
                }
            });
        }
        if !std::mem::replace(&mut unread.asks, true) {
            let sessions = Arc::downgrade(self);
            self.runtime.spawn(async move {
                let mut wait = patience.first;
                loop {
                    tokio::time::sleep(wait).await;
                    wait = (wait * 2).min(patience.longest);
                    match sessions.upgrade() {
                        Some(sessions) if sessions.read_again().await => {}
                        _ => return,
                    }
                }
            });
        }
    }

    /// Asks for the grants that could not be read; whether some still have
    /// to be.
    async fn read_again(self: &Arc<Self>) -> bool {
        if self.is_ended() {
            return false;
        }
        let _checks = self.serving.checks.lock().await;
        let may = self.may_serve();
        let apps: Vec<String> = {
            let mut unread = lock(&self.serving.unread);
            unread.since.retain(|app_id, _| may.contains(app_id));
            unread.since.keys().cloned().collect()
        };
        for app_id in apps {
            self.ask_grant(&app_id).await;
        }
        let mut unread = lock(&self.serving.unread);
        unread.asks = !unread.since.is_empty();
        unread.asks
    }

    /// Closes the servers of App `app_id`, if nobody knows by now whether
    /// its grant stands. Consent and key stay.
    fn unconfirm(&self, app_id: &str) {
        let _turn = lock(&self.serving.turn);
        if !self.serving.is_unconfirmed(app_id) {
            return;
        }
        for session in self.sessions_with_server(app_id) {
            if let Some(server) = self.server_of(&session) {
                server.set_confirmed(false);
            }
        }
    }
}
