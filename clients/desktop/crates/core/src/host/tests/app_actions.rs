//! The Apps' actions in the system's Shortcuts.

use super::apps::{FakeRunner, make};
use super::*;
use crate::apps::app_actions::outcome::Failure;
use crate::apps::app_actions::tests::Plain;
use crate::apps::app_actions::{ActionRef, AppRef, Fields, List};
use crate::apps::catalog::{APP_ACTION_DONE, APP_ACTS};
use crate::host::app_actions::{Ran, Unmet};
use crate::test_server::Feed;
use crate::trust::tests::Keys;
use std::sync::Condvar;
use std::sync::atomic::AtomicUsize;

pub(super) const ACTIONS: &str = "POST /api/rpc/hatch.platform.v1.AppService/ListAppActions";
const APPS: &str = "POST /api/rpc/hatch.platform.v1.AppService/ListApps";
const APP: &str = "POST /api/rpc/hatch.platform.v1.AppService/GetApp";
pub(super) const WAIT: Duration = Duration::from_secs(20);

type Ends = mpsc::Receiver<Result<Ran, Unmet>>;

/// A credential store that gives nothing out while it is locked.
#[derive(Default)]
pub(super) struct Locked {
    inner: MemoryCredentials,
    locked: AtomicBool,
    /// The user has a question to answer first.
    asking: Mutex<bool>,
    answered: Condvar,
    asked: AtomicUsize,
}

impl Locked {
    pub(super) fn asked(&self) -> usize {
        self.asked.load(Ordering::SeqCst)
    }

    pub(super) fn asks(&self, asks: bool) {
        *self.asking.lock().unwrap() = asks;
        self.answered.notify_all();
    }

    pub(super) fn lock(&self, locked: bool) {
        self.locked.store(locked, Ordering::SeqCst);
    }
}

impl Credentials for Locked {
    fn get(&self, name: &str) -> Result<Option<String>, String> {
        let locked = self.locked.load(Ordering::SeqCst);
        self.asked.fetch_add(1, Ordering::SeqCst);
        let asking = self.asking.lock().unwrap();
        let waits = self.answered.wait_timeout_while(asking, WAIT, |it| *it);
        drop(waits.unwrap());
        match locked {
            true => Err("no questions now".into()),
            false => self.inner.get(name),
        }
    }
    fn set(&self, name: &str, token: &str) -> Result<(), String> {
        self.inner.set(name, token)
    }
    fn delete(&self, name: &str) -> Result<(), String> {
        self.inner.delete(name)
    }
}

fn offer(actions: Value) -> Answer {
    Answer::json(
        200,
        json!({ "apps": [{
            "appId": "water", "slug": "water", "name": "Water", "actions": actions,
        }] }),
    )
}

fn log_water() -> Value {
    json!([{ "name": "log", "title": "Log water", "inputs": [
        { "name": "amount", "type": "number", "title": "Amount", "ask": "How much?" },
    ] }])
}

fn apps(slug: &str) -> Answer {
    let app = json!({
        "id": "water", "slug": slug, "name": "Water",
        "view": { "status": "active", "capabilities": ["frontend"] },
    });
    Answer::json(200, json!({ "resources": [app] }))
}

fn grant(stub: &StubInstance, grants: Value) {
    let view = json!({
        "id": "water", "slug": "water", "name": "Water", "currentDeploymentId": "d4",
        "frontend": { "runtime": "native", "packageBuild": 4, "nativeGrants": grants },
    });
    stub.route(
        APP,
        Answer::json(200, json!({ "resource": { "view": view } })),
    );
}

/// An instance whose App `water` logs water.
pub(super) fn instance() -> StubInstance {
    let stub = StubInstance::start();
    Keys::new().serve_app(&stub, "water", 4);
    grant(&stub, json!([{ "capability": "actions" }]));
    stub.route(ACTIONS, offer(log_water()));
    stub.route(APPS, apps("water"));
    stub
}

pub(super) struct Shortcuts {
    pub(super) f: Fixture,
    pub(super) runner: Arc<FakeRunner>,
    dir: tempfile::TempDir,
}

