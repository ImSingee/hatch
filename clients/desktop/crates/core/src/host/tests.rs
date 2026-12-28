//! The host's contract behavior against a stub instance: engine roles and
//! their gates, the picker's calls, device sign-in to its end, refused and
//! revoked sessions, and the switches between engines.

use super::*;
use crate::applications::{Trouble, end_session};
use crate::standalone::StandaloneApp;
use crate::store::tests::ListLock;
use crate::store::{Credentials, MemoryCredentials};
use crate::test_server::{Gate, Reply as Answer, StubInstance};
use std::sync::mpsc;

mod announcements;
mod app_actions;
mod app_sessions;
mod fullscreen;
mod media;
mod menu_bar;
mod quiet;
mod serving;
mod themes;
mod updates;

/// What says whether a session lives.
const STATUS: &str = "POST /api/rpc/hatch.platform.v1.AuthService/GetStatus";

#[derive(Default)]
struct Recorded {
    starts: Vec<EngineStart>,
    sent: Vec<(EngineId, String, Value)>,
    /// The window's ground, each time it was named.
    grounds: Vec<Ground>,
    /// That of the engine in it, each time.
    contents: Vec<Ground>,
    opened: Vec<String>,
    copied: Vec<String>,
    /// Another program has the clipboard, so nothing gets there.
    keeps_clipboard: bool,
    forgotten: Vec<String>,
    marked: Vec<PathBuf>,
    /// What happens while a downloaded file is on its way to the folder.
    at_mark: Option<Box<dyn FnOnce() + Send>>,
    downloaded: Vec<PathBuf>,
    notices: Vec<Notice>,
    withdrawn: Vec<Withdraw>,
    /// The menu bar's items, each time they changed.
    bars: Vec<Vec<MenuBarItem>>,
    quit: bool,
    /// Whether the host was in use, each time it changed.
    uses: Vec<bool>,
    /// How often a quiet host said that nobody uses it.
    unused: usize,
    /// How often Shortcuts was to ask again.
    shortcuts_changed: usize,
    /// The links an application of one App gave to Hatch.
    handed: Vec<String>,
    came_forward: bool,
    /// Dialogs the host asked for, with the answers they wait for.
    asked: Vec<(Question, Option<Agreed>)>,
    /// And those whether an App may do something.
    consents: Vec<(ConsentQuestion, Answered)>,
    languages: Vec<String>,
}

#[derive(Clone, Default)]
struct FakeShell(Arc<Mutex<Recorded>>);

impl Shell for FakeShell {
    fn start_engine(&self, start: EngineStart) {
        self.0.lock().unwrap().starts.push(start);
    }
    fn send(&self, engine: EngineId, name: &str, data: Value) {
        self.0
            .lock()
            .unwrap()
            .sent
            .push((engine, name.to_owned(), data));
    }
    fn show_ground(&self, window: Ground, content: Ground) {
        let mut recorded = self.0.lock().unwrap();
        recorded.grounds.push(window);
        recorded.contents.push(content);
    }
    fn open_url(&self, url: &str) -> bool {
        self.0.lock().unwrap().opened.push(url.to_owned());
        true
    }
    fn copy(&self, text: &str) -> bool {
        let mut recorded = self.0.lock().unwrap();
        recorded.copied.push(text.to_owned());
        !recorded.keeps_clipboard
    }
    fn ask(&self, question: Question, answer: Agreed) {
        self.0.lock().unwrap().asked.push((question, Some(answer)));
    }
    fn languages(&self) -> Vec<String> {
        self.0.lock().unwrap().languages.clone()
    }
    fn ask_consent(&self, _: u64, question: ConsentQuestion, answer: Answered) {
        self.0.lock().unwrap().consents.push((question, answer));
    }
    fn forget_instance(&self, storage: &str) {
        self.0.lock().unwrap().forgotten.push(storage.to_owned());
    }
    fn mark_download(&self, file: &Path) {
        let meanwhile = {
            let mut recorded = self.0.lock().unwrap();
            recorded.marked.push(file.to_owned());
            recorded.at_mark.take()
        };
        if let Some(meanwhile) = meanwhile {
            meanwhile();
        }
    }
    fn downloaded(&self, file: &Path) {
        self.0.lock().unwrap().downloaded.push(file.to_owned());
    }
    fn notify(&self, notice: Notice) {
        self.0.lock().unwrap().notices.push(notice);
    }
    fn withdraw(&self, which: Withdraw) {
        self.0.lock().unwrap().withdrawn.push(which);
    }
    fn show_menu_bar(&self, items: Vec<MenuBarItem>) {
        self.0.lock().unwrap().bars.push(items);
    }

    fn open_in_hatch(&self, link: &str) -> bool {
        self.0.lock().unwrap().handed.push(link.to_owned());
        true
    }
    fn come_forward(&self) {
        self.0.lock().unwrap().came_forward = true;
    }

    fn in_use(&self, used: bool) {
        self.0.lock().unwrap().uses.push(used);
    }
    fn unused(&self) {
        self.0.lock().unwrap().unused += 1;
    }
    fn shortcuts_changed(&self) {
        self.0.lock().unwrap().shortcuts_changed += 1;
    }
    fn quit(&self) {
        self.0.lock().unwrap().quit = true;
    }
}

impl FakeShell {
    fn last_start(&self) -> EngineStart {
        self.0
            .lock()
            .unwrap()
            .starts
            .last()
            .cloned()
            .expect("an engine started")
    }
    fn sent(&self, name: &str) -> Vec<(EngineId, Value)> {
        self.0
            .lock()
            .unwrap()
            .sent
            .iter()
            .filter(|(_, n, _)| n == name)
            .map(|(e, _, v)| (*e, v.clone()))
            .collect()
    }
}

struct Fixture {
    host: Arc<Host<FakeShell>>,
    shell: FakeShell,
    credentials: Arc<MemoryCredentials>,
    runtime: tokio::runtime::Runtime,
}

fn fixture_with(store: impl FnOnce(&mut InstanceStore)) -> Fixture {
    let fixture = fixture_unlaunched(store);
    fixture.host.launch();
    fixture
}

fn fixture_from(saved: InstanceStore, credentials: Arc<MemoryCredentials>) -> Fixture {
    let fixture = unlaunched(saved, credentials);
    fixture.host.launch();
    fixture
}

fn fixture_unlaunched(store: impl FnOnce(&mut InstanceStore)) -> Fixture {
    let credentials = Arc::new(MemoryCredentials::default());
    let mut saved = InstanceStore::load(None, credentials.clone());
    store(&mut saved);
    unlaunched(saved, credentials)
}

fn unlaunched(saved: InstanceStore, credentials: Arc<MemoryCredentials>) -> Fixture {
    unlaunched_with(saved, credentials, false)
}

fn unlaunched_with(
    saved: InstanceStore,
    credentials: Arc<MemoryCredentials>,
    notifications: bool,
) -> Fixture {
    unlaunched_of(None, saved, credentials, notifications)
}

fn unlaunched_of(
    app: Option<StandaloneApp>,
    saved: InstanceStore,
    credentials: Arc<MemoryCredentials>,
    notifications: bool,
) -> Fixture {
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .unwrap();
    let shell = FakeShell::default();
    let host = Host::new(
        shell.clone(),
        Instances::new("HatchDesktopTest/0"),
        runtime.handle().clone(),
        saved,
        HostInfo {
            name: "Hatch".into(),
            version: "0.0.0".into(),
            platform: "test".into(),
            links: true,
            notifications,
            app,
        },
        None,
    );
    Fixture {
        host,
        shell,
        credentials,
        runtime,
    }
}

fn fixture() -> Fixture {
    fixture_with(|_| {})
}

/// What `/api/theme/native` answers: the theme beside what else the instance
/// says about it.
fn theme(primary: &str) -> Value {
    json!({
        "appearance": "light",
        "key": primary,
        "theme": { "cssVars": { "light": { "primary": primary } } },
    })
}

fn user(id: &str) -> User {
    User {
        id: id.into(),
        name: "Ada".into(),
        email: Some("ada@example.com".into()),
    }
}

fn signed_in(origin: &str, token: &str) -> impl FnOnce(&mut InstanceStore) {
    let origin = origin.to_owned();
    let token = token.to_owned();
    move |store| {
        store.add(&origin).unwrap();
        store.set_session(&origin, &token, user("u1")).unwrap();
        store.use_instance(&origin).unwrap();
    }
}

impl Fixture {
    fn engine(&self) -> EngineId {
        self.shell.last_start().id
    }

    /// Makes a call and waits for its answer.
    fn call(&self, engine: EngineId, name: &str, data: Value) -> Result<Value, String> {
        let (tx, rx) = mpsc::channel();
        self.host.call(
            engine,
            name,
            data,
            Box::new(move |answer| {
                let _ = tx.send(answer);
            }),
        );
        rx.recv_timeout(Duration::from_secs(20)).expect("an answer")
    }

