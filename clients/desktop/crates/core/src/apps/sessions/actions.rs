//! What an App does without the user opening it: an action of its menu bar
//! item (`docs/glance.md`, "Taps") or one that Shortcuts runs
//! (`docs/app-actions.md`, "A run"). It runs in the App's own session when it
//! has one, so that its screen follows, else in an engine started for it
//! alone, without a window. Never in both: they would write the same storage.

use super::{AppSessions, OpenFailure, Opening, Purpose, Runs, Runtime, random_suffix};
use crate::apps::AppDescription;
use crate::apps::catalog::{Acts, MENU_BAR, MENU_BAR_ACTS};
use crate::apps::packages::describe;
use serde_json::{Map, Value, json};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;
use tokio::sync::{Notify, OwnedMutexGuard, OwnedSemaphorePermit, oneshot};

/// How long an App has for an action, waiting for its turn included.
pub const ACTION_DEADLINE: Duration = Duration::from_secs(25);
/// Engines running for actions at once, whatever their Apps.
pub const ACTION_ENGINES: usize = 2;
/// How long the user, who opens an App, waits for its action to finish
/// before it is given up.
pub const ACTION_YIELD: Duration = Duration::from_secs(5);
/// How long an engine runs on after its App answered: what the App started
/// and did not await may finish.
const DRAIN: Duration = Duration::from_millis(250);

/// What an App is asked to do.
pub struct Act {
    pub acts: &'static Acts,
    /// What the App reads of it, besides `requestId`.
    pub action: Map<String, Value>,
}

/// An App's answer.
#[derive(Debug, Clone, PartialEq)]
pub struct Acted {
    /// All it passed to [`Acts::done`].
    pub answer: Value,
    /// It ran in the App the user has open.
    pub open: bool,
}

/// Why an App gave no answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Why {
    /// Its time was up.
    Late,
    /// The account's sessions ended: a sign-out, or its platform UI left.
    Ended,
    /// The instance refused the session.
    Refused,
    /// The instance does not answer.
    Unreachable,
    /// It runs since before it was granted the capability.
    OpenedBefore,
    /// The App is no more, or holds the capability no more.
    Gone,
    /// It did not start, or stopped first.
    Unfinished,
}

/// An action that is not known to have worked: the App gave no answer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Unacted {
    pub why: Why,
    pub failure: OpenFailure,
}

impl Unacted {
    fn new(why: Why, code: &'static str, message: &str) -> Self {
        let failure = OpenFailure::new(code, message);
        Self { why, failure }
    }

    fn ended() -> Self {
        let failure = OpenFailure::signed_out();
        Self {
            why: Why::Ended,
            failure,
        }
    }

    fn unfinished(message: &str) -> Self {
        Self::new(Why::Unfinished, OpenFailure::PACKAGE_UNAVAILABLE, message)
    }
}

impl From<OpenFailure> for Unacted {
    fn from(failure: OpenFailure) -> Self {
        let why = match failure.code {
            _ if failure.session_refused => Why::Refused,
            _ if failure.unreachable => Why::Unreachable,
            OpenFailure::NOT_FOUND
            | OpenFailure::NOT_DEPLOYED
            | OpenFailure::UNSUPPORTED_RUNTIME => Why::Gone,
            _ => Why::Unfinished,
        };
        Self { why, failure }
    }
}

/// An action whose answer someone waits for.
pub(super) struct Waits {
    pub acts: &'static Acts,
    pub answer: oneshot::Sender<Value>,
}

/// An App's engine for an action, from the decision to start one: until it
/// drops, the App does not open. It takes the engine with it.
struct Acting<'a> {
    sessions: &'a AppSessions,
    runs: Runs,
    /// The App opens and waited long enough.
    give_up: Arc<Notify>,
}

impl Drop for Acting<'_> {
    fn drop(&mut self) {
        let Runs::Action(app_id) = &self.runs else {
            return;
        };
        {
            let mut state = self.sessions.state();
            let of_it = state.running.iter().filter(|(_, r)| r.runs == self.runs);
            let engines: Vec<String> = of_it.map(|(session, _)| session.clone()).collect();
            for engine in engines {
                self.sessions.take_off(&mut state, &engine);
            }
        }
        // Only now: the runner takes what it is asked in order, so the App
        // that waited starts on what this engine saved.
        self.sessions.state().acting.remove(app_id);
        self.sessions.acted.notify_waiters();
    }
}

/// An engine whose App answered, in its place while it runs on for [`DRAIN`].
struct Drains<'a> {
    _acting: Acting<'a>,
    _room: Option<OwnedSemaphorePermit>,
    _turn: OwnedMutexGuard<()>,
}