/// Signed in to `stubs`, the picker on the screen; or to the first of them,
/// if it `shows`.
fn shortcuts(stubs: &[&StubInstance], shows: bool, store: Arc<Locked>) -> Shortcuts {
    let it = unlaunched(stubs, shows, store);
    it.f.host.launch();
    it
}

/// [`shortcuts`], short of the launch.
pub(super) fn unlaunched(stubs: &[&StubInstance], shows: bool, store: Arc<Locked>) -> Shortcuts {
    let dir = tempfile::tempdir().unwrap();
    let list = dir.path().join("instances.json");
    // Saved by an earlier run: this one has read no session yet.
    let mut saved = InstanceStore::load(Some(list.clone()), store.clone());
    for stub in stubs {
        saved.add(&stub.origin()).unwrap();
        let _ = saved.set_session(&stub.origin(), "t1", user("u1")).unwrap();
    }
    if shows {
        saved.use_instance(&stubs[0].origin()).unwrap();
    }
    drop(saved);
    let saved = InstanceStore::open(Some(list), store);
    let (f, runner) = make(None, saved, dir.path(), |host, _| {
        host.serve_app_actions(Arc::new(Plain));
    });
    Shortcuts { f, runner, dir }
}

fn one(stub: &StubInstance) -> Shortcuts {
    shortcuts(&[stub], false, Arc::default())
}

pub(super) fn log(stub: &StubInstance) -> ActionRef {
    ActionRef::parse(&format!("{}#water#log", stub.origin())).unwrap()
}

fn water(stub: &StubInstance) -> AppRef {
    log(stub).app
}

pub(super) fn amount(number: f64) -> Fields {
    Fields {
        number: Some(number),
        ..Fields::default()
    }
}

impl Shortcuts {
    pub(super) fn starts(&self, id: &ActionRef, fields: Fields, user: Option<&str>) -> Ends {
        let (host, id) = (self.f.host.clone(), id.clone());
        let user = user.map(str::to_owned);
        let (tx, rx) = mpsc::channel();
        self.f.runtime.spawn(async move {
            let ran = host.run_shortcut(&id, &fields, user.as_deref()).await;
            let _ = tx.send(ran);
        });
        rx
    }

    fn run(&self, id: &ActionRef, fields: Fields) -> Result<Ran, Unmet> {
        self.starts(id, fields, None).recv_timeout(WAIT).unwrap()
    }

    fn fails(&self, stub: &StubInstance) -> (Failure, String) {
        let unmet = self.run(&log(stub), amount(1.0)).unwrap_err();
        (unmet.failure, unmet.words)
    }

    /// What the App was asked, once its engine runs.
    pub(super) fn asked(&self) -> (String, Value) {
        let params = || self.runner.params.lock().unwrap().clone();
        self.f.wait_until("the engine", |_| !params().is_empty());
        let (session, params) = params().into_iter().next().unwrap();
        (session, params["appAction"].clone())
    }

    pub(super) fn answers(&self, session: &str, answer: Value) {
        let bridge = self.runner.bridges.lock().unwrap()[session].clone();
        bridge.call(APP_ACTION_DONE, &answer, Box::new(|_| {}));
    }

    pub(super) fn renew(&self) {
        self.f.runtime.block_on(self.f.host.renew_shortcuts());
    }

    fn titles(&self) -> Vec<String> {
        let all = self.f.host.shortcut_actions(None);
        let line = |subtitle: Option<String>| subtitle.unwrap_or_default();
        all.into_iter()
            .map(|it| format!("{} | {}", it.title, line(it.subtitle)))
            .collect()
    }