    fn wait_until(&self, what: &str, done: impl Fn(&Self) -> bool) {
        let deadline = Instant::now() + Duration::from_secs(20);
        while !done(self) {
            assert!(Instant::now() < deadline, "timed out waiting for {what}");
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

#[test]
fn launches_the_picker_without_a_session_and_the_last_instance_with_one() {
    let picker = fixture();
    assert_eq!(picker.shell.last_start().role, Role::Picker);

    let signed = fixture_with(signed_in("https://a.example.com", "t1"));
    assert_eq!(
        signed.shell.last_start().role,
        Role::SignedIn {
            origin: "https://a.example.com".into()
        }
    );
    let session = signed
        .call(signed.engine(), SESSION_GET, Value::Null)
        .unwrap();
    assert_eq!(session["origin"], "https://a.example.com");
    assert_eq!(session["token"], "t1");
    assert_eq!(session["user"]["id"], "u1");
}

#[test]
fn hello_names_what_each_engine_may_ask() {
    let picker = fixture();
    let hello = picker.call(picker.engine(), HELLO, json!({})).unwrap();
    assert_eq!(hello["contract"], json!({ "min": 1, "max": 1 }));
    assert_eq!(hello["capabilities"], json!(["url.open", "instances"]));
    assert_eq!(
        picker
            .call(picker.engine(), SESSION_GET, Value::Null)
            .unwrap(),
        Value::Null
    );

    // The language the user picked is the next engine's from its start, and
    // the picker's; none is the device's.
    assert_eq!(hello.get("language"), Some(&Value::Null));
    let signed = fixture_with(signed_in("https://a.example.com", "t1"));
    let ask = |engine| signed.call(engine, HELLO, json!({})).unwrap();
    assert_eq!(ask(signed.engine()).get("language"), Some(&Value::Null));
    let picked = json!({ "language": "zh-CN" });
    signed
        .call(signed.engine(), LANGUAGE_CHANGED, picked)
        .unwrap();
    for role in [
        Role::Picker,
        Role::SignedIn {
            origin: "https://a.example.com".into(),
        },
    ] {
        signed.host.start(role);
        assert_eq!(ask(signed.engine())["language"], "zh-CN");
    }
    let caps = ask(signed.engine())["capabilities"].clone();
    assert!(!caps.as_array().unwrap().contains(&json!("instances")));
    assert!(
        caps.as_array()
            .unwrap()
            .contains(&json!("instances.choose"))
    );
    // A shell that runs no App (Windows for now) lists no App call.
    assert!(
        !caps
            .as_array()
            .unwrap()
            .iter()
            .any(|cap| cap.as_str().unwrap().starts_with("apps."))
    );
}

#[test]
fn only_the_picker_gets_the_picker_calls() {
    let signed = fixture_with(signed_in("https://a.example.com", "t1"));
    let engine = signed.engine();
    for name in PICKER_CALLS {
        assert!(
            signed
                .call(engine, name, json!({ "origin": "https://a.example.com" }))
                .is_err(),
            "{name}"
        );
    }
    let picker = fixture();
    let engine = picker.engine();
    for name in [SESSION_SIGN_OUT, INSTANCES_CHOOSE, SESSION_EXPIRED] {
        assert!(picker.call(engine, name, Value::Null).is_err(), "{name}");
    }
    // `@hatch/ui`'s own calls are every engine's: the picker has no theme.
    assert_eq!(
        picker.call(engine, THEME_GET, Value::Null).unwrap(),
        json!({ "ok": true, "theme": null })
    );
    assert_eq!(
        picker
            .call(engine, NAV_SET_TITLE, json!({ "title": "Hatch" }))
            .unwrap(),
        json!({ "ok": true })
    );
}

#[test]
fn a_stopped_engine_gets_nothing() {
    let signed = fixture_with(signed_in("https://a.example.com", "t1"));
    let old = signed.engine();
    assert_eq!(
        signed.call(old, INSTANCES_CHOOSE, Value::Null).unwrap(),
        json!({ "opened": true })
    );
    assert_eq!(signed.shell.last_start().role, Role::Picker);
    // The signed-in engine that left is not served any more, its session
    // least of all.
    assert!(signed.call(old, SESSION_GET, Value::Null).is_err());
    assert!(signed.call(old, HELLO, json!({})).is_err());
}

#[test]
fn adding_checks_the_address_is_a_hatch_instance() {
    let picker = fixture();
    let engine = picker.engine();
    let hatch = StubInstance::start();
    hatch.route(
        "POST /api/rpc/hatch.platform.v1.AuthService/GetStatus",
        Answer::json(401, json!({ "code": "unauthenticated", "message": "no" })),
    );
    let answer = picker
        .call(engine, INSTANCES_ADD, json!({ "origin": hatch.origin() }))
        .unwrap();
    assert_eq!(answer["instance"]["origin"], hatch.origin());
    assert_eq!(answer["instance"]["user"], Value::Null);
    // An instance already saved is answered as it is, unchecked.
    let before = hatch.requests().len();
    picker
        .call(engine, INSTANCES_ADD, json!({ "origin": hatch.origin() }))
        .unwrap();
    assert_eq!(hatch.requests().len(), before);
    let list = picker.call(engine, INSTANCES_LIST, Value::Null).unwrap();
    assert_eq!(list["instances"].as_array().unwrap().len(), 1);

    let other = StubInstance::start();
    other.route(
        "POST /api/rpc/hatch.platform.v1.AuthService/GetStatus",
        Answer::json(200, json!({})),
    );
    let answer = picker
        .call(engine, INSTANCES_ADD, json!({ "origin": other.origin() }))
        .unwrap();
    assert_eq!(answer["error"]["code"], "not_hatch");

    // A redirect is an answer the host cannot use; it is not followed.
    let redirect = StubInstance::start();
    redirect.route(
        "POST /api/rpc/hatch.platform.v1.AuthService/GetStatus",
        Answer::redirect(&format!("{}/elsewhere", hatch.origin())),
    );
    let answer = picker
        .call(
            engine,
            INSTANCES_ADD,
            json!({ "origin": redirect.origin() }),
        )
        .unwrap();
    assert_eq!(answer["error"]["code"], "not_hatch");
    assert!(
        !hatch.requests().iter().any(|r| r.ends_with(" /elsewhere")),
        "the redirect was followed: {:?}",
        hatch.requests()
    );

    let closed = StubInstance::start();
    let origin = closed.origin();
    drop(closed);
    let answer = picker
        .call(engine, INSTANCES_ADD, json!({ "origin": origin }))
        .unwrap();
    assert_eq!(answer["error"]["code"], "unreachable");

    for origin in [
        "http://192.168.1.5:3000",
        "https://a.example.com/path",
        "nope",
    ] {
        let answer = picker
            .call(engine, INSTANCES_ADD, json!({ "origin": origin }))
            .unwrap();
        assert_eq!(answer["error"]["code"], "invalid_origin", "{origin}");
    }
}

fn sign_in_routes(stub: &StubInstance, major: i64) {
    let origin = stub.origin();
    stub.route(
        "POST /api/auth/device/code",
        Answer::json(
            200,
            json!({
                "device_code": "dev-code",
                "user_code": "ABCD-1234",
                "verification_uri_complete": format!("{origin}/cli/authorize?user_code=ABCD-1234"),
                "expires_in": 600,
                "interval": 1,
            }),
        ),
    );
    stub.route(
        "POST /api/auth/device/token",
        Answer::json(200, json!({ "access_token": "new-token" })),
    );
    stub.route(
        "POST /api/rpc/hatch.platform.v1.AuthService/GetStatus",
        Answer::json(
            200,
            json!({ "session": { "user": { "id": "u7", "name": "Grace", "email": null } } }),
        ),
    );
    let mut stream = crate::instance::connect_envelope(
        &json!({ "package": { "hostApi": { "major": major, "minor": 5 } } }),
    );
    stream.extend_from_slice(&[2, 0, 0, 0, 2]);
    stream.extend_from_slice(b"{}");
    stub.route(
        "POST /api/rpc/hatch.platform.v1.ServerService/GetPlatformUiPackage",
        Answer::bytes(200, "application/connect+json", stream),
    );
    stub.route("POST /api/auth/sign-out", Answer::json(200, json!({})));
}

fn picker_with(stub: &StubInstance) -> Fixture {
    let origin = stub.origin();
    fixture_with(move |store| {
        store.add(&origin).unwrap();
    })
}

#[test]
fn a_device_sign_in_keeps_the_session_and_starts_the_instance() {
    let stub = StubInstance::start();
    sign_in_routes(&stub, 1);
    let picker = picker_with(&stub);
    let engine = picker.engine();
    let begun = picker
        .call(engine, SIGN_IN_BEGIN, json!({ "origin": stub.origin() }))
        .unwrap();
    assert_eq!(begun["userCode"], "ABCD-1234");
    assert_eq!(
        begun["verificationUrl"],
        format!("{}/cli/authorize?user_code=ABCD-1234", stub.origin())
    );
    assert!(begun["expiresAt"].as_u64().unwrap() > now_ms());
    let device = stub.body_of("POST /api/auth/device/code").unwrap();
    assert_eq!(device["client_id"], "hatch-desktop");

    picker.wait_until("the signed-in engine", |f| {
        matches!(f.shell.last_start().role, Role::SignedIn { .. })
    });
    let ended = picker.shell.sent(SIGN_IN_ENDED);
    assert_eq!(
        ended,
        vec![(
            engine,
            json!({ "attemptId": begun["attemptId"], "outcome": "signed_in" })
        )]
    );
    assert_eq!(
        picker.credentials.get(&stub.origin()).unwrap().as_deref(),
        Some("new-token")
    );
    let signed = picker.engine();
    let session = picker.call(signed, SESSION_GET, Value::Null).unwrap();
    assert_eq!(session["user"]["id"], "u7");
    assert_eq!(session["token"], "new-token");
}

/// An instance in trouble (its database is away, say) is not taken for one
/// too old to know the app: only its own refusal is `refused`.
#[test]
fn a_sign_in_tells_an_instance_in_trouble_from_one_that_refuses() {
    let stub = StubInstance::start();
    sign_in_routes(&stub, 1);
    let picker = picker_with(&stub);
    let engine = picker.engine();
    for (status, expected) in [
        (400, "refused"),
        (404, "refused"),
        (429, "unavailable"),
        (500, "unavailable"),
        (503, "unavailable"),
    ] {
        stub.route(
            "POST /api/auth/device/code",
            Answer::json(status, json!({})),
        );
        let begun = picker
            .call(engine, SIGN_IN_BEGIN, json!({ "origin": stub.origin() }))
            .unwrap();
        assert_eq!(begun["error"]["code"], expected, "HTTP {status}");
    }
}

#[test]
fn a_sign_in_to_an_instance_too_new_is_revoked() {
    let stub = StubInstance::start();
    sign_in_routes(&stub, 2);
    let picker = picker_with(&stub);
    let engine = picker.engine();
    picker
        .call(engine, SIGN_IN_BEGIN, json!({ "origin": stub.origin() }))
        .unwrap();
    picker.wait_until("the outcome", |f| !f.shell.sent(SIGN_IN_ENDED).is_empty());
    assert_eq!(picker.shell.sent(SIGN_IN_ENDED)[0].1["outcome"], "too_new");
    picker.wait_until("the revocation", |_| {
        stub.requests()
            .iter()
            .any(|r| r.starts_with("POST /api/auth/sign-out"))
    });
    assert_eq!(picker.credentials.get(&stub.origin()).unwrap(), None);
    assert_eq!(picker.shell.last_start().role, Role::Picker);
}

#[test]
fn a_cancelled_sign_in_revokes_a_token_approved_after_it() {
    let stub = StubInstance::start();
    sign_in_routes(&stub, 1);
    // The approval lands only after the cancel.
    let gate = Gate::new();
    stub.route(
        "POST /api/auth/device/token",
        Answer::json(200, json!({ "access_token": "late-token" })).gated(&gate),
    );
    let picker = picker_with(&stub);
    let engine = picker.engine();
    let begun = picker
        .call(engine, SIGN_IN_BEGIN, json!({ "origin": stub.origin() }))
        .unwrap();
    gate.wait_reached();
    picker
        .call(
            engine,
            SIGN_IN_CANCEL,
            json!({ "attemptId": begun["attemptId"] }),
        )
        .unwrap();
    gate.open();
    picker.wait_until("the revocation", |_| {
        stub.requests()
            .iter()
            .any(|r| r.starts_with("POST /api/auth/sign-out"))
    });
    assert_eq!(
        stub.header_of("POST /api/auth/sign-out", "authorization")
            .as_deref(),
        Some("Bearer late-token")
    );
    assert!(picker.shell.sent(SIGN_IN_ENDED).is_empty());
    assert_eq!(picker.credentials.get(&stub.origin()).unwrap(), None);
    assert_eq!(picker.shell.last_start().role, Role::Picker);
}

#[test]
fn an_approval_after_the_sign_in_expired_is_revoked() {
    let stub = StubInstance::start();
    sign_in_routes(&stub, 1);
    let origin = stub.origin();
    stub.route(
        "POST /api/auth/device/code",
        Answer::json(
            200,
            json!({
                "device_code": "dev-code",
                "user_code": "ABCD-1234",
                "verification_uri_complete": format!("{origin}/cli/authorize?user_code=ABCD-1234"),
                "expires_in": 2,
                "interval": 1,
            }),
        ),
    );
    // The poll leaves in time; its approval comes back after the expiry.
    let gate = Gate::new();
    stub.route(
        "POST /api/auth/device/token",
        Answer::json(200, json!({ "access_token": "late-token" })).gated(&gate),
    );
    let picker = picker_with(&stub);
    let engine = picker.engine();
    let begun = picker
        .call(engine, SIGN_IN_BEGIN, json!({ "origin": origin }))
        .unwrap();
    gate.wait_reached();
    let expires_at = begun["expiresAt"].as_u64().unwrap();
    while now_ms() <= expires_at {
        std::thread::sleep(Duration::from_millis(50));
    }
    gate.open();
    picker.wait_until("the outcome", |f| !f.shell.sent(SIGN_IN_ENDED).is_empty());
    assert_eq!(picker.shell.sent(SIGN_IN_ENDED)[0].1["outcome"], "expired");
    picker.wait_until("the revocation", |_| {
        stub.header_of("POST /api/auth/sign-out", "authorization")
            .is_some()
    });
    assert_eq!(
        stub.header_of("POST /api/auth/sign-out", "authorization")
            .as_deref(),
        Some("Bearer late-token")
    );
    assert_eq!(picker.credentials.get(&origin).unwrap(), None);
    assert_eq!(picker.shell.last_start().role, Role::Picker);
}

/// Runs an approval of `new-token` against `stub` (whose platform UI needs
/// host contract `major`) with `late` as its clock; the outcome sent, and
/// the picker.
fn approve(
    stub: &StubInstance,
    major: i64,
    late: impl Fn(&StubInstance) -> bool,
) -> (Value, Fixture) {
    sign_in_routes(stub, major);
    let origin = stub.origin();
    let picker = picker_with(stub);
    let engine = picker.engine();
    let cancel = Arc::new(Cancel::default());
    let id = "sign-in-test".to_owned();
    picker.host.state().attempt = Some(Attempt {
        id: id.clone(),
        origin: origin.clone(),
        cancel: cancel.clone(),
    });
    picker.runtime.block_on(picker.host.approved(
        &id,
        &origin,
        engine,
        "new-token".into(),
        &cancel,
        || late(stub),
    ));
    let ended = picker.shell.sent(SIGN_IN_ENDED);
    assert_eq!(ended.len(), 1);
    (ended[0].1["outcome"].clone(), picker)
}

#[test]
fn an_approval_is_checked_against_its_time_after_every_answer() {
    let asked = |stub: &StubInstance, rpc: &str| {
        stub.requests()
            .iter()
            .any(|r| r.starts_with(&format!("POST /api/rpc/hatch.platform.v1.{rpc}")))
    };
    // The time runs out as the user is read: the package is not asked for.
    let stub = StubInstance::start();
    let (outcome, picker) = approve(&stub, 2, |stub| asked(stub, "AuthService/GetStatus"));
    assert_eq!(outcome, "expired");
    assert!(!asked(&stub, "ServerService/GetPlatformUiPackage"));
    picker.wait_until("the revocation", |_| {
        stub.header_of("POST /api/auth/sign-out", "authorization")
            .as_deref()
            == Some("Bearer new-token")
    });
    // ... or as the package is read: expired, not too new.
    let stub = StubInstance::start();
    let (outcome, _) = approve(&stub, 2, |stub| {
        asked(stub, "ServerService/GetPlatformUiPackage")
    });
    assert_eq!(outcome, "expired");
    // ... or while another call holds the host's state, after the last
    // answer was checked in time: the check under the state's lock.
    let stub = StubInstance::start();
    let checks = std::sync::atomic::AtomicUsize::new(0);
    let (outcome, picker) = approve(&stub, 1, |_| {
        checks.fetch_add(1, std::sync::atomic::Ordering::SeqCst) >= 3
    });
    assert_eq!(outcome, "expired");
    assert_eq!(picker.credentials.get(&stub.origin()).unwrap(), None);
    assert_eq!(picker.shell.last_start().role, Role::Picker);
}

/// The first engine waits on the credential store (the Keychain may ask
/// the user) without the host's lock, so the window's foreground check
/// does not wait with it; then the saved session starts.
/// Credentials whose reads wait until released.
struct Waiting {
    inner: MemoryCredentials,
    entered: Mutex<mpsc::Sender<()>>,
    release: Mutex<mpsc::Receiver<()>>,
}

impl Credentials for Waiting {
    fn get(&self, name: &str) -> Result<Option<String>, String> {
        let _ = self.entered.lock().unwrap().send(());
        let _ = self
            .release
            .lock()
            .unwrap()
            .recv_timeout(Duration::from_secs(20));
        self.inner.get(name)
    }
    fn set(&self, name: &str, token: &str) -> Result<(), String> {
        self.inner.set(name, token)
    }
    fn delete(&self, name: &str) -> Result<(), String> {
        self.inner.delete(name)
    }
}

/// Opening an instance this run has not read the session of asks the
/// credential store without the host's lock, as launching does.
#[test]
fn selecting_asks_the_credential_store_without_the_lock() {
    let dir = tempfile::tempdir().unwrap();
    let list = dir.path().join("instances.json");
    let (entered, reads) = mpsc::channel();
    let (release, released) = mpsc::channel();
    let credentials = Arc::new(Waiting {
        inner: MemoryCredentials::default(),
        entered: Mutex::new(entered),
        release: Mutex::new(released),
    });
    let (a, b) = ("https://a.example.com", "https://b.example.com");
    let mut before = InstanceStore::open(Some(list.clone()), credentials.clone());
    signed_in(b, "t2")(&mut before);
    signed_in(a, "t1")(&mut before);
    drop(before);
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .unwrap();
    let shell = FakeShell::default();
    let host = Host::new(
        shell.clone(),
        Instances::new("HatchDesktopTest/0"),
        runtime.handle().clone(),
        InstanceStore::open(Some(list), credentials.clone()),
        HostInfo {
            name: "Hatch".into(),
            version: "0.0.0".into(),
            platform: "test".into(),
            links: true,
            notifications: false,
            app: None,
        },
        None,
    );
    host.start(Role::Picker);
    let picker = shell.last_start().id;
    let selecting = {
        let host = host.clone();
        std::thread::spawn(move || {
            let (tx, rx) = mpsc::channel();
            host.call(
                picker,
                INSTANCES_SELECT,
                json!({ "origin": b }),
                Box::new(move |answer| {
                    let _ = tx.send(answer);
                }),
            );
            rx.recv_timeout(Duration::from_secs(20)).unwrap()
        })
    };
    reads
        .recv_timeout(Duration::from_secs(20))
        .expect("b's session is read");
    let (done, checked) = mpsc::channel();
    {
        let host = host.clone();
        std::thread::spawn(move || {
            host.foreground();
            let _ = done.send(());
        });
    }
    checked
        .recv_timeout(Duration::from_secs(5))
        .expect("the foreground check does not wait on the credential store");
    release.send(()).unwrap();
    assert_eq!(
        selecting.join().unwrap().unwrap(),
        json!({ "selected": true })
    );
    assert_eq!(shell.last_start().role, Role::SignedIn { origin: b.into() });
}

/// A selection whose credential read outlasts its picker (another engine
/// took the window meanwhile) saves nothing.
#[test]
fn a_selection_that_outlasts_its_picker_saves_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let list = dir.path().join("instances.json");
    let (entered, reads) = mpsc::channel();
    let (release, released) = mpsc::channel();
    let credentials = Arc::new(Waiting {
        inner: MemoryCredentials::default(),
        entered: Mutex::new(entered),
        release: Mutex::new(released),
    });
    let (a, b) = ("https://a.example.com", "https://b.example.com");
    let mut before = InstanceStore::open(Some(list.clone()), credentials.clone());
    signed_in(b, "t2")(&mut before);
    signed_in(a, "t1")(&mut before);
    drop(before);
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .unwrap();
    let shell = FakeShell::default();
    let host = Host::new(
        shell.clone(),
        Instances::new("HatchDesktopTest/0"),
        runtime.handle().clone(),
        InstanceStore::open(Some(list.clone()), credentials.clone()),
        HostInfo {
            name: "Hatch".into(),
            version: "0.0.0".into(),
            platform: "test".into(),
            links: true,
            notifications: false,
            app: None,
        },
        None,
    );
    host.start(Role::Picker);
    let picker = shell.last_start().id;
    let (tx, rx) = mpsc::channel();
    host.call(
        picker,
        INSTANCES_SELECT,
        json!({ "origin": b }),
        Box::new(move |answer| {
            let _ = tx.send(answer);
        }),
    );
    reads
        .recv_timeout(Duration::from_secs(20))
        .expect("b's session is read");
    // Another picker takes the window while the read waits.
    host.start(Role::Picker);
    let replacing = shell.last_start().id;
    release.send(()).unwrap();
    let answer = rx.recv_timeout(Duration::from_secs(20)).unwrap().unwrap();
    assert_eq!(answer["error"]["code"], "stopped");
    assert_eq!(shell.last_start().id, replacing);
    assert_eq!(host.state().store.current(), Some(a));
    let next = InstanceStore::open(Some(list), Arc::new(MemoryCredentials::default()));
    assert_eq!(next.current(), Some(a));
}

#[test]
fn launching_asks_the_credential_store_without_the_lock() {
    let origin = "https://a.example.com";
    let dir = tempfile::tempdir().unwrap();
    let list = dir.path().join("instances.json");
    let (entered, reads) = mpsc::channel();
    let (release, released) = mpsc::channel();
    let credentials = Arc::new(Waiting {
        inner: MemoryCredentials::default(),
        entered: Mutex::new(entered),
        release: Mutex::new(released),
    });
    // A run before saved the session.
    let mut before = InstanceStore::load(Some(list.clone()), credentials.clone());
    signed_in(origin, "t1")(&mut before);
    drop(before);
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .unwrap();
    let shell = FakeShell::default();
    let host = Host::new(
        shell.clone(),
        Instances::new("HatchDesktopTest/0"),
        runtime.handle().clone(),
        InstanceStore::open(Some(list), credentials.clone()),
        HostInfo {
            name: "Hatch".into(),
            version: "0.0.0".into(),
            platform: "test".into(),
            links: true,
            notifications: false,
            app: None,
        },
        None,
    );
    let launching = {
        let host = host.clone();
        std::thread::spawn(move || host.launch())
    };
    reads
        .recv_timeout(Duration::from_secs(20))
        .expect("the session is read");
    let (done, checked) = mpsc::channel();
    {
        let host = host.clone();
        std::thread::spawn(move || {
            host.foreground();
            let _ = done.send(());
        });
    }
    checked
        .recv_timeout(Duration::from_secs(5))
        .expect("the foreground check does not wait on the credential store");
    assert!(shell.0.lock().unwrap().starts.is_empty());
    release.send(()).unwrap();
    launching.join().unwrap();
    assert_eq!(
        shell.last_start().role,
        Role::SignedIn {
            origin: origin.into()
        }
    );
}

/// A session the credential store would not give (the user denied the
/// Keychain's prompt) is asked for once: the picker starts, and the store
/// is not asked again with the lock held.
#[test]
fn launching_asks_the_credential_store_once() {
    #[derive(Default)]
    struct Denying {
        inner: MemoryCredentials,
        reads: std::sync::atomic::AtomicUsize,
    }
    impl Credentials for Denying {
        fn get(&self, _: &str) -> Result<Option<String>, String> {
            self.reads.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Err("the user denied access".into())
        }
        fn set(&self, name: &str, token: &str) -> Result<(), String> {
            self.inner.set(name, token)
        }
        fn delete(&self, name: &str) -> Result<(), String> {
            self.inner.delete(name)
        }
    }
    let dir = tempfile::tempdir().unwrap();
    let list = dir.path().join("instances.json");
    let credentials = Arc::new(Denying::default());
    let mut before = InstanceStore::open(Some(list.clone()), credentials.clone());
    signed_in("https://a.example.com", "t1")(&mut before);
    drop(before);
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .unwrap();
    let shell = FakeShell::default();
    let host = Host::new(
        shell.clone(),
        Instances::new("HatchDesktopTest/0"),
        runtime.handle().clone(),
        InstanceStore::open(Some(list), credentials.clone()),
        HostInfo {
            name: "Hatch".into(),
            version: "0.0.0".into(),
            platform: "test".into(),
            links: true,
            notifications: false,
            app: None,
        },
        None,
    );
    host.launch();
    assert_eq!(shell.last_start().role, Role::Picker);
    assert_eq!(
        credentials.reads.load(std::sync::atomic::Ordering::SeqCst),
        1
    );
}

/// Refused, and told apart from an instance that will not sign in, without
/// naming the other address: the UI asks for the one the user knows.
#[test]
fn a_sign_in_page_elsewhere_is_refused() {
    let stub = StubInstance::start();
    sign_in_routes(&stub, 1);
    stub.route(
        "POST /api/auth/device/code",
        Answer::json(
            200,
            json!({
                "device_code": "dev-code",
                "user_code": "ABCD-1234",
                "verification_uri_complete": "https://evil.example.com/cli/authorize?user_code=ABCD-1234",
                "expires_in": 600,
            }),
        ),
    );
    let picker = picker_with(&stub);
    let answer = picker
        .call(
            picker.engine(),
            SIGN_IN_BEGIN,
            json!({ "origin": stub.origin() }),
        )
        .unwrap();
    assert_eq!(answer["error"]["code"], "other_origin");
    assert!(!answer.to_string().contains("evil"), "{answer}");
    assert!(picker.shell.0.lock().unwrap().opened.is_empty());
    let unknown = picker
        .call(
            picker.engine(),
            SIGN_IN_BEGIN,
            json!({ "origin": "https://unknown.example.com" }),
        )
        .unwrap();
    assert_eq!(unknown["error"]["code"], "not_found");
}

/// What the UI says was refused only makes the host ask the instance, once
/// for all that comes meanwhile.
#[test]
fn a_refused_token_ends_the_session_once_the_instance_says_so() {
    let stub = StubInstance::start();
    let origin = stub.origin();
    let signed = fixture_with(signed_in(&origin, "t1"));
    let engine = signed.engine();
    let refused = |origin: &str, token: &str| {
        let post = json!({ "origin": origin, "token": token });
        signed.call(engine, SESSION_EXPIRED, post).unwrap();
    };
    let asked = || stub.requests().iter().filter(|r| *r == STATUS).count();
    // Another token, or the same one for another origin, asks nothing.
    refused(&origin, "t0");
    refused("https://b.example.com", "t1");
    // Not the instance's word: a proxy's page, a failing instance.
    for answer in [
        Answer::bytes(401, "text/html", b"<html>".to_vec()),
        Answer::json(503, json!({ "code": "unauthenticated" })),
    ] {
        let before = asked();
        let gate = Gate::new();
        stub.route(STATUS, answer.gated(&gate));
        refused(&origin, "t1");
        gate.wait_reached();
        refused(&origin, "t1");
        gate.open();
        signed.wait_until("the check to end", |f| f.host.state().asking.is_empty());
        assert_eq!(asked(), before + 1);
        assert_eq!(signed.engine(), engine);
    }
    assert_eq!(asked(), 2);
    let refusal = Answer::json(401, json!({ "code": "unauthenticated" }));
    stub.route(STATUS, refusal);
    // The UI writes the origin as the URL standard does.
    refused(&origin.replace("http", "HTTP"), "t1");
    signed.wait_until("the picker", |f| f.shell.last_start().role == Role::Picker);
    let picker = signed.shell.last_start();
    assert_eq!(picker.role, Role::Picker);
    // The engine heard its session ended before it gave way.
    assert_eq!(
        signed.shell.sent(SESSION_CHANGED),
        vec![(engine, Value::Null)]
    );
    let list = signed.call(picker.id, INSTANCES_LIST, Value::Null).unwrap();
    assert_eq!(list["instances"][0]["expired"], true);
    assert_eq!(list["instances"][0]["user"], Value::Null);
    assert_eq!(signed.credentials.get(&origin).unwrap(), None);
}

/// The user signed in again while the instance was asked about the old
/// session: the new one stays.
#[test]
fn a_session_newer_than_the_one_refused_stays() {
    let stub = StubInstance::start();
    let origin = stub.origin();
    let signed = fixture_with(signed_in(&origin, "t1"));
    let gate = Gate::new();
    let refusal = Answer::json(401, json!({ "code": "unauthenticated" }));
    stub.route(STATUS, refusal.gated(&gate));
    let check = signed.host.ask_session(&origin, "t1").expect("a check");
    gate.wait_reached();
    signed_in(&origin, "t2")(&mut signed.host.state().store);
    gate.open();
    signed.runtime.block_on(check).unwrap();
    let kept = signed.host.state().store.session(&origin).unwrap();
    assert_eq!(kept.token, "t2");
}

#[test]
fn signing_out_revokes_forgets_and_shows_the_picker() {
    let stub = StubInstance::start();
    stub.route("POST /api/auth/sign-out", Answer::json(200, json!({})));
    let signed = fixture_with(signed_in(&stub.origin(), "t1"));
    let engine = signed.engine();
    let answer = signed.call(engine, SESSION_SIGN_OUT, Value::Null).unwrap();
    assert_eq!(answer, json!({ "signedOut": true }));
    assert_eq!(
        stub.header_of("POST /api/auth/sign-out", "authorization")
            .as_deref(),
        Some("Bearer t1")
    );
    assert_eq!(
        signed.shell.sent(SESSION_CHANGED),
        vec![(engine, Value::Null)]
    );
    signed.wait_until("the picker", |f| f.shell.last_start().role == Role::Picker);
    let list = signed
        .call(signed.engine(), INSTANCES_LIST, Value::Null)
        .unwrap();
    assert_eq!(list["instances"][0]["origin"], stub.origin());
    assert_eq!(list["instances"][0]["user"], Value::Null);
    assert_eq!(list["instances"][0]["expired"], false);
}

#[test]
fn a_session_signing_out_cannot_be_selected_again() {
    let stub = StubInstance::start();
    let gate = Gate::new();
    stub.route(
        "POST /api/auth/sign-out",
        Answer::json(200, json!({})).gated(&gate),
    );
    let origin = stub.origin();
    let signed = fixture_with(signed_in(&origin, "t1"));
    let engine = signed.engine();
    let (tx, rx) = mpsc::channel();
    signed.host.call(
        engine,
        SESSION_SIGN_OUT,
        Value::Null,
        Box::new(move |answer| {
            let _ = tx.send(answer);
        }),
    );
    gate.wait_reached();
    // While the instance takes its time, Switch instance and the same one.
    signed.call(engine, INSTANCES_CHOOSE, Value::Null).unwrap();
    signed.wait_until("the picker", |f| f.shell.last_start().role == Role::Picker);
    let again = signed
        .call(
            signed.engine(),
            INSTANCES_SELECT,
            json!({ "origin": origin }),
        )
        .unwrap();
    assert_eq!(again["error"]["code"], "signed_out");
    assert!(rx.try_recv().is_err(), "still revoking");
    gate.open();
    let answer = rx.recv_timeout(Duration::from_secs(20)).expect("an answer");
    assert_eq!(answer.unwrap(), json!({ "signedOut": true }));
    assert_eq!(signed.credentials.get(&origin).unwrap(), None);
}

/// The switch `instances.select` promises has happened by the time it
/// answers: no removal from the picker can come between the two and leave
/// the picker running.
#[test]
fn a_selection_switches_before_it_answers() {
    let origin = "https://a.example.com";
    let fx = fixture_with(signed_in(origin, "t1"));
    fx.host.start(Role::Picker);
    let picker = fx.engine();
    let (tx, rx) = mpsc::channel();
    let shell = fx.shell.clone();
    fx.host.call(
        picker,
        INSTANCES_SELECT,
        json!({ "origin": origin }),
        Box::new(move |answer| {
            let _ = tx.send((answer, shell.last_start().role));
        }),
    );
    let (answer, running) = rx.recv_timeout(Duration::from_secs(20)).unwrap();
    assert_eq!(answer.unwrap(), json!({ "selected": true }));
    assert_eq!(
        running,
        Role::SignedIn {
            origin: origin.into()
        }
    );
    // The picker that asked is gone: a removal it sends now is refused.
    assert!(
        fx.call(picker, INSTANCES_REMOVE, json!({ "origin": origin }))
            .is_err()
    );
    assert!(fx.host.state().store.contains(origin));
}

#[test]
fn signing_out_offline_still_forgets_the_session() {
    let closed = StubInstance::start();
    let origin = closed.origin();
    drop(closed);
    let signed = fixture_with(signed_in(&origin, "t1"));
    let answer = signed
        .call(signed.engine(), SESSION_SIGN_OUT, Value::Null)
        .unwrap();
    assert_eq!(answer, json!({ "signedOut": true }));
    assert_eq!(signed.credentials.get(&origin).unwrap(), None);
}

#[test]
fn the_foreground_check_ends_only_a_refused_session() {
    let stub = StubInstance::start();
    stub.route(
        "POST /api/rpc/hatch.platform.v1.AuthService/GetStatus",
        Answer::json(503, json!({})),
    );
    let signed = fixture_with(signed_in(&stub.origin(), "t1"));
    let engine = signed.engine();
    let check = signed.host.check_session().expect("a check");
    signed.runtime.block_on(check).unwrap();
    assert!(!stub.requests().is_empty());
    assert_eq!(signed.engine(), engine, "no answer keeps the session");
    // Within the gap, the foreground asks nothing.
    assert!(signed.host.check_session().is_none());

    signed.host.state().last_check = None;
    stub.route(
        "POST /api/rpc/hatch.platform.v1.AuthService/GetStatus",
        Answer::json(401, json!({ "code": "unauthenticated" })),
    );
    signed.host.foreground();
    signed.wait_until("the picker", |f| f.shell.last_start().role == Role::Picker);
}

#[test]
fn selecting_needs_a_live_session() {
    let fx = fixture_with(|store| {
        store.add("https://a.example.com").unwrap();
        store.add("https://b.example.com").unwrap();
        store
            .set_session("https://b.example.com", "t1", user("u1"))
            .unwrap();
    });
    let engine = fx.engine();
    assert_eq!(fx.shell.last_start().role, Role::Picker);
    let unknown = fx
        .call(
            engine,
            INSTANCES_SELECT,
            json!({ "origin": "https://c.example.com" }),
        )
        .unwrap();
    assert_eq!(unknown["error"]["code"], "not_found");
    let signed_out = fx
        .call(
            engine,
            INSTANCES_SELECT,
            json!({ "origin": "https://a.example.com" }),
        )
        .unwrap();
    assert_eq!(signed_out["error"]["code"], "signed_out");
    let selected = fx
        .call(
            engine,
            INSTANCES_SELECT,
            json!({ "origin": "https://b.example.com" }),
        )
        .unwrap();
    assert_eq!(selected, json!({ "selected": true }));
    assert_eq!(
        fx.shell.last_start().role,
        Role::SignedIn {
            origin: "https://b.example.com".into()
        }
    );
}

#[test]
fn removing_signs_out_there_and_forgets_its_data() {
    let stub = StubInstance::start();
    stub.route("POST /api/auth/sign-out", Answer::json(200, json!({})));
    let origin = stub.origin();
    let fx = fixture_with(|store| {
        store.add(&origin).unwrap();
        store.set_session(&origin, "t1", user("u1")).unwrap();
        store.add("https://other.example.com").unwrap();
    });
    let engine = fx.engine();
    let storage = fx.host.state().store.storage(&origin).unwrap();
    let answer = fx
        .call(engine, INSTANCES_REMOVE, json!({ "origin": stub.origin() }))
        .unwrap();
    assert_eq!(answer, json!({ "removed": true }));
    assert_eq!(
        stub.header_of("POST /api/auth/sign-out", "authorization")
            .as_deref(),
        Some("Bearer t1")
    );
    assert_eq!(fx.shell.0.lock().unwrap().forgotten, vec![storage.clone()]);
    assert_eq!(fx.credentials.get(&stub.origin()).unwrap(), None);
    let again = fx
        .call(engine, INSTANCES_REMOVE, json!({ "origin": stub.origin() }))
        .unwrap();
    assert_eq!(again, json!({ "removed": false }));
    // Saved again, it has storage of its own.
    fx.host.state().store.add(&origin).unwrap();
    assert_ne!(fx.host.state().store.storage(&origin), Some(storage));
}

#[test]
fn an_instance_being_removed_cannot_be_selected_or_signed_in_to() {
    let stub = StubInstance::start();
    let gate = Gate::new();
    stub.route(
        "POST /api/auth/sign-out",
        Answer::json(200, json!({})).gated(&gate),
    );
    let origin = stub.origin();
    let fx = fixture_with(|store| {
        store.add(&origin).unwrap();
        store.set_session(&origin, "t1", user("u1")).unwrap();
    });
    let engine = fx.engine();
    let storage = fx.host.state().store.storage(&origin).unwrap();
    let (tx, rx) = mpsc::channel();
    fx.host.call(
        engine,
        INSTANCES_REMOVE,
        json!({ "origin": origin }),
        Box::new(move |answer| {
            let _ = tx.send(answer);
        }),
    );
    gate.wait_reached();
    // While the instance takes its time to revoke, it is already gone here.
    for call in [INSTANCES_SELECT, SIGN_IN_BEGIN] {
        let answer = fx.call(engine, call, json!({ "origin": origin })).unwrap();
        assert_eq!(answer["error"]["code"], "not_found", "{call}");
    }
    let list = fx.call(engine, INSTANCES_LIST, Value::Null).unwrap();
    assert_eq!(list["instances"], json!([]));
    assert_eq!(fx.credentials.get(&origin).unwrap(), None);
    assert_eq!(fx.shell.0.lock().unwrap().forgotten, vec![storage]);
    gate.open();
    let answer = rx.recv_timeout(Duration::from_secs(20)).expect("an answer");
    assert_eq!(answer.unwrap(), json!({ "removed": true }));
}

#[test]
fn an_instance_the_list_cannot_drop_keeps_its_storage() {
    let stub = StubInstance::start();
    stub.route("POST /api/auth/sign-out", Answer::json(200, json!({})));
    let origin = stub.origin();
    let dir = tempfile::tempdir().unwrap();
    let list = dir.path().join("list");
    std::fs::create_dir(&list).unwrap();
    let credentials = Arc::new(MemoryCredentials::default());
    let mut saved = InstanceStore::load(Some(list.join("instances.json")), credentials.clone());
    signed_in(&origin, "t1")(&mut saved);
    let fx = fixture_from(saved, credentials);
    let storage = fx.host.state().store.storage(&origin).unwrap();
    fx.host.start(Role::Picker);
    let engine = fx.engine();
    let lock = ListLock::new(&list);
    let refused = fx.call(engine, INSTANCES_REMOVE, json!({ "origin": origin }));
    drop(lock);
    assert!(refused.is_err());
    // Still saved and signed in, its storage untouched, so removing it can
    // be tried again.
    let list = fx.call(engine, INSTANCES_LIST, Value::Null).unwrap();
    assert_eq!(list["instances"][0]["origin"], origin);
    assert_eq!(list["instances"][0]["user"]["id"], "u1");
    assert!(fx.shell.0.lock().unwrap().forgotten.is_empty());
    assert!(stub.requests().is_empty(), "nothing was revoked");
    let answer = fx
        .call(engine, INSTANCES_REMOVE, json!({ "origin": origin }))
        .unwrap();
    assert_eq!(answer, json!({ "removed": true }));
    assert_eq!(fx.shell.0.lock().unwrap().forgotten, vec![storage]);
}

/// Credentials whose delete fails: a credential store that is locked.
#[derive(Default)]
struct UndeletableCredentials(MemoryCredentials);

impl Credentials for UndeletableCredentials {
    fn get(&self, origin: &str) -> Result<Option<String>, String> {
        self.0.get(origin)
    }
    fn set(&self, origin: &str, token: &str) -> Result<(), String> {
        self.0.set(origin, token)
    }
    fn delete(&self, _: &str) -> Result<(), String> {
        Err("the credential store is locked".into())
    }
}

#[test]
fn a_sign_out_nothing_held_is_reported_and_undone() {
    let closed = StubInstance::start();
    let origin = closed.origin();
    drop(closed);
    let dir = tempfile::tempdir().unwrap();
    let list = dir.path().join("list");
    std::fs::create_dir(&list).unwrap();
    let credentials = Arc::new(UndeletableCredentials::default());
    let mut saved = InstanceStore::load(Some(list.join("instances.json")), credentials.clone());
    saved.add(&origin).unwrap();
    saved.set_session(&origin, "t1", user("u1")).unwrap();
    saved.use_instance(&origin).unwrap();
    let fx = fixture_from(saved, Arc::new(MemoryCredentials::default()));
    let engine = fx.engine();
    // The list cannot be written, the credential not deleted, and the
    // instance does not answer.
    let lock = ListLock::new(&list);
    let answer = fx.call(engine, SESSION_SIGN_OUT, Value::Null).unwrap();
    drop(lock);
    assert_eq!(answer["error"]["code"], "not_signed_out");
    assert!(fx.shell.sent(SESSION_CHANGED).is_empty());
    assert_eq!(fx.engine(), engine);
    let session = fx.call(engine, SESSION_GET, Value::Null).unwrap();
    assert_eq!(session["token"], "t1");
    // What the next run reads is the same session.
    let mut next = InstanceStore::load(Some(list.join("instances.json")), credentials);
    assert_eq!(next.session(&origin).unwrap().token, "t1");
}

#[test]
fn themes_reach_the_engine_in_the_order_they_were_asked_for() {
    let stub = StubInstance::start();
    let gate = Gate::new();
    stub.route(
        "GET /api/theme/native",
        Answer::json(200, theme("#000001")).gated(&gate),
    );
    let fx = fixture_with(signed_in(&stub.origin(), "t1"));
    let engine = fx.engine();
    let host = fx.host.clone();
    let origin = stub.origin();
    let first = fx.runtime.spawn(async move {
        host.read_theme(&origin, None, Some((engine, Tell::Always)))
            .await
    });
    gate.wait_reached();
    // A second change is read while the first is still under way, and
    // answers first.
    stub.route("GET /api/theme/native", Answer::json(200, theme("#000002")));
    fx.call(engine, THEME_CHANGED, Value::Null).unwrap();
    fx.wait_until("the second theme", |f| {
        !f.shell.sent(THEME_EVENT).is_empty()
    });
    gate.open();
    // The first read has ended, was neither sent nor kept, and answers with
    // the theme kept since.
    let late = fx.runtime.block_on(first).unwrap().unwrap();
    assert_eq!(late.theme()["cssVars"]["light"]["primary"], "#000002");
    let sent: Vec<_> = fx
        .shell
        .sent(THEME_EVENT)
        .into_iter()
        .map(|(_, sent)| sent["theme"]["cssVars"]["light"]["primary"].clone())
        .collect();
    assert_eq!(sent, vec![json!("#000002")]);
    let kept = fx.call(engine, THEME_GET, Value::Null).unwrap();
    assert_eq!(kept["ok"], true);
    assert_eq!(kept["theme"]["cssVars"]["light"]["primary"], "#000002");
}

#[test]
fn a_theme_read_with_a_session_that_ended_is_dropped() {
    let stub = StubInstance::start();
    let gate = Gate::new();
    stub.route(
        "GET /api/theme/native",
        Answer::json(200, theme("#000001")).gated(&gate),
    );
    let origin = stub.origin();
    let fx = fixture_with(signed_in(&origin, "t1"));
    let engine = fx.engine();
    let host = fx.host.clone();
    let read_origin = origin.clone();
    let read = fx.runtime.spawn(async move {
        host.read_theme(&read_origin, None, Some((engine, Tell::Always)))
            .await
    });
    gate.wait_reached();
    // Signed out and in again, as another user, while it was read.
    fx.host
        .state()
        .store
        .set_session(&origin, "t2", user("u2"))
        .unwrap();
    gate.open();
    assert_eq!(fx.runtime.block_on(read).unwrap(), None);
    assert!(fx.shell.sent(THEME_EVENT).is_empty());
    assert!(fx.host.state().themes.is_empty());
    // Nor does the title bar: only the engine's start named a ground.
    assert_eq!(fx.shell.0.lock().unwrap().grounds, [Ground::default()]);
}

#[test]
fn engines_reach_the_shell_in_the_order_they_start() {
    let fx = fixture();
    std::thread::scope(|scope| {
        for _ in 0..8 {
            scope.spawn(|| {
                for _ in 0..200 {
                    fx.host.start(Role::Picker);
                }
            });
        }
    });
    let starts: Vec<u64> = fx
        .shell
        .0
        .lock()
        .unwrap()
        .starts
        .iter()
        .map(|s| s.id.0)
        .collect();
    assert!(starts.is_sorted(), "out of order");
    let current = fx.host.state().engine.as_ref().map(|(id, _)| *id);
    assert_eq!(Some(fx.engine()), current);
}

#[test]
fn url_open_takes_only_links_a_chat_may_open() {
    let fx = fixture();
    let engine = fx.engine();
    assert_eq!(
        fx.call(
            engine,
            URL_OPEN,
            json!({ "url": "https://example.com/a", "mode": "browser" })
        )
        .unwrap(),
        json!({ "opened": true })
    );
    fx.call(engine, URL_OPEN, json!({ "url": "mailto:ada@example.com" }))
        .unwrap();
    for url in [
        "javascript:alert(1)",
        "file:///etc/passwd",
        "hatch://x",
        "not a url",
    ] {
        assert!(
            fx.call(engine, URL_OPEN, json!({ "url": url })).is_err(),
            "{url}"
        );
    }
    assert_eq!(
        fx.shell.0.lock().unwrap().opened,
        ["https://example.com/a", "mailto:ada@example.com"]
    );
}

#[test]
fn only_a_signed_in_engine_puts_text_on_the_clipboard() {
    let fx = fixture_with(signed_in("https://a.example.com", "t1"));
    let copy = |text: Value| fx.call(fx.engine(), CLIPBOARD_WRITE, json!({ "text": text }));
    let edge = "é".repeat(MAX_COPIED / 2);
    assert_eq!(copy(json!(edge)).unwrap(), json!({ "copied": true }));
    for refused in [json!(format!("{edge}a")), json!(7), Value::Null] {
        assert!(copy(refused).is_err());
    }
    fx.shell.0.lock().unwrap().keeps_clipboard = true;
    assert_eq!(copy(json!("b")).unwrap(), json!({ "copied": false }));
    assert_eq!(fx.shell.0.lock().unwrap().copied, [edge, "b".into()]);

    let picker = fixture();
    let asked = picker.call(picker.engine(), CLIPBOARD_WRITE, json!({ "text": "a" }));
    assert!(asked.is_err());
}

#[test]
fn the_theme_is_the_signed_in_instances() {
    let stub = StubInstance::start();
    stub.route("GET /api/theme/native", Answer::json(200, theme("#112233")));
    let fx = fixture_with(signed_in(&stub.origin(), "t1"));
    let engine = fx.engine();
    let answer = fx.call(engine, THEME_GET, Value::Null).unwrap();
    assert_eq!(answer["ok"], true);
    assert_eq!(answer["theme"]["cssVars"]["light"]["primary"], "#112233");
    assert_eq!(
        stub.header_of("GET /api/theme/native", "authorization")
            .as_deref(),
        Some("Bearer t1")
    );

    stub.route("GET /api/theme/native", Answer::json(200, theme("#445566")));
    fx.call(engine, THEME_CHANGED, Value::Null).unwrap();
    fx.wait_until("the theme event", |f| !f.shell.sent(THEME_EVENT).is_empty());
    assert_eq!(
        fx.shell.sent(THEME_EVENT)[0].1["theme"]["cssVars"]["light"]["primary"],
        "#445566"
    );
    let _ = &fx.runtime;
}

/// The title bar goes with the window's content: the instance's theme while
/// it shows, the built-in one in the picker.
#[test]
fn the_window_is_drawn_on_the_ground_of_the_theme_shown() {
    let stub = StubInstance::start();
    let dark = json!({ "theme": { "cssVars": { "light": { "background": "#101418" } } } });
    stub.route("GET /api/theme/native", Answer::json(200, dark));
    let fx = fixture_with(signed_in(&stub.origin(), "t1"));
    let ground = |f: &Fixture| f.shell.0.lock().unwrap().grounds.last().copied();
    assert_eq!(ground(&fx), Some(Ground::default()));
    fx.call(fx.engine(), THEME_GET, Value::Null).unwrap();
    let shown = ground(&fx).unwrap();
    assert_eq!(shown.color, [0x10, 0x14, 0x18]);
    fx.call(fx.engine(), INSTANCES_CHOOSE, Value::Null).unwrap();
    fx.wait_until("the picker", |f| f.shell.last_start().role == Role::Picker);
    assert_eq!(ground(&fx), Some(Ground::default()));
}

/// The user may change the theme elsewhere while Hatch is in the
/// background: it is read again on the way back, and sent only if it is
/// another one.
#[test]
fn a_theme_changed_elsewhere_is_sent_when_the_app_comes_back() {
    let stub = StubInstance::start();
    stub.route("GET /api/theme/native", Answer::json(200, theme("#000001")));
    let fx = fixture_with(signed_in(&stub.origin(), "t1"));
    let engine = fx.engine();
    fx.call(engine, THEME_GET, Value::Null).unwrap();
    let reads = || {
        let asked = stub.requests();
        let reads = asked.iter().filter(|r| *r == "GET /api/theme/native");
        reads.count()
    };
    fx.host.foreground();
    fx.wait_until("the theme is read again", |_| reads() == 2);
    stub.route("GET /api/theme/native", Answer::json(200, theme("#000002")));
    fx.host.foreground();
    fx.wait_until("the other theme", |f| !f.shell.sent(THEME_EVENT).is_empty());
    let sent: Vec<_> = fx
        .shell
        .sent(THEME_EVENT)
        .into_iter()
        .map(|(to, sent)| (to, sent["theme"]["cssVars"]["light"]["primary"].clone()))
        .collect();
    assert_eq!(sent, vec![(engine, json!("#000002"))]);
}

/// A read begun for an engine that was replaced meanwhile finds another
/// theme: the engine in its place, which was given the old one, hears it.
#[test]
fn a_theme_read_for_a_replaced_engine_reaches_the_one_in_its_place() {
    let stub = StubInstance::start();
    stub.route("GET /api/theme/native", Answer::json(200, theme("#000001")));
    let fx = fixture_with(signed_in(&stub.origin(), "t1"));
    let replaced = fx.engine();
    let origin = stub.origin();
    let role = Role::SignedIn {
        origin: origin.clone(),
    };
    assert!(fx.host.start_from(Some(replaced), role));
    let engine = fx.engine();
    assert_ne!(engine, replaced);
    fx.call(engine, THEME_GET, Value::Null).unwrap();
    stub.route("GET /api/theme/native", Answer::json(200, theme("#000002")));
    let to = Some((replaced, Tell::IfChanged));
    fx.runtime.block_on(fx.host.read_theme(&origin, None, to));
    let sent = fx.shell.sent(THEME_EVENT);
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].0, engine);
}

