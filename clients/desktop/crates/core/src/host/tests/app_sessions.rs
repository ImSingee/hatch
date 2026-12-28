//! App sessions belong to their account, with or without a platform UI.

use super::apps::{FakeRunner, launch_with};
use super::*;
use crate::apps::catalog::ACTION_DONE;
use crate::apps::device_http::restarts;
use crate::trust::tests::Keys;
use std::sync::atomic::Ordering;

const WATER: &str = "water";

/// Two instances with an App of the same id, both signed in to; the picker
/// shows.
struct Two {
    f: Fixture,
    runner: Arc<FakeRunner>,
    home: StubInstance,
    work: StubInstance,
    data: PathBuf,
    _dir: tempfile::TempDir,
}

/// An action that runs in an engine of its own.
struct Runs {
    session: String,
    ended: mpsc::Receiver<Result<(), OpenFailure>>,
}

fn instance() -> StubInstance {
    let stub = StubInstance::start();
    Keys::new().serve_app(&stub, WATER, 4);
    stub.route(
        "POST /api/rpc/hatch.platform.v1.AppService/GetApp",
        Answer::json(
            200,
            json!({ "resource": { "view": {
                "id": WATER, "slug": WATER, "name": "Water", "currentDeploymentId": "d4",
                "frontend": {
                    "runtime": "native", "packageBuild": 4,
                    "nativeGrants": [{ "capability": "menu-bar" }, { "capability": "device-http" }],
                },
            } } }),
        ),
    );
    stub
}

fn two() -> Two {
    let (home, work) = (instance(), instance());
    let mut saved = InstanceStore::load(None, Arc::new(MemoryCredentials::default()));
    for (stub, token) in [(&home, "t1"), (&work, "t2")] {
        saved.add(&stub.origin()).unwrap();
        saved
            .set_session(&stub.origin(), token, user("u1"))
            .unwrap();
    }
    let dir = tempfile::tempdir().unwrap();
    let (f, runner) = launch_with(None, saved, dir.path(), |host, runner| {
        host.serve_menu_bar(MenuBar {
            hidden: dir.path().join("menu-bar.json"),
            claims: None,
            login: None,
        });
        runner.serves.store(true, Ordering::SeqCst);
    });
    assert_eq!(f.shell.last_start().role, Role::Picker);
    Two {
        f,
        runner,
        home,
        work,
        data: dir.path().join("apps/data"),
        _dir: dir,
    }
}

impl Two {
    fn sessions(&self) -> Vec<String> {
        let bridges = self.runner.bridges.lock().unwrap();
        bridges.keys().cloned().collect()
    }

    /// Presses an action of the App on `stub`, whoever shows it.
    fn press(&self, stub: &StubInstance) -> mpsc::Receiver<Result<(), OpenFailure>> {
        let sessions = self.f.host.account_sessions(&stub.origin()).unwrap();
        let (tx, rx) = mpsc::channel();
        self.f
            .runtime
            .spawn(async move { tx.send(sessions.act(WATER, "add").await) });
        rx
    }

    fn act(&self, stub: &StubInstance) -> Runs {
        let before = self.sessions();
        let ended = self.press(stub);
        let new = || self.sessions().into_iter().find(|it| !before.contains(it));
        self.f
            .wait_until("the action's engine", |_| new().is_some());
        let session = new().unwrap();
        Runs { session, ended }
    }

    /// What the engine of `session` hears from the host.
    fn ask(&self, session: &str, name: &str, data: &Value) -> Value {
        let bridge = self.runner.bridges.lock().unwrap()[session].clone();
        let (tx, rx) = mpsc::channel();
        bridge.call(name, data, Box::new(move |said| tx.send(said).unwrap()));
        rx.recv_timeout(Duration::from_secs(20)).unwrap()
    }

    /// The App says that it did what was asked.
    fn done(&self, action: &Runs) {
        let params = self.runner.params.lock().unwrap()[&action.session].clone();
        let id = params["glanceAction"]["requestId"].clone();
        let said = self.ask(
            &action.session,
            ACTION_DONE,
            &json!({ "requestId": id, "ok": true }),
        );
        assert_eq!(said["ok"], true);
    }

