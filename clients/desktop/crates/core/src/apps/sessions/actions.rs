//! The actions of an App's menu bar item (`docs/glance.md`, "Taps"): a press
//! runs in the App's own session when it has one, so that its screen follows,
//! else in an engine started for it alone, without a window. Never in both:
//! they would write the same storage.

use super::{AppSessions, OpenFailure, Opening, Purpose, Runs, Runtime, random_suffix};
use crate::apps::AppDescription;
use crate::apps::catalog::MENU_BAR;
use crate::apps::packages::describe;
use serde_json::{Value, json};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;
use tokio::sync::{Notify, oneshot};

/// The event a running App gets for an action; its payload is what an
/// engine started for one has as `host.params.glanceAction`.
pub const ACTION_EVENT: &str = "hatch.glance-action";
/// `host.params.surface` of an engine started for an action.
const ACTION_SURFACE: &str = "glance-action";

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

/// Where an action runs.
enum Next<'a> {
    /// In the App's session, which answers here.
    Session(oneshot::Receiver<bool>),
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
        let ending = self.ending.notified();
        tokio::pin!(ending);
        ending.as_mut().enable();
        if self.is_ended() {
            return Err(OpenFailure::signed_out());
        }
        let result = tokio::select! {
            result = self.perform(app_id, action_id) => result,
            () = deadline => Err(unfinished("The App did not answer in time.")),
            () = ending => Err(OpenFailure::signed_out()),
        };
        if result.as_ref().is_err_and(|why| why.session_refused) {
            self.events.unauthorized();
        }
        result
    }

    async fn perform(self: &Arc<Self>, app_id: &str, action_id: &str) -> Result<(), OpenFailure> {
        // One at a time for an App: a second press waits for the first.
        let turn = self.state().turns.entry(app_id.into()).or_default().clone();
        let _turn = turn.lock().await;
        let request_id = random_suffix();
        let action = json!({
            "requestId": request_id,
            "actionId": action_id,
            "source": { "kind": MENU_BAR },
        });
        let mut room = None;
        loop {
            // Before each way on: the user may have taken the capability
            // back while this waited.
            let app = self.may_act(app_id).await?;
            match self.next(app_id, &request_id, &action, room.is_some())? {
                Next::Session(answer) => return worked(answer.await),
                Next::Opening(mut opening) => {
                    // Opened or not, the next look tells.
                    let _ = opening.wait_for(Option::is_some).await;
                }
                Next::Room => {
                    let permit = self.account.action_room.clone().acquire_owned().await;
                    room = Some(permit.map_err(|_| OpenFailure::signed_out())?);
                }
                Next::Engine(acting) => {
                    let give_up = acting.give_up.clone();
                    return tokio::select! {
                        result = self.act_alone(&acting.runs, &app, &request_id, action) => result,
                        () = give_up.notified() => Err(unfinished("The App opened.")),
                    };
                }
            }
        }
    }

    /// The App, if its menu bar item may act now.
    async fn may_act(&self, app_id: &str) -> Result<AppDescription, OpenFailure> {
        let (origin, token) = (&self.account.origin, &self.account.token);
        let app = describe(&self.instances, origin, token, app_id).await?;
        let native = app.runtime()? == Runtime::Native;
        if app.app_id != app_id || !native || !app.native_grants.holds(MENU_BAR) {
            return Err(OpenFailure::new(
                OpenFailure::NOT_FOUND,
                "The App has no menu bar item now.",
            ));
        }
        Ok(app)
    }

    /// Decides where the action runs, and takes that place, in one step: an
    /// App that opens meanwhile either is found here or finds the engine.
    fn next(
        &self,
        app_id: &str,
        request_id: &str,
        action: &Value,
        room: bool,
    ) -> Result<Next<'_>, OpenFailure> {
        let app = Runs::App(app_id.to_owned());
        let mut state = self.state();
        if self.is_ended() {
            return Err(OpenFailure::signed_out());
        }
        if let Some(session) = state.session_of(&app) {
            let running = state.running.get_mut(&session).expect("it runs");
            if !running.answers {
                // Opened before the user granted the capability: its engine
                // keeps the grant it started with.
                return Err(OpenFailure::new(
                    OpenFailure::OPENED_BEFORE,
                    "The App runs without the capability.",
                ));
            }
            let (answer, answered) = oneshot::channel();
            running.waits.insert(request_id.to_owned(), answer);
            drop(state);
            self.runner.send(&session, ACTION_EVENT, action.clone());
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
        request_id: &str,
        action: Value,
    ) -> Result<(), OpenFailure> {
        let opened = self.package(app).await?;
        // The package may have taken a while: its rules are those of its
        // deployment.
        let now = self.may_act(&app.app_id).await?;
        if now.deployment_id != opened.app.deployment_id {
            return Err(unfinished("The App changed while it started."));
        }
        let (answer, answered) = oneshot::channel();
        let purpose = Purpose::Action {
            surface: ACTION_SURFACE,
            action,
            request_id: request_id.to_owned(),
            answer,
        };
        self.run_native(runs, opened, None, purpose).await?;
        let answer = answered.await;
        if answer.is_ok() {
            tokio::time::sleep(DRAIN).await;
        }
        worked(answer)
    }

    /// `session`'s App answered the action `request_id`; whether anyone
    /// waited for it.
    pub(super) fn answered(&self, session: &str, request_id: &str, ok: bool) -> bool {
        let waits = self
            .state()
            .running
            .get_mut(session)
            .and_then(|running| running.waits.remove(request_id));
        waits.is_some_and(|answer| answer.send(ok).is_ok())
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

fn unfinished(why: &str) -> OpenFailure {
    OpenFailure::new(OpenFailure::PACKAGE_UNAVAILABLE, why)
}

/// What an App's answer comes to; none when its engine ended.
fn worked(answer: Result<bool, oneshot::error::RecvError>) -> Result<(), OpenFailure> {
    match answer {
        Ok(true) => Ok(()),
        Ok(false) => Err(unfinished("The App says it failed.")),
        Err(_) => Err(unfinished("The App ended.")),
    }
}