#[test]
fn an_answer_without_a_theme_is_none() {
    let stub = StubInstance::start();
    let fx = fixture_with(signed_in(&stub.origin(), "t1"));
    for answer in [
        json!([]),
        json!("theme"),
        json!({ "theme": { "cssVars": {} } }),
    ] {
        stub.route("GET /api/theme/native", Answer::json(200, answer.clone()));
        assert!(
            fx.call(fx.engine(), THEME_GET, Value::Null).is_err(),
            "{answer}"
        );
    }
}

// ---- the instance's package ----

mod packages {
    use super::*;
    use crate::instance::connect_envelope;
    use crate::ui_package::PackageInfo;
    use crate::ui_packages::tests::{FakeSource, packages};
    use crate::ui_packages::{PlatformUiPackages, Refreshed};

    struct Packaged {
        fixture: Fixture,
        cache: Arc<PlatformUiPackages>,
        source: FakeSource,
        stub: StubInstance,
        served: PackageInfo,
        key: String,
        _dir: tempfile::TempDir,
    }

    /// A signed-in instance whose package this device cached before the
    /// host starts.
    fn packaged(start_timeout: Duration) -> Packaged {
        let stub = StubInstance::start();
        let origin = stub.origin();
        let credentials = Arc::new(MemoryCredentials::default());
        let mut saved = InstanceStore::load(None, credentials.clone());
        signed_in(&origin, "t1")(&mut saved);
        let key = saved.storage(&origin).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let cache = Arc::new(packages(dir.path()));
        let source = FakeSource::new();
        let served = source.serve(1, json!({}));
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        assert_eq!(
            runtime.block_on(cache.refresh(&key, &source, None)),
            Ok(Refreshed::Staged)
        );
        let fixture = fixture_packaged(saved, credentials, cache.clone(), start_timeout);
        Packaged {
            fixture,
            cache,
            source,
            stub,
            served,
            key,
            _dir: dir,
        }
    }

    fn fixture_packaged(
        saved: InstanceStore,
        credentials: Arc<MemoryCredentials>,
        cache: Arc<PlatformUiPackages>,
        start_timeout: Duration,
    ) -> Fixture {
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .unwrap();
        let shell = FakeShell::default();
        let host = Host::new(
            shell.clone(),
            Instances::new("HatchDesktopTest/0"),
            runtime.handle().clone(),
            saved,
            HostInfo {
                name: "Hatch".into(),
                version: "0.0.0".into(),
                platform: "test".into(),
                links: true,
                notifications: false,
                app: None,
            },
            Some(UiPackages {
                cache,
                start_timeout,
            }),
        );
        host.launch();
        Fixture {
            host,
            shell,
            credentials,
            runtime,
        }
    }

    fn starts(fixture: &Fixture) -> Vec<EngineStart> {
        fixture.shell.0.lock().unwrap().starts.clone()
    }

    fn running(start: &EngineStart) -> Option<String> {
        start.package.as_ref().map(|p| p.info.sha256.clone())
    }

    fn hello(major: u64) -> Value {
        json!({ "contract": { "major": major, "minor": 1 }, "ui": { "version": "0.1.1" } })
    }

    #[test]
    fn a_signed_in_engine_runs_the_cached_package_and_the_picker_never_does() {
        let p = packaged(START_TIMEOUT);
        let f = &p.fixture;
        let first = f.shell.last_start();
        assert_eq!(running(&first), Some(p.served.sha256.clone()));
        f.call(first.id, HELLO, hello(1)).unwrap();

        f.call(first.id, INSTANCES_CHOOSE, Value::Null).unwrap();
        let picker = f.shell.last_start();
        assert_eq!(
            (picker.role.clone(), running(&picker)),
            (Role::Picker, None)
        );
        f.call(
            picker.id,
            INSTANCES_SELECT,
            json!({ "origin": p.stub.origin() }),
        )
        .unwrap();
        assert_eq!(
            running(&f.shell.last_start()),
            Some(p.served.sha256.clone())
        );
        assert_eq!(starts(f).len(), 3);
    }