    /// Every list there is on the disk.
    fn files(&self) -> Vec<PathBuf> {
        let mut found = Vec::new();
        let mut dirs = vec![self.dir.path().join("apps/data")];
        while let Some(dir) = dirs.pop() {
            for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
                match entry.file_type().unwrap().is_dir() {
                    true => dirs.push(entry.path()),
                    false if entry.file_name() == List::FILE => found.push(entry.path()),
                    false => {}
                }
            }
        }
        found
    }

    fn open(&self, stub: &StubInstance) -> Result<(), Unmet> {
        self.opens(stub).recv_timeout(WAIT).unwrap()
    }

    pub(super) fn opens(&self, stub: &StubInstance) -> mpsc::Receiver<Result<(), Unmet>> {
        let (host, app) = (self.f.host.clone(), water(stub));
        let (tx, rx) = mpsc::channel();
        self.f.runtime.spawn(async move {
            let _ = tx.send(host.open_shortcut(&app).await);
        });
        rx
    }

    /// The user opens the App in the platform UI.
    fn show_app(&self) {
        self.f.hello();
        let app = json!({ "appId": "water", "surface": "app", "route": "" });
        let opened = self.f.call(self.f.engine(), APPS_OPEN, app).unwrap();
        assert!(opened["sessionId"].is_string(), "{opened}");
    }
}

#[test]
fn a_shortcut_asks_what_it_needs_then_gets_the_apps_answer() {
    let stub = instance();
    let it = one(&stub);
    let asks = it.run(&log(&stub), Fields::default()).unwrap();
    let Ran::Asks { user, inputs } = asks else {
        panic!("{asks:?}");
    };
    assert_eq!((&*user, inputs[0].question()), ("u1", "How much?"));
    assert!(it.runner.params.lock().unwrap().is_empty(), "not yet");

    let ran = it.starts(&log(&stub), amount(250.0), Some(&user));
    let (session, asked) = it.asked();
    let id = asked["requestId"].clone();
    let expected = json!({
        "requestId": id, "name": "log", "values": { "amount": 250 }, "source": "shortcuts",
    });
    assert_eq!(asked, expected);
    let answer = json!({ "requestId": id, "ok": true, "value": "750" });
    it.answers(&session, answer);
    let done = Ran::Done {
        dialog: "“Log water” is done.".into(),
        value: "750".into(),
    };
    assert_eq!(ran.recv_timeout(WAIT).unwrap(), Ok(done));
    // What the run read is what the user picks from.
    assert_eq!(it.titles(), ["Log water | Water"]);
}

/// The answers to a question are of the user it was asked for.
#[test]
fn another_user_does_not_run_what_the_first_was_asked_for() {
    let stub = instance();
    let it = one(&stub);
    let ran = it.starts(&log(&stub), amount(1.0), Some("u2"));
    let unmet = ran.recv_timeout(WAIT).unwrap().unwrap_err();
    assert_eq!(unmet.failure, Failure::SignedOut);
    assert!(it.runner.params.lock().unwrap().is_empty());
}

/// Another session began while the instance was asked what the App offers:
/// the action runs once and with that one, or not at all for another user.
#[test]
fn a_run_goes_only_with_the_session_there_is() {
    for (user_id, runs) in [("u2", false), ("u1", true)] {
        let stub = instance();
        let it = one(&stub);
        let gate = Gate::new();
        stub.route(ACTIONS, offer(log_water()).gated(&gate));
        let ran = it.starts(&log(&stub), amount(1.0), None);
        gate.wait_reached();
        let mut state = it.f.host.state();
        let store = &mut state.store;
        store
            .set_session(&stub.origin(), "t2", user(user_id))
            .unwrap();
        drop(state);
        gate.open();
        if runs {
            let (session, asked) = it.asked();
            let id = &asked["requestId"];
            it.answers(&session, json!({ "requestId": id, "ok": true }));
            ran.recv_timeout(WAIT).unwrap().unwrap();
            for method in [ACTIONS, APP] {
                let token = stub.header_of(method, "authorization");
                assert_eq!(token.as_deref(), Some("Bearer t2"), "{method}");
            }
        } else {
            let unmet = ran.recv_timeout(WAIT).unwrap().unwrap_err();
            assert_eq!(unmet.failure, Failure::SignedOut);
        }
        let started = it.runner.params.lock().unwrap().len();
        assert_eq!(started, usize::from(runs));
    }
}