/// Where an action runs.
enum Next<'a> {
    /// In the App's session, which answers here.
    Session(oneshot::Receiver<Value>),
    /// The App is opening.
    Opening(Opening),
    /// In an engine of its own, once there is room for one.
    Room,
    Engine(Acting<'a>),
}

impl AppSessions {
    /// Runs the action `action_id` of App `app_id`'s menu bar item. An error
    /// says why it is not known to have worked.
    pub async fn act(self: &Arc<Self>, app_id: &str, action_id: &str) -> Result<(), OpenFailure> {
        let deadline = Duration::from_millis(self.action_deadline.load(Ordering::SeqCst));
        self.act_until(app_id, action_id, tokio::time::sleep(deadline))
            .await
    }

    /// [`Self::act`], given up once `deadline` ends.
    pub(super) async fn act_until(
        self: &Arc<Self>,
        app_id: &str,
        action_id: &str,
        deadline: impl Future<Output = ()>,
    ) -> Result<(), OpenFailure> {
        let mut action = Map::new();
        action.insert("actionId".into(), action_id.into());
        action.insert("source".into(), json!({ "kind": MENU_BAR }));
        let acts = &MENU_BAR_ACTS;
        let acted = self
            .run_action(app_id, Act { acts, action }, deadline)
            .await;
        match acted {
            Ok(acted) if acted.answer["ok"] == true => Ok(()),
            Ok(_) => Err(Unacted::unfinished("The App says it failed.").failure),
            Err(unacted) => Err(unacted.failure),
        }
    }

    /// Asks App `app_id` to act, and waits for its answer until `deadline`
    /// ends.
    pub async fn run_action(
        self: &Arc<Self>,
        app_id: &str,
        asked: Act,
        deadline: impl Future<Output = ()>,
    ) -> Result<Acted, Unacted> {
        let ending = self.ending.notified();
        tokio::pin!(ending);
        ending.as_mut().enable();
        if self.is_ended() {
            return Err(Unacted::ended());
        }
        let late = "The App did not answer in time.";
        let result = tokio::select! {
            // An answer that is there counts.
            biased;
            result = self.perform(app_id, asked) => result,
            () = deadline => {
                Err(Unacted::new(Why::Late, OpenFailure::PACKAGE_UNAVAILABLE, late))
            }
            () = ending => Err(Unacted::ended()),
        };
        let unacted = match result {
            Ok((acted, engine)) => {
                // What the App said stands, whatever ends meanwhile.
                if let Some(engine) = engine {
                    tokio::time::sleep(DRAIN).await;
                    drop(engine);
                }
                return Ok(acted);
            }
            // The end stops the engine too, and may be heard of that way
            // first.
            Err(it) if it.why == Why::Unfinished && self.is_ended() => Unacted::ended(),
            Err(unacted) => unacted,
        };
        if unacted.why == Why::Refused {
            self.events.unauthorized();
        }
        Err(unacted)
    }

    /// The App's answer, with the engine that gave it if that was started for
    /// it.
    async fn perform(
        self: &Arc<Self>,
        app_id: &str,
        asked: Act,
    ) -> Result<(Acted, Option<Drains<'_>>), Unacted> {
        // One at a time for an App: a second one waits for the first.
        let turn = self.state().turns.entry(app_id.into()).or_default().clone();
        let turn = turn.lock_owned().await;
        let request_id = random_suffix();
        let Act { acts, mut action } = asked;
        action.insert("requestId".into(), request_id.as_str().into());
        let action = Value::Object(action);
        let mut room = None;
        loop {
            // Before each way on: the user may have taken the capability
            // back while this waited.
            let app = self.may_act(app_id, acts).await?;
            match self.next(app_id, acts, &request_id, &action, room.is_some())? {
                Next::Session(answer) => return Ok((acted(answer.await, true)?, None)),
                Next::Opening(mut opening) => {
                    // Opened or not, the next look tells.
                    let _ = opening.wait_for(Option::is_some).await;
                }
                Next::Room => {
                    let permit = self.account.action_room.clone().acquire_owned().await;
                    room = Some(permit.map_err(|_| Unacted::ended())?);
                }
                Next::Engine(acting) => {
                    let give_up = acting.give_up.clone();
                    let alone = self.act_alone(&acting.runs, &app, acts, &request_id, action);
                    let acted = tokio::select! {
                        biased;
                        acted = alone => acted?,
                        () = give_up.notified() => {
                            return Err(Unacted::unfinished("The App opened."));
                        }
                    };
                    let drains = Drains {
                        _acting: acting,
                        _room: room,
                        _turn: turn,
                    };
                    return Ok((acted, Some(drains)));
                }
            }
        }
    }