    /// A package that refuses the host at `hello`, or never says it, did
    /// not start: the built-in copy takes over, and no start runs that
    /// package again.
    #[test]
    fn a_package_that_does_not_start_gives_way_to_the_built_in_copy() {
        let p = packaged(START_TIMEOUT);
        let f = &p.fixture;
        let engine = f.engine();
        let answer = f.call(engine, HELLO, hello(2)).unwrap();
        assert_eq!(answer["contract"], json!({ "min": 1, "max": 1 }));
        f.wait_until("the built-in copy", |f| starts(f).len() == 2);
        let next = f.shell.last_start();
        assert_eq!(
            (next.role.clone(), running(&next)),
            (
                Role::SignedIn {
                    origin: p.stub.origin()
                },
                None
            )
        );
        assert!(p.cache.choose(&p.key).is_none());

        let silent = packaged(Duration::from_millis(100));
        let f = &silent.fixture;
        f.wait_until("the built-in copy", |f| starts(f).len() == 2);
        assert_eq!(running(&f.shell.last_start()), None);
        // The engine that said hello in time keeps running when its timer
        // ends.
        let fine = packaged(START_TIMEOUT);
        let engine = fine.fixture.engine();
        fine.fixture.call(engine, HELLO, hello(1)).unwrap();
        fine.fixture.host.package_failed(engine, "the timer ended");
        assert_eq!(starts(&fine.fixture).len(), 1);
    }

    /// The instance revokes the package that runs: its engine stops at
    /// once, with the session, and the built-in copy runs.
    #[test]
    fn a_revocation_stops_the_engine_that_runs_the_package() {
        let p = packaged(START_TIMEOUT);
        let f = &p.fixture;
        assert!(running(&f.shell.last_start()).is_some());
        // It started: only the revocation stops it.
        f.call(f.engine(), HELLO, hello(1)).unwrap();
        let mut description = connect_envelope(&json!({ "package": p.served.to_json() }));
        let mut end = connect_envelope(&json!({}));
        end[0] = 2;
        description.extend(end);
        p.stub.route(
            "POST /api/rpc/hatch.platform.v1.ServerService/GetPlatformUiPackage",
            Answer::bytes(200, "application/connect+json", description),
        );
        let root = p.source.keys.root.public();
        p.stub.route(
            "POST /api/rpc/hatch.platform.v1.AppService/GetAppRuntimeTrust",
            Answer::json(
                200,
                json!({ "trust": {
                    "initialized": true,
                    "roots": [{ "keyId": root.id(), "publicKey": root.to_base64() }],
                    "revocations": { "signed": p.source.keys.revoke(1, &[&p.served.sha256]).to_json() },
                }}),
            ),
        );
        // The check runs again at once when the app comes to the front.
        f.host.foreground();
        f.wait_until("the built-in copy", |f| starts(f).len() == 2);
        assert_eq!(running(&f.shell.last_start()), None);
        assert_eq!(
            p.stub
                .header_of(
                    "POST /api/rpc/hatch.platform.v1.AppService/GetAppRuntimeTrust",
                    "authorization"
                )
                .as_deref(),
            Some("Bearer t1")
        );
        assert!(p.cache.choose(&p.key).is_none());
    }

    #[test]
    fn removing_an_instance_forgets_its_package_and_trust() {
        let p = packaged(START_TIMEOUT);
        let f = &p.fixture;
        f.call(f.engine(), INSTANCES_CHOOSE, Value::Null).unwrap();
        let picker = f.engine();
        let answer = f
            .call(
                picker,
                INSTANCES_REMOVE,
                json!({ "origin": p.stub.origin() }),
            )
            .unwrap();
        assert_eq!(answer, json!({ "removed": true }));
        assert!(p.cache.cached(&p.key).is_none());
        assert!(p.cache.trust(&p.key).is_none());
    }
}

// ---- App sessions and signing out ----

mod apps {
    use super::*;
    use crate::apps::bridge::Bridge;
    use crate::apps::device_http::net::{Place, Places};
    use crate::apps::sessions::{Leaves, NativeStart, Started, WebStart};
    use crate::apps::{Runtime, data as app_data};
    use crate::ui_packages::tests::packages;
    use std::collections::HashMap;
    use std::net::Ipv4Addr;

    /// Runs every App at once, and records what the host asks of it.
    #[derive(Default)]
    pub(super) struct FakeRunner {
        started: Mutex<Vec<String>>,
        pub(super) stopped: Mutex<Vec<String>>,
        /// Windows without the WebView2 runtime.
        no_web: std::sync::atomic::AtomicBool,
        /// Holds `settle` (stops still finishing) when set.
        pub(super) hold: std::sync::atomic::AtomicBool,
        pub(super) held: Mutex<Option<Box<dyn FnOnce() + Send>>>,
        /// What each session was sent: its id, the event, the data.
        pub(super) sent: Mutex<Vec<(String, String, Value)>>,
        /// Each native session's bridge: what its engine calls.
        pub(super) bridges: Mutex<HashMap<String, Arc<Bridge>>>,
        /// What each native session was started with.
        pub(super) params: Mutex<HashMap<String, serde_json::Map<String, Value>>>,
        /// The ground each native session was started on, and got since.
        pub(super) grounds: Mutex<Vec<(String, Ground)>>,
        /// Which App was to leave full screen.
        pub(super) left: Mutex<Vec<String>>,
        /// Whether Apps may have a server: on 127.0.0.1.
        pub(super) serves: std::sync::atomic::AtomicBool,
    }

    impl Runner for FakeRunner {
        fn networks(&self) -> Option<Places> {
            let here = Place::new(Ipv4Addr::LOCALHOST, Ipv4Addr::BROADCAST);
            let serves = self.serves.load(std::sync::atomic::Ordering::SeqCst);
            serves.then(|| -> Places { Box::new(move || vec![here]) })
        }
        fn runtimes(&self) -> &[Runtime] {
            let web = !self.no_web.load(std::sync::atomic::Ordering::SeqCst);
            &[Runtime::Native, Runtime::Web][..if web { 2 } else { 1 }]
        }
        fn start_native(&self, start: NativeStart, started: Started) {
            let mut bridges = self.bridges.lock().unwrap();
            bridges.insert(start.session.clone(), start.bridge);
            let mut params = self.params.lock().unwrap();
            params.insert(start.session.clone(), start.params);
            let mut grounds = self.grounds.lock().unwrap();
            grounds.push((start.session.clone(), start.ground));
            self.started.lock().unwrap().push(start.session);
            started(Ok(()));
        }
        fn start_web(&self, start: WebStart, started: Started) {
            self.started.lock().unwrap().push(start.session);
            started(Ok(()));
        }
        fn stop(&self, session: &str) {
            self.stopped.lock().unwrap().push(session.to_owned());
        }
        fn attach(&self, _: &str, _: &str, reply: Box<dyn FnOnce(bool) + Send>) {
            reply(true);
        }
        fn set_ground(&self, session: &str, ground: Ground) {
            let mut grounds = self.grounds.lock().unwrap();
            grounds.push((session.to_owned(), ground));
        }
        fn send(&self, session: &str, name: &str, data: Value) {
            let sent = (session.to_owned(), name.to_owned(), data);
            self.sent.lock().unwrap().push(sent);
        }
        fn has_fullscreen(&self) -> bool {
            true
        }
        fn leave_fullscreen(&self, which: Leaves<'_>) {
            self.left.lock().unwrap().push(format!("{which:?}"));
        }
        fn settle(&self, done: Box<dyn FnOnce() + Send>) {
            if self.hold.load(std::sync::atomic::Ordering::SeqCst) {
                *self.held.lock().unwrap() = Some(done);
            } else {
                done();
            }
        }
    }

    struct WithApps {
        fixture: Fixture,
        runner: Arc<FakeRunner>,
        stub: StubInstance,
        origin: String,
        storage: String,
        data: PathBuf,
        list: PathBuf,
        /// The store the saved session is in: the fixture's is another.
        credentials: Arc<dyn Credentials>,
        _dir: tempfile::TempDir,
    }

    /// A stub instance serving web App `notes`.
    fn instance() -> StubInstance {
        let stub = StubInstance::start();
        let origin = stub.origin();
        stub.route(
            "POST /api/rpc/hatch.platform.v1.AppService/GetApp",
            Answer::json(
                200,
                json!({ "resource": { "view": {
                    "id": "notes",
                    "slug": "notes",
                    "name": "Notes",
                    "currentDeploymentId": "d1",
                    "frontend": { "runtime": "web" },
                } } }),
            ),
        );
        stub.route(
            "POST /api/rpc/hatch.platform.v1.AuthService/CreateHandoff",
            Answer::json(
                200,
                json!({
                    "url": format!("{origin}/api/auth/handoffs/consume"),
                    "ticket": "ticket-0123456789abcdef",
                    "completionUrl": format!("{origin}/api/auth/handoffs/complete"),
                }),
            ),
        );
        stub
    }

    /// The host signed in to `stub`'s instance as `u1`, running Apps, with
    /// its list in a directory of its own.
    fn with_apps(stub: StubInstance, credentials: Arc<dyn Credentials>) -> WithApps {
        with_apps_of(None, stub, credentials)
    }

    /// The same in the application of the App `of`, its id and slug.
    fn with_apps_of(
        of: Option<(&str, &str)>,
        stub: StubInstance,
        credentials: Arc<dyn Credentials>,
    ) -> WithApps {
        let origin = stub.origin();
        let dir = tempfile::tempdir().unwrap();
        let list = dir.path().join("list");
        std::fs::create_dir(&list).unwrap();
        let mut saved = InstanceStore::load(Some(list.join("instances.json")), credentials.clone());
        saved.add(&origin).unwrap();
        saved.set_session(&origin, "t1", user("u1")).unwrap();
        saved.use_instance(&origin).unwrap();
        let storage = saved.storage(&origin).unwrap();
        let app = of.map(|(id, slug)| StandaloneApp {
            origin: origin.clone(),
            id: id.into(),
            slug: slug.into(),
            name: "Notes".into(),
        });
        let (fixture, runner) = launch_of(app, saved, dir.path());
        WithApps {
            fixture,
            runner,
            stub,
            origin,
            storage,
            data: dir.path().join("apps/data"),
            list,
            credentials,
            _dir: dir,
        }
    }

    fn launch(saved: InstanceStore, root: &std::path::Path) -> (Fixture, Arc<FakeRunner>) {
        launch_of(None, saved, root)
    }

    fn launch_of(
        app: Option<StandaloneApp>,
        saved: InstanceStore,
        root: &std::path::Path,
    ) -> (Fixture, Arc<FakeRunner>) {
        launch_with(app, saved, root, |_, _| {})
    }

    /// The same once `prepare` gave the host what it runs with.
    pub(super) fn launch_with(
        app: Option<StandaloneApp>,
        saved: InstanceStore,
        root: &std::path::Path,
        prepare: impl FnOnce(&Arc<Host<FakeShell>>, &FakeRunner),
    ) -> (Fixture, Arc<FakeRunner>) {
        let made = make(app, saved, root, prepare);
        made.0.host.launch();
        made
    }

    /// [`launch_with`], short of the launch.
    pub(super) fn make(
        app: Option<StandaloneApp>,
        saved: InstanceStore,
        root: &std::path::Path,
        prepare: impl FnOnce(&Arc<Host<FakeShell>>, &FakeRunner),
    ) -> (Fixture, Arc<FakeRunner>) {
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .unwrap();
        let shell = FakeShell::default();
        let host = Host::new(
            shell.clone(),
            Instances::new("HatchDesktopTest/0"),
            runtime.handle().clone(),
            saved,
            HostInfo {
                name: "Hatch".into(),
                version: "0.0.0".into(),
                platform: "macos".into(),
                links: app.is_some(),
                notifications: false,
                app,
            },
            Some(UiPackages {
                cache: Arc::new(packages(root)),
                start_timeout: START_TIMEOUT,
            }),
        );
        let runner = Arc::new(FakeRunner::default());
        host.serve_apps(HostApps {
            runner: runner.clone(),
            data: root.join("apps/data"),
            packages: root.join("apps/packages"),
        });
        prepare(&host, &runner);
        let fixture = Fixture {
            host,
            shell,
            credentials: Arc::new(MemoryCredentials::default()),
            runtime,
        };
        (fixture, runner)
    }

    fn open(f: &Fixture, engine: EngineId) -> Value {
        f.call(
            engine,
            APPS_OPEN,
            json!({ "appId": "notes", "slug": "notes", "runtime": "web", "surface": "app", "route": "" }),
        )
        .unwrap()
    }

    /// What Apps saved for `user` on the instance.
    fn saved_file(w: &WithApps, user: &str) -> PathBuf {
        app_data::account_dir(&w.data, &w.storage, user).join("notes/saved")
    }