/// An open App keeps the grant and the code it started with.
#[test]
fn an_app_that_is_open_may_have_to_be_reopened() {
    let words = "Reopen Water to use this action.".to_owned();
    let reopen = (Failure::Reopen, words);
    let stub = instance();
    let it = shortcuts(&[&stub], true, Arc::default());
    grant(&stub, json!([]));
    it.show_app();
    grant(&stub, json!([{ "capability": "actions" }]));
    assert_eq!(it.fails(&stub), reopen);

    let it = shortcuts(&[&stub], true, Arc::default());
    it.show_app();
    let ran = it.starts(&log(&stub), amount(1.0), None);
    let asked = || {
        let sent = it.runner.sent.lock().unwrap();
        let mut asked = sent.iter().filter(|it| it.1 == APP_ACTS.event);
        asked.next().cloned()
    };
    it.f.wait_until("the App's action", |_| asked().is_some());
    let (session, _, action) = asked().unwrap();
    let error = json!({ "code": "unknown_action", "message": "No such action." });
    let id = &action["requestId"];
    it.answers(
        &session,
        json!({ "requestId": id, "ok": false, "error": error }),
    );
    let unmet = ran.recv_timeout(WAIT).unwrap().unwrap_err();
    assert_eq!((unmet.failure, unmet.words), reopen);
}

/// What an action's choice may be: of a saved shortcut too, whose session
/// ended.
#[test]
fn a_choice_has_the_options_the_app_declares() {
    let stub = instance();
    let it = one(&stub);
    let inputs = json!([
        { "name": "note", "type": "text", "title": "Note", "options": ["no choice"] },
        { "name": "cup", "type": "choice", "title": "Cup", "options": ["Small", "Large"] },
    ]);
    stub.route(
        ACTIONS,
        offer(json!([{ "name": "log", "title": "Log water", "inputs": inputs }])),
    );
    it.renew();
    let options = |id: &ActionRef| it.f.host.shortcut_options(id);
    assert_eq!(options(&log(&stub)), ["Small", "Large"]);
    let mut unknown = log(&stub);
    unknown.name = "gone".into();
    assert!(options(&unknown).is_empty());
    let refused = Answer::json(401, json!({ "code": "unauthenticated" }));
    stub.route(ACTIONS, refused.clone());
    stub.route(STATUS, refused);
    assert_eq!(it.fails(&stub).0, Failure::Expired);
    assert_eq!(options(&log(&stub)), ["Small", "Large"]);
}

/// The Keychain asks the user once, however many shortcuts wait, and what
/// they answer counts when no one waits any more.
#[test]
fn a_late_answer_of_the_keychain_is_kept() {
    let stub = instance();
    let store = Arc::new(Locked::default());
    let it = shortcuts(&[&stub], false, store.clone());
    store.asks(true);
    let before = store.asked();
    it.f.host.state().actions.deadline = Some(Duration::from_millis(200));
    for _ in 0..2 {
        assert_eq!(it.fails(&stub).0, Failure::TooLong);
    }
    let asked = || store.asked() - before;
    it.f.wait_until("the question", |_| asked() > 0);
    store.asks(false);
    let origin = stub.origin();
    it.f.wait_until("the session", |f| {
        f.host.state().store.has_read_session(&origin)
    });
    it.f.host.state().actions.deadline = None;
    let asks = it.run(&log(&stub), Fields::default()).unwrap();
    assert!(matches!(asks, Ran::Asks { .. }));
    assert_eq!(asked(), 1);
}

