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

use crate::contract::*;
use crate::instance::{BeginError, Instances, MAX_SIGN_IN, Poll, Probe, StatusError, User};
use crate::origin::instance_origin;
use crate::store::{InstanceStore, Session};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::Notify;

/// How long a sign-out or a removal waits for the instance to revoke the
/// session: less than the UI waits for the answer (30 seconds).
pub const REVOKE_DEADLINE: Duration = Duration::from_secs(20);
/// The foreground session check runs at most this often.
const FOREGROUND_CHECK_GAP: Duration = Duration::from_secs(15);
/// What a slow-down adds to the polling interval.
const SLOW_DOWN: Duration = Duration::from_secs(5);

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
}

/// The platform layer: engines, windows and the system.
pub trait Shell: Send + Sync + 'static {
    /// Stops the engine running now, if any, and starts `start`'s. Called
    /// after the call that caused the switch was answered, in the order of
    /// the engines' ids, while the host holds its state: it must not call
    /// the host back, and hands the work to the platform layer's UI thread.
    fn start_engine(&self, start: EngineStart);
    /// Sends event `name` to `engine`, if it still runs.
    fn send(&self, engine: EngineId, name: &str, data: Value);
    /// Opens `url` in the system's browser (or mail, phone) app.
    fn open_url(&self, url: &str) -> bool;
    /// Deletes what the host kept under a removed instance's storage name
    /// ([`EngineStart::storage`]): the platform UI's storage and its cached
    /// package. The list no longer names it, so what stays is deleted at
    /// the next start.
    fn forget_instance(&self, storage: &str);
}

/// The answer to a call: a value, or a refusal with its message.
pub type Reply = Box<dyn FnOnce(Result<Value, String>) + Send>;

/// How the host names itself in `hello`.
#[derive(Debug, Clone)]
pub struct HostInfo {
    pub name: String,
    pub version: String,
    pub platform: String,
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
    language: Option<String>,
    last_check: Option<Instant>,
    /// Tokens refused this run, so a refusal is acted on once.
    refused: Vec<String>,
}

pub struct Host<S: Shell> {
    shell: S,
    instances: Instances,
    runtime: tokio::runtime::Handle,
    info: HostInfo,
    state: Mutex<State>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or_default()
}