    fn save(path: &std::path::Path) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, b"saved").unwrap();
    }

    fn forgotten(w: &WithApps) -> Vec<String> {
        std::fs::read_dir(w.data.join(&w.storage))
            .map(|entries| {
                entries
                    .flatten()
                    .map(|e| e.file_name().to_string_lossy().into_owned())
                    .filter(|name| name.starts_with("accounts-forgotten-"))
                    .collect()
            })
            .unwrap_or_default()
    }

    #[test]
    fn an_app_opens_in_the_signed_in_engine_and_ends_with_it() {
        let w = with_apps(instance(), Arc::new(MemoryCredentials::default()));
        let f = &w.fixture;
        let engine = f.engine();
        let hello = f.call(engine, HELLO, json!({})).unwrap();
        let caps = hello["capabilities"].as_array().unwrap().clone();
        for cap in ["apps.open", "apps.attach", "apps.close", "pages"] {
            assert!(caps.contains(&json!(cap)), "{cap}");
        }
        // Without web views the UI opens pages in the browser at once.
        let no_web = &w.runner.no_web;
        no_web.store(true, std::sync::atomic::Ordering::SeqCst);
        let hello = f.host.hello(&Role::SignedIn { origin: A.into() }, None);
        let caps = hello["capabilities"].as_array().unwrap();
        assert!(caps.contains(&json!("apps.open")) && caps.contains(&json!("widgets")));
        assert!(!caps.contains(&json!("pages")));
        no_web.store(false, std::sync::atomic::Ordering::SeqCst);
        let opened = open(f, engine);
        let session = opened["sessionId"].as_str().expect("a session").to_owned();
        assert_eq!(opened["presentation"], "embedded");
        // Open is idempotent.
        assert_eq!(open(f, engine)["sessionId"], session.as_str());
        let attached = f
            .call(
                engine,
                APPS_ATTACH,
                json!({ "sessionId": session, "viewId": "v1" }),
            )
            .unwrap();
        assert_eq!(attached, json!({ "attached": true }));

        // Another engine takes the window: the App ends with the one that
        // opened it.
        f.call(engine, INSTANCES_CHOOSE, Value::Null).unwrap();
        assert_eq!(*w.runner.stopped.lock().unwrap(), vec![session.clone()]);
        assert_eq!(
            f.shell.sent(APPS_CLOSED),
            vec![(
                engine,
                json!({ "sessionId": session, "reason": "signed_out" })
            )]
        );
        let picker = f.engine();
        let attached = f
            .call(
                picker,
                APPS_ATTACH,
                json!({ "sessionId": session, "viewId": "v1" }),
            )
            .unwrap_err();
        assert!(attached.contains("not handled"), "{attached}");
    }

    /// Hatch ends an App the user left off screen for a while. The only App
    /// of an application stays: a covered or hidden window is no reason to
    /// find it closed.
    #[test]
    fn the_app_of_an_application_stays_however_long_it_is_off_screen() {
        for (of, ends) in [(None, true), (Some(("notes", "notes")), false)] {
            let credentials = Arc::new(MemoryCredentials::default());
            let w = with_apps_of(of, instance(), credentials);
            let f = &w.fixture;
            let session = open(f, f.engine())["sessionId"]
                .as_str()
                .unwrap()
                .to_owned();
            f.host.apps_visible(&HashSet::from([session]));
            f.host.apps_visible(&HashSet::new());
            let sessions = f.host.state().accounts.shown().expect("the App's sessions");
            assert_eq!(sessions.next_end().is_some(), ends);
        }
    }

    /// The slug an application was made with may be another App's by now.
    #[test]
    fn an_application_opens_links_to_the_slug_its_app_has_now() {
        let credentials = Arc::new(MemoryCredentials::default());
        let w = with_apps_of(Some(("notes", "journal")), instance(), credentials);
        let f = &w.fixture;
        f.hello();
        let handed = || std::mem::take(&mut f.shell.0.lock().unwrap().handed);
        // Nobody has said yet that the App is `notes` now: the UI gets the
        // link, and Hatch as soon as it is known to be another App's.
        f.host.open_link("hatch://app/journal#/may");
        assert_eq!(f.shell.sent(LINK_OPEN).len(), 1);
        assert_eq!(handed(), [""; 0]);
        open(f, f.engine());
        let named: String = url::form_urlencoded::byte_serialize(w.origin.as_bytes()).collect();
        let journal = format!("hatch://app/journal?instance={named}#/may");
        assert_eq!(handed(), std::slice::from_ref(&journal));
        open(f, f.engine());
        assert_eq!(handed(), [""; 0]);

        f.host.open_link("hatch://app/journal#/may");
        assert_eq!(handed(), [journal]);
        f.host.open_link("hatch://app/notes#/june");
        assert_eq!(handed(), [""; 0]);
        assert_eq!(f.shell.sent(LINK_OPEN).len(), 2);
    }

    /// Renamed after its application was made: from the next start on, its
    /// links open here before the UI opened it.
    #[test]
    fn an_application_knows_the_slug_its_app_had_last() {
        let stub = instance();
        let dir = tempfile::tempdir().unwrap();
        let start = |made: &str| {
            let mut saved = InstanceStore::load(None, Arc::new(MemoryCredentials::default()));
            signed_in(&stub.origin(), "t1")(&mut saved);
            let app = StandaloneApp {
                origin: stub.origin(),
                id: "notes".into(),
                slug: made.into(),
                name: "Notes".into(),
            };
            let (f, _) = launch_with(Some(app), saved, dir.path(), |host, _| {
                host.keep_to_the_app(dir.path().join("app.json"));
            });
            f.hello();
            f
        };
        // Whether the link opens here.
        let opens = |f: &Fixture, slug: &str| {
            let before = f.shell.sent(LINK_OPEN).len();
            f.host.open_link(&format!("hatch://app/{slug}#/june"));
            let handed = std::mem::take(&mut f.shell.0.lock().unwrap().handed);
            assert_ne!(handed.len(), f.shell.sent(LINK_OPEN).len() - before);
            handed.is_empty()
        };
        let f = start("journal");
        assert!(!opens(&f, "notes"));
        open(&f, f.engine());
        assert!(opens(&f, "notes"));
        drop(f);

        let f = start("journal");
        assert!(opens(&f, "notes"));
        assert!(!opens(&f, "journal"));
        drop(f);
        // Made again since, under a later name.
        let f = start("diary");
        assert!(opens(&f, "diary"));
        // It is `notes` after all: what was taken for it goes to Hatch.
        open(&f, f.engine());
        assert_eq!(f.shell.0.lock().unwrap().handed.len(), 1);
    }

    /// `apps.open` for a page of the instance: one that shows in the app
    /// opens, any other address is refused before anything is asked.
    #[test]
    fn a_page_of_the_instance_opens_where_the_rule_allows_it() {
        let w = with_apps(instance(), Arc::new(MemoryCredentials::default()));
        let f = &w.fixture;
        let engine = f.engine();
        let open = |data: Value| f.call(engine, APPS_OPEN, data).unwrap();
        let page = |path: Value| open(json!({ "surface": "page", "path": path }));
        let first = page(json!("/passkeys/add"));
        assert_eq!(first["presentation"], "embedded");
        let second = page(json!("/passkeys/add"));
        assert_ne!(first["sessionId"], second["sessionId"]);
        // What the host reads on its own may still come in.
        let handoffs = || {
            let asked = w.stub.requests();
            asked.iter().filter(|key| key.contains("Handoff")).count()
        };
        assert_eq!(handoffs(), 2);
        for refused in [
            json!("/app/notes/embed/"),
            json!("/api/rpc/x"),
            json!("/settings/users"),
            json!("/app/notes/manage"),
            json!("//evil.example/settings"),
            Value::Null,
        ] {
            let answer = page(refused.clone());
            assert_eq!(answer["error"]["code"], "not_found", "{refused}");
        }
        assert_eq!(handoffs(), 2);
        // The browser opens the page the user went to in it.
        f.hello();
        let at = format!("{}/passkeys/more", w.stub.origin());
        f.host.page_at(second["sessionId"].as_str().unwrap(), &at);
        // Until the UI shows it, what is on screen is the UI's to say.
        f.host.menu(MenuCommand::OpenInBrowser);
        assert_eq!(f.shell.sent(COMMAND).len(), 1);
        assert!(f.shell.0.lock().unwrap().opened.is_empty());
        let shown = json!({ "sessionId": second["sessionId"], "viewId": "v1" });
        f.call(engine, APPS_ATTACH, shown).unwrap();
        f.host.menu(MenuCommand::OpenInBrowser);
        assert_eq!(f.shell.0.lock().unwrap().opened, [at]);
        assert_eq!(f.shell.sent(COMMAND).len(), 1);
    }

    /// The order of "Signing out": blocked at once, the Apps ended, what
    /// they saved (every account's) moved aside before the instance is
    /// asked to revoke, and deleted after the answer.
    #[test]
    fn signing_out_blocks_ends_the_apps_and_moves_their_data_aside_first() {
        let w = with_apps(instance(), Arc::new(MemoryCredentials::default()));
        let f = &w.fixture;
        let engine = f.engine();
        let session = open(f, engine)["sessionId"].as_str().unwrap().to_owned();
        let (mine, theirs) = (saved_file(&w, "u1"), saved_file(&w, "u2"));
        save(&mine);
        save(&theirs);
        // NSH's caches for the account's Apps are in its directory, so the
        // one rename takes what they fetched with its session too.
        let cache = f.host.apps_of(engine).unwrap().account().cache.clone();
        assert!(cache.starts_with(app_data::account_dir(&w.data, &w.storage, "u1")));
        let cached = cache.join("fetched");
        save(&cached);
        let gate = Gate::new();
        w.stub.route(
            "POST /api/auth/sign-out",
            Answer::json(200, json!({})).gated(&gate),
        );
        let (tx, rx) = mpsc::channel();
        f.host.call(
            engine,
            SESSION_SIGN_OUT,
            Value::Null,
            Box::new(move |answer| {
                let _ = tx.send(answer);
            }),
        );
        gate.wait_reached();
        // While the instance takes its time: the Apps ended, their data is
        // aside, and the session reaches no one.
        assert_eq!(*w.runner.stopped.lock().unwrap(), vec![session.clone()]);
        assert_eq!(
            f.shell.sent(APPS_CLOSED),
            vec![(
                engine,
                json!({ "sessionId": session, "reason": "signed_out" })
            )]
        );
        assert!(!mine.exists() && !theirs.exists() && !cached.exists());
        assert_eq!(forgotten(&w).len(), 1);
        assert_eq!(
            f.call(engine, SESSION_GET, Value::Null).unwrap(),
            Value::Null
        );
        assert_eq!(
            open(f, engine)["error"]["code"],
            OpenFailure::PACKAGE_UNAVAILABLE
        );
        assert!(f.shell.sent(SESSION_CHANGED).is_empty());
        // A screen rebuilt meanwhile (a refresh that found the package
        // revoked) starts the picker, which cannot go back to the instance.
        sign_in_routes(&w.stub, 1);
        assert!(f.host.start_from(
            Some(engine),
            Role::SignedIn {
                origin: w.origin.clone()
            }
        ));
        assert_eq!(f.shell.last_start().role, Role::Picker);
        let picker = f.engine();
        let select = f
            .call(picker, INSTANCES_SELECT, json!({ "origin": w.origin }))
            .unwrap();
        assert_eq!(select["error"]["code"], "signed_out");
        let begin = f
            .call(picker, SIGN_IN_BEGIN, json!({ "origin": w.origin }))
            .unwrap();
        assert_eq!(begin["error"]["code"], "refused");
        assert!(w.stub.last("POST /api/auth/device/code").is_none());

        gate.open();
        let answer = rx.recv_timeout(Duration::from_secs(20)).expect("an answer");
        assert_eq!(answer.unwrap(), json!({ "signedOut": true }));
        assert_eq!(f.shell.sent(SESSION_CHANGED), vec![(engine, Value::Null)]);
        assert_eq!(f.engine(), picker);
        f.wait_until("what moved aside is deleted", |_| forgotten(&w).is_empty());
        // Signed out on the next run too.
        let mut next =
            InstanceStore::load(Some(w.list.join("instances.json")), w.credentials.clone());
        assert!(next.session(&w.origin).is_none());
    }

    /// Signs out with the engines still stopping: the sign-out waits on
    /// them, the session not forgotten yet. What it answers, and what lets
    /// it go on.
    #[allow(clippy::type_complexity)]
    fn sign_out_waiting(
        w: &WithApps,
        engine: EngineId,
    ) -> (
        mpsc::Receiver<Result<Value, String>>,
        Box<dyn FnOnce() + Send>,
    ) {
        w.runner
            .hold
            .store(true, std::sync::atomic::Ordering::SeqCst);
        let (tx, rx) = mpsc::channel();
        w.fixture.host.call(
            engine,
            SESSION_SIGN_OUT,
            Value::Null,
            Box::new(move |answer| {
                let _ = tx.send(answer);
            }),
        );
        w.fixture.wait_until("the runner is asked to settle", |_| {
            w.runner.held.lock().unwrap().is_some()
        });
        let done = w.runner.held.lock().unwrap().take().unwrap();
        (rx, done)
    }

    /// The session is still in the store while the engines stop, and
    /// reaches no one: not the UI, not an App, not another engine, not a
    /// download.
    #[test]
    fn the_session_reaches_no_one_while_the_engines_stop() {
        let w = with_apps(instance(), Arc::new(MemoryCredentials::default()));
        let f = &w.fixture;
        let engine = f.engine();
        let root = tempfile::tempdir().unwrap();
        f.host.serve_downloads(Folders {
            downloads: root.path().join("Downloads"),
            staging: root.path().join("staging"),
            shared: root.path().join("shared"),
        });
        let begin = || f.host.begin_download(&w.origin, Box::new(|| {}));
        assert!(begin().is_some());
        assert!(open(f, engine)["sessionId"].is_string());
        let (answer, stopped) = sign_out_waiting(&w, engine);
        assert!(f.host.state().store.session(&w.origin).is_some());
        assert!(begin().is_none(), "no download begins");

        assert_eq!(
            f.call(engine, SESSION_GET, Value::Null).unwrap(),
            Value::Null
        );
        assert_eq!(open(f, engine), OpenFailure::signed_out().answer());
        assert_eq!(w.runner.started.lock().unwrap().len(), 1);
        f.call(engine, INSTANCES_CHOOSE, Value::Null).unwrap();
        let select = f
            .call(f.engine(), INSTANCES_SELECT, json!({ "origin": w.origin }))
            .unwrap();
        assert_eq!(select["error"]["code"], "signed_out");
        assert_eq!(f.shell.last_start().role, Role::Picker);

        assert!(answer.try_recv().is_err(), "still waiting");
        stopped();
        let answer = answer
            .recv_timeout(Duration::from_secs(20))
            .expect("an answer");
        assert_eq!(answer.unwrap(), json!({ "signedOut": true }));
    }

    /// A finished sign-out blocks nothing any more: the same instance can
    /// be signed in to again, and its Apps open.
    #[test]
    fn an_instance_signed_out_of_can_be_signed_in_to_again() {
        let w = with_apps(instance(), Arc::new(MemoryCredentials::default()));
        let f = &w.fixture;
        sign_in_routes(&w.stub, 1);
        let answer = f.call(f.engine(), SESSION_SIGN_OUT, Value::Null).unwrap();
        assert_eq!(answer, json!({ "signedOut": true }));
        f.wait_until("the picker", |f| f.shell.last_start().role == Role::Picker);

        let begun = f
            .call(f.engine(), SIGN_IN_BEGIN, json!({ "origin": w.origin }))
            .unwrap();
        assert!(begun["attemptId"].is_string(), "{begun}");
        f.wait_until("the signed-in engine", |f| {
            matches!(f.shell.last_start().role, Role::SignedIn { .. })
        });
        let engine = f.engine();
        assert_eq!(
            f.call(engine, SESSION_GET, Value::Null).unwrap()["token"],
            "new-token"
        );
        assert!(open(f, engine)["sessionId"].is_string());
    }

    /// A call for an App is refused: the App's open fails, and the session
    /// ends, for the whole app, only once the instance refuses that too.
    #[test]
    fn a_session_refused_to_an_app_ends_once_the_instance_says_so() {
        let w = with_apps(instance(), Arc::new(MemoryCredentials::default()));
        let f = &w.fixture;
        let engine = f.engine();
        let refused = || Answer::json(401, json!({ "code": "unauthenticated" }));
        w.stub.route(
            "POST /api/rpc/hatch.platform.v1.AppService/GetApp",
            refused(),
        );
        // The App hears of the refusal before the instance answered.
        let gate = Gate::new();
        let user = json!({ "session": { "user": { "id": "u1", "name": "Ada", "email": null } } });
        w.stub.route(STATUS, Answer::json(200, user).gated(&gate));
        assert!(open(f, engine)["error"].is_object());
        gate.wait_reached();
        gate.open();
        f.wait_until("the check to end", |f| f.host.state().asking.is_empty());
        assert_eq!(f.engine(), engine);
        assert!(f.host.state().store.session(&w.origin).is_some());

        w.stub.route(STATUS, refused());
        assert!(open(f, engine)["error"].is_object());
        f.wait_until("the picker", |f| f.shell.last_start().role == Role::Picker);
        assert_eq!(f.shell.sent(SESSION_CHANGED), vec![(engine, Value::Null)]);
        let list = f.call(f.engine(), INSTANCES_LIST, Value::Null).unwrap();
        assert_eq!(list["instances"][0]["expired"], true);
        assert!(f.host.state().store.session(&w.origin).is_none());
    }

    /// An instance removed takes what its Apps saved and their packages
    /// with it, and leaves another instance's.
    #[test]
    fn removing_an_instance_deletes_its_apps_data_and_packages() {
        let w = with_apps(instance(), Arc::new(MemoryCredentials::default()));
        let f = &w.fixture;
        w.stub
            .route("POST /api/auth/sign-out", Answer::json(200, json!({})));
        let packages = w.data.with_file_name("packages");
        let of = |storage: &str| {
            [
                app_data::account_dir(&w.data, storage, "u1").join("notes/saved"),
                packages.join(storage).join("notes/package"),
            ]
        };
        let (mine, others) = (of(&w.storage), of("another-instance"));
        for file in mine.iter().chain(&others) {
            save(file);
        }
        f.call(f.engine(), INSTANCES_CHOOSE, Value::Null).unwrap();
        let answer = f
            .call(f.engine(), INSTANCES_REMOVE, json!({ "origin": w.origin }))
            .unwrap();
        assert_eq!(answer, json!({ "removed": true }));
        f.wait_until("its Apps' data and packages are deleted", |_| {
            !w.data.join(&w.storage).exists() && !packages.join(&w.storage).exists()
        });
        assert!(others.iter().all(|file| file.exists()));
    }

    /// A stopping engine writes back what it saved as it goes: the sign-out
    /// moves the data aside only once every engine stopped, so nothing
    /// puts the account's directory back after the rename.
    #[test]
    fn signing_out_moves_the_data_aside_only_once_the_engines_stopped() {
        let w = with_apps(instance(), Arc::new(MemoryCredentials::default()));
        let f = &w.fixture;
        let engine = f.engine();
        open(f, engine)["sessionId"].as_str().unwrap();
        let saved = saved_file(&w, "u1");
        save(&saved);
        let (rx, done) = sign_out_waiting(&w, engine);
        std::thread::sleep(Duration::from_millis(100));
        assert!(saved.exists() && forgotten(&w).is_empty());
        // The engine writes back as it stops, then has stopped.
        save(&saved);
        done();
        let answer = rx.recv_timeout(Duration::from_secs(20)).expect("an answer");
        assert_eq!(answer.unwrap(), json!({ "signedOut": true }));
        f.wait_until("what moved aside is deleted", |_| forgotten(&w).is_empty());
        assert!(!saved.exists());
    }

    /// Engines that do not stop in time may still write: the sign-out
    /// leaves their data where it is, signed out, for the next launch to
    /// move aside.
    #[test]
    fn engines_that_do_not_stop_in_time_leave_the_data_to_the_next_launch() {
        let w = with_apps(instance(), Arc::new(MemoryCredentials::default()));
        let f = &w.fixture;
        let engine = f.engine();
        open(f, engine)["sessionId"].as_str().unwrap();
        let saved = saved_file(&w, "u1");
        save(&saved);
        f.host
            .state()
            .accounts
            .shown()
            .unwrap()
            .set_settle_deadline(Duration::from_millis(200));
        w.runner
            .hold
            .store(true, std::sync::atomic::Ordering::SeqCst);
        let (tx, rx) = mpsc::channel();
        f.host.call(
            engine,
            SESSION_SIGN_OUT,
            Value::Null,
            Box::new(move |answer| {
                let _ = tx.send(answer);
            }),
        );
        let answer = rx.recv_timeout(Duration::from_secs(20)).expect("an answer");
        assert_eq!(answer.unwrap(), json!({ "signedOut": true }));
        assert!(saved.exists() && forgotten(&w).is_empty());
        let next = InstanceStore::load(Some(w.list.join("instances.json")), w.credentials.clone());
        assert_eq!(next.left_app_storages(), vec![w.storage.clone()]);
    }

    /// What Apps saved stayed behind at a sign-out (their engines did not
    /// stop in time), and the user signs in again before the next launch:
    /// the Apps start with nothing of it, the next launch deletes it, and
    /// what they saved since stays.
    #[test]
    fn data_a_sign_out_left_is_not_met_again_after_the_next_sign_in() {
        let w = with_apps(instance(), Arc::new(MemoryCredentials::default()));
        let f = &w.fixture;
        sign_in_routes(&w.stub, 1);
        w.stub.route(
            "POST /api/rpc/hatch.platform.v1.AuthService/GetStatus",
            Answer::json(
                200,
                json!({ "session": { "user": { "id": "u1", "name": "Ada", "email": null } } }),
            ),
        );
        let engine = f.engine();
        open(f, engine)["sessionId"].as_str().unwrap();
        let account = |f: &Fixture| {
            let sessions = f.host.apps_of(f.engine()).unwrap();
            sessions.account().storage.join("notes/saved")
        };
        let left = account(f);
        save(&left);
        let sessions = f.host.apps_of(engine).unwrap();
        sessions.set_settle_deadline(Duration::from_millis(200));
        w.runner
            .hold
            .store(true, std::sync::atomic::Ordering::SeqCst);
        let answer = f.call(engine, SESSION_SIGN_OUT, Value::Null).unwrap();
        assert_eq!(answer, json!({ "signedOut": true }));
        f.wait_until("the picker", |f| f.shell.last_start().role == Role::Picker);
        w.runner
            .hold
            .store(false, std::sync::atomic::Ordering::SeqCst);

        f.call(f.engine(), SIGN_IN_BEGIN, json!({ "origin": w.origin }))
            .unwrap();
        f.wait_until("the signed-in engine", |f| {
            matches!(f.shell.last_start().role, Role::SignedIn { .. })
        });
        open(f, f.engine())["sessionId"].as_str().unwrap();
        // The engine that would not stop writes back what it saved.
        save(&left);
        let mine = account(f);
        assert_ne!(mine, left, "the same user meets it again");
        assert!(!mine.exists());
        save(&mine);

        let saved = InstanceStore::open(Some(w.list.join("instances.json")), w.credentials.clone());
        let (next, _runner) = launch(saved, w.data.parent().unwrap().parent().unwrap());
        next.wait_until("what the sign-out left is deleted", |_| !left.exists());
        open(&next, next.engine())["sessionId"].as_str().unwrap();
        assert_eq!(account(&next), mine);
        assert!(mine.exists());
    }

    /// The app stopped while the instance took its time to revoke the
    /// session: its launch revokes it, then deletes it, and only then is it
    /// gone from the credential store. The instance shows signed out.
    #[test]
    fn a_launch_revokes_the_session_of_a_stopped_sign_out() {
        for answers in [true, false] {
            let w = with_apps(instance(), Arc::new(MemoryCredentials::default()));
            let gate = Gate::new();
            w.stub.route(
                "POST /api/auth/sign-out",
                Answer::json(200, json!({})).gated(&gate),
            );
            let f = &w.fixture;
            f.host
                .call(f.engine(), SESSION_SIGN_OUT, Value::Null, Box::new(|_| {}));
            gate.wait_reached();
            // What a launch finds of an app that stopped here.
            let list = w.data.parent().unwrap().join("stopped.json");
            std::fs::create_dir_all(list.parent().unwrap()).unwrap();
            std::fs::copy(w.list.join("instances.json"), &list).unwrap();
            let credentials = Arc::new(MemoryCredentials::default());
            let kept = w.credentials.get(&w.origin).unwrap().expect("a session");
            credentials.set(&w.origin, &kept).unwrap();
            let revokes = || {
                let requests = w.stub.requests();
                let revokes = requests.iter().filter(|r| r.contains("/api/auth/sign-out"));
                revokes.count()
            };
            let before = revokes();
            let status = if answers { 200 } else { 503 };
            w.stub
                .route("POST /api/auth/sign-out", Answer::json(status, json!({})));

            let saved = InstanceStore::open(Some(list.clone()), credentials.clone());
            let (next, _runner) = launch(saved, w.data.parent().unwrap().parent().unwrap());
            assert_eq!(next.shell.last_start().role, Role::Picker);
            next.wait_until("the session is deleted", |_| {
                credentials.get(&w.origin).unwrap().is_none()
            });
            assert_eq!(revokes(), before + 1, "told once, whatever it answers");
            assert_eq!(
                w.stub
                    .header_of("POST /api/auth/sign-out", "authorization")
                    .as_deref(),
                Some("Bearer t1")
            );
            // Nothing is left to do at the launch after it.
            drop(next);
            let saved = InstanceStore::open(Some(list), credentials);
            let (_next, _runner) = launch(saved, w.data.parent().unwrap().parent().unwrap());
            std::thread::sleep(Duration::from_millis(200));
            assert_eq!(revokes(), before + 1);
            gate.open();
        }
    }

    /// Engines that do not stop and an instance that does not answer: the
    /// sign-out still ends in its own time, which the UI waits out.
    #[test]
    fn a_sign_out_that_waited_on_the_engines_waits_less_on_the_instance() {
        let secs = Duration::from_secs;
        assert_eq!(revoke_deadline(SIGN_OUT_DEADLINE, secs(0)), REVOKE_DEADLINE);
        assert_eq!(revoke_deadline(SIGN_OUT_DEADLINE, secs(10)), secs(15));
        assert_eq!(revoke_deadline(SIGN_OUT_DEADLINE, secs(60)), secs(5));

        let stub = instance();
        let gate = Gate::new();
        stub.route(
            "POST /api/auth/sign-out",
            Answer::json(200, json!({})).gated(&gate),
        );
        let w = with_apps(stub, Arc::new(MemoryCredentials::default()));
        let f = &w.fixture;
        let engine = f.engine();
        open(f, engine)["sessionId"].as_str().unwrap();
        {
            let mut state = f.host.state();
            state.sign_out_deadline = Duration::from_millis(1000);
            let sessions = state.accounts.shown().unwrap();
            sessions.set_settle_deadline(Duration::from_millis(500));
        }
        w.runner
            .hold
            .store(true, std::sync::atomic::Ordering::SeqCst);
        let begun = Instant::now();
        let answer = f.call(engine, SESSION_SIGN_OUT, Value::Null).unwrap();
        assert_eq!(answer, json!({ "signedOut": true }));
        // The instance was asked, and given up on.
        gate.wait_reached();
        assert!(begun.elapsed() < secs(8), "{:?}", begun.elapsed());
        gate.open();
    }

    /// A theme the user picks reaches the native Apps that run, not only
    /// the platform UI.
    #[test]
    fn a_new_theme_reaches_the_running_apps() {
        let stub = instance();
        crate::trust::tests::Keys::new().serve_app(&stub, "notes", 4);
        stub.route("GET /api/theme/native", Answer::json(200, theme("#445566")));
        let w = with_apps(stub, Arc::new(MemoryCredentials::default()));
        let f = &w.fixture;
        let engine = f.engine();
        let opened = open(f, engine);
        let session = opened["sessionId"].as_str().expect("the App opens");
        let given = theme("#778899");
        w.stub
            .route("GET /api/theme/native", Answer::json(200, given));
        f.call(engine, THEME_CHANGED, Value::Null).unwrap();
        f.wait_until("the App hears of the theme", |_| {
            w.runner
                .sent
                .lock()
                .unwrap()
                .iter()
                .any(|(to, name, sent)| {
                    to == session
                        && name == THEME_EVENT
                        && sent["theme"]["cssVars"]["light"]["primary"] == "#778899"
                })
        });
    }

    /// A Desk widget's posts, reports and navigation pass between the UI and
    /// its engine while its session runs, and only then.
    #[test]
    fn a_widget_and_the_ui_hear_each_other_while_its_session_runs() {
        let stub = instance();
        crate::trust::tests::Keys::new().serve_app(&stub, "notes", 4);
        stub.route("GET /api/theme/native", Answer::json(200, theme("#445566")));
        let w = with_apps(stub, Arc::new(MemoryCredentials::default()));
        let f = &w.fixture;
        let engine = f.engine();
        let hello = f.call(engine, HELLO, json!({})).unwrap();
        let caps = hello["capabilities"].as_array().unwrap();
        assert!(caps.contains(&json!("widgets")));
        let app = open(f, engine)["sessionId"].as_str().unwrap().to_owned();
        let widget = f
            .call(
                engine,
                APPS_OPEN,
                json!({
                    "appId": "notes", "slug": "notes", "runtime": "native",
                    "surface": "widget:todo", "route": "",
                    "widget": { "instanceId": "p1", "units": { "w": 4, "h": 2 } },
                }),
            )
            .unwrap()["sessionId"]
            .as_str()
            .expect("the widget opens")
            .to_owned();
        assert_ne!(app, widget);

        let call = |session: &str, name: &str, args: Value| {
            let bridge = w.runner.bridges.lock().unwrap()[session].clone();
            let (tx, rx) = std::sync::mpsc::channel();
            bridge.call(
                name,
                &args,
                Box::new(move |answer| tx.send(answer).unwrap()),
            );
            rx.recv_timeout(Duration::from_secs(20)).expect("an answer")
        };
        // The engines' calls, the App's and the widget's.
        for session in [&app, &widget] {
            for _ in 0..2 {
                assert_eq!(call(session, "hatch.theme.get", Value::Null)["ok"], true);
            }
            call(
                session,
                "hatch.widget.refreshable",
                json!({ "supported": true }),
            );
            call(
                session,
                "hatch.widget.refreshed",
                json!({ "requestId": "r1", "ok": false }),
            );
        }
        for (name, args) in [
            ("hatch.widget.refreshable", json!({ "supported": 1 })),
            ("hatch.widget.refreshed", json!({ "requestId": "r1" })),
            (
                "hatch.widget.refreshed",
                json!({ "requestId": "", "ok": true }),
            ),
        ] {
            assert_eq!(call(&widget, name, args)["ok"], false);
        }
        let to_ui = |event: &str, data: Value| assert_eq!(f.shell.sent(event), [(engine, data)]);
        to_ui(WIDGETS_STARTED, json!({ "sessionId": widget }));
        to_ui(
            WIDGETS_REFRESHABLE,
            json!({ "sessionId": widget, "supported": true }),
        );
        to_ui(
            WIDGETS_REFRESHED,
            json!({ "sessionId": widget, "requestId": "r1", "ok": false }),
        );
        let mail = || json!({ "slug": "mail" });
        let navigated = || f.shell.sent(APPS_NAVIGATE).len();
        // An App may move on as it opens, before the user saw it; a widget
        // is on the Desk or nowhere.
        assert_eq!(call(&app, "hatch.nav.open", mail())["ok"], true);
        assert_eq!(
            call(&widget, "hatch.nav.open", mail())["code"],
            "not_in_front"
        );
        assert_eq!(navigated(), 1);
        f.host
            .apps_visible(&[app.clone(), widget.clone()].into_iter().collect());
        for (session, args, route) in [
            (&widget, json!({ "slug": "mail", "route": "/a" }), "/a"),
            (&app, json!({ "slug": "mail" }), ""),
        ] {
            assert_eq!(call(session, "hatch.nav.open", args), json!({ "ok": true }));
            assert_eq!(
                f.shell.sent(APPS_NAVIGATE).last().unwrap().1,
                json!({ "sessionId": session, "slug": "mail", "route": route })
            );
        }
        for args in [
            json!({ "slug": "../x" }),
            json!({ "slug": "mail", "route": "r".repeat(2049) }),
        ] {
            assert_eq!(
                call(&widget, "hatch.nav.open", args)["code"],
                "invalid_argument"
            );
        }

        // Off screen, neither pulls the user out of what they do.
        f.host.apps_visible(&HashSet::new());
        for session in [&app, &widget] {
            assert_eq!(
                call(session, "hatch.nav.open", mail())["code"],
                "not_in_front"
            );
        }
        assert_eq!(navigated(), 3);

        // The UI's posts: only a widget's session takes them.
        let post = |session: &str| {
            for (name, key, value) in [
                (WIDGETS_UNITS, "units", json!({ "w": 8, "h": 3 })),
                (WIDGETS_UNITS, "units", json!({ "w": 13, "h": 3 })),
                (WIDGETS_REFRESH, "requestId", json!("r2")),
                (WIDGETS_REFRESH, "requestId", json!("")),
            ] {
                f.call(engine, name, json!({ "sessionId": session, key: value }))
                    .unwrap();
            }
        };
        let to_widget = || -> Vec<(String, String, Value)> {
            let sent = w.runner.sent.lock().unwrap();
            let events = sent.iter().filter(|(_, name, _)| name.contains(".widget."));
            events.cloned().collect()
        };
        post(&app);
        assert!(to_widget().is_empty());
        post(&widget);
        let told = [
            (
                widget.clone(),
                "hatch.widget.units".to_owned(),
                json!({ "w": 8, "h": 3 }),
            ),
            (
                widget.clone(),
                "hatch.widget.refresh".to_owned(),
                json!({ "requestId": "r2" }),
            ),
        ];
        assert_eq!(to_widget(), told);

        // The UI closed it: nothing passes any more.
        f.call(engine, APPS_CLOSE, json!({ "sessionId": widget }))
            .unwrap();
        post(&widget);
        assert_eq!(to_widget(), told);
        call(
            &widget,
            "hatch.widget.refreshable",
            json!({ "supported": false }),
        );
        assert_eq!(f.shell.sent(WIDGETS_REFRESHABLE).len(), 1);
        assert_eq!(
            call(&widget, "hatch.nav.open", json!({ "slug": "mail" }))["code"],
            "unavailable"
        );
        assert_eq!(navigated(), 3);
    }

    /// An app that stopped after its list said signed out, before or after
    /// the data moved aside: its launch moves aside and deletes what is
    /// left, and keeps what an expired session's or a signed-in one's Apps
    /// saved.
    #[test]
    fn a_launch_clears_what_a_stopped_sign_out_left() {
        let credentials = Arc::new(MemoryCredentials::default());
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("instances.json");
        let mut saved = InstanceStore::load(Some(path.clone()), credentials.clone());
        let origins = [
            "https://out.example.com",
            "https://expired.example.com",
            "https://in.example.com",
        ];
        for origin in origins {
            saved.add(origin).unwrap();
            saved.set_session(origin, "t1", user("u1")).unwrap();
        }
        saved.forget(origins[0]);
        assert!(saved.expire(origins[1], "t1"));
        let storage: Vec<String> = origins.iter().map(|o| saved.storage(o).unwrap()).collect();
        let data = dir.path().join("apps/data");
        let files: Vec<PathBuf> = storage
            .iter()
            .map(|s| app_data::account_dir(&data, s, "u1").join("notes/saved"))
            .collect();
        for file in &files {
            save(file);
        }
        // A sign-out that moved the data aside and stopped before deleting
        // it; the instance was signed in to again since.
        let leftover = data.join(&storage[2]).join("accounts-forgotten-0011");
        std::fs::create_dir_all(&leftover).unwrap();
        drop(saved);

        let (f, _runner) = launch(InstanceStore::open(Some(path), credentials), dir.path());
        assert!(
            !files[0].exists(),
            "the signed-out instance's Apps keep nothing"
        );
        assert!(files[1].exists() && files[2].exists());
        f.wait_until("the leftovers are deleted", |_| {
            !leftover.exists()
                && std::fs::read_dir(data.join(&storage[0]))
                    .unwrap()
                    .flatten()
                    .next()
                    .is_none()
        });
    }

    /// A sign-out nothing let go of is put back with what its Apps saved:
    /// never signed in with it moved aside.
    #[test]
    fn a_sign_out_put_back_keeps_what_the_apps_saved() {
        let closed = instance();
        let credentials: Arc<dyn Credentials> = Arc::new(UndeletableCredentials::default());
        let w = with_apps(closed, credentials);
        let f = &w.fixture;
        let engine = f.engine();
        let mine = saved_file(&w, "u1");
        save(&mine);
        w.stub
            .route("POST /api/auth/sign-out", Answer::json(503, json!({})));
        let lock = ListLock::new(&w.list);
        let answer = f.call(engine, SESSION_SIGN_OUT, Value::Null).unwrap();
        drop(lock);
        assert_eq!(answer["error"]["code"], "not_signed_out");
        assert!(mine.exists());
        assert!(forgotten(&w).is_empty());
        assert_eq!(
            f.call(engine, SESSION_GET, Value::Null).unwrap()["token"],
            "t1"
        );
        // No longer blocked: Apps open again.
        assert!(open(f, engine)["sessionId"].is_string());
    }
}