#[test]
fn a_run_says_why_it_did_not_work() {
    let stub = instance();
    let it = one(&stub);
    it.f.shell.0.lock().unwrap().languages = vec!["de".into(), "zh-Hans-CN".into()];
    it.renew();
    let gone = (Failure::Gone, "“Water”不再提供此操作。".to_owned());
    // Taken back since the user picked it, with all the App offered.
    stub.route(ACTIONS, Answer::json(200, json!({ "apps": [] })));
    assert_eq!(it.fails(&stub), gone);
    assert!(it.titles().is_empty());
    // Taken back between the list and the start.
    stub.route(ACTIONS, offer(log_water()));
    let missing = json!({ "code": "not_found", "message": "No such App." });
    stub.route(APP, Answer::json(404, missing));
    assert_eq!(it.fails(&stub), gone);
    // A proxy's word is none on the App.
    for method in [APP, ACTIONS] {
        stub.route(method, Answer::json(403, Value::Null));
        let unreachable = (Failure::Unreachable, "无法连接 Hatch。".to_owned());
        assert_eq!(it.fails(&stub), unreachable, "{method}");
    }
    assert!(it.runner.params.lock().unwrap().is_empty());
}

#[test]
fn an_app_that_does_not_answer_took_too_long() {
    let stub = instance();
    let it = one(&stub);
    it.renew();
    // The time is over before the App starts, on a slow machine: more then.
    for seconds in [1, 4, 16] {
        it.f.host.state().actions.deadline = Some(Duration::from_secs(seconds));
        let (failure, words) = it.fails(&stub);
        assert_eq!(failure, Failure::TooLong);
        assert_eq!(words, "Water took too long.");
        if !it.runner.params.lock().unwrap().is_empty() {
            break;
        }
    }
    let (session, _) = it.asked();
    it.f.wait_until("the stop", |_| {
        it.runner.stopped.lock().unwrap().contains(&session)
    });
}

/// The time holds for the instance's answers too.
#[test]
fn an_instance_that_does_not_answer_took_too_long() {
    let refused = || Answer::json(401, json!({ "code": "unauthenticated" }));
    for slow in [ACTIONS, STATUS] {
        let stub = instance();
        let it = one(&stub);
        it.renew();
        it.f.host.state().actions.deadline = Some(Duration::from_secs(1));
        let gate = Gate::new();
        // The App's start is refused, and whether the session lives is asked.
        stub.route(APP, refused());
        stub.route(slow, refused().gated(&gate));
        assert_eq!(it.fails(&stub).0, Failure::TooLong, "{slow}");
        gate.open();
    }
}

/// The session ended: what the user made of its Apps' actions keeps its
/// names, and says what to do.
#[test]
fn a_refused_session_ends_and_its_apps_keep_their_names() {
    let stub = instance();
    let it = one(&stub);
    it.renew();
    let refused = Answer::json(401, json!({ "code": "unauthenticated" }));
    stub.route(ACTIONS, refused.clone());
    // The instance says that the session lives: something is in the way.
    let status = json!({ "authenticated": true, "user": user("u1").to_json() });
    stub.route(STATUS, Answer::json(200, status));
    assert_eq!(it.fails(&stub).0, Failure::Unreachable);

    stub.route(STATUS, refused);
    let expired = (Failure::Expired, "Open Hatch and sign in again.".to_owned());
    assert_eq!(it.fails(&stub), expired);
    assert_eq!(it.open(&stub).unwrap_err().failure, Failure::Expired);
    assert!(it.titles().is_empty(), "nothing to pick");
    let saved = it.f.host.shortcut_actions_of(&[log(&stub)]);
    assert_eq!(saved[0].title, "Log water");
    assert_eq!(saved[0].subtitle.as_deref(), Some("Water"));
}

#[test]
fn a_session_the_system_keeps_back_is_not_a_missing_one() {
    let stub = instance();
    let store = Arc::new(Locked::default());
    store.lock(true);
    let it = shortcuts(&[&stub], false, store.clone());
    let words = "Open Hatch once, then try again.".to_owned();
    assert_eq!(it.fails(&stub), (Failure::Locked, words));
    assert!(stub.requests().is_empty());
    // Once it gives the session out, the same run works.
    store.lock(false);
    let asks = it.run(&log(&stub), Fields::default()).unwrap();
    assert!(matches!(asks, Ran::Asks { .. }));
}

