//! The host's contract behavior against a stub instance: engine roles and
//! their gates, the picker's calls, device sign-in to its end, refused and
//! revoked sessions, and the switches between engines.

use super::*;
use crate::store::{Credentials, MemoryCredentials};
use crate::test_server::{Gate, Reply as Answer, StubInstance};
use std::sync::mpsc;

#[derive(Default)]
struct Recorded {
    starts: Vec<EngineStart>,
    sent: Vec<(EngineId, String, Value)>,
    opened: Vec<String>,
    forgotten: Vec<String>,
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
    fn open_url(&self, url: &str) -> bool {
        self.0.lock().unwrap().opened.push(url.to_owned());
        true
    }
    fn forget_instance(&self, storage: &str) {
        self.0.lock().unwrap().forgotten.push(storage.to_owned());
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
    let credentials = Arc::new(MemoryCredentials::default());
    let mut saved = InstanceStore::load(None, credentials.clone());
    store(&mut saved);
    fixture_from(saved, credentials)
}

fn fixture_from(saved: InstanceStore, credentials: Arc<MemoryCredentials>) -> Fixture {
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
        },
    );
    host.launch();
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

    let signed = fixture_with(signed_in("https://a.example.com", "t1"));
    let caps = signed.call(signed.engine(), HELLO, json!({})).unwrap()["capabilities"].clone();
    assert!(!caps.as_array().unwrap().contains(&json!("instances")));
    assert!(
        caps.as_array()
            .unwrap()
            .contains(&json!("instances.choose"))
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
    for name in [SESSION_SIGN_OUT, INSTANCES_CHOOSE, THEME_GET] {
        assert!(picker.call(engine, name, Value::Null).is_err(), "{name}");
    }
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
    assert_eq!(answer["error"]["code"], "refused");
    let unknown = picker
        .call(
            picker.engine(),
            SIGN_IN_BEGIN,
            json!({ "origin": "https://unknown.example.com" }),
        )
        .unwrap();
    assert_eq!(unknown["error"]["code"], "not_found");
}