// ---- links ----

const A: &str = "https://a.example.com";
const B: &str = "https://b.example.com";

/// Signed in to both, showing `A`; `C` is saved without a session.
fn two_instances(store: &mut InstanceStore) {
    store.add("https://c.example.com").unwrap();
    signed_in(B, "t2")(store);
    signed_in(A, "t1")(store);
}

impl Fixture {
    fn hello(&self) {
        let contract = json!({ "contract": { "major": 1, "minor": 12 } });
        self.call(self.engine(), HELLO, contract).unwrap();
    }

    fn links(&self) -> Vec<(EngineId, String)> {
        let sent = self.shell.sent(LINK_OPEN);
        sent.into_iter()
            .map(|(engine, data)| (engine, data["path"].as_str().unwrap().to_owned()))
            .collect()
    }

    fn asked(&self) -> Vec<Question> {
        let recorded = self.shell.0.lock().unwrap();
        recorded.asked.iter().map(|(q, _)| q.clone()).collect()
    }

    /// Answers the latest dialog.
    fn answer(&self, agreed: bool) {
        let answer = self
            .shell
            .0
            .lock()
            .unwrap()
            .asked
            .last_mut()
            .unwrap()
            .1
            .take();
        answer.expect("a dialog that waits")(agreed);
    }
}

#[test]
fn a_link_reaches_the_shown_instance_once_its_engine_listens() {
    let fixture = fixture_with(two_instances);
    let hello = fixture
        .host
        .hello(&Role::SignedIn { origin: A.into() }, None);
    assert!(
        hello["capabilities"]
            .as_array()
            .unwrap()
            .contains(&json!("links"))
    );
    let picker = fixture.host.hello(&Role::Picker, None);
    assert!(
        !picker["capabilities"]
            .as_array()
            .unwrap()
            .contains(&json!("links"))
    );

    let engine = fixture.engine();
    fixture.host.open_link("hatch://agent/c1");
    // The browser's approval page brings the app back with `hatch://`.
    fixture.host.open_link("hatch://");
    assert!(fixture.links().is_empty(), "the engine said no hello yet");
    fixture.hello();
    assert_eq!(fixture.links(), [(engine, "/agent/c1".into())]);
    fixture
        .host
        .open_link(&format!("hatch://app/notes?instance={A}#/a"));
    fixture.host.open_link("hatch://api/rpc");
    fixture.host.open_link("https://a.example.com/agent");
    assert_eq!(
        fixture.links(),
        [
            (engine, "/agent/c1".into()),
            (engine, "/app/notes#/a".into())
        ]
    );
    assert!(fixture.asked().is_empty());
}

#[test]
fn a_link_to_another_instance_asks_before_it_switches() {
    let fixture = fixture_with(two_instances);
    fixture.hello();
    let engine = fixture.engine();
    let link = format!("hatch://agent/c1?instance={B}");
    fixture.host.open_link(&link);
    assert_eq!(fixture.asked().len(), 1);
    assert_eq!(fixture.asked()[0].title, "Open on b.example.com?");
    // A page that opens links again and again stacks no dialogs.
    fixture.host.open_link(&link);
    assert_eq!(fixture.asked().len(), 1);
    fixture.answer(false);
    // A switch would come from another thread.
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(fixture.engine(), engine);

    fixture.host.open_link(&link);
    fixture.answer(true);
    fixture.wait_until("the switch", |f| f.engine() != engine);
    assert_eq!(
        fixture.shell.last_start().role,
        Role::SignedIn { origin: B.into() }
    );
    // A newer one that comes before the new engine listens waits for it.
    fixture.host.open_link("hatch://agent/c2");
    assert!(fixture.links().is_empty());
    fixture.hello();
    assert_eq!(fixture.links(), [(fixture.engine(), "/agent/c2".into())]);
}

#[test]
fn a_link_to_an_instance_without_a_session_opens_nothing() {
    let fixture = fixture_with(two_instances);
    fixture.hello();
    let engine = fixture.engine();
    for origin in ["https://c.example.com", "https://unknown.example.com"] {
        fixture
            .host
            .open_link(&format!("hatch://agent?instance={origin}"));
        let told = fixture.asked().pop().unwrap();
        assert!(told.title.starts_with("Not signed in to "), "{told:?}");
        assert_eq!(told.accept, None);
        fixture.answer(true);
    }
    assert_eq!(fixture.engine(), engine);
    assert!(fixture.links().is_empty());
}

#[test]
fn a_link_opened_signed_out_waits_for_the_next_sign_in() {
    let fixture = fixture_with(|store| {
        two_instances(store);
        store.expire(A, "t1");
    });
    assert_eq!(fixture.shell.last_start().role, Role::Picker);
    fixture.hello();
    fixture.host.open_link("hatch://agent/c1");
    fixture.host.open_link("hatch://");
    assert!(fixture.links().is_empty(), "the picker gets no link");
    fixture
        .call(fixture.engine(), INSTANCES_SELECT, json!({ "origin": B }))
        .unwrap();
    fixture.hello();
    assert_eq!(fixture.links(), [(fixture.engine(), "/agent/c1".into())]);
}

/// A link meant for one instance's engine opens on no other, once the user
/// left that instance before the engine listened.
#[test]
fn a_link_does_not_follow_the_user_to_another_instance() {
    let fixture = fixture_with(two_instances);
    fixture.host.open_link("hatch://agent/c1");
    fixture
        .call(fixture.engine(), INSTANCES_CHOOSE, Value::Null)
        .unwrap();
    for origin in [B, A] {
        fixture
            .call(
                fixture.engine(),
                INSTANCES_SELECT,
                json!({ "origin": origin }),
            )
            .unwrap();
        fixture.hello();
        fixture
            .call(fixture.engine(), INSTANCES_CHOOSE, Value::Null)
            .unwrap();
    }
    assert!(fixture.links().is_empty());
}

/// A link that launched the app comes before the first engine: the instance
/// it names is known only once the launch read the session.
#[test]
fn a_link_that_launches_the_app_opens_once_it_started() {
    let fixture = fixture_unlaunched(two_instances);
    fixture
        .host
        .open_link(&format!("hatch://agent/c1?instance={A}"));
    assert!(fixture.asked().is_empty());
    fixture.host.launch();
    fixture.hello();
    assert_eq!(fixture.links(), [(fixture.engine(), "/agent/c1".into())]);
    assert!(fixture.asked().is_empty());
}

// ---- the menu ----

#[test]
fn the_menu_shows_the_sections_of_the_instance_shown() {
    let picker = fixture();
    assert!(!picker.host.takes(MenuCommand::Desk));
    picker.host.menu(MenuCommand::Apps);
    picker.host.menu(MenuCommand::SignOut);
    picker.host.menu(MenuCommand::ChooseInstance);
    assert!(picker.asked().is_empty());
    assert_eq!(picker.shell.0.lock().unwrap().starts.len(), 1);

    let signed = fixture_with(signed_in(A, "t1"));
    assert!(signed.host.takes(MenuCommand::Desk));
    // Chosen while the UI starts, it opens once the UI listens.
    signed.host.menu(MenuCommand::Notifications);
    assert_eq!(signed.links(), vec![]);
    signed.hello();
    for command in [
        MenuCommand::Desk,
        MenuCommand::Agent,
        MenuCommand::Apps,
        MenuCommand::Settings,
    ] {
        signed.host.menu(command);
    }
    let pages: Vec<String> = signed.links().into_iter().map(|(_, path)| path).collect();
    assert_eq!(
        pages,
        ["/notifications", "/dashboard", "/agent", "/apps", "/more"]
    );
    signed.host.menu(MenuCommand::OpenOnWeb);
    assert_eq!(signed.shell.0.lock().unwrap().opened, vec![format!("{A}/")]);
    signed.host.menu(MenuCommand::ChooseInstance);
    assert_eq!(signed.shell.last_start().role, Role::Picker);
}

/// What is about the page on screen is the UI's to do, once it listens.
#[test]
fn the_menu_asks_the_ui_about_the_page_on_screen() {
    let f = fixture_with(signed_in(A, "t1"));
    let hello = f.host.hello(&Role::SignedIn { origin: A.into() }, None);
    let lists = |hello: &Value| {
        let listed = hello["capabilities"].as_array().unwrap();
        listed.contains(&json!("commands"))
    };
    assert!(lists(&hello) && !lists(&f.host.hello(&Role::Picker, None)));
    let ours = [
        MenuCommand::Back,
        MenuCommand::OpenInBrowser,
        MenuCommand::ToggleSidebar,
    ];
    let choose = || {
        for command in ours {
            f.host.menu(command);
        }
        ours.map(|command| f.host.takes(command))
    };
    assert_eq!(choose(), [false; 3], "the UI said no hello yet");
    assert!(f.host.takes(MenuCommand::NewChat));
    assert_eq!(f.shell.sent(COMMAND), vec![]);
    assert_eq!(f.host.ui_minor(), None);
    f.hello();
    assert_eq!(f.host.ui_minor(), Some(12));
    assert_eq!(choose(), [true; 3]);
    let asked = ["back", "openInBrowser", "toggleSidebar"];
    assert_eq!(
        f.shell.sent(COMMAND),
        asked.map(|command| (f.engine(), json!({ "command": command })))
    );
    assert!(f.shell.0.lock().unwrap().opened.is_empty());
}

#[test]
fn a_session_refused_after_the_user_left_the_instance_ends_too() {
    const B: &str = "https://b.example.com";
    let f = fixture_with(|store| {
        for (origin, token) in [(B, "t2"), (A, "t1")] {
            store.add(origin).unwrap();
            store.set_session(origin, token, user("u1")).unwrap();
        }
    });
    let select = |origin: &str| {
        f.call(f.engine(), INSTANCES_SELECT, json!({ "origin": origin }))
            .unwrap()
    };
    select(B);
    let shown = f.shell.last_start();
    assert_eq!(shown.role, Role::SignedIn { origin: B.into() });
    f.host.expire(A, "t1");
    assert_eq!(f.engine(), shown.id, "the other instance stays");
    assert_eq!(f.shell.sent(SESSION_CHANGED), vec![]);
    assert!(f.host.state().store.session(A).is_none());
    // The one shown gives way.
    f.host.expire(B, "t2");
    assert_eq!(f.shell.last_start().role, Role::Picker);
}

#[test]
fn the_menu_signs_out_once_the_user_agreed() {
    let stub = StubInstance::start();
    stub.route("POST /api/auth/sign-out", Answer::json(200, json!({})));
    let signed = fixture_with(signed_in(&stub.origin(), "t1"));
    signed.host.menu(MenuCommand::SignOut);
    signed.answer(false);
    assert!(signed.host.takes(MenuCommand::Desk));
    signed.host.menu(MenuCommand::SignOut);
    signed.answer(true);
    signed.wait_until("the picker", |f| f.shell.last_start().role == Role::Picker);
    assert_eq!(
        signed.credentials.get(&stub.origin()).unwrap(),
        None,
        "the token stays"
    );
}

// ---- downloads ----

const FILE: &str = "GET /api/agent/attachments/at_1";

/// A host that saves downloads, signed in to `stub`.
fn with_downloads(stub: &StubInstance) -> (Fixture, tempfile::TempDir) {
    let root = tempfile::tempdir().unwrap();
    let fixture = fixture_unlaunched(signed_in(&stub.origin(), "t1"));
    let left = root.path().join("staging/left");
    std::fs::create_dir_all(left.parent().unwrap()).unwrap();
    std::fs::write(&left, "half").unwrap();
    fixture.host.serve_downloads(Folders {
        downloads: root.path().join("Downloads"),
        staging: root.path().join("staging"),
        shared: root.path().join("shared"),
    });
    assert!(!left.exists(), "a stopped run's download stays");
    fixture.host.launch();
    (fixture, root)
}

/// The files under `root`'s `name`.
fn files_in(root: &tempfile::TempDir, name: &str) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(root.path().join(name))
        .into_iter()
        .flatten()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

fn download(f: &Fixture, url: String) -> Result<Value, String> {
    let request = json!({ "url": url, "mode": "download" });
    f.call(f.engine(), URL_OPEN, request)
}

#[test]
fn the_ui_downloads_the_instances_files_with_the_session() {
    let stub = StubInstance::start();
    stub.route(
        FILE,
        Answer::bytes(200, "application/pdf", b"%PDF".to_vec()).with_header(
            "content-disposition",
            "attachment; filename*=UTF-8''r%C3%A9sum%C3%A9.pdf",
        ),
    );
    let (f, root) = with_downloads(&stub);
    let caps = f.call(f.engine(), HELLO, json!({})).unwrap()["capabilities"].clone();
    assert!(caps.as_array().unwrap().contains(&json!("downloads")));
    let url = format!("{}/api/agent/attachments/at_1", stub.origin());
    for _ in 0..2 {
        assert_eq!(download(&f, url.clone()), Ok(json!({ "opened": true })));
    }
    f.wait_until("both files", |f| {
        f.shell.0.lock().unwrap().downloaded.len() == 2
    });
    assert_eq!(
        files_in(&root, "Downloads"),
        ["résumé (2).pdf", "résumé.pdf"]
    );
    assert_eq!(files_in(&root, "staging"), [""; 0]);
    assert_eq!(f.shell.0.lock().unwrap().marked.len(), 2);
    assert_eq!(
        stub.header_of(FILE, "authorization").as_deref(),
        Some("Bearer t1")
    );
    assert!(f.shell.0.lock().unwrap().opened.is_empty());

    // No other address gets the session, or opens in its place.
    for other in ["/settings", "/api/auth/handoffs/x"] {
        assert!(download(&f, format!("{}{other}", stub.origin())).is_err());
    }
    assert!(download(&f, "https://b.example.com/api/agent/attachments/a".into()).is_err());
    assert!(f.shell.0.lock().unwrap().opened.is_empty());
}

#[test]
fn a_failed_download_says_so_and_leaves_nothing() {
    let stub = StubInstance::start();
    stub.route(FILE, Answer::json(404, json!({})));
    stub.route(
        "GET /api/app/a1/download",
        Answer::bytes(200, "application/zip", vec![7; 4096])
            .with_header("content-disposition", "attachment; filename=\"a.zip\"")
            .cut_short(),
    );
    let (f, root) = with_downloads(&stub);
    download(&f, format!("{}/api/agent/attachments/at_1", stub.origin())).unwrap();
    f.wait_until("a dialog", |f| f.asked().len() == 1);
    assert_eq!(f.asked()[0].title, "Could not download the file");
    assert_eq!(f.asked()[0].message, "The instance answered 404.");
    // The next one waits for the first dialog.
    download(&f, format!("{}/api/app/a1/download", stub.origin())).unwrap();
    f.wait_until("the failure", |f| f.host.state().files.failures() == 1);
    assert_eq!(f.asked().len(), 1);
    f.answer(false);
    assert_eq!(
        f.asked()[1].title,
        "Could not download \u{201c}a.zip\u{201d}"
    );
    assert_eq!(files_in(&root, "Downloads"), [""; 0]);
    assert_eq!(files_in(&root, "staging"), [""; 0]);
}

