//! The Apps' servers on this device, as the platform UI has them.

use super::apps::{FakeRunner, launch_with};
use super::*;
use crate::apps::consent::{self, Answer as Said, Consents};
use crate::apps::data;
use crate::apps::device_http::check::Access;
use crate::apps::device_http::restarts;
use crate::trust::tests::Keys;
use std::sync::atomic::Ordering;

const GARDEN: &str = "garden";
const START: &str = "hatch.native.device-http.start";

/// Signed in to an instance whose App `garden` may have a server.
struct Garden {
    f: Fixture,
    runner: Arc<FakeRunner>,
    stub: StubInstance,
    hello: Value,
    _dir: tempfile::TempDir,
}

fn grant(stub: &StubInstance, grants: Value) {
    stub.route(
        "POST /api/rpc/hatch.platform.v1.AppService/GetApp",
        Answer::json(
            200,
            json!({ "resource": { "view": {
                "id": GARDEN, "slug": GARDEN, "name": "Garden", "currentDeploymentId": "d4",
                "frontend": {
                    "runtime": "native", "packageBuild": 4, "nativeGrants": grants,
                },
            } } }),
        ),
    );
}

/// With a UI of contract 1.`minor`, in Hatch or the App's `own` application.
fn garden(minor: u32, own: bool) -> Garden {
    garden_left(minor, own, false)
}

/// `on`: the App had a server that went on in the background as Hatch quit.
fn garden_left(minor: u32, own: bool, on: bool) -> Garden {
    let stub = StubInstance::start();
    Keys::new().serve_app(&stub, GARDEN, 4);
    grant(&stub, json!([{ "capability": "device-http" }]));
    let mut saved = InstanceStore::load(None, Arc::new(MemoryCredentials::default()));
    signed_in(&stub.origin(), "t1")(&mut saved);
    let app = own.then(|| StandaloneApp {
        id: GARDEN.into(),
        ..super::standalone::todo(&stub.origin())
    });
    let dir = tempfile::tempdir().unwrap();
    let (origin, data) = (stub.origin(), dir.path().join("apps/data"));
    let serves = |host: &Arc<Host<FakeShell>>, runner: &FakeRunner| {
        runner.serves.store(true, Ordering::SeqCst);
        if on {
            let mut state = host.state();
            let storage = state.store.app_storage(&origin).unwrap();
            let user = state.store.session(&origin).unwrap().user.id;
            let account = app_data::account_dir(&data, &storage, &user);
            std::fs::create_dir_all(&account).unwrap();
            let left = json!({ GARDEN: "link" }).to_string();
            std::fs::write(account.join(restarts::FILE), left).unwrap();
        }
    };
    let (f, runner) = launch_with(app, saved, dir.path(), serves);
    let hello = json!({ "contract": { "major": 1, "minor": minor } });
    let hello = f.call(f.engine(), HELLO, hello).unwrap();
    Garden {
        f,
        runner,
        stub,
        hello,
        _dir: dir,
    }
}

impl Garden {
    fn call(&self, name: &str, data: Value) -> Result<Value, String> {
        self.f.call(self.f.engine(), name, data)
    }

    /// Opens the App, on screen: its session.
    fn open(&self) -> String {
        let request = json!({ "appId": GARDEN, "surface": "app", "route": "" });
        let opened = self.call(APPS_OPEN, request).unwrap();
        let session = opened["sessionId"].as_str().unwrap().to_owned();
        self.f.host.apps_visible(&HashSet::from([session.clone()]));
        session
    }

    fn begin(&self, session: &str, name: &str) -> mpsc::Receiver<Value> {
        let bridge = self.runner.bridges.lock().unwrap()[session].clone();
        let (tx, rx) = mpsc::channel();
        let reply = Box::new(move |answer| tx.send(answer).unwrap());
        bridge.call(name, &json!({}), reply);
        rx
    }

    fn ask(&self, session: &str, name: &str) -> Value {
        answer(&self.begin(session, name))
    }

    fn consents(&self) -> Value {
        self.call(CONSENTS_LIST, Value::Null).unwrap()["consents"].clone()
    }

    fn question(&self) -> (ConsentQuestion, Answered) {
        let shown = |f: &Fixture| !f.shell.0.lock().unwrap().consents.is_empty();
        self.f.wait_until("the question", shown);
        self.f.shell.0.lock().unwrap().consents.pop().unwrap()
    }

    /// Lets the App have its server.
    fn allow(&self, session: &str) {
        let started = self.begin(session, START);
        self.question().1(Said::Yes);
        assert_eq!(answer(&started)["running"], true);
    }

    /// The servers the UI was told of last.
    fn told(&self) -> Value {
        let told = self.f.shell.sent(SERVERS_CHANGED).pop();
        told.map_or(Value::Null, |(_, data)| data["servers"].clone())
    }
}

fn answer(rx: &mpsc::Receiver<Value>) -> Value {
    rx.recv_timeout(Duration::from_secs(20)).unwrap()
}

/// Where the user could neither see it nor take it back there is none.
#[test]
fn a_server_is_offered_only_under_a_ui_that_shows_it() {
    let offered = |it: &Garden| {
        let session = it.open();
        let supports = it.ask(&session, "hatch.native.supports");
        let offered = supports["offered"].as_array().unwrap();
        offered.contains(&json!("device-http"))
    };
    let lists = |it: &Garden| {
        let capabilities = it.hello["capabilities"].as_array().unwrap().clone();
        ["consents", "servers"].map(|name| capabilities.contains(&json!(name)))
    };
    let old = garden(SERVERS_MINOR - 1, false);
    assert_eq!((lists(&old), offered(&old)), ([false; 2], false));
    let own = garden(SERVERS_MINOR, true);
    assert_eq!((lists(&own), offered(&own)), ([false; 2], false));
    for name in [CONSENTS_LIST, CONSENTS_WITHDRAW, SERVERS_STOP] {
        assert!(own.call(name, json!({})).is_err());
    }
    let new = garden(SERVERS_MINOR, false);
    assert_eq!((lists(&new), offered(&new)), ([true; 2], true));
}