#[test]
fn a_refused_token_ends_the_session_once() {
    let signed = fixture_with(signed_in("https://a.example.com", "t1"));
    let engine = signed.engine();
    // Another token, or the same one for another origin, changes nothing.
    signed
        .call(
            engine,
            SESSION_EXPIRED,
            json!({ "origin": "https://a.example.com", "token": "t0" }),
        )
        .unwrap();
    signed
        .call(
            engine,
            SESSION_EXPIRED,
            json!({ "origin": "https://b.example.com", "token": "t1" }),
        )
        .unwrap();
    assert_eq!(signed.engine(), engine);
    // The UI writes the origin as the URL standard does.
    signed
        .call(
            engine,
            SESSION_EXPIRED,
            json!({ "origin": "https://A.example.com", "token": "t1" }),
        )
        .unwrap();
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
    assert_eq!(
        signed.credentials.get("https://a.example.com").unwrap(),
        None
    );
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
    stub.route(
        "POST /api/auth/sign-out",
        Answer::json(200, json!({})).delayed(Duration::from_millis(1500)),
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
    signed.wait_until("the revocation", |_| {
        stub.header_of("POST /api/auth/sign-out", "authorization")
            .is_some()
    });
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
    assert_eq!(signed.credentials.get(&origin).unwrap(), None);
    let answer = rx.recv_timeout(Duration::from_secs(20)).expect("an answer");
    assert_eq!(answer.unwrap(), json!({ "signedOut": true }));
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
    signed.host.foreground();
    signed.wait_until("the check", |_| !stub.requests().is_empty());
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(signed.engine(), engine, "no answer keeps the session");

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

#[cfg(unix)]
#[test]
fn an_instance_the_list_cannot_drop_keeps_its_storage() {
    use std::os::unix::fs::PermissionsExt;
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
    std::fs::set_permissions(&list, std::fs::Permissions::from_mode(0o500)).unwrap();
    let refused = fx.call(engine, INSTANCES_REMOVE, json!({ "origin": origin }));
    std::fs::set_permissions(&list, std::fs::Permissions::from_mode(0o700)).unwrap();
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
#[cfg(unix)]
#[derive(Default)]
struct UndeletableCredentials(MemoryCredentials);

#[cfg(unix)]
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

#[cfg(unix)]
#[test]
fn a_sign_out_nothing_held_is_reported_and_undone() {
    use std::os::unix::fs::PermissionsExt;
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
    std::fs::set_permissions(&list, std::fs::Permissions::from_mode(0o500)).unwrap();
    let answer = fx.call(engine, SESSION_SIGN_OUT, Value::Null).unwrap();
    std::fs::set_permissions(&list, std::fs::Permissions::from_mode(0o700)).unwrap();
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
    let theme = |primary: &str| json!({ "cssVars": { "light": { "primary": primary } } });
    let gate = Gate::new();
    stub.route(
        "GET /api/theme/native",
        Answer::json(200, theme("#000001")).gated(&gate),
    );
    let fx = fixture_with(signed_in(&stub.origin(), "t1"));
    let engine = fx.engine();
    let host = fx.host.clone();
    let origin = stub.origin();
    let first = fx
        .runtime
        .spawn(async move { host.read_theme(&origin, Some(engine)).await });
    gate.wait_reached();
    // A second change is read while the first is still under way, and
    // answers first.
    stub.route("GET /api/theme/native", Answer::json(200, theme("#000002")));
    fx.call(engine, THEME_CHANGED, Value::Null).unwrap();
    fx.wait_until("the second theme", |f| {
        !f.shell.sent(THEME_EVENT).is_empty()
    });
    gate.open();
    // The first read has ended, and was neither sent nor kept.
    assert!(fx.runtime.block_on(first).unwrap().is_some());
    let sent: Vec<_> = fx
        .shell
        .sent(THEME_EVENT)
        .into_iter()
        .map(|(_, theme)| theme["cssVars"]["light"]["primary"].clone())
        .collect();
    assert_eq!(sent, vec![json!("#000002")]);
    let kept = fx.call(engine, THEME_GET, Value::Null).unwrap();
    assert_eq!(kept["cssVars"]["light"]["primary"], "#000002");
}

#[test]
fn a_theme_read_with_a_session_that_ended_is_dropped() {
    let stub = StubInstance::start();
    let gate = Gate::new();
    stub.route(
        "GET /api/theme/native",
        Answer::json(
            200,
            json!({ "cssVars": { "light": { "primary": "#000001" } } }),
        )
        .gated(&gate),
    );
    let origin = stub.origin();
    let fx = fixture_with(signed_in(&origin, "t1"));
    let engine = fx.engine();
    let host = fx.host.clone();
    let read_origin = origin.clone();
    let read = fx
        .runtime
        .spawn(async move { host.read_theme(&read_origin, Some(engine)).await });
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
    assert!(fx.host.state().theme.is_none());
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
fn the_theme_is_the_signed_in_instances() {
    let stub = StubInstance::start();
    stub.route(
        "GET /api/theme/native",
        Answer::json(
            200,
            json!({ "cssVars": { "light": { "primary": "#112233" } } }),
        ),
    );
    let fx = fixture_with(signed_in(&stub.origin(), "t1"));
    let engine = fx.engine();
    let theme = fx.call(engine, THEME_GET, Value::Null).unwrap();
    assert_eq!(theme["cssVars"]["light"]["primary"], "#112233");
    assert_eq!(
        stub.header_of("GET /api/theme/native", "authorization")
            .as_deref(),
        Some("Bearer t1")
    );

    stub.route(
        "GET /api/theme/native",
        Answer::json(
            200,
            json!({ "cssVars": { "light": { "primary": "#445566" } } }),
        ),
    );
    fx.call(engine, THEME_CHANGED, Value::Null).unwrap();
    fx.wait_until("the theme event", |f| !f.shell.sent(THEME_EVENT).is_empty());
    assert_eq!(
        fx.shell.sent(THEME_EVENT)[0].1["cssVars"]["light"]["primary"],
        "#445566"
    );
    let _ = &fx.runtime;
}