#[test]
fn a_download_stopped_on_its_way_to_the_folder_is_not_kept() {
    let stub = StubInstance::start();
    stub.route(FILE, Answer::bytes(200, "text/plain", b"whole".to_vec()));
    let (f, root) = with_downloads(&stub);
    let (host, origin) = (f.host.clone(), stub.origin());
    f.shell.0.lock().unwrap().at_mark = Some(Box::new(move || host.stop_downloads(&origin)));
    let url = format!("{}/api/agent/attachments/at_1", stub.origin());
    download(&f, url.clone()).unwrap();
    f.wait_until("the file on its way", |f| {
        f.shell.0.lock().unwrap().marked.len() == 1
    });
    f.wait_until("its end", |_| {
        files_in(&root, "staging").is_empty() && files_in(&root, "Downloads").is_empty()
    });
    // The next one is kept, under the name the first gave back.
    download(&f, url).unwrap();
    f.wait_until("the next file", |f| {
        !f.shell.0.lock().unwrap().downloaded.is_empty()
    });
    assert_eq!(files_in(&root, "Downloads").len(), 1);
    assert_eq!(f.shell.0.lock().unwrap().downloaded.len(), 1);
    assert!(f.asked().is_empty());
}

#[test]
fn failures_wait_for_the_window_and_are_told_together() {
    let stub = StubInstance::start();
    let (f, _root) = with_downloads(&stub);
    let fail = |name: &str| {
        let origin = stub.origin();
        f.host
            .download_failed(origin, Some(name.into()), "It broke off.".into())
    };
    f.host.window_shown(false);
    fail("a.zip");
    fail("b.zip");
    assert!(f.asked().is_empty());
    f.host.window_shown(true);
    assert_eq!(f.asked().len(), 1);
    assert_eq!(f.asked()[0].title, "Could not download 2 files");
    // One that fails with the dialog up, the window closed at the answer.
    fail("c.zip");
    f.host.window_shown(false);
    f.answer(false);
    assert_eq!(f.asked().len(), 1);
    f.host.window_shown(true);
    assert_eq!(f.asked().len(), 2);
    f.answer(false);
    // Leaving an instance drops its own alone.
    f.host.window_shown(false);
    fail("d.zip");
    f.host
        .download_failed(A.into(), Some("e.zip".into()), "It broke off.".into());
    f.host.stop_downloads(&stub.origin());
    f.host.window_shown(true);
    assert_eq!(f.asked().len(), 3);
    assert_eq!(
        f.asked()[2].title,
        "Could not download \u{201c}e.zip\u{201d}"
    );
}

#[test]
fn a_stopped_save_leaves_nothing_and_its_app_hears_so() {
    let stub = StubInstance::start();
    let (f, root) = with_downloads(&stub);
    let begin = || f.host.begin_download(&stub.origin(), Box::new(|| {}));
    let (first, second) = (begin().unwrap(), begin().unwrap());
    std::fs::write(&first.staged, "first").unwrap();
    std::fs::write(&second.staged, "second").unwrap();
    f.host.stop_download(first.id);
    let end = |download| {
        let (tx, heard) = mpsc::channel();
        let hears = Box::new(move |placed| tx.send(placed).unwrap());
        let name = Some("a.txt".into());
        f.host.end_download_for(download, name, Ok(()), Some(hears));
        heard.recv_timeout(Duration::from_secs(20)).unwrap()
    };
    assert!(end(first).is_err());
    assert_eq!(end(second), Ok(()));
    assert_eq!(files_in(&root, "Downloads"), ["a.txt"]);
}

#[test]
fn signing_out_stops_the_downloads() {
    let stub = StubInstance::start();
    stub.route("POST /api/auth/sign-out", Answer::json(200, json!({})));
    let (f, root) = with_downloads(&stub);
    let (tx, stopped) = mpsc::channel();
    let page = f
        .host
        .begin_download(
            &stub.origin(),
            Box::new(move || {
                let _ = tx.send(());
            }),
        )
        .expect("a download begins");
    std::fs::write(&page.staged, "whole").unwrap();
    f.call(f.engine(), SESSION_SIGN_OUT, Value::Null).unwrap();
    stopped.try_recv().expect("the download stops");
    // It had arrived whole meanwhile: nothing of it is kept, or said.
    let staged = page.staged.clone();
    f.host.end_download(page, Some("a.txt".into()), Ok(()));
    f.wait_until("the staged file's end", |_| !staged.exists());
    assert_eq!(files_in(&root, "Downloads"), [""; 0]);
    assert!(f.asked().is_empty());
    assert!(
        f.host
            .begin_download(&stub.origin(), Box::new(|| {}))
            .is_none()
    );
}

mod standalone {
    //! The application of one App.

    use super::*;

    const ORIGIN: &str = "https://a.example.com";

    pub(super) fn todo(origin: &str) -> StandaloneApp {
        StandaloneApp {
            origin: origin.into(),
            id: "app1".into(),
            slug: "todo".into(),
            name: "Todo".into(),
        }
    }

    fn launched(app: StandaloneApp, prepare: impl FnOnce(&mut InstanceStore)) -> Fixture {
        let credentials = Arc::new(MemoryCredentials::default());
        let mut saved = InstanceStore::load(None, credentials.clone());
        prepare(&mut saved);
        let fixture = unlaunched_of(Some(app), saved, credentials, false);
        let dir = tempfile::tempdir().unwrap();
        fixture.host.keep_to_the_app(dir.path().join("app.json"));
        fixture.host.launch();
        fixture
    }

    fn handed(f: &Fixture) -> Vec<String> {
        std::mem::take(&mut f.shell.0.lock().unwrap().handed)
    }

    fn opened(f: &Fixture) -> Vec<Value> {
        let sent = f.shell.sent(LINK_OPEN);
        sent.into_iter()
            .map(|(_, data)| data["path"].clone())
            .collect()
    }

    #[test]
    fn it_has_the_apps_instance_and_no_other() {
        let f = launched(todo(ORIGIN), |_| {});
        assert_eq!(f.shell.last_start().role, Role::Picker);
        let engine = f.engine();
        let hello = f.call(engine, HELLO, json!({})).unwrap();
        assert_eq!(
            hello["app"],
            json!({ "origin": ORIGIN, "id": "app1", "slug": "todo", "name": "Todo" })
        );
        let list = f.call(engine, INSTANCES_LIST, Value::Null).unwrap();
        assert_eq!(list["instances"].as_array().unwrap().len(), 1);
        assert_eq!(list["instances"][0]["origin"], ORIGIN);
        for name in [INSTANCES_ADD, INSTANCES_REMOVE, INSTANCES_SELECT] {
            assert!(f.call(engine, name, json!({ "origin": ORIGIN })).is_err());
        }

        let f = launched(todo(ORIGIN), signed_in(ORIGIN, "t1"));
        let hello = f.call(f.engine(), HELLO, json!({})).unwrap();
        assert_eq!(hello["app"]["id"], "app1");
        let capabilities = hello["capabilities"].as_array().unwrap();
        assert!(!capabilities.contains(&json!("instances.choose")));
        assert!(f.call(f.engine(), INSTANCES_CHOOSE, Value::Null).is_err());
    }

    #[test]
    fn it_signs_in_and_comes_back_from_the_browser() {
        let stub = StubInstance::start();
        sign_in_routes(&stub, 1);
        let f = launched(todo(&stub.origin()), |_| {});
        let begun = json!({ "origin": stub.origin() });
        f.call(f.engine(), SIGN_IN_BEGIN, begun).unwrap();
        f.wait_until("the App's engine", |f| {
            matches!(f.shell.last_start().role, Role::SignedIn { .. })
        });
        f.wait_until("its window", |f| f.shell.0.lock().unwrap().came_forward);
    }

    #[test]
    fn links_to_anything_else_open_in_hatch() {
        let f = launched(todo(ORIGIN), signed_in(ORIGIN, "t1"));
        f.hello();
        f.host.open_link("hatch://app/todo#/bed/2");
        assert_eq!(opened(&f), ["/app/todo#/bed/2"]);
        assert_eq!(handed(&f), [""; 0]);

        for (link, expected) in [
            (
                "hatch://notifications/log/n1",
                "hatch://notifications/log/n1?instance=https%3A%2F%2Fa.example.com",
            ),
            (
                "hatch://app/other?instance=a.example.com#/x",
                "hatch://app/other?instance=https%3A%2F%2Fa.example.com#/x",
            ),
            // An App of that slug on another instance.
            (
                "hatch://app/todo?instance=b.example.com",
                "hatch://app/todo?instance=https%3A%2F%2Fb.example.com",
            ),
            // Where an address in this App's own page may lead.
            (
                "hatch:settings",
                "hatch://settings?instance=https%3A%2F%2Fa.example.com",
            ),
            (
                "hatch:executions",
                "hatch://executions?instance=https%3A%2F%2Fa.example.com",
            ),
            (
                "hatch:app/other/manage#data/rows",
                "hatch://app/other/manage?instance=https%3A%2F%2Fa.example.com#data/rows",
            ),
            (
                "hatch:app/todo/tasks/runs?task=sync",
                "hatch://app/todo/tasks/runs?task=sync&instance=https%3A%2F%2Fa.example.com",
            ),
        ] {
            f.host.open_link(link);
            assert_eq!(handed(&f), [expected]);
        }
        // What brings an app to the front opens nothing.
        f.host.open_link("hatch://");
        assert_eq!(handed(&f), [""; 0]);
        assert_eq!(opened(&f).len(), 1);

        f.host.menu(MenuCommand::ShowInHatch);
        assert_eq!(
            handed(&f),
            ["hatch://app/app1/manage?instance=https%3A%2F%2Fa.example.com"]
        );
    }

    /// An App made into an application: what came of it, and its icon.
    type Made = (StandaloneApp, Option<Vec<u8>>);

    #[derive(Default)]
    struct Maker {
        made: Mutex<Vec<Made>>,
        trouble: Mutex<Option<Trouble>>,
    }

    impl Applications for Maker {
        fn made(&self, origin: &str, id: &str) -> bool {
            let made = self.made.lock().unwrap();
            made.iter()
                .any(|(app, _)| app.origin == origin && app.id == id)
        }
        fn make(&self, app: &StandaloneApp, icon: Option<&[u8]>) -> Result<(), Trouble> {
            if let Some(trouble) = self.trouble.lock().unwrap().take() {
                return Err(trouble);
            }
            let mut made = self.made.lock().unwrap();
            made.push((app.clone(), icon.map(<[u8]>::to_vec)));
            Ok(())
        }
        fn open(&self, origin: &str, id: &str) -> bool {
            self.made(origin, id)
        }
        fn remove(&self, origin: &str, id: &str) -> Result<bool, Trouble> {
            let mut made = self.made.lock().unwrap();
            made.retain(|(app, _)| app.origin != origin || app.id != id);
            Ok(true)
        }
        fn has_menu_bar_item(&self, _: &str, _: &str) -> bool {
            false
        }
    }

    fn describes(stub: &StubInstance, status: &str, icon: Option<&str>) {
        stub.route(
            "POST /api/rpc/hatch.platform.v1.AppService/GetApp",
            Answer::json(
                200,
                json!({ "resource": { "iconPath": icon, "view": {
                    "id": "app1",
                    "slug": "todo",
                    "name": "Todo",
                    "status": status,
                    "currentDeploymentId": "d1",
                    "frontend": { "runtime": "web" },
                } } }),
            ),
        );
    }

    fn making(f: &Fixture) -> Arc<Maker> {
        let maker = Arc::new(Maker::default());
        f.host.serve_applications(maker.clone());
        maker
    }

    #[test]
    fn hatch_makes_an_application_of_what_the_instance_says() {
        let stub = StubInstance::start();
        let f = fixture_with(signed_in(&stub.origin(), "t1"));
        let engine = f.engine();
        let capable = |f: &Fixture| {
            let hello = f.call(engine, HELLO, json!({})).unwrap();
            hello["capabilities"]
                .as_array()
                .unwrap()
                .contains(&json!("standalone"))
        };
        assert!(!capable(&f));
        let app1 = json!({ "appId": "app1" });
        assert!(f.call(engine, STANDALONE_GET, app1.clone()).is_err());
        let maker = making(&f);
        assert!(capable(&f));

        describes(&stub, "deployed", Some("/api/app/app1/icon?v=k1"));
        stub.route(
            "GET /api/app/app1/icon",
            Answer::bytes(200, "image/png", b"icon".to_vec()),
        );
        let get = |f: &Fixture| f.call(engine, STANDALONE_GET, app1.clone()).unwrap();
        assert_eq!(get(&f), json!({ "made": false }));
        // Nothing the UI adds counts.
        let asked = json!({ "appId": "app1", "name": "Bank", "origin": "https://evil.example" });
        let created = f.call(engine, STANDALONE_CREATE, asked).unwrap();
        assert_eq!(created, json!({ "made": true }));
        assert_eq!(
            *maker.made.lock().unwrap(),
            [(todo(&stub.origin()), Some(b"icon".to_vec()))]
        );
        assert_eq!(get(&f), json!({ "made": true }));
        let opened = f.call(engine, STANDALONE_OPEN, app1.clone()).unwrap();
        assert_eq!(opened, json!({ "opened": true }));
        let removed = f.call(engine, STANDALONE_REMOVE, app1.clone()).unwrap();
        assert_eq!(removed, json!({ "signedOut": true }));
        assert_eq!(get(&f), json!({ "made": false }));
    }

    #[test]
    fn hatch_makes_none_of_an_app_that_does_not_open() {
        let stub = StubInstance::start();
        let f = fixture_with(signed_in(&stub.origin(), "t1"));
        let maker = making(&f);
        let refused = |id: &str| {
            let asked = json!({ "appId": id });
            let answer = f.call(f.engine(), STANDALONE_CREATE, asked).unwrap();
            answer["error"]["code"].as_str().unwrap().to_owned()
        };
        assert_eq!(refused("../app1"), "not_found");
        describes(&stub, "archived", None);
        assert_eq!(refused("app1"), "not_deployed");
        describes(&stub, "deployed", None);
        // A slug, which another App may have tomorrow.
        assert_eq!(refused("todo"), "not_found");
        // With its monogram it would be another application.
        describes(&stub, "deployed", Some("/api/app/app1/icon?v=gone"));
        assert_eq!(refused("app1"), "failed");
        describes(&stub, "deployed", Some("//evil.example/icon?v=k1"));
        assert_eq!(refused("app1"), "failed");
        // The instance in trouble may give it the next time.
        describes(&stub, "deployed", Some("/api/app/app1/icon?v=k1"));
        stub.route("GET /api/app/app1/icon", Answer::json(502, json!({})));
        assert_eq!(refused("app1"), "package_unavailable");
        describes(&stub, "deployed", None);
        for (trouble, code) in [
            (Trouble::Running, "running"),
            (
                std::io::Error::from(std::io::ErrorKind::PermissionDenied).into(),
                "not_writable",
            ),
            (Trouble::Unsigned("exit 1".into()), "not_signed"),
        ] {
            *maker.trouble.lock().unwrap() = Some(trouble);
            assert_eq!(refused("app1"), code);
        }
        assert!(maker.made.lock().unwrap().is_empty());
    }

    /// A refused call alone ends no session: the instance is asked.
    #[test]
    fn a_session_refused_to_a_making_ends_once_the_instance_says_so() {
        let stub = StubInstance::start();
        let f = fixture_with(signed_in(&stub.origin(), "t1"));
        making(&f);
        let refused = || Answer::json(401, json!({ "code": "unauthenticated" }));
        stub.route(
            "POST /api/rpc/hatch.platform.v1.AppService/GetApp",
            refused(),
        );
        let user = json!({ "session": { "user": { "id": "u1", "name": "A", "email": null } } });
        stub.route(STATUS, Answer::json(200, user));
        let create = || {
            let asked = json!({ "appId": "app1" });
            f.call(f.engine(), STANDALONE_CREATE, asked).unwrap()
        };
        assert!(create()["error"].is_object());
        assert!(f.host.state().store.session(&stub.origin()).is_some());
        stub.route(STATUS, refused());
        create();
        f.wait_until("the picker", |f| f.shell.last_start().role == Role::Picker);
    }

    #[test]
    fn an_application_makes_no_applications() {
        let f = launched(todo(ORIGIN), signed_in(ORIGIN, "t1"));
        making(&f);
        let hello = f.call(f.engine(), HELLO, json!({})).unwrap();
        let capabilities = hello["capabilities"].as_array().unwrap();
        assert!(!capabilities.contains(&json!("standalone")));
        let asked = json!({ "appId": "app2" });
        assert!(f.call(f.engine(), STANDALONE_CREATE, asked).is_err());
    }

    /// Before Hatch replaces or removes one: its token goes, on the instance
    /// and here, while what the App saved waits for the same user.
    #[test]
    fn an_application_ends_its_session() {
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let stub = StubInstance::start();
        stub.route("POST /api/auth/sign-out", Answer::json(200, json!({})));
        let origin = stub.origin();
        let credentials = Arc::new(MemoryCredentials::default());
        let mut store = InstanceStore::load(None, credentials.clone());
        let end = |store: &mut InstanceStore| {
            let instances = Instances::new("test");
            let deadline = Duration::from_secs(5);
            runtime.block_on(end_session(store, &instances, &origin, deadline))
        };
        signed_in(&origin, "t1")(&mut store);
        assert_eq!(end(&mut store), Ok(()));
        assert_eq!(
            stub.header_of("POST /api/auth/sign-out", "authorization")
                .as_deref(),
            Some("Bearer t1")
        );
        assert!(store.session(&origin).is_none());
        assert_eq!(credentials.get(&origin), Ok(None));
        assert!(store.listed(&origin).unwrap().expired);
        assert!(store.signed_out_storages().is_empty());
        assert_eq!(end(&mut store), Ok(()));
    }

    /// The user signed out, and the application stopped before the instance
    /// was asked: that session ends with the one since.
    #[test]
    fn an_application_ends_the_session_a_sign_out_left() {
        const SIGN_OUT: &str = "POST /api/auth/sign-out";
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let stub = StubInstance::start();
        let origin = stub.origin();
        let credentials = Arc::new(MemoryCredentials::default());
        let mut store = InstanceStore::load(None, credentials.clone());
        let mut asked = 0;
        for (since, answer) in [(None, 200), (Some("t2"), 200), (None, 503)] {
            stub.route(SIGN_OUT, Answer::json(answer, json!({})));
            signed_in(&origin, "t1")(&mut store);
            assert!(store.forget(&origin).held);
            if let Some(token) = since {
                signed_in(&origin, token)(&mut store);
            }
            let instances = Instances::new("test");
            let ended = end_session(&mut store, &instances, &origin, Duration::from_secs(5));
            assert_eq!(runtime.block_on(ended), Ok(()));
            asked += 1 + usize::from(since.is_some());
            assert_eq!(stub.requests().len(), asked);
            let last = stub.header_of(SIGN_OUT, "authorization");
            assert_eq!(last.as_deref(), Some("Bearer t1"));
            assert!(store.unrevoked().is_empty());
            assert_eq!(credentials.get(&origin), Ok(None));
        }
    }

    /// Its list goes with it, the only place that names a token a sign-in
    /// left behind when it was cut off.
    #[test]
    fn an_application_that_ends_leaves_no_token_behind() {
        struct Keeps(MemoryCredentials, AtomicBool);
        impl Credentials for Keeps {
            fn get(&self, name: &str) -> Result<Option<String>, String> {
                self.0.get(name)
            }
            fn set(&self, name: &str, token: &str) -> Result<(), String> {
                self.0.set(name, token)
            }
            fn delete(&self, name: &str) -> Result<(), String> {
                if self.1.load(Ordering::SeqCst) {
                    return Err("locked".into());
                }
                self.0.delete(name)
            }
        }
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let list = dir.path().join("instances.json");
        let left = json!({ "version": 1, "instances": [], "unused": [ORIGIN] });
        std::fs::write(&list, left.to_string()).unwrap();
        let credentials = Arc::new(Keeps(MemoryCredentials::default(), AtomicBool::new(true)));
        credentials.set(ORIGIN, "t1").unwrap();
        let end = || {
            let mut store = InstanceStore::open(Some(list.clone()), credentials.clone());
            let instances = Instances::new("test");
            runtime.block_on(end_session(
                &mut store,
                &instances,
                ORIGIN,
                Duration::from_secs(5),
            ))
        };
        assert!(end().is_err());
        credentials.1.store(false, Ordering::SeqCst);
        assert_eq!(end(), Ok(()));
        assert_eq!(credentials.get(ORIGIN), Ok(None));
        // One that cannot be read may name others.
        std::fs::write(&list, "{").unwrap();
        assert!(end().is_err());
    }
}

mod notifications {
    //! The instance's notifications as the system's.

    use super::*;
    use crate::notices::{Position, Tag};
    use crate::test_server::Feed;

    const LIST: &str = "POST /api/rpc/hatch.platform.v1.NotificationService/ListNotifications";
    const READ: &str =
        "POST /api/rpc/hatch.platform.v1.NotificationService/GetNotificationReadState";
    const EVENTS: &str = "GET /api/events";

    fn at(minute: u32) -> String {
        format!("2026-01-02T03:{minute:02}:00.000Z")
    }

