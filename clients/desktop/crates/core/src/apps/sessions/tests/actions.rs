//! The actions of an App's menu bar item.

use super::*;
use crate::trust::tests::Keys;
use tokio::sync::oneshot;

type Acted = mpsc::Receiver<Result<(), OpenFailure>>;

const SHORT: Duration = Duration::from_millis(400);

struct Acting {
    fx: Fixture,
    keys: Keys,
}

fn acting() -> Acting {
    let made = Acting {
        fx: fixture(),
        keys: Keys::new(),
    };
    made.serve("water", true);
    made
}

impl Acting {
    /// The instance's App is native App `id` from now on.
    fn serve(&self, id: &str, granted: bool) {
        self.keys.serve_app(&self.fx.stub, id, 4);
        self.grant(id, granted);
    }

    fn grant(&self, id: &str, granted: bool) {
        let grants = match granted {
            true => json!([{ "capability": "menu-bar" }]),
            false => json!([]),
        };
        self.fx.stub.route(
            "POST /api/rpc/hatch.platform.v1.AppService/GetApp",
            Answer::json(
                200,
                json!({ "resource": { "view": {
                    "id": id, "slug": id, "name": id, "currentDeploymentId": "d4",
                    "frontend": {
                        "runtime": "native", "packageBuild": 4, "nativeGrants": grants,
                    },
                } } }),
            ),
        );
    }

    fn press(&self, id: &str) -> Acted {
        let (tx, rx) = mpsc::channel();
        let (sessions, id) = (self.fx.sessions.clone(), id.to_owned());
        self.fx.runtime.spawn(async move {
            let _ = tx.send(sessions.act(&id, "add").await);
        });
        rx
    }

    /// A press whose time is over once the sender is used.
    fn press_until(&self, id: &str) -> (Acted, oneshot::Sender<()>) {
        let (tx, rx) = mpsc::channel();
        let (late, deadline) = oneshot::channel();
        let (sessions, id) = (self.fx.sessions.clone(), id.to_owned());
        self.fx.runtime.spawn(async move {
            let deadline = async { deadline.await.unwrap() };
            let _ = tx.send(sessions.act_until(&id, "add", deadline).await);
        });
        (rx, late)
    }

    fn open(&self, id: &str) -> mpsc::Receiver<Value> {
        self.fx.ask(json!({ "appId": id, "surface": "app" }))
    }

    /// The request an engine started for an action has.
    fn request(start: &NativeStart) -> String {
        let action = &start.params["glanceAction"];
        assert_eq!(action["actionId"], "add");
        assert_eq!(action["source"], json!({ "kind": "menu-bar" }));
        action["requestId"].as_str().unwrap().to_owned()
    }

    fn done(start: &NativeStart, request: &str, ok: bool) -> Value {
        let (tx, rx) = mpsc::channel();
        start.bridge.call(
            catalog::ACTION_DONE,
            &json!({ "requestId": request, "ok": ok }),
            Box::new(move |answer| tx.send(answer).unwrap()),
        );
        rx.recv_timeout(Duration::from_secs(20)).unwrap()
    }

    /// The answer to its App asking for the App `notes` to open.
    fn leads(start: &NativeStart) -> Value {
        let (tx, rx) = mpsc::channel();
        start.bridge.call(
            "hatch.nav.open",
            &json!({ "slug": "notes" }),
            Box::new(move |answer| tx.send(answer).unwrap()),
        );
        rx.recv_timeout(Duration::from_secs(20)).unwrap()
    }

    fn stopped(&self, session: &str) -> bool {
        let stopped = self.fx.runner.stopped.lock().unwrap();
        stopped.iter().any(|one| one == session)
    }