#[test]
fn the_apps_of_all_instances_are_picked_from() {
    let (home, work) = (instance(), instance());
    let it = shortcuts(&[&home, &work], false, Arc::default());
    it.renew();
    let host = |stub: &StubInstance| format!("Log water | Water · {}", water(stub).host());
    let mut both = [host(&home), host(&work)];
    both.sort();
    assert_eq!(it.titles(), both);
    // Just read: not again.
    it.renew();
    assert_eq!(home.queries(ACTIONS).len(), 1);
    // A read that does not answer for all of them changes nothing.
    let mut state = it.f.host.state();
    state.actions.forget_reads();
    drop(state);
    home.route(APPS, Answer::json(500, json!({})));
    home.route(ACTIONS, offer(json!([])));
    it.renew();
    assert_eq!(it.titles(), both);
}

/// The instance on the screen says that its Apps changed: also while they
/// are read.
#[test]
fn the_list_follows_the_instance_on_the_screen() {
    let stub = instance();
    let feed = Feed::new();
    let events = Answer::bytes(200, "text/event-stream", b"\n\n".to_vec());
    stub.route("GET /api/events", events.fed(&feed));
    let gate = Gate::new();
    stub.route(ACTIONS, offer(json!([])).gated(&gate));
    let it = shortcuts(&[&stub], true, Arc::default());
    it.f.wait_until("the events", |_| {
        stub.requests().contains(&"GET /api/events".into())
    });
    let changed = || feed.push("event: platform\ndata: {\"type\":\"apps.updated\"}\n\n");
    changed();
    gate.wait_reached();
    stub.route(ACTIONS, offer(log_water()));
    changed();
    std::thread::sleep(Duration::from_millis(200));
    gate.open();
    it.f.wait_until("the list", |_| it.titles() == ["Log water | Water"]);
}

/// A sign-out takes the list along with what the Apps saved, and a read
/// that ends after it brings none back.
#[test]
fn a_sign_out_takes_the_list_with_it() {
    let stub = instance();
    let it = shortcuts(&[&stub], true, Arc::default());
    it.renew();
    assert_eq!(it.files().len(), 1);
    let gate = Gate::new();
    stub.route(ACTIONS, offer(log_water()).gated(&gate));
    let session = it.f.host.state().store.session(&stub.origin()).unwrap();
    let read = it.f.host.clone();
    read.app_actions_changed(&session);
    gate.wait_reached();
    stub.route("POST /api/auth/sign-out", Answer::json(200, json!({})));
    it.f.call(it.f.engine(), SESSION_SIGN_OUT, Value::Null)
        .unwrap();
    gate.open();
    std::thread::sleep(Duration::from_millis(300));
    it.f.wait_until("no list", |_| it.files().is_empty());
    assert!(it.titles().is_empty());
    let saved = it.f.host.shortcut_actions_of(&[log(&stub)]);
    assert_eq!(saved[0].title, "log");
    assert_eq!(it.fails(&stub).0, Failure::SignedOut);
}