fn random_id() -> String {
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
    ) -> Arc<Self> {
        Arc::new(Self {
            shell,
            instances,
            runtime,
            info,
            state: Mutex::new(State {
                store,
                engine: None,
                next_engine: 0,
                attempt: None,
                next_attempt: 0,
                theme: None,
                theme_reads: 0,
                theme_kept: 0,
                language: None,
                last_check: None,
                refused: Vec::new(),
            }),
        })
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

    /// The language the signed-in user picked, as the UI last posted it.
    pub fn language(&self) -> Option<String> {
        self.state().language.clone()
    }

    /// Starts the first engine: the instance used last when its session
    /// lives, else the picker.
    pub fn launch(&self) {
        let role = {
            let mut state = self.state();
            match state.store.current().map(str::to_owned) {
                Some(origin) if state.store.session(&origin).is_some() => Role::SignedIn { origin },
                _ => Role::Picker,
            }
        };
        self.start(role);
    }

    /// Stops the running engine and starts one for `role`.
    fn start(&self, role: Role) {
        self.start_from(None, role);
    }

    /// [`Self::start`], if `from` is still the engine running (`None`:
    /// whichever runs); whether it started.
    fn start_from(&self, from: Option<EngineId>, role: Role) -> bool {
        // The shell hears of the start under the same lock that numbered
        // it, so starts reach it in the order the host made them.
        let mut state = self.state();
        {
            if from.is_some_and(|from| state.engine.as_ref().map(|(id, _)| *id) != Some(from)) {
                return false;
            }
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
            state.engine = Some((id, role.clone()));
            log::info!("hatch: engine {} starts {:?}", id.0, role);
            self.shell.start_engine(EngineStart { id, role, storage });
        }
        drop(state);
        true
    }

    /// The UI's calls and posts. A call from an engine that no longer runs,
    /// or that its role does not allow, is refused as one the host does not
    /// handle.
    pub fn call(self: &Arc<Self>, engine: EngineId, name: &str, data: Value, reply: Reply) {
        let Some(role) = self.role(engine) else {
            reply(Err("this engine has stopped".into()));
            return;
        };
        let picker = role == Role::Picker;
        if PICKER_CALLS.contains(&name) && !picker {
            reply(Err(format!("{name} is not handled here")));
            return;
        }
        match (name, &role) {
            (HELLO, _) => reply(Ok(self.hello(&role))),
            (SESSION_GET, _) => {
                let session = self.session_of(&role);
                reply(Ok(session.map(|s| session_json(&s)).unwrap_or(Value::Null)));
            }
            (SESSION_EXPIRED, Role::SignedIn { origin }) => {
                reply(Ok(Value::Null));
                self.session_refused(engine, origin, &data);
            }
            (URL_OPEN, _) => reply(self.open_url(&data)),
            (THEME_GET, Role::SignedIn { origin }) => self.theme_get(origin.clone(), reply),
            (THEME_CHANGED, Role::SignedIn { origin }) => {
                reply(Ok(Value::Null));
                self.theme_changed(engine, origin.clone());
            }
            (LANGUAGE_CHANGED, Role::SignedIn { .. }) => {
                reply(Ok(Value::Null));
                let language = data
                    .get("language")
                    .and_then(Value::as_str)
                    .filter(|l| l.len() <= 35)
                    .map(str::to_owned);
                self.state().language = language;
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
                let (answer, next) = self.select(&data);
                reply(Ok(answer));
                if let Some(next) = next {
                    self.start_from(Some(engine), next);
                }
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

    fn hello(&self, role: &Role) -> Value {
        let capabilities: &[&str] = match role {
            Role::Picker => &PICKER_CAPABILITIES,
            Role::SignedIn { .. } => &SIGNED_IN_CAPABILITIES,
        };
        json!({
            "contract": { "min": CONTRACT_MIN, "max": CONTRACT_MAX },
            "host": {
                "name": self.info.name,
                "version": self.info.version,
                "platform": self.info.platform,
            },
            "capabilities": capabilities,
        })
    }

    /// A signed-in engine's session: its own instance's, never another's.
    fn session_of(&self, role: &Role) -> Option<Session> {
        match role {
            Role::Picker => None,
            Role::SignedIn { origin } => self.state().store.session(origin),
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

    /// The instance refused `data.token` (a post, or the foreground check).
    fn session_refused(&self, engine: EngineId, origin: &str, data: &Value) {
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
        self.expire(engine, origin, token);
    }

    fn expire(&self, engine: EngineId, origin: &str, token: &str) {
        {
            let mut state = self.state();
            if state.engine.as_ref().map(|(id, _)| *id) != Some(engine) {
                return;
            }
            if state.refused.iter().any(|refused| refused == token) {
                return;
            }
            if !state.store.expire(origin, token) {
                return;
            }
            state.refused.push(token.to_owned());
        }
        log::warn!("hatch: {origin} refused the session; showing the picker");
        // The engine hears its session ended, then gives way to the picker:
        // unless the user went elsewhere meanwhile.
        self.shell.send(engine, SESSION_CHANGED, Value::Null);
        self.start_from(Some(engine), Role::Picker);
    }

    /// Checks the signed-in session when the app comes back to the
    /// foreground: a 401 ends it as a refused token does; no answer keeps it.
    pub fn foreground(self: &Arc<Self>) {
        let (engine, session) = {
            let mut state = self.state();
            // A list write that failed is tried again.
            state.store.flush();
            let Some((engine, Role::SignedIn { origin })) = state.engine.clone() else {
                return;
            };
            if state
                .last_check
                .is_some_and(|last| last.elapsed() < FOREGROUND_CHECK_GAP)
            {
                return;
            }
            state.last_check = Some(Instant::now());
            let Some(session) = state.store.session(&origin) else {
                return;
            };
            (engine, session)
        };
        let host = self.clone();
        self.runtime.spawn(async move {
            let answer = host
                .instances
                .session_user(&session.origin, &session.token)
                .await;
            if answer == Err(StatusError::Unauthorized) {
                host.expire(engine, &session.origin, &session.token);
            }
        });
    }

    fn sign_out(self: &Arc<Self>, engine: EngineId, origin: String, reply: Reply) {
        // The token is forgotten here, before any request: while the
        // instance takes its time, the picker cannot start an engine with it.
        let (token, forgotten) = {
            let mut state = self.state();
            let token = state.store.session(&origin).map(|s| s.token);
            (token, state.store.forget(&origin))
        };
        let host = self.clone();
        self.runtime.spawn(async move {
            // 1. This device's push registration (none yet: contract 1.3).
            // 2. The session on the instance; offline, it is forgotten anyway.
            let revoked = match &token {
                Some(token) => host.instances.revoke(&origin, token, REVOKE_DEADLINE).await,
                None => true,
            };
            if !revoked {
                log::warn!("hatch: {origin} did not revoke the session");
            }
            // Neither the instance nor this device let go of the session:
            // the next run would find it again. It is put back, and the UI
            // says it could not sign out.
            if !revoked && !forgotten.held {
                host.state().store.restore(forgotten);
                reply(Ok(error(
                    "not_signed_out",
                    "Hatch could not forget the session on this device, and the instance did not answer.",
                )));
                return;
            }
            // 3. The engine's App sessions (contract 1.1, none yet).
            // 4. The UI hears it is signed out.
            host.shell.send(engine, SESSION_CHANGED, Value::Null);
            reply(Ok(json!({ "signedOut": true })));
            host.start_from(Some(engine), Role::Picker);
        });
    }

    // ---- the theme ----

    fn theme_get(self: &Arc<Self>, origin: String, reply: Reply) {
        let cached = {
            let mut state = self.state();
            let token = state.store.session(&origin).map(|session| session.token);
            state
                .theme
                .as_ref()
                .filter(|(o, t, _)| *o == origin && Some(t) == token.as_ref())
                .map(|(_, _, theme)| theme.clone())
        };
        if let Some(theme) = cached {
            reply(Ok(theme));
            return;
        }
        let host = self.clone();
        self.runtime.spawn(async move {
            match host.read_theme(&origin, None).await {
                Some(theme) => reply(Ok(theme)),
                None => reply(Err("the theme is not available".into())),
            }
        });
    }

    fn theme_changed(self: &Arc<Self>, engine: EngineId, origin: String) {
        let host = self.clone();
        self.runtime.spawn(async move {
            host.read_theme(&origin, Some(engine)).await;
        });
    }

    /// Reads the user's theme, and sends it to `to` while that engine runs.
    /// A read is kept and sent only if no read begun after it was: themes
    /// reach the engine in the order they were asked for. One that ends
    /// after its session did is dropped: it is not the user's now.
    async fn read_theme(&self, origin: &str, to: Option<EngineId>) -> Option<Value> {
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
        if read > state.theme_kept {
            state.theme_kept = read;
            state.theme = Some((origin.to_owned(), session.token, theme.clone()));
            if let Some(engine) = to
                && state.engine.as_ref().map(|(id, _)| *id) == Some(engine)
            {
                // Under the lock, so a later read cannot be sent first.
                self.shell.send(engine, THEME_EVENT, theme.clone());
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
        let (token, storage) = {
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
            let storage = state.store.storage(&origin);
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
            (token, storage)
        };
        // Named by no entry now, and never again: an origin saved again
        // gets storage of its own.
        if let Some(storage) = storage {
            self.shell.forget_instance(&storage);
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

    /// The answer, and the engine to start once it is on its way.
    fn select(&self, data: &Value) -> (Value, Option<Role>) {
        let Some(origin) = origin_of(data) else {
            return (error("not_found", "Not saved."), None);
        };
        let mut state = self.state();
        if !state.store.contains(&origin) {
            return (error("not_found", "Not saved."), None);
        }
        if state.store.session(&origin).is_none() {
            return (error("signed_out", "Sign in first."), None);
        }
        if let Err(failure) = state.store.use_instance(&origin) {
            log::warn!("hatch: {origin} could not be made the current instance: {failure}");
            return (
                error("not_saved", "Hatch could not save the instance list."),
                None,
            );
        }
        (json!({ "selected": true }), Some(Role::SignedIn { origin }))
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
                        BeginError::Refused => {
                            error("refused", "The instance did not start a sign-in.")
                        }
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
                match state.store.sign_in(origin, &token, user) {
                    Ok(previous) => {
                        state.refused.retain(|refused| *refused != token);
                        Ok(previous)
                    }
                    Err(failure) => Err(Some(Unsaved(failure))),
                }
            }
        };
        match saved {
            Ok(previous) => {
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

#[cfg(test)]
mod tests;