    /// The request an open App was sent in `session`, once it was.
    fn sent(&self, session: &str) -> String {
        let end = Instant::now() + Duration::from_secs(20);
        loop {
            let sent = std::mem::take(&mut *self.fx.runner.sent.lock().unwrap());
            for (to, name, data) in sent {
                if name == ACTION_EVENT {
                    assert_eq!(to, session);
                    assert_eq!(data["actionId"], "add");
                    return data["requestId"].as_str().unwrap().to_owned();
                }
            }
            assert!(Instant::now() < end, "the App was sent no action");
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}

fn result(acted: &Acted) -> Result<(), OpenFailure> {
    acted.recv_timeout(Duration::from_secs(20)).expect("an end")
}

fn nothing(acted: &Acted) {
    assert!(acted.recv_timeout(Duration::from_millis(300)).is_err());
}

#[test]
fn an_app_that_is_not_open_acts_in_an_engine_nobody_sees() {
    let it = acting();
    for ok in [true, false] {
        let acted = it.press("water");
        let start = it.fx.start_native();
        let request = Acting::request(&start);
        assert_eq!(start.params["surface"], "glance-action");
        // The App's own storage, and only what the action needs.
        assert!(start.storage.ends_with("water"));
        let host = start.grant["host"].as_array().unwrap();
        assert_eq!(host.len(), catalog::HOST_CALLS.len() + 1);
        assert!(host.contains(&json!(catalog::ACTION_DONE)));
        assert!(start.calls.contains(&catalog::ACTION_DONE));
        // The user pressed an action, and stays where they are.
        assert_eq!(Acting::leads(&start)["code"], "not_in_front");
        // It takes no App's place.
        assert!(it.fx.places(&["water".into()]).is_empty());

        // An answer to another action is none to this one.
        assert_eq!(Acting::done(&start, "another", true)["code"], "not_found");
        nothing(&acted);
        assert_eq!(Acting::done(&start, &request, ok)["ok"], true);
        assert_eq!(result(&acted).is_ok(), ok);
        assert!(it.stopped(&start.session));
        // Once.
        assert_eq!(Acting::done(&start, &request, true)["ok"], false);
    }
    // The UI heard of none of it.
    assert!(it.fx.events.closed.lock().unwrap().is_empty());
}

#[test]
fn an_open_app_acts_in_its_own_session() {
    let it = acting();
    let opened = it.open("water");
    let start = it.fx.start_native();
    answer(&opened);
    let acted = it.press("water");
    let request = it.sent(&start.session);
    Acting::done(&start, &request, true);
    assert_eq!(result(&acted), Ok(()));
    assert!(!it.stopped(&start.session));
    assert!(it.fx.runner.natives.lock().unwrap().is_empty());

    // One that ends answers nothing.
    let acted = it.press("water");
    it.sent(&start.session);
    it.fx.sessions.close(&start.session);
    assert!(result(&acted).is_err());
}

/// The engine of an open App keeps the grant it started with, so an App
/// opened before the user granted the capability could never answer.
#[test]
fn an_app_opened_before_its_grant_fails_at_once() {
    let it = acting();
    it.grant("water", false);
    let opened = it.open("water");
    let start = it.fx.start_native();
    answer(&opened);
    assert!(!start.calls.contains(&catalog::ACTION_DONE));
    assert_eq!(Acting::done(&start, "r", true)["code"], "ERR_ACCESS_DENIED");
    it.grant("water", true);
    assert!(result(&it.press("water")).is_err());
}

#[test]
fn a_grant_taken_back_ends_the_actions() {
    let it = acting();
    it.grant("water", false);
    assert_eq!(
        result(&it.press("water")).unwrap_err().code,
        OpenFailure::NOT_FOUND
    );
    assert!(it.fx.runner.natives.lock().unwrap().is_empty());
}

/// Never two engines on one App's storage.
#[test]
fn an_app_opens_once_its_action_is_done() {
    let it = acting();
    let acted = it.press("water");
    let start = it.fx.start_native();
    let opened = it.open("water");
    // A press while it opens waits for it, behind the first.
    let second = it.press("water");
    assert!(opened.recv_timeout(Duration::from_millis(300)).is_err());
    assert!(it.fx.runner.natives.lock().unwrap().is_empty());
    Acting::done(&start, &Acting::request(&start), true);
    assert_eq!(result(&acted), Ok(()));
    let app = it.fx.start_native();
    assert!(it.stopped(&start.session));
    assert!(!app.params.contains_key("surface"));
    assert_eq!(answer(&opened)["sessionId"], json!(app.session));
    let request = it.sent(&app.session);
    Acting::done(&app, &request, true);
    assert_eq!(result(&second), Ok(()));
}

#[test]
fn an_action_that_takes_too_long_gives_way() {
    let it = acting();
    it.fx
        .sessions
        .set_action_times(Duration::from_secs(60), SHORT);
    let acted = it.press("water");
    let start = it.fx.start_native();
    let opened = it.open("water");
    assert!(result(&acted).is_err());
    assert!(it.stopped(&start.session));
    it.fx.start_native();
    assert!(answer(&opened)["sessionId"].is_string());

    let it = acting();
    let (acted, late) = it.press_until("water");
    let start = it.fx.start_native();
    late.send(()).unwrap();
    assert!(result(&acted).is_err());
    assert!(it.stopped(&start.session));
    // The App can still open.
    let opened = it.open("water");
    it.fx.start_native();
    assert!(answer(&opened)["sessionId"].is_string());

    // By itself, wherever it is by then.
    let it = acting();
    it.fx.sessions.set_action_times(SHORT, SHORT);
    assert!(result(&it.press("water")).is_err());
}

#[test]
fn few_engines_act_at_once() {
    let it = acting();
    let mut running = vec![];
    for id in ["a", "b"] {
        it.serve(id, true);
        let acted = it.press(id);
        running.push((it.fx.start_native(), acted));
    }
    it.serve("c", true);
    let third = it.press("c");
    nothing(&third);
    assert!(it.fx.runner.natives.lock().unwrap().is_empty());
    let (start, acted) = running.remove(0);
    Acting::done(&start, &Acting::request(&start), true);
    assert_eq!(result(&acted), Ok(()));
    let start = it.fx.start_native();
    Acting::done(&start, &Acting::request(&start), true);
    assert_eq!(result(&third), Ok(()));
}

#[test]
fn signing_out_ends_an_action() {
    let it = acting();
    let acted = it.press("water");
    let start = it.fx.start_native();
    it.fx.sessions.end_all(Ended::SignedOut);
    assert!(result(&acted).is_err());
    assert!(it.stopped(&start.session));
    assert!(it.fx.events.closed.lock().unwrap().is_empty());
    assert!(result(&it.press("water")).is_err());
}

/// Its engine crashed, or its package was revoked: the UI, which knows of no
/// such session, hears nothing.
#[test]
fn an_engine_that_ends_fails_its_action_alone() {
    let it = acting();
    let acted = it.press("water");
    let start = it.fx.start_native();
    // One that still starts is stopped unheard whoever it is for.
    let end = Instant::now() + Duration::from_secs(20);
    while !it.fx.sessions.state().running[&start.session].started {
        assert!(Instant::now() < end, "it did not start");
        std::thread::sleep(Duration::from_millis(5));
    }
    it.fx.sessions.end(&start.session, Ended::Crashed);
    assert!(result(&acted).is_err());
    assert!(it.stopped(&start.session));
    assert!(it.fx.events.closed.lock().unwrap().is_empty());
}