#[test]
fn the_user_sees_the_servers_and_takes_them_back() {
    let it = garden(SERVERS_MINOR, false);
    let session = it.open();

    // Not over another dialog, nor after it.
    it.f.host.tell("Something".into(), "else");
    let covered = it.ask(&session, START);
    assert_eq!(covered["code"], "not_in_front");
    let other = it.f.shell.0.lock().unwrap().asked.pop().unwrap();
    other.1.unwrap()(true);
    assert_eq!(it.consents(), json!([]));

    it.allow(&session);
    let reachable =
        json!([{ "sessionId": session, "appId": GARDEN, "reachable": true, "reason": null }]);
    it.f.wait_until("the UI to hear", |_| it.told() == reachable);
    let consents = it.consents();
    assert_eq!(consents[0]["appId"], GARDEN);
    assert_eq!(consents[0]["capability"], "device-http");
    assert!(consents[0]["at"].as_str().unwrap().ends_with('Z'));

    it.call(SERVERS_STOP, json!({ "sessionId": session }))
        .unwrap();
    assert_eq!(it.told(), json!([]));
    // Allowed still: it starts without a question.
    assert_eq!(it.ask(&session, START)["running"], true);

    let what = json!({ "appId": GARDEN, "capability": "device-http" });
    let withdrawn = it.call(CONSENTS_WITHDRAW, what).unwrap();
    assert_eq!(withdrawn, json!({ "withdrawn": true }));
    assert_eq!((it.told(), it.consents()), (json!([]), json!([])));
}

/// In the language the UI shows itself in, with the App and its instance.
#[test]
fn the_question_is_in_the_users_language() {
    let it = garden(SERVERS_MINOR, false);
    let session = it.open();
    let asked = || {
        let started = it.begin(&session, START);
        let (question, answered) = it.question();
        answered(Said::Unanswered);
        assert_eq!(answer(&started)["code"], "not_in_front");
        (question.title, question.allow, question.decline)
    };
    let device = |tags: &[&str]| {
        let tags = tags.iter().map(|tag| (*tag).to_owned()).collect();
        it.f.shell.0.lock().unwrap().languages = tags;
    };
    let english = asked();
    assert_eq!((english.1, english.2), ("Allow", "Don’t Allow"));
    assert!(english.0.contains("“Garden”"));
    // Theirs where they picked none: the first the UI has.
    device(&["ja-JP", "zh-Hans-CN", "en-CN"]);
    let chinese = asked();
    assert_eq!((chinese.1, chinese.2), ("允许", "不允许"));
    assert!(chinese.0.contains("“Garden”"));
    device(&["zh-Hant-TW", "en-TW"]);
    assert_eq!(asked(), english);
    let pick = json!({ "language": "zh-CN" });
    it.call(LANGUAGE_CHANGED, pick).unwrap();
    assert_eq!(asked(), chinese);
}

/// The instance says that some App changed: what it may have is read again.
#[test]
fn a_grant_that_ends_on_the_instance_ends_the_server() {
    let it = garden(SERVERS_MINOR, false);
    let session = it.open();
    it.allow(&session);
    grant(&it.stub, json!([]));
    let updated = b"data: {\"type\":\"apps.updated\"}\n\n".to_vec();
    let events = Answer::bytes(200, "text/event-stream", updated);
    it.stub.route("GET /api/events", events);
    it.f.host.network_changed();
    it.f.wait_until("the server to end", |_| it.told() == json!([]));
    assert_eq!(it.consents(), json!([]));
}

/// Hatch starts an App again only where the user sees that it runs.
#[test]
fn an_app_starts_again_for_its_server_only_under_a_ui_that_shows_it() {
    let started = |it: &Garden| it.runner.bridges.lock().unwrap().len();
    let new = garden_left(SERVERS_RESTART_MINOR, false, true);
    new.f.wait_until("the App to start", |_| started(&new) == 1);
    let old = garden_left(SERVERS_RESTART_MINOR - 1, false, true);
    let own = garden_left(SERVERS_RESTART_MINOR, true, true);
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!((started(&old), started(&own)), (0, 0));
}

/// What ended is over also when no App was opened since Hatch started, and
/// the grant is back by the time one is.
#[test]
fn a_grant_that_ends_before_an_app_opens_ends_the_consent() {
    let it = garden(SERVERS_MINOR, false);
    let origin = it.stub.origin();
    let storage = it.f.host.state().store.app_storage(&origin).unwrap();
    let account = data::account_dir(&it._dir.path().join("apps/data"), &storage, "u1");
    std::fs::create_dir_all(&account).unwrap();
    let consents = Consents::new(account.join(consent::FILE));
    let scope = Access::Link.consent();
    consents.record(GARDEN, "device-http", &scope).unwrap();

    grant(&it.stub, json!([]));
    let updated = b"data: {\"type\":\"apps.updated\"}\n\n".to_vec();
    let events = Answer::bytes(200, "text/event-stream", updated);
    it.stub.route("GET /api/events", events);
    it.f.host.network_changed();
    it.f.wait_until("the consent to end", |_| {
        consents.list().unwrap().is_empty()
    });
    grant(&it.stub, json!([{ "capability": "device-http" }]));
    it.allow(&it.open());
}