    /// The user picks the instance of `stub`; its UI starts and says hello.
    fn choose(&self, stub: &StubInstance) -> EngineId {
        let to = json!({ "origin": stub.origin() });
        self.f.call(self.f.engine(), INSTANCES_SELECT, to).unwrap();
        let signed_in = Role::SignedIn {
            origin: stub.origin(),
        };
        self.f
            .wait_until("the instance", |f| f.shell.last_start().role == signed_in);
        let hello = json!({ "contract": { "major": 1, "minor": 24 } });
        self.f.call(self.f.engine(), HELLO, hello).unwrap();
        self.f.engine()
    }

    fn picker(&self) {
        self.f
            .call(self.f.engine(), INSTANCES_CHOOSE, Value::Null)
            .unwrap();
    }

    fn open(&self, engine: EngineId) -> String {
        let app = json!({ "appId": WATER, "surface": "app", "route": "" });
        let opened = self.f.call(engine, APPS_OPEN, app).unwrap();
        opened["sessionId"].as_str().expect("a session").to_owned()
    }

    fn stopped(&self, session: &str) -> bool {
        let stopped = self.runner.stopped.lock().unwrap();
        stopped.iter().any(|it| it == session)
    }

    fn account(&self, stub: &StubInstance) -> PathBuf {
        let storage = self.f.host.state().store.app_storage(&stub.origin());
        app_data::account_dir(&self.data, &storage.unwrap(), "u1")
    }
}

impl Runs {
    fn result(&self) -> Result<(), OpenFailure> {
        self.ended.recv_timeout(Duration::from_secs(20)).unwrap()
    }

    fn goes_on(&self) -> bool {
        self.ended.try_recv() == Err(mpsc::TryRecvError::Empty)
    }

    fn ends_unfinished(&self) {
        assert!(self.result().is_err());
    }
}

/// The user opens Hatch while an action runs: the UI gets the sessions there
/// are, and the App opens in it only once the action is over.
#[test]
fn a_ui_that_starts_takes_over_what_runs() {
    let it = two();
    let read = "POST /api/rpc/hatch.platform.v1.PreferenceService/GetDeskPreferences";
    let action = it.act(&it.home);
    it.f.wait_until("the preferences", |_| it.home.queries(read).len() == 1);
    let engine = it.choose(&it.home);
    assert!(action.goes_on() && !it.stopped(&action.session));
    // The user may have changed them since.
    it.f.wait_until("the preferences now", |_| it.home.queries(read).len() == 2);
    it.f.host.foreground();
    let front = "the preferences as Hatch comes to the front";
    it.f.wait_until(front, |_| it.home.queries(read).len() == 3);

    let host = it.f.host.clone();
    let (tx, opened) = mpsc::channel();
    let app = json!({ "appId": WATER, "surface": "app", "route": "" });
    host.call(
        engine,
        APPS_OPEN,
        app,
        Box::new(move |answer| tx.send(answer).unwrap()),
    );
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(it.sessions().len(), 1, "never in both");
    it.done(&action);
    assert_eq!(action.result(), Ok(()));
    let opened = opened.recv_timeout(Duration::from_secs(20)).unwrap();
    let app = opened.unwrap()["sessionId"].as_str().unwrap().to_owned();
    assert!(it.stopped(&action.session));

    // From here on they are the UI's: it hears of them, and they end with it.
    it.picker();
    assert!(it.stopped(&app));
    let closed = it.f.shell.sent(APPS_CLOSED);
    let expected = json!({ "sessionId": app, "reason": "signed_out" });
    assert_eq!(closed, [(engine, expected)]);
}