/// The icons Shortcuts shows are on this device, as long as the App has one
/// and the user is signed in.
#[test]
fn the_icons_are_kept_with_the_list() {
    const ICON: &str = "GET /api/app/water/icon";
    let stub = instance();
    let png = |of: &str| [b"\x89PNG\r\n\x1a\n", of.as_bytes()].concat();
    let image = |bytes: Vec<u8>| Answer::bytes(200, "image/png", bytes);
    let with_icon = |path: Option<&str>| {
        let app = json!({
            "id": "water", "slug": "water", "name": "Water", "iconPath": path,
            "view": { "status": "active", "capabilities": ["frontend"] },
        });
        stub.route(APPS, Answer::json(200, json!({ "resources": [app] })));
    };
    with_icon(Some("/api/app/water/icon?v=1"));
    stub.route(ICON, image(png("one")));
    let it = shortcuts(&[&stub], true, Arc::default());
    let icon = || {
        let file = it.f.host.shortcut_icon(&water(&stub))?;
        Some(std::fs::read(file).unwrap())
    };
    let read_again = || {
        it.f.host.state().actions.forget_reads();
        it.renew();
    };
    it.renew();
    assert_eq!(icon(), Some(png("one")));
    // As it was: not read again.
    read_again();
    assert_eq!(stub.queries(ICON), ["v=1&size=128"]);
    // What is no PNG does not take its place.
    with_icon(Some("/api/app/water/icon?v=2"));
    stub.route(ICON, image(b"<svg/>".to_vec()));
    read_again();
    assert_eq!(icon(), Some(png("one")));
    stub.route(ICON, image(png("two")));
    read_again();
    assert_eq!(icon(), Some(png("two")));
    // The token goes to the instance alone.
    with_icon(Some("https://elsewhere.example.test/icon?v=3"));
    read_again();
    assert_eq!(icon(), Some(png("two")));
    let file = it.f.host.shortcut_icon(&water(&stub)).unwrap();
    with_icon(None);
    read_again();
    assert!(icon().is_none() && !file.exists());

    // One that comes after the sign-out brings nothing back, and is the last
    // one asked for.
    const OTHER: &str = "GET /api/app/tea/icon";
    let app = |id: &str| {
        json!({
            "id": id, "slug": id, "name": id, "iconPath": format!("/api/app/{id}/icon?v=4"),
            "view": { "status": "active", "capabilities": ["frontend"] },
        })
    };
    let both = json!({ "resources": [app("water"), app("tea")] });
    stub.route(APPS, Answer::json(200, both));
    let gate = Gate::new();
    for of in [ICON, OTHER] {
        stub.route(of, image(png("late")).gated(&gate));
    }
    let asked = || stub.queries(ICON).len() + stub.queries(OTHER).len();
    let before = asked();
    it.f.host.state().actions.forget_reads();
    let renews = it.f.host.clone();
    let renewed =
        it.f.runtime
            .spawn(async move { renews.renew_shortcuts().await });
    gate.wait_reached();
    stub.route("POST /api/auth/sign-out", Answer::json(200, json!({})));
    it.f.call(it.f.engine(), SESSION_SIGN_OUT, Value::Null)
        .unwrap();
    gate.open();
    it.f.runtime.block_on(renewed).unwrap();
    std::thread::sleep(Duration::from_millis(200));
    assert!(icon().is_none() && !file.parent().unwrap().exists());
    assert_eq!(asked(), before + 1);
}

/// Siri asks again for what its phrases may name: at the start, when that
/// changes, and not when it is the same.
#[test]
fn siri_hears_of_what_changes() {
    let stub = instance();
    let it = one(&stub);
    let heard = || std::mem::take(&mut it.f.shell.0.lock().unwrap().shortcuts_changed);
    let read_later = || {
        it.f.host.state().actions.age_reads();
        it.renew();
    };
    it.renew();
    assert!(heard() > 0);
    read_later();
    assert_eq!(heard(), 0);
    stub.route(ACTIONS, offer(json!([])));
    read_later();
    assert_eq!(heard(), 1);
    // The same, but in another run or session: what was offered before it is
    // offered again.
    it.f.host.state().actions.forget_reads();
    it.renew();
    assert_eq!(heard(), 1);
}

/// Told of a change, the system asks for everything there is to pick from.
/// A start would then ask the user for the Keychain item of every instance:
/// only those whose session is known are read.
#[test]
fn the_answer_to_our_own_word_asks_for_no_keychain_item() {
    let (home, work) = (instance(), instance());
    let it = shortcuts(&[&home, &work], true, Arc::default());
    let heard = || it.f.shell.0.lock().unwrap().shortcuts_changed > 0;
    let session = it.f.host.state().store.session(&home.origin()).unwrap();
    it.f.host.app_actions_changed(&session);
    it.f.wait_until("the word", |_| heard());
    let read = || (home.queries(ACTIONS).len(), work.queries(ACTIONS).len());
    it.renew();
    assert_eq!(read(), (1, 0));
    // It may as well be the user, just after a change.
    it.f.host.state().actions.age_reads();
    it.renew();
    assert_eq!(read(), (2, 0));
    // Later it is the user who asks.
    it.f.host.state().actions.age_word();
    it.renew();
    assert_eq!(read(), (2, 1));
}