    fn item(id: &str, minute: u32) -> Value {
        json!({
            "id": id,
            "sourceType": "app",
            "sourceId": "app1",
            "sourceName": "Garden",
            "kind": "water",
            "kindName": "Watering",
            "title": format!("Water {id}"),
            "body": "The basil is dry.",
            "activityAt": at(minute),
        })
    }

    struct Timeline {
        stub: StubInstance,
        feed: Arc<Feed>,
        fixture: Fixture,
    }

    impl Timeline {
        /// Signed in to an instance with `items` (the oldest first).
        fn with(items: &[Value]) -> Self {
            let credentials = Arc::new(MemoryCredentials::default());
            let saved = InstanceStore::load(None, credentials.clone());
            Self::saved(items, saved, credentials)
        }

        fn saved(
            items: &[Value],
            saved: InstanceStore,
            credentials: Arc<MemoryCredentials>,
        ) -> Self {
            Self::of(|_| None, items, saved, credentials)
        }

        fn of(
            app: impl FnOnce(&str) -> Option<StandaloneApp>,
            items: &[Value],
            mut saved: InstanceStore,
            credentials: Arc<MemoryCredentials>,
        ) -> Self {
            let stub = StubInstance::start();
            let feed = Feed::new();
            stub.route(
                EVENTS,
                Answer::bytes(
                    200,
                    "text/event-stream",
                    b"event: resync\ndata: {}\n\n".to_vec(),
                )
                .fed(&feed),
            );
            signed_in(&stub.origin(), "t1")(&mut saved);
            let app = app(&stub.origin());
            let fixture = unlaunched_of(app, saved, credentials, true);
            fixture.host.state().settle = Duration::from_millis(50);
            let timeline = Self {
                stub,
                feed,
                fixture,
            };
            timeline.read_through(0);
            timeline.list(items);
            timeline.fixture.host.launch();
            timeline.wait_deals(1);
            timeline
        }

        fn list(&self, items: &[Value]) {
            let items: Vec<&Value> = items.iter().rev().collect();
            self.stub
                .route(LIST, Answer::json(200, json!({ "notifications": items })));
        }

        fn read_through(&self, minute: u32) {
            self.stub.route(
                READ,
                Answer::json(200, json!({ "state": { "readThroughAt": at(minute) } })),
            );
        }

        fn event(&self, kind: &str, id: &str) {
            let event = json!({ "type": format!("notification.{kind}"), "notificationId": id });
            self.feed
                .push(&format!("event: platform\ndata: {event}\n\n"));
        }

        /// How often changes were dealt with: each ends with what was read.
        fn deals(&self) -> usize {
            let recorded = self.fixture.shell.0.lock().unwrap();
            recorded
                .withdrawn
                .iter()
                .filter(|which| matches!(which, Withdraw::ReadThrough { .. }))
                .count()
        }

        fn wait_deals(&self, count: usize) {
            self.fixture
                .wait_until("the changes to be dealt with", |_| self.deals() >= count);
            // What they show comes last, under the host's lock.
            drop(self.fixture.host.state());
        }

        /// Runs `change` and waits until what it caused was dealt with.
        fn after(&self, change: impl FnOnce()) {
            let before = self.deals();
            change();
            self.wait_deals(before + 1);
        }

        fn shown(&self) -> Vec<(String, bool)> {
            let recorded = self.fixture.shell.0.lock().unwrap();
            recorded
                .notices
                .iter()
                .map(|n| (n.tag.position.id.clone(), n.quiet))
                .collect()
        }

        /// Whether the last change that was dealt with takes away `id` of
        /// `minute`.
        fn withdrawn(&self, id: &str, minute: u32) -> bool {
            let tag = Tag {
                origin: self.stub.origin(),
                position: Position {
                    at: at(minute),
                    id: id.into(),
                },
                url: None,
            };
            let recorded = self.fixture.shell.0.lock().unwrap();
            let read = |which: &Withdraw| matches!(which, Withdraw::ReadThrough { .. });
            let mut last = recorded.withdrawn.iter().rev().peekable();
            assert!(last.next_if(|which| read(which)).is_some());
            last.take_while(|which| !read(which))
                .any(|which| which.takes(&tag))
        }
    }

    #[test]
    fn a_new_notification_shows_once_and_the_old_ones_do_not() {
        let timeline = Timeline::with(&[item("n1", 1)]);
        timeline.list(&[item("n1", 1), item("n2", 2)]);
        timeline.after(|| timeline.event("created", "n2"));
        // Its deliveries, an answer elsewhere, and a new connection.
        timeline.after(|| timeline.event("updated", "n2"));
        timeline.after(|| {
            timeline.feed.hang_up();
            timeline.fixture.host.network_changed();
        });
        assert_eq!(timeline.shown(), [("n2".into(), false)]);
        let recorded = timeline.fixture.shell.0.lock().unwrap();
        let notice = &recorded.notices[0];
        assert_eq!(notice.title, "Water n2");
        assert_eq!(notice.subtitle, "Garden \u{b7} Watering");
        assert_eq!(notice.body, "The basil is dry.");
        assert_eq!(
            timeline.stub.header_of(EVENTS, "authorization").as_deref(),
            Some("Bearer t1")
        );
    }

    #[test]
    fn the_application_of_an_app_shows_that_apps_alone() {
        let credentials = Arc::new(MemoryCredentials::default());
        let saved = InstanceStore::load(None, credentials.clone());
        let app = |origin: &str| Some(super::standalone::todo(origin));
        let timeline = Timeline::of(app, &[], saved, credentials);
        let from = |id: &str, minute: u32, kind: &str, source: &str| {
            let mut item = item(id, minute);
            item["sourceType"] = kind.into();
            item["sourceId"] = source.into();
            item
        };
        timeline.list(&[
            from("n1", 1, "app", "app2"),
            from("n2", 2, "app", "app1"),
            from("n3", 3, "user", "app1"),
        ]);
        timeline.after(|| timeline.event("created", "n3"));
        let ids: Vec<String> = timeline.shown().into_iter().map(|(id, _)| id).collect();
        assert_eq!(ids, ["n2"]);
    }

    #[test]
    fn what_came_without_a_connection_shows_the_newest_few() {
        let old = item("n01", 1);
        let timeline = Timeline::with(std::slice::from_ref(&old));
        timeline.feed.hang_up();
        let mut items = vec![old];
        items.extend((2..=9).map(|n| item(&format!("n{n:02}"), n)));
        // Read on another device meanwhile.
        timeline.read_through(9);
        items.extend((10..=12).map(|n| item(&format!("n{n}"), n)));
        timeline.list(&items);
        timeline.after(|| timeline.fixture.host.network_changed());
        let ids: Vec<String> = timeline.shown().into_iter().map(|(id, _)| id).collect();
        assert_eq!(ids, ["n09", "n10", "n11", "n12"]);

        items.extend((13..=22).map(|n| item(&format!("n{n}"), n)));
        timeline.list(&items[2..]);
        timeline.after(|| {
            timeline.feed.hang_up();
            timeline.fixture.host.network_changed();
        });
        let ids: Vec<String> = timeline.shown().into_iter().map(|(id, _)| id).collect();
        assert_eq!(ids[4..], ["n18", "n19", "n20", "n21", "n22"]);
    }

    #[test]
    fn what_was_deleted_without_a_connection_leaves() {
        let timeline = Timeline::with(&[]);
        // The newest 20: n1 is older than all of them.
        let items: Vec<Value> = (3..=22).map(|n| item(&format!("n{n}"), n)).collect();
        timeline.list(&items);
        timeline.after(|| {
            timeline.feed.hang_up();
            timeline.fixture.host.network_changed();
        });
        for (id, minute, gone) in [
            ("n1", 1, false),
            ("n3", 3, false),
            ("deleted", 4, true),
            ("n22", 22, false),
            // The last one shown was the one deleted.
            ("newest", 23, true),
            // Shown before an edit moved it.
            ("n22", 5, false),
        ] {
            assert_eq!(timeline.withdrawn(id, minute), gone, "{id}");
        }
        // While connected, a deletion is told.
        timeline.after(|| timeline.event("created", "n22"));
        assert!(!timeline.withdrawn("deleted", 4));
    }

    #[test]
    fn an_old_one_a_deletion_brings_into_the_list_does_not_show() {
        let items: Vec<Value> = (1..=21).map(|n| item(&format!("n{n:02}"), n)).collect();
        let timeline = Timeline::with(&items[1..]);
        let mut left = items[..20].to_vec();
        left.push(item("n22", 22));
        left.remove(5);
        timeline.list(&left);
        timeline.after(|| {
            timeline.event("deleted", "n06");
            timeline.event("created", "n22");
        });
        assert_eq!(timeline.shown(), [("n22".into(), false)]);
    }

    #[test]
    fn one_the_user_reads_as_it_arrives_does_not_show() {
        let timeline = Timeline::with(&[]);
        timeline.list(&[item("n1", 1)]);
        timeline.read_through(1);
        // The same minute: the id decides.
        timeline.stub.route(
            READ,
            Answer::json(
                200,
                json!({ "state": { "readThroughAt": at(1), "readThroughId": "n1" } }),
            ),
        );
        timeline.after(|| timeline.event("created", "n1"));
        assert_eq!(timeline.shown(), []);
    }

    #[test]
    fn low_priority_edits_and_own_sends_stay_quiet() {
        let timeline = Timeline::with(&[]);
        let mut lowest = item("n1", 1);
        lowest["priority"] = json!(-2);
        let mut low = item("n2", 2);
        low["priority"] = json!(-1);
        let mut own = item("n3", 3);
        own["sourceType"] = json!("user");
        own["sourceId"] = json!("u1");
        let mut elses = own.clone();
        elses["id"] = json!("n4");
        elses["activityAt"] = json!(at(4));
        elses["sourceId"] = json!("u2");
        timeline.list(&[lowest, low, own, elses]);
        timeline.after(|| timeline.event("created", "n4"));
        assert_eq!(
            timeline.shown(),
            [("n2".into(), true), ("n4".into(), false)]
        );

        let mut edited = item("n4", 5);
        edited["editedAt"] = json!(at(5));
        timeline.list(&[edited]);
        timeline.after(|| timeline.event("updated", "n4"));
        assert_eq!(timeline.shown()[2..], [("n4".into(), true)]);
    }

    #[test]
    fn what_is_gone_answered_or_read_leaves() {
        let timeline = Timeline::with(&[]);
        let mut recalled = item("n1", 1);
        recalled["recalledAt"] = json!(at(6));
        let mut answered = item("n2", 2);
        answered["respondedAt"] = json!(at(6));
        // What came of the answer.
        let mut outcome = item("n3", 7);
        outcome["respondedAt"] = json!(at(6));
        outcome["editedAt"] = json!(at(7));
        timeline.list(&[recalled, answered, outcome]);
        timeline.after(|| {
            timeline.event("updated", "n1");
            timeline.event("updated", "n0");
            timeline.event("deleted", "n5");
        });
        assert_eq!(timeline.shown(), [("n3".into(), true)]);
        for (id, gone) in [
            ("n0", true),
            ("n1", true),
            ("n2", true),
            ("n3", false),
            ("n5", true),
        ] {
            assert_eq!(timeline.withdrawn(id, 59), gone, "{id}");
        }
        // Another reader's position says nothing about this user's.
        timeline.read_through(8);
        let read = |reader: &str| {
            let event = json!({ "type": "notification.read", "reader": reader });
            timeline.feed.push(&format!("data: {event}\n\n"));
        };
        read("agent");
        read("user:u2");
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(timeline.deals(), 2);
        timeline.after(|| read("user:u1"));
        let through = Withdraw::ReadThrough {
            origin: timeline.stub.origin(),
            position: Position {
                at: at(8),
                id: String::new(),
            },
        };
        let recorded = timeline.fixture.shell.0.lock().unwrap();
        assert_eq!(recorded.withdrawn.last(), Some(&through));
    }

    /// A theme picked on a page of the instance shows around the page at
    /// once, not when the user leaves it.
    #[test]
    fn a_theme_changed_on_the_instance_is_drawn_when_it_says_so() {
        const THEME: &str = "GET /api/theme/native";
        let timeline = Timeline::with(&[]);
        let on = |background: &str| {
            let theme = json!({ "cssVars": { "light": { "background": background } } });
            timeline
                .stub
                .route(THEME, Answer::json(200, json!({ "theme": theme })));
        };
        let says = |event: Value| timeline.feed.push(&format!("data: {event}\n\n"));
        let reads = || {
            let requests = timeline.stub.requests();
            requests.iter().filter(|r| r.contains("theme")).count()
        };
        // The UI hears of it last, after the window took its colour.
        let drawn = |times: usize, color: [u8; 3]| {
            timeline
                .fixture
                .wait_until("the theme", |f| f.shell.sent(THEME_EVENT).len() == times);
            let ground = timeline
                .fixture
                .shell
                .0
                .lock()
                .unwrap()
                .grounds
                .last()
                .copied();
            assert_eq!(ground.map(|ground| ground.color), Some(color));
        };
        timeline
            .fixture
            .wait_until("the first read", |_| reads() == 1);
        on("#17191F");
        says(json!({ "type": "theme.updated", "userId": "u2", "accent": "teal" }));
        says(json!({ "type": "pins.updated", "userId": "u1" }));
        std::thread::sleep(Duration::from_millis(200));
        assert_eq!(reads(), 1);
        says(json!({ "type": "theme.updated", "userId": "u1", "accent": "teal" }));
        drawn(1, [0x17, 0x19, 0x1F]);
        // Someone edits the theme they use.
        on("#203040");
        says(json!({ "type": "themes.updated" }));
        drawn(2, [0x20, 0x30, 0x40]);
        // It changed while nothing was connected to say so.
        on("#304050");
        timeline.fixture.host.network_changed();
        drawn(3, [0x30, 0x40, 0x50]);
    }

    #[test]
    fn a_sign_out_takes_all_away_and_nothing_shows_after_it() {
        let timeline = Timeline::with(&[]);
        timeline.list(&[item("n1", 1)]);
        // The notification is being read as the user signs out.
        let gate = Gate::new();
        timeline.stub.route(
            READ,
            Answer::json(200, json!({ "state": { "readThroughAt": at(0) } })).gated(&gate),
        );
        timeline.event("created", "n1");
        gate.wait_reached();
        let host = &timeline.fixture.host;
        let engine = timeline.fixture.engine();
        host.sign_out(engine, timeline.stub.origin(), Box::new(|_| {}));
        gate.open();
        timeline
            .fixture
            .wait_until("the picker", |f| f.shell.last_start().role == Role::Picker);
        std::thread::sleep(Duration::from_millis(200));
        assert_eq!(timeline.shown(), []);
        let recorded = timeline.fixture.shell.0.lock().unwrap();
        assert_eq!(
            recorded.withdrawn.last(),
            Some(&Withdraw::Instance(timeline.stub.origin()))
        );
    }

    /// What is on its way when the instance refuses the session.
    #[test]
    fn nothing_shows_for_a_session_refused_meanwhile() {
        let timeline = Timeline::with(&[]);
        timeline.list(&[item("n1", 1)]);
        let gate = Gate::new();
        timeline.stub.route(
            READ,
            Answer::json(200, json!({ "state": { "readThroughAt": at(0) } })).gated(&gate),
        );
        timeline.event("created", "n1");
        gate.wait_reached();
        // Its engine gives way a moment later.
        let origin = timeline.stub.origin();
        assert!(timeline.fixture.host.state().store.expire(&origin, "t1"));
        gate.open();
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(timeline.shown(), []);
    }

    #[test]
    fn a_network_change_replaces_a_connection_that_did_not_end() {
        let timeline = Timeline::with(&[]);
        // Said while the old connection was dead.
        timeline.list(&[item("n1", 1)]);
        timeline.after(|| timeline.fixture.host.network_changed());
        assert_eq!(timeline.shown(), [("n1".into(), false)]);
    }

    #[test]
    fn a_sign_out_that_is_undone_follows_again() {
        let dir = tempfile::tempdir().unwrap();
        let list = dir.path().join("list");
        std::fs::create_dir(&list).unwrap();
        let undeletable = Arc::new(UndeletableCredentials::default());
        let saved = InstanceStore::load(Some(list.join("instances.json")), undeletable);
        let timeline = Timeline::saved(&[], saved, Arc::new(MemoryCredentials::default()));
        let gate = Gate::new();
        timeline.stub.route(
            "POST /api/auth/sign-out",
            Answer::json(500, json!({})).gated(&gate),
        );
        let lock = ListLock::new(&list);
        let host = &timeline.fixture.host;
        let (tx, answered) = std::sync::mpsc::channel();
        host.sign_out(
            timeline.fixture.engine(),
            timeline.stub.origin(),
            Box::new(move |answer| tx.send(answer).unwrap()),
        );
        gate.wait_reached();
        // The connection ends while there is no session to connect with.
        host.network_changed();
        std::thread::sleep(Duration::from_millis(200));
        timeline.after(|| gate.open());
        drop(lock);
        let answer = answered.recv().unwrap().unwrap();
        assert_eq!(answer["error"]["code"], "not_signed_out");
        timeline.list(&[item("n1", 1)]);
        timeline.after(|| timeline.event("created", "n1"));
        assert_eq!(timeline.shown(), [("n1".into(), false)]);
    }

    /// The events are refused, as by a proxy, while the session lives: the
    /// host goes on asking for them. A session that ended ends that too.
    #[test]
    fn a_refused_session_ends_the_following() {
        let timeline = Timeline::with(&[]);
        let refused = || Answer::json(401, json!({ "code": "unauthenticated" }));
        let user = json!({ "session": { "user": { "id": "u1", "name": "A", "email": null } } });
        timeline.stub.route(STATUS, Answer::json(200, user));
        timeline.stub.route(EVENTS, refused());
        timeline.feed.hang_up();
        timeline.fixture.host.network_changed();
        let times = |what: &str| {
            let requests = timeline.stub.requests();
            requests.iter().filter(|r| *r == what).count()
        };
        let before = times(EVENTS);
        timeline.fixture.wait_until("another try", |_| {
            times(STATUS) > 1 && times(EVENTS) > before
        });
        assert_ne!(timeline.fixture.shell.last_start().role, Role::Picker);
        timeline.stub.route(STATUS, refused());
        timeline.feed.hang_up();
        timeline.fixture.host.network_changed();
        timeline
            .fixture
            .wait_until("the picker", |f| f.shell.last_start().role == Role::Picker);
        let recorded = timeline.fixture.shell.0.lock().unwrap();
        assert_eq!(
            recorded.withdrawn.last(),
            Some(&Withdraw::Instance(timeline.stub.origin()))
        );
    }

    fn pressed(url: Option<&str>) -> Tag {
        Tag {
            origin: "https://a.example.com".into(),
            position: Position {
                at: at(1),
                id: "n1".into(),
            },
            url: url.map(str::to_owned),
        }
    }

    #[test]
    fn a_press_opens_the_notification_or_its_link() {
        let fixture = fixture_with(signed_in("https://a.example.com", "t1"));
        fixture.call(fixture.engine(), HELLO, json!({})).unwrap();
        let press = |url: Option<&str>| {
            let before = fixture.shell.sent(LINK_OPEN).len();
            let shows = fixture.host.notice_pressed(&pressed(url));
            let sent = fixture.shell.sent(LINK_OPEN);
            let path = sent[before..].first().map(|(_, data)| data["path"].clone());
            (
                shows,
                path.and_then(|path| path.as_str().map(str::to_owned)),
            )
        };
        let itself = (true, Some("/notifications/log/n1".to_owned()));
        assert_eq!(press(None), itself);
        assert_eq!(
            press(Some("hatch://agent/c1")),
            (true, Some("/agent/c1".into()))
        );
        assert_eq!(
            press(Some("https://a.example.com/app/garden?bed=2#top")),
            (true, Some("/app/garden?bed=2#top".into()))
        );
        assert_eq!(
            press(Some("https://a.example.com/settings/users")),
            (true, Some("/settings/users".into()))
        );
        // Nothing but a page, a mail or a call leaves the app.
        for refused in [
            "file:///Applications/Calculator.app",
            "javascript:1",
            "hatch://api/x",
        ] {
            assert_eq!(press(Some(refused)), itself, "{refused}");
        }
        assert!(fixture.shell.0.lock().unwrap().opened.is_empty());
        for outside in [
            "https://example.com/a",
            "https://a.example.com/passkeys/add",
        ] {
            assert_eq!(press(Some(outside)), (false, None));
            assert_eq!(
                fixture
                    .shell
                    .0
                    .lock()
                    .unwrap()
                    .opened
                    .last()
                    .map(String::as_str),
                Some(outside)
            );
        }
    }

    #[test]
    fn a_press_switches_to_its_instance_unless_the_sender_chose_another() {
        let fixture = fixture_unlaunched(|store| {
            signed_in("https://a.example.com", "t1")(store);
            signed_in("https://b.example.com", "t2")(store);
        });
        // The press that started the app comes before the first engine.
        fixture.host.notice_pressed(&pressed(None));
        fixture.host.launch();
        fixture.wait_until("the notification's instance", |f| {
            f.shell.last_start().role
                == Role::SignedIn {
                    origin: "https://a.example.com".into(),
                }
        });
        fixture.call(fixture.engine(), HELLO, json!({})).unwrap();
        assert_eq!(fixture.shell.sent(LINK_OPEN).len(), 1);
        assert!(fixture.shell.0.lock().unwrap().asked.is_empty());

        let elsewhere = "hatch://agent/c1?instance=https%3A%2F%2Fb.example.com";
        fixture.host.notice_pressed(&pressed(Some(elsewhere)));
        let recorded = fixture.shell.0.lock().unwrap();
        assert_eq!(recorded.asked.len(), 1);
        assert_eq!(recorded.asked[0].0.title, "Open on b.example.com?");
    }
}