/// The session of an instance this run has not opened is read without the
/// host's lock, as for the UI: the Keychain may ask the user.
#[test]
fn the_credential_store_is_asked_without_the_lock() {
    let dir = tempfile::tempdir().unwrap();
    let list = dir.path().join("instances.json");
    let (entered, reads) = mpsc::channel();
    let (release, released) = mpsc::channel();
    let credentials = Arc::new(Waiting {
        inner: MemoryCredentials::default(),
        entered: Mutex::new(entered),
        release: Mutex::new(released),
    });
    let origin = "https://a.example.com";
    let mut before = InstanceStore::open(Some(list.clone()), credentials.clone());
    before.add(origin).unwrap();
    before.set_session(origin, "t1", user("u1")).unwrap();
    drop(before);
    let saved = InstanceStore::open(Some(list), credentials);
    let (f, _runner) = launch_with(None, saved, dir.path(), |_, _| {});

    let host = f.host.clone();
    let asks = std::thread::spawn(move || host.account_sessions(origin).is_some());
    let wait = Duration::from_secs(20);
    reads.recv_timeout(wait).expect("the session is read");
    let host = f.host.clone();
    let (done, checked) = mpsc::channel();
    std::thread::spawn(move || done.send(host.current().is_some()));
    let free = checked.recv_timeout(Duration::from_secs(5));
    release.send(()).unwrap();
    assert_eq!(free, Ok(true), "the host waits with it");
    assert!(asks.join().unwrap());
}

/// The same App on two instances is two Apps.
#[test]
fn accounts_run_side_by_side() {
    let it = two();
    for (stub, color) in [(&it.home, "#111111"), (&it.work, "#222222")] {
        stub.route("GET /api/theme/native", Answer::json(200, theme(color)));
    }
    let engine = it.choose(&it.home);
    let shown = it.open(engine);
    let color = |session: &str| {
        let theme = it.ask(session, "hatch.theme.get", &Value::Null);
        theme["theme"]["cssVars"]["light"]["primary"].clone()
    };
    assert_eq!(color(&shown), "#111111");

    let action = it.act(&it.work);
    assert!(!it.stopped(&shown));
    assert_eq!(color(&action.session), "#222222");
    // Read for the one, it is not the other's.
    assert_eq!(color(&shown), "#111111");
    let origin = it.home.origin();
    let home = it.f.host.account_sessions(&origin).unwrap();
    assert!(home.sessions() == [&*shown]);

    // An engine that ends by itself takes only its own account's with it.
    it.f.host.app_ended(&shown, Ended::Crashed);
    assert!(home.sessions().is_empty() && action.goes_on());
    // Leaving the one instance leaves the other's action alone.
    it.picker();
    it.done(&action);
    assert_eq!(action.result(), Ok(()));
    let closed = it.f.shell.sent(APPS_CLOSED);
    assert!(
        closed
            .iter()
            .all(|(to, it)| *to == engine && it["sessionId"] == *shown)
    );
}

/// An action waits for a read of its App's theme that began for a UI: the
/// user leaves that instance meanwhile, the action still gets its theme.
#[test]
fn an_action_gets_a_theme_whose_ui_is_gone() {
    let it = two();
    let gate = Gate::new();
    let theme = Answer::json(200, theme("#111111")).gated(&gate);
    it.home.route("GET /api/theme/native?app=water", theme);
    let engine = it.choose(&it.home);
    it.open(engine);
    gate.wait_reached();
    it.picker();
    let action = it.act(&it.home);
    let bridge = it.runner.bridges.lock().unwrap()[&action.session].clone();
    let (tx, rx) = mpsc::channel();
    let reply = Box::new(move |said| tx.send(said).unwrap());
    let waiting = || it.f.host.state().themes.waiting_now();
    let before = waiting();
    bridge.call("hatch.theme.get", &Value::Null, reply);
    it.f.wait_until("its wait for the read under way", |_| waiting() > before);
    gate.open();
    let said = rx.recv_timeout(Duration::from_secs(20)).unwrap();
    let color = &said["theme"]["cssVars"]["light"]["primary"];
    assert_eq!(*color, "#111111");
    // Its question took the answer the picker's UI had asked for.
    let asked = it.home.queries("GET /api/theme/native");
    assert_eq!(asked.len(), 1);
}

#[test]
fn an_action_ends_as_the_user_leaves_its_instance_or_signs_out() {
    for leave in [INSTANCES_CHOOSE, SESSION_SIGN_OUT] {
        let it = two();
        it.home
            .route("POST /api/auth/sign-out", Answer::json(200, json!({})));
        let engine = it.choose(&it.home);
        let action = it.act(&it.home);
        let other = it.act(&it.work);
        it.f.call(engine, leave, Value::Null).unwrap();
        action.ends_unfinished();
        assert!(it.stopped(&action.session), "{leave}");
        it.done(&other);
        assert_eq!(other.result(), Ok(()), "{leave}");
        let origin = it.home.origin();
        let again = it.f.host.account_sessions(&origin).is_some();
        assert_eq!(again, leave == INSTANCES_CHOOSE);
    }
}

