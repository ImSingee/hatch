//! The actions of an App's menu bar item.

use super::*;
use crate::trust::tests::Keys;
use tokio::sync::oneshot;

type Pressed = mpsc::Receiver<Result<(), OpenFailure>>;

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
            true => json!([{ "capability": "menu-bar" }, { "capability": "actions" }]),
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

    fn press(&self, id: &str) -> Pressed {
        let (tx, rx) = mpsc::channel();
        let (sessions, id) = (self.fx.sessions.clone(), id.to_owned());
        self.fx.runtime.spawn(async move {
            let _ = tx.send(sessions.act(&id, "add").await);
        });
        rx
    }

    /// A press whose time is over once the sender is used.
    fn press_until(&self, id: &str) -> (Pressed, oneshot::Sender<()>) {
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
        let action = self.event(session, catalog::ACTION_EVENT);
        assert_eq!(action["actionId"], "add");
        assert_eq!(action["source"], json!({ "kind": "menu-bar" }));
        action["requestId"].as_str().unwrap().to_owned()
    }

    fn wait_started(&self, session: &str) {
        let end = Instant::now() + Duration::from_secs(20);
        while !self.fx.sessions.state().running[session].started {
            assert!(Instant::now() < end, "it did not start");
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    fn event(&self, session: &str, event: &str) -> Value {
        let end = Instant::now() + Duration::from_secs(20);
        loop {
            let sent = std::mem::take(&mut *self.fx.runner.sent.lock().unwrap());
            for (to, name, data) in sent {
                if name == event {
                    assert_eq!(to, session);
                    return data;
                }
            }
            assert!(Instant::now() < end, "the App was sent no action");
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}

fn result(acted: &Pressed) -> Result<(), OpenFailure> {
    acted.recv_timeout(Duration::from_secs(20)).expect("an end")
}

fn nothing(acted: &Pressed) {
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

/// What the App answered stands, whatever ends while its engine runs on for
/// what the App did not wait for.
#[test]
fn an_answer_stands_whatever_ends_after_it() {
    let it = acting();
    let (acted, late) = it.press_until("water");
    let answers = |acted: &Pressed, end: &dyn Fn()| {
        let start = it.fx.start_native();
        it.wait_started(&start.session);
        let said = Acting::done(&start, &Acting::request(&start), true);
        assert_eq!(said["ok"], true);
        end();
        assert_eq!(result(acted), Ok(()));
        assert!(it.stopped(&start.session));
    };
    let late = std::cell::Cell::new(Some(late));
    answers(&acted, &|| {
        let _ = late.take().unwrap().send(());
    });

    // The user opens the App, and waits no longer.
    let patience = Duration::from_millis(1);
    it.fx
        .sessions
        .set_action_times(Duration::from_secs(60), patience);
    let opened = std::cell::Cell::new(None);
    answers(&it.press("water"), &|| opened.set(Some(it.open("water"))));
    let app = it.fx.start_native();
    answer(&opened.take().unwrap());
    it.fx.sessions.close(&app.session);

    answers(&it.press("water"), &|| {
        it.fx.sessions.end_all(Ended::SignedOut);
    });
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
    it.wait_started(&start.session);
    it.fx.sessions.end(&start.session, Ended::Crashed);
    assert!(result(&acted).is_err());
    assert!(it.stopped(&start.session));
    assert!(it.fx.events.closed.lock().unwrap().is_empty());
}

impl Acting {
    /// Shortcuts runs an action of App `id`.
    fn ask(&self, id: &str) -> mpsc::Receiver<Result<Acted, Unacted>> {
        let (tx, rx) = mpsc::channel();
        let (sessions, id) = (self.fx.sessions.clone(), id.to_owned());
        self.fx.runtime.spawn(async move {
            let values = json!({ "amount": 1 });
            let action = json!({ "name": "add", "values": values, "source": "shortcuts" });
            let act = Act {
                acts: &catalog::APP_ACTS,
                action: action.as_object().unwrap().clone(),
            };
            let deadline = tokio::time::sleep(Duration::from_secs(20));
            let _ = tx.send(sessions.run_action(&id, act, deadline).await);
        });
        rx
    }

    fn says(start: &NativeStart, done: &'static str, answer: Value) -> Value {
        let (tx, rx) = mpsc::channel();
        let reply = Box::new(move |said| tx.send(said).unwrap());
        start.bridge.call(done, &answer, reply);
        rx.recv_timeout(Duration::from_secs(20)).unwrap()
    }
}

/// An action of Shortcuts is asked and answered in its own words, and all the
/// App says reaches the caller, also an answer that does not say `ok`.
#[test]
fn a_shortcut_gets_all_the_app_answers() {
    let it = acting();
    let acted = it.ask("water");
    let start = it.fx.start_native();
    assert_eq!(start.params["surface"], "app-action");
    assert!(!start.params.contains_key("glanceAction"));
    let action = &start.params["appAction"];
    assert_eq!(
        (&action["name"], &action["source"]),
        (&json!("add"), &json!("shortcuts"))
    );
    let id = action["requestId"].clone();
    // Nothing of the menu bar's, though the App holds that too.
    assert!(!start.calls.contains(&catalog::ACTION_DONE));
    let host = start.grant["host"].as_array().unwrap();
    assert!(host.contains(&json!(catalog::APP_ACTION_DONE)));
    assert!(!host.contains(&json!(catalog::ACTION_DONE)));
    let refused = Acting::says(&start, catalog::APP_ACTION_DONE, json!({ "ok": true }));
    assert_eq!(refused["code"], "invalid_argument");

    let answer = json!({ "requestId": id, "say": "Later." });
    let said = Acting::says(&start, catalog::APP_ACTION_DONE, answer.clone());
    assert_eq!(said["ok"], true);
    let acted = acted.recv_timeout(Duration::from_secs(20)).unwrap();
    assert_eq!(
        acted,
        Ok(Acted {
            answer,
            open: false
        })
    );
}

/// A press in the menu bar and a shortcut never have the App run twice at
/// once, and neither is answered by the other's call.
#[test]
fn the_menu_bar_and_a_shortcut_take_turns() {
    let it = acting();
    let pressed = it.press("water");
    let start = it.fx.start_native();
    let asked = it.ask("water");
    nothing(&pressed);
    assert!(it.fx.runner.natives.lock().unwrap().is_empty());
    Acting::done(&start, &Acting::request(&start), true);
    assert_eq!(result(&pressed), Ok(()));
    let second = it.fx.start_native();
    let id = second.params["appAction"]["requestId"].clone();
    let done = json!({ "requestId": id, "ok": true });
    Acting::says(&second, catalog::APP_ACTION_DONE, done);
    assert!(asked.recv_timeout(Duration::from_secs(20)).unwrap().is_ok());

    // In the open App, which answers both kinds.
    let opened = it.open("water");
    let app = it.fx.start_native();
    answer(&opened);
    let asked = it.ask("water");
    let action = it.event(&app.session, catalog::APP_ACTS.event);
    let id = action["requestId"].clone();
    let expected = json!({
        "requestId": id, "name": "add", "values": { "amount": 1 }, "source": "shortcuts",
    });
    assert_eq!(action, expected);
    let done = json!({ "requestId": id, "ok": true });
    let wrong = Acting::says(&app, catalog::ACTION_DONE, done.clone());
    assert_eq!(wrong["code"], "not_found");
    Acting::says(&app, catalog::APP_ACTION_DONE, done);
    let acted = asked.recv_timeout(Duration::from_secs(20)).unwrap();
    assert!(acted.unwrap().open);
}

#[test]
fn why_an_app_gave_no_answer_is_told_apart() {
    let it = acting();
    let why = |acted: mpsc::Receiver<Result<Acted, Unacted>>| {
        let acted = acted.recv_timeout(Duration::from_secs(20)).unwrap();
        acted.unwrap_err().why
    };
    it.grant("water", false);
    assert_eq!(why(it.ask("water")), Why::Gone);
    let opened = it.open("water");
    let start = it.fx.start_native();
    answer(&opened);
    it.grant("water", true);
    assert_eq!(why(it.ask("water")), Why::OpenedBefore);
    it.fx.sessions.close(&start.session);

    let acted = it.ask("water");
    let start = it.fx.start_native();
    it.fx.sessions.close(&start.session);
    assert_eq!(why(acted), Why::Unfinished);

    let get = "POST /api/rpc/hatch.platform.v1.AppService/GetApp";
    let refused = json!({ "code": "unauthenticated" });
    it.fx.stub.route(get, Answer::json(401, refused));
    assert_eq!(why(it.ask("water")), Why::Refused);
    // A proxy that shuts the door says nothing about the App.
    it.fx.stub.route(get, Answer::json(403, Value::Null));
    assert_eq!(why(it.ask("water")), Why::Unreachable);

    it.grant("water", true);
    let acted = it.ask("water");
    it.fx.start_native();
    it.fx.sessions.end_all(Ended::SignedOut);
    assert_eq!(why(acted), Why::Ended);
}
