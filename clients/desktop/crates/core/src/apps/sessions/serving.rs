//! The servers the open Apps have on this device ([`device_http`]): who may
//! have one, by the platform's grant and the user's consent, and what ends
//! it.

use super::{Account, AppSessions, OpenFailure, Places, Runner, Runs};
use crate::apps::bridge::{Refusal, ServerCall, server_access};
use crate::apps::catalog::{DEVICE_HTTP, SERVER_CHANGED_EVENT, SERVER_REQUEST_EVENT};
use crate::apps::consent::{self, Answer, Consent, Consents, Decision, Gate};
use crate::apps::device_http::check::Access;
use crate::apps::device_http::keys::{self, Keys};
use crate::apps::device_http::{NONE, Outside, Server, Servers, Wish};
use crate::apps::packages::describe;
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::time::Instant;
use tokio::sync::{Notify, oneshot};

/// The longest name of an App in a question.
const MAX_NAME: usize = 40;

/// What the host asks before an App has a server.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConsentQuestion {
    pub title: String,
    pub message: String,
}

/// An App with a server (`servers.changed`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reachable {
    pub session: String,
    /// It listens now, rather than waits for a network.
    pub reachable: bool,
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
    server: Option<Ends>,
}

impl Serves {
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
/// before.
#[derive(Clone, Copy)]
struct Asked {
    access: Access,
    ends: u64,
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
    told: Mutex<Vec<Reachable>>,
    listening: Arc<Mutex<usize>>,
    /// Some App may have left the screen.
    left: Notify,
    checks: tokio::sync::Mutex<()>,
    check_waits: AtomicBool,
    /// How often some App changed on the instance: a grant read before is
    /// not known to stand.
    changes: AtomicU64,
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
        }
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
            server: None,
        }
    }

    /// Some App may have left the screen, or ended.
    pub fn left(&self) {
        self.left.notify_waiters();
    }

    /// The account's sessions end: what a sign-out moves away is not written
    /// again.
    pub fn end(&self) {
        self.consents.end();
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

    fn changed(&self, state: Value) {
        self.runner.send(&self.session, SERVER_CHANGED_EVENT, state);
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
        let sessions = self.sessions.clone();
        self.runtime.spawn(async move {
            if let Some(sessions) = sessions.upgrade() {
                sessions.tell_servers();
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
        None if plain.is_empty() => "This App".into(),
        None => plain,
    }
}

/// Marks that turn the direction of the text around, the question's too.
fn is_direction(c: char) -> bool {
    matches!(c, '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

fn question(name: &str, access: Access) -> ConsentQuestion {
    let name = plain(name);
    let (title, message) = match access {
        Access::Link => (
            format!("Let “{name}” answer devices that have its link?"),
            format!(
                "{name} wants to answer requests from devices that have its link, on the \
                 networks this device is connected to. Others on the network may be able to \
                 read what is sent."
            ),
        ),
        Access::Open => (
            format!("Let “{name}” answer everyone on the network?"),
            format!(
                "{name} wants to answer anyone on the networks this device is connected to, \
                 without a key. Others on the network may be able to read what is sent."
            ),
        ),
    };
    ConsentQuestion { title, message }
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
            ServerCall::Status => said(Ok(
                server.map_or_else(|| NONE.clone(), |server| server.said())
            )),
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
        let (gate, name, asked) = {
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
            // Also not again behind the user who just stopped it.
            if !state.visible.contains(session) {
                return Err(unseen());
            }
            if wish.background && !state.ledger.may_hold(app_id) {
                return Err(too_many());
            }
            let asked = Asked {
                access: wish.access,
                ends: serves.ends[wish.access as usize],
            };
            (serves.gate.clone(), serves.name.clone(), asked)
        };
        let scope = wish.access.consent();
        let ask = async || self.ask(session, asked, question(&name, wish.access)).await;
        let granted = || !self.is_over(session, asked);
        match gate.decide(DEVICE_HTTP, &scope, ask, granted).await {
            Decision::Allowed => {}
            Decision::Refused => return Err(not_consented()),
            Decision::NotInFront if !granted() => return Err(not_granted()),
            Decision::NotInFront => {
                return Err(refused(
                    "not_in_front",
                    "The user has to be asked first, and the App is not in front of them.",
                ));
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
                if !state.visible.contains(session) {
                    return Err(unseen());
                }
                let running = state.running.get_mut(session).ok_or_else(over)?;
                let serves = running.serves.as_mut().ok_or_else(over)?;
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
                    Ends(Server::new(app_id, servers.clone(), true, tells))
                };
                serves.server.get_or_insert_with(new).0.clone()
            };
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

    /// Whether the grant by which the App in `session` asks has ended.
    fn is_over(&self, session: &str, asked: Asked) -> bool {
        let state = self.state();
        let serves = state.running.get(session).and_then(|r| r.serves.as_ref());
        serves.is_some_and(|serves| {
            Some(asked.access) > serves.access || serves.ends[asked.access as usize] != asked.ends
        })
    }

    /// Asks the user, as long as they look at the App and its grant stands.
    async fn ask(&self, session: &str, asked: Asked, question: ConsentQuestion) -> Answer {
        let (sender, mut answered) = oneshot::channel();
        let mut sender = Some(sender);
        loop {
            let left = self.serving.left.notified();
            tokio::pin!(left);
            left.as_mut().enable();
            if !self.state().visible.contains(session)
                || self.is_ended()
                || self.is_over(session, asked)
            {
                if sender.is_none() {
                    self.events.unask();
                }
                return Answer::Unanswered;
            }
            if let Some(sender) = sender.take() {
                let answer = Box::new(move |answer| {
                    let _ = sender.send(answer);
                });
                self.events.ask(question.clone(), answer);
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

    /// The App in `session` stops off screen as any other again.
    fn release(&self, session: &str) {
        let mut guard = self.state();
        let state = &mut *guard;
        let app = state.running.get(session).and_then(|r| r.runs.place());
        if let Some(app) = app {
            state.ledger.hold(app, false, Instant::now());
        }
        drop(guard);
        self.wake.notify_one();
    }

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
                reachable: server.is_open(),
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
        self.end_consent(app_id, capability)
    }

    /// Ends what the user allowed, and with a server the key that let others
    /// in; whether both are kept.
    fn end_consent(&self, app_id: &str, capability: &str) -> bool {
        let consents = &self.serving.consents;
        let mut forgotten = Ok(());
        if capability == DEVICE_HTTP {
            for session in self.sessions_with_server(app_id) {
                self.stop_server(&session);
            }
            if let Some(servers) = &self.serving.servers {
                forgotten = servers.forget(app_id);
            }
        }
        let ended = match forgotten {
            Ok(()) => consents.narrow(app_id, capability, None),
            // The consent goes with the key, or nobody could try again.
            Err(why) => {
                consents.suspend(app_id, capability);
                Err(why)
            }
        };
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
        for session in self.sessions_with_server(app_id) {
            let wish = self.server_of(&session).and_then(|server| server.wish());
            if wish.is_some_and(|wish| wish.access > access) {
                self.stop_server(&session);
            }
        }
    }

    /// Asks the instance what the Apps that have a server, or may have one
    /// by the user's consent, are granted now: some App changed there.
    pub async fn check_grants(&self) {
        self.serving.changes.fetch_add(1, Ordering::SeqCst);
        if self.serving.servers.is_none() || self.serving.check_waits.swap(true, Ordering::SeqCst) {
            return;
        }
        let _checks = self.serving.checks.lock().await;
        self.serving.check_waits.store(false, Ordering::SeqCst);
        let mut apps: BTreeSet<String> = {
            let state = self.state();
            let serving = state.running.values().filter(|r| r.serves.is_some());
            let places = serving.filter_map(|r| r.runs.place().map(str::to_owned));
            places.collect()
        };
        let consents = self.consents().unwrap_or_default();
        apps.extend(consents.into_iter().map(|consent| consent.app_id));
        for app_id in apps {
            if self.is_ended() {
                return;
            }
            self.ask_grant(&app_id).await;
        }
    }

    /// Asks for one App, which opened while some App changed.
    pub(super) async fn check_grant(&self, app_id: &str) {
        let _checks = self.serving.checks.lock().await;
        self.ask_grant(app_id).await;
    }

    async fn ask_grant(&self, app_id: &str) {
        let (origin, token) = (&self.account.origin, &self.account.token);
        match describe(&self.instances, origin, token, app_id).await {
            Ok(app) if app.app_id == app_id => {
                let lives = app.runtime().is_ok();
                let access = lives.then(|| server_access(&app.native_grants));
                self.granted(app_id, access.flatten());
            }
            Err(why) if why.code == OpenFailure::NOT_FOUND => self.granted(app_id, None),
            // Nothing is known: the next event, or the stream's next
            // connection, asks again.
            _ => {}
        }
    }
}