/// What no UI shows ends with its session all the same.
#[test]
fn an_action_no_ui_shows_ends_with_the_session() {
    // The instance refuses the session.
    let it = two();
    let action = it.act(&it.home);
    it.home.route(
        STATUS,
        Answer::json(401, json!({ "code": "unauthenticated" })),
    );
    let origin = it.home.origin();
    it.f.host.ask_session(&origin, "t1").expect("a check");
    action.ends_unfinished();
    // Another thread stops it, maybe just after.
    it.f.wait_until("the stop", |_| it.stopped(&action.session));
    assert!(it.f.host.account_sessions(&origin).is_none());
    // The picker shows on, and the other instance stays signed in.
    assert_eq!(it.f.shell.last_start().role, Role::Picker);
    assert!(it.f.host.account_sessions(&it.work.origin()).is_some());

    // The user removes the instance: what its Apps saved goes once the
    // engine wrote its last.
    let action = it.act(&it.work);
    let saved = it.account(&it.work).join("water/saved");
    std::fs::create_dir_all(saved.parent().unwrap()).unwrap();
    std::fs::write(&saved, b"saved").unwrap();
    it.runner.hold.store(true, Ordering::SeqCst);
    let origin = json!({ "origin": it.work.origin() });
    let removed = it.f.call(it.f.engine(), INSTANCES_REMOVE, origin).unwrap();
    assert_eq!(removed, json!({ "removed": true }));
    action.ends_unfinished();
    it.f.wait_until("the stop", |_| it.runner.held.lock().unwrap().is_some());
    std::thread::sleep(Duration::from_millis(200));
    assert!(saved.exists());
    it.runner.held.lock().unwrap().take().unwrap()();
    it.f.wait_until("nothing saved", |_| !saved.exists());
}

/// The user signs in again: what ran with the session before is over.
#[test]
fn an_action_ends_with_the_session_a_sign_in_replaces() {
    let it = two();
    sign_in_routes(&it.home, 1);
    let action = it.act(&it.home);
    let to = json!({ "origin": it.home.origin() });
    it.f.call(it.f.engine(), SIGN_IN_BEGIN, to).unwrap();
    action.ends_unfinished();
    it.f.wait_until("the instance", |f| {
        f.shell.last_start().role != Role::Picker
    });
    let sessions = it.f.host.account_sessions(&it.home.origin()).unwrap();
    assert_eq!(sessions.account().token, "new-token");
}

/// The room for engines without a window is the device's, not each account's.
#[test]
fn all_accounts_share_the_room_for_actions() {
    let it = two();
    let permits = it.f.host.action_room.clone();
    let taken =
        it.f.runtime
            .block_on(permits.acquire_many_owned(2))
            .unwrap();
    let waits = [it.press(&it.home), it.press(&it.work)];
    std::thread::sleep(Duration::from_millis(400));
    assert!(it.sessions().is_empty());
    drop(taken);
    it.f.wait_until("both", |_| it.sessions().len() == 2);
    drop(waits);
}

/// `deviceServer.resume` finds nothing in an engine that runs an action, with
/// a UI or without: the server is that of the App.
#[test]
fn an_action_has_no_server_to_go_on_with() {
    for shown in [false, true] {
        let it = two();
        if shown {
            it.choose(&it.home);
        }
        let account = it.account(&it.home);
        std::fs::create_dir_all(&account).unwrap();
        let left = json!({ WATER: "link" }).to_string();
        let file = account.join(restarts::FILE);
        std::fs::write(&file, &left).unwrap();
        let action = it.act(&it.home);
        let supports = it.ask(&action.session, "hatch.native.supports", &Value::Null);
        assert_eq!(supports["capabilities"], json!(["menu-bar"]), "{shown}");
        it.done(&action);
        assert_eq!(action.result(), Ok(()));
        assert_eq!(std::fs::read_to_string(&file).unwrap(), left);
    }
}