    /// The App, if it may act so now.
    async fn may_act(&self, app_id: &str, acts: &Acts) -> Result<AppDescription, OpenFailure> {
        let (origin, token) = (&self.account.origin, &self.account.token);
        let app = describe(&self.instances, origin, token, app_id).await?;
        let native = app.runtime()? == Runtime::Native;
        if app.app_id != app_id || !native || !app.native_grants.holds(acts.capability) {
            let why = format!("The App does not hold {} now.", acts.capability);
            return Err(OpenFailure::new(OpenFailure::NOT_FOUND, why));
        }
        Ok(app)
    }

    /// Decides where the action runs, and takes that place, in one step: an
    /// App that opens meanwhile either is found here or finds the engine.
    fn next(
        &self,
        app_id: &str,
        acts: &'static Acts,
        request_id: &str,
        action: &Value,
        room: bool,
    ) -> Result<Next<'_>, Unacted> {
        let app = Runs::App(app_id.to_owned());
        let mut state = self.state();
        if self.is_ended() {
            return Err(Unacted::ended());
        }
        if let Some(session) = state.session_of(&app) {
            let running = state.running.get_mut(&session).expect("it runs");
            if !running.answers.contains(&acts) {
                // Opened before the user granted the capability: its engine
                // keeps the grant it started with.
                return Err(Unacted::new(
                    Why::OpenedBefore,
                    OpenFailure::OPENED_BEFORE,
                    "The App runs without the capability.",
                ));
            }
            let (answer, answered) = oneshot::channel();
            let waits = Waits { acts, answer };
            running.waits.insert(request_id.to_owned(), waits);
            drop(state);
            self.runner.send(&session, acts.event, action.clone());
            return Ok(Next::Session(answered));
        }
        if let Some(opening) = state.opening.get(&app) {
            return Ok(Next::Opening(opening.clone()));
        }
        if !room {
            return Ok(Next::Room);
        }
        let give_up = Arc::new(Notify::new());
        state.acting.insert(app_id.to_owned(), give_up.clone());
        Ok(Next::Engine(Acting {
            sessions: self,
            runs: Runs::Action(app_id.to_owned()),
            give_up,
        }))
    }

    async fn act_alone(
        self: &Arc<Self>,
        runs: &Runs,
        app: &AppDescription,
        acts: &'static Acts,
        request_id: &str,
        action: Value,
    ) -> Result<Acted, Unacted> {
        let opened = self.package(app).await?;
        // The package may have taken a while: its rules are those of its
        // deployment.
        let now = self.may_act(&app.app_id, acts).await?;
        if now.deployment_id != opened.app.deployment_id {
            return Err(Unacted::unfinished("The App changed while it started."));
        }
        let (answer, answered) = oneshot::channel();
        let purpose = Purpose::Action {
            acts,
            action,
            request_id: request_id.to_owned(),
            answer,
        };
        self.run_native(runs, opened, None, purpose).await?;
        acted(answered.await, false)
    }

    /// `session`'s App answered the action `request_id`; whether anyone
    /// waited for it.
    pub(super) fn answered(
        &self,
        session: &str,
        acts: &Acts,
        request_id: &str,
        answer: Value,
    ) -> bool {
        let waits = {
            let mut state = self.state();
            let waits = state.running.get_mut(session).map(|it| &mut it.waits);
            // An action is answered as it was asked.
            let waits = waits.filter(|it| it.get(request_id).is_some_and(|it| it.acts == acts));
            waits.and_then(|it| it.remove(request_id))
        };
        waits.is_some_and(|it| it.answer.send(answer).is_ok())
    }

    /// App `app_id` opens, and is listed as opening: waits until no engine
    /// acts for it, and after [`ACTION_YIELD`] gives the action up.
    pub(super) async fn take_over(&self, app_id: &str) {
        let gone = async || {
            loop {
                let acted = self.acted.notified();
                tokio::pin!(acted);
                acted.as_mut().enable();
                if !self.state().acting.contains_key(app_id) {
                    return;
                }
                acted.await;
            }
        };
        let patience = Duration::from_millis(self.action_yield.load(Ordering::SeqCst));
        if tokio::time::timeout(patience, gone()).await.is_ok() {
            return;
        }
        if let Some(give_up) = self.state().acting.get(app_id) {
            give_up.notify_one();
        }
        gone().await;
    }

    #[cfg(test)]
    pub(crate) fn set_action_times(&self, deadline: Duration, patience: Duration) {
        let millis = |time: Duration| time.as_millis() as u64;
        self.action_deadline
            .store(millis(deadline), Ordering::SeqCst);
        self.action_yield.store(millis(patience), Ordering::SeqCst);
    }
}

/// The App's answer; none when its engine ended.
fn acted(answer: Result<Value, oneshot::error::RecvError>, open: bool) -> Result<Acted, Unacted> {
    match answer {
        Ok(answer) => Ok(Acted { answer, open }),
        Err(_) => Err(Unacted::unfinished("The App ended.")),
    }
}