/// A list that could not be written is written with the next read, also when
/// that says the same.
#[test]
fn a_list_that_was_not_kept_is_kept_later() {
    let stub = instance();
    let it = one(&stub);
    it.renew();
    let file = it.files().remove(0);
    std::fs::remove_file(&file).unwrap();
    std::fs::create_dir(&file).unwrap();
    let read_again = || {
        it.f.host.state().actions.forget_reads();
        it.renew();
    };
    stub.route(
        ACTIONS,
        offer(json!([{ "name": "log", "title": "Drink", "inputs": [] }])),
    );
    read_again();
    assert_eq!(it.titles(), ["Drink | Water"]);
    std::fs::remove_dir(&file).unwrap();
    read_again();
    let kept = std::fs::read_to_string(&file).unwrap_or_default();
    assert!(kept.contains("Drink"), "{kept}");
}

/// What was read for one user is not another's.
#[test]
fn a_read_of_the_user_before_changes_nothing() {
    let stub = instance();
    let it = one(&stub);
    let gate = Gate::new();
    stub.route(ACTIONS, offer(log_water()).gated(&gate));
    let origin = stub.origin();
    it.renew();
    let store = |user_id: &str, token: &str| {
        let mut state = it.f.host.state();
        state
            .store
            .set_session(&origin, token, user(user_id))
            .unwrap();
    };
    store("u2", "t2");
    gate.open();
    std::thread::sleep(Duration::from_millis(300));
    assert!(it.titles().is_empty() && it.files().is_empty());
}

#[test]
fn open_app_opens_it_where_it_is_now() {
    let stub = instance();
    let it = one(&stub);
    it.renew();
    let links = || it.f.shell.sent(LINK_OPEN);
    let goes_to = |path: &str, before: usize| {
        let origin = stub.origin();
        it.f.wait_until("the instance", |f| {
            f.shell.last_start().role
                == Role::SignedIn {
                    origin: origin.clone(),
                }
        });
        it.f.hello();
        it.f.wait_until("the link", |_| links().len() > before);
        let (_, to) = links().pop().unwrap();
        assert_eq!((links().len(), &to["path"]), (before + 1, &json!(path)));
    };
    stub.route(APPS, apps("water-2"));
    assert_eq!(it.open(&stub), Ok(()));
    assert!(it.f.shell.0.lock().unwrap().came_forward);
    goes_to("/app/water-2", 0);
    // Without an answer, where it was last.
    stub.route(APPS, Answer::json(502, Value::Null));
    assert_eq!(it.open(&stub), Ok(()));
    goes_to("/app/water-2", 1);
    stub.route(APPS, Answer::json(200, json!({ "resources": [] })));
    let unmet = it.open(&stub).unwrap_err();
    assert_eq!(unmet.words, "Water cannot be opened any more.");
    // From another device, and signed in nowhere there.
    let other = AppRef::parse("https://other.example.test#water").unwrap();
    let unmet = it.f.runtime.block_on(it.f.host.open_shortcut(&other));
    let words = "Sign in to other.example.test in Hatch.";
    assert_eq!(unmet.unwrap_err().words, words);
}

/// The App the user opened last is offered first.
#[test]
fn an_app_the_user_opened_comes_first() {
    let stub = instance();
    let two = json!({ "resources": [
        { "id": "ant", "slug": "ant", "name": "Ant",
          "view": { "status": "active", "capabilities": ["frontend"] } },
        { "id": "water", "slug": "water", "name": "Water",
          "view": { "status": "active", "capabilities": ["frontend"] } },
    ] });
    stub.route(APPS, Answer::json(200, two));
    let it = shortcuts(&[&stub], true, Arc::default());
    it.renew();
    let titles = || {
        let apps = it.f.host.shortcut_apps(None).into_iter();
        apps.map(|it| it.title).collect::<Vec<_>>()
    };
    assert_eq!(titles(), ["Ant", "Water"]);
    it.show_app();
    assert_eq!(titles(), ["Water", "Ant"]);
}
