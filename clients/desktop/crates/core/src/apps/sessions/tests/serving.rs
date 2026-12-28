//! An App's server on this device: who may have one, and what ends it. All
//! of them listen on 127.0.0.1 alone.

use super::super::serving::{PATIENCE, Patience};
use super::*;
use crate::apps::consent::Answer as Said;
use crate::apps::device_http::check::Access;
use crate::apps::device_http::keys;
use crate::test_server::Gate;
use crate::trust::tests::Keys;
use std::io::{Read, Write};
use std::net::TcpStream;

const GET_APP: &str = "POST /api/rpc/hatch.platform.v1.AppService/GetApp";
const START: &str = catalog::SERVER_START;
const HURRIED: Patience = Patience {
    first: Duration::from_millis(20),
    longest: Duration::from_millis(50),
    unconfirmed: Duration::from_millis(200),
    ..PATIENCE
};

fn serve(fx: &Fixture, id: &str, grants: Value) {
    fx.stub.route(GET_APP, described(id, 4, grants));
}

fn described(id: &str, build: u64, grants: Value) -> Answer {
    Answer::json(
        200,
        json!({ "resource": { "view": {
            "id": id, "slug": id, "name": "Garden", "currentDeploymentId": format!("d{build}"),
            "frontend": { "runtime": "native", "packageBuild": build, "nativeGrants": grants },
        } } }),
    )
}

fn link() -> Value {
    json!([{ "capability": "device-http" }])
}

fn everyone() -> Value {
    json!([{ "capability": "device-http", "params": { "access": ["open"] } }])
}

/// Opens App `id`, alone on screen.
fn open(fx: &Fixture, keys: &Keys, id: &str, grants: Value) -> NativeStart {
    keys.serve_app(&fx.stub, id, 4);
    serve(fx, id, grants);
    let opened = fx.ask(json!({ "appId": id, "surface": "app" }));
    let app = fx.start_native();
    answer(&opened);
    show(fx, &[&app.session]);
    app
}

fn show(fx: &Fixture, sessions: &[&str]) {
    let visible = sessions.iter().map(|id| (*id).to_owned()).collect();
    fx.sessions.set_visible(&visible);
}

fn begin(start: &NativeStart, name: &str, data: Value) -> mpsc::Receiver<Value> {
    let (tx, rx) = mpsc::channel();
    let reply = Box::new(move |answer| tx.send(answer).unwrap());
    start.bridge.call(name, &data, reply);
    rx
}

fn call(start: &NativeStart, name: &str, data: Value) -> Value {
    answer(&begin(start, name, data))
}

fn until(what: &str, mut holds: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(20);
    while !holds() {
        assert!(Instant::now() < deadline, "{what}");
        std::thread::sleep(Duration::from_millis(5));
    }
}

/// The question before the user.
fn asked(fx: &Fixture) -> (Asks, Answered) {
    let (_, asks, answer) = numbered(fx);
    (asks, answer)
}

/// [`asked`], with the question's number.
fn numbered(fx: &Fixture) -> (u64, Asks, Answered) {
    let next = || fx.events.asks.lock().unwrap().pop();
    let mut question = None;
    until("the user is asked", || {
        question = next();
        question.is_some()
    });
    question.unwrap()
}

/// Starts a server the user allows.
fn allowed(fx: &Fixture, app: &NativeStart, wish: Value) -> Value {
    let started = begin(app, START, wish);
    asked(fx).1(Said::Yes);
    let started = answer(&started);
    assert_eq!(started["ok"], true, "{started}");
    started
}

fn port(state: &Value) -> u16 {
    u16::try_from(state["port"].as_u64().unwrap()).unwrap()
}

fn answers_at(port: u16) -> bool {
    TcpStream::connect(("127.0.0.1", port)).is_ok()
}

/// Hatch starts again.
fn again(fx: Fixture) -> Fixture {
    again_with(fx, Duration::from_secs(20))
}

/// Its Apps have `patience` to start their servers.
fn again_with(fx: Fixture, patience: Duration) -> Fixture {
    fx.sessions.end_all(Ended::SignedOut);
    let fx = sessions_in(fx._dir, fx.stub, fx.runtime);
    let retry = Duration::from_millis(20);
    fx.sessions.set_restart_times(patience, retry);
    fx.sessions.restart_servers();
    fx
}

/// Whether some App starts by itself, once whatever is under way was.
fn starts_none(fx: &Fixture) -> bool {
    std::thread::sleep(Duration::from_millis(300));
    fx.runner.natives.lock().unwrap().is_empty()
}

fn reachable(fx: &Fixture) -> Vec<(String, bool)> {
    let servers = fx.events.servers.lock().unwrap();
    let servers = servers.iter().map(|it| (it.session.clone(), it.reachable));
    servers.collect()
}

#[test]
fn an_app_answers_the_network_once_the_user_allowed_it() {
    let (fx, signs) = (fixture(), Keys::new());
    let app = open(&fx, &signs, "garden", link());
    assert_eq!(
        call(&app, catalog::SERVER_STATUS, json!({}))["running"],
        false
    );
    // Nothing to renew, and no question for it.
    let renewed = call(&app, catalog::SERVER_RENEW_LINK, json!({}));
    assert_eq!(renewed["code"], "not_consented");

    let started = begin(&app, START, json!({}));
    let (asks, answers) = asked(&fx);
    assert_eq!((asks.name.as_str(), asks.access), ("Garden", Access::Link));
    assert!(started.try_recv().is_err());
    answers(Said::Yes);
    let started = answer(&started);
    assert_eq!(started["running"], true);
    let port = port(&started);
    until("the UI hears of it", || {
        reachable(&fx) == [(app.session.clone(), true)]
    });
    assert_eq!(*fx.runner.serves.lock().unwrap(), [true]);

    // Another device asks, with the key of the link.
    let link = started["link"].as_str().unwrap();
    let key = link.split_once("?key=").unwrap().1;
    let mut device = TcpStream::connect(("127.0.0.1", port)).unwrap();
    let head = format!(
        "GET /beds HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {key}\r\n\
         Connection: close\r\n\r\n"
    );
    device.write_all(head.as_bytes()).unwrap();
    let mut request = None;
    until("the App hears the request", || {
        let sent = fx.runner.sent.lock().unwrap();
        let mut sent = sent.iter();
        request = sent
            .find(|(session, name, _)| {
                *session == app.session && name == catalog::SERVER_REQUEST_EVENT
            })
            .map(|(_, _, data)| data.clone());
        request.is_some()
    });
    let id = request.unwrap()["requestId"].clone();
    let respond = json!({ "requestId": id, "status": 200, "body": "two beds" });
    let respond = |app| call(app, catalog::SERVER_RESPOND, respond.clone());
    assert_eq!(respond(&app)["ok"], true);
    assert_eq!(respond(&app)["code"], "not_found");
    let mut read = String::new();
    device.read_to_string(&mut read).unwrap();
    assert!(read.starts_with("HTTP/1.1 200"), "{read}");
    assert!(read.ends_with("two beds"));

    // It ends with the App.
    fx.sessions.close(&app.session);
    until("the port closes", || !answers_at(port));
    assert_eq!(*fx.runner.serves.lock().unwrap(), [true, false]);
    assert!(reachable(&fx).is_empty());

    // The user is asked once, not at each start.
    let app = open(&fx, &signs, "garden", self::link());
    let again = call(&app, START, json!({}));
    assert_eq!(again["link"], started["link"]);
    assert!(fx.events.asks.lock().unwrap().is_empty());

    // It ends as the user signs out or goes to another instance, also one
    // that goes on in the background.
    let again = call(&app, START, json!({ "background": true }));
    show(&fx, &[]);
    assert!(answers_at(self::port(&again)));
    fx.sessions.end_all(Ended::SignedOut);
    until("the port closes", || !answers_at(self::port(&again)));
    show(&fx, &[&app.session]);
    assert_ne!(call(&app, START, json!({}))["running"], true);
}

/// An App that starts its server as it opens does so before the UI shows it.
#[test]
fn a_server_started_as_the_app_opens_waits_until_the_app_shows() {
    let (fx, signs) = (fixture(), Keys::new());
    signs.serve_app(&fx.stub, "garden", 4);
    serve(&fx, "garden", link());
    let opens = || {
        let opened = fx.ask(json!({ "appId": "garden", "surface": "app" }));
        let app = fx.start_native();
        (begin(&app, START, json!({})), app, opened)
    };
    let (started, app, opened) = opens();
    answer(&opened);
    show(&fx, &[&app.session]);
    asked(&fx).1(Said::Yes);
    assert_eq!(answer(&started)["running"], true);
    fx.sessions.close(&app.session);

    let (started, app, opened) = opens();
    answer(&opened);
    show(&fx, &[&app.session]);
    assert_eq!(answer(&started)["running"], true);
    // One that left the screen is not about to be shown.
    call(&app, catalog::SERVER_STOP, json!({}));
    show(&fx, &[]);
    let begun = Instant::now();
    assert_eq!(call(&app, START, json!({}))["code"], "not_in_front");
    assert!(begun.elapsed() < PATIENCE.shown / 2, "refused at once");
    fx.sessions.close(&app.session);

    // Nor is one waited for that never shows.
    let hurried = Patience {
        shown: Duration::from_millis(100),
        ..PATIENCE
    };
    fx.sessions.serving.patience.set(hurried).unwrap();
    let (started, _app, _opened) = opens();
    assert_eq!(answer(&started)["code"], "not_in_front");
}

#[test]
fn no_server_starts_against_the_user_or_the_grant() {
    let (fx, signs) = (fixture(), Keys::new());
    let code = |answer: &Value| answer["code"].as_str().unwrap_or_default().to_owned();

    // Without the grant there is no such call.
    let app = open(&fx, &signs, "plain", json!([]));
    assert!(!app.calls.contains(&START));
    assert_eq!(code(&call(&app, START, json!({}))), "ERR_ACCESS_DENIED");

    let app = open(&fx, &signs, "garden", link());
    assert_eq!(
        code(&call(&app, START, json!({ "access": "open" }))),
        "permission_denied"
    );
    assert_eq!(
        code(&call(&app, START, json!({ "port": 80 }))),
        "invalid_argument"
    );
    // The user left the App before they answered.
    let left = begin(&app, START, json!({}));
    let (question, _, late) = numbered(&fx);
    show(&fx, &[]);
    assert_eq!(code(&answer(&left)), "not_in_front");
    assert_eq!(*fx.events.unasked.lock().unwrap(), [question]);
    late(Said::Yes);
    // Off screen nobody is asked, and that yes was none.
    assert_eq!(code(&call(&app, START, json!({}))), "not_in_front");
    show(&fx, &[&app.session]);
    let refused = begin(&app, START, json!({}));
    asked(&fx).1(Said::No);
    assert_eq!(code(&answer(&refused)), "not_consented");
    assert_eq!(code(&call(&app, START, json!({}))), "not_consented");
    assert!(fx.events.asks.lock().unwrap().is_empty());

    // An engine nobody looks at has none, whatever was allowed.
    allowed(&fx, &open(&fx, &signs, "shed", link()), json!({}));
    let widget = fx.widget("shed", "p1");
    let card = fx.start_native();
    answer(&widget);
    assert_eq!(code(&call(&card, START, json!({}))), "not_in_front");
}

#[test]
fn what_the_user_or_the_instance_takes_back_ends_at_once() {
    let (fx, signs) = (fixture(), Keys::new());
    let app = open(&fx, &signs, "garden", everyone());
    let started = allowed(&fx, &app, json!({ "access": "open" }));
    let consents = || {
        let consents = fx.sessions.consents().unwrap();
        let names = consents.into_iter().map(|consent| consent.app_id);
        names.collect::<Vec<_>>()
    };
    let kept = || {
        let keys = fx.sessions.account.storage.join(keys::FILE);
        std::fs::read_to_string(keys).unwrap_or_default()
    };
    assert_eq!(consents(), ["garden"]);
    assert!(kept().contains("garden"));

    assert!(fx.sessions.withdraw_consent("garden", catalog::DEVICE_HTTP));
    until("the port closes", || !answers_at(port(&started)));
    assert!(consents().is_empty());
    assert!(!kept().contains("garden"));
    assert_eq!(
        call(&app, catalog::SERVER_STATUS, json!({}))["running"],
        false
    );

    // The grant for everyone ends: that server does, and so does the consent.
    let started = allowed(&fx, &app, json!({ "access": "open" }));
    serve(&fx, "garden", link());
    fx.runtime.block_on(fx.sessions.check_grants());
    until("the port closes", || !answers_at(port(&started)));
    let more = call(&app, START, json!({ "access": "open" }));
    assert_eq!(more["code"], "permission_denied");
    assert_eq!(call(&app, START, json!({}))["running"], true);
    serve(&fx, "garden", everyone());
    fx.runtime.block_on(fx.sessions.check_grants());
    let more = begin(&app, START, json!({ "access": "open" }));
    asked(&fx).1(Said::No);
    assert_eq!(answer(&more)["code"], "not_consented");

    // An instance that does not answer ends nothing; one without the App
    // does.
    fx.stub.route(GET_APP, Answer::json(503, json!({})));
    fx.runtime.block_on(fx.sessions.check_grants());
    let still = call(&app, catalog::SERVER_STATUS, json!({}));
    assert_eq!(still["running"], true);
    fx.stub
        .route(GET_APP, Answer::json(404, json!({ "code": "not_found" })));
    fx.runtime.block_on(fx.sessions.check_grants());
    until("the port closes", || !answers_at(port(&still)));
    assert!(consents().is_empty());
    assert!(!kept().contains("garden"));
}

/// The instance says once that a grant ended: a read that fails then is made
/// again.
#[test]
fn a_grant_that_could_not_be_read_is_read_again() {
    let (fx, signs) = (fixture(), Keys::new());
    let app = open(&fx, &signs, "garden", link());
    let started = allowed(&fx, &app, json!({ "background": true }));
    let soon = Patience {
        first: Duration::from_millis(100),
        ..PATIENCE
    };
    fx.sessions.serving.patience.set(soon).unwrap();
    fx.stub.route(GET_APP, Answer::json(503, json!({})));
    fx.runtime.block_on(fx.sessions.check_grants());
    assert!(answers_at(port(&started)));
    serve(&fx, "garden", json!([]));
    until("the port closes", || !answers_at(port(&started)));
    until("the consent ends", || {
        fx.sessions.consents().unwrap().is_empty()
    });
}

/// Nobody is let in for long while nobody knows whether they may be; what
/// the user allowed stays until it is known to have ended.
#[test]
fn a_server_waits_while_its_grant_cannot_be_read() {
    let (fx, signs) = (fixture(), Keys::new());
    fx.sessions.serving.patience.set(HURRIED).unwrap();
    let app = open(&fx, &signs, "garden", link());
    let started = allowed(&fx, &app, json!({ "background": true }));
    fx.stub.route(GET_APP, Answer::json(503, json!({})));
    fx.runtime.block_on(fx.sessions.check_grants());
    until("the port closes", || !answers_at(port(&started)));
    let status = || call(&app, catalog::SERVER_STATUS, json!({}));
    assert_eq!(status()["reason"], "unconfirmed");
    until("the UI hears why", || {
        let servers = fx.events.servers.lock().unwrap();
        matches!(&servers[..], [it] if it.reason == Some("unconfirmed"))
    });
    // Nor by starting it again.
    call(&app, START, json!({ "background": true, "port": null }));
    assert_eq!(status()["reason"], "unconfirmed");

    serve(&fx, "garden", link());
    until("it listens again", || status()["link"] == started["link"]);
}

/// A yes to what is no longer granted is none, also once it is again.
#[test]
fn a_question_ends_with_the_grant_it_asks_for() {
    let (fx, signs) = (fixture(), Keys::new());
    let app = open(&fx, &signs, "garden", link());
    let started = begin(&app, START, json!({}));
    let (question, _, late) = numbered(&fx);
    serve(&fx, "garden", json!([]));
    fx.runtime.block_on(fx.sessions.check_grants());
    assert_eq!(answer(&started)["code"], "permission_denied");
    assert_eq!(*fx.events.unasked.lock().unwrap(), [question]);
    late(Said::Yes);
    serve(&fx, "garden", link());
    fx.runtime.block_on(fx.sessions.check_grants());
    assert!(fx.sessions.consents().unwrap().is_empty());
    allowed(&fx, &app, json!({}));
}

/// Nor when the grant is back before the question went away.
#[test]
fn a_question_does_not_outlive_a_grant_that_ends_and_returns() {
    let (fx, signs) = (fixture(), Keys::new());
    let app = open(&fx, &signs, "garden", link());
    let started = begin(&app, START, json!({}));
    let (_, late) = asked(&fx);
    // The question hears of neither before both are over.
    let workers = fx.runtime.metrics().num_workers();
    let busy = Arc::new(std::sync::Barrier::new(workers + 1));
    for _ in 0..workers {
        let busy = busy.clone();
        fx.runtime.spawn(async move {
            busy.wait();
            busy.wait();
        });
    }
    busy.wait();
    fx.sessions.granted("garden", None);
    fx.sessions.granted("garden", Some(Access::Link));
    late(Said::Yes);
    busy.wait();
    assert_eq!(answer(&started)["code"], "permission_denied");
    assert!(fx.sessions.consents().unwrap().is_empty());
    allowed(&fx, &app, json!({}));
}

/// Nor what the user takes back meanwhile, though its grant stands.
#[test]
fn a_question_does_not_outlive_the_consent_it_adds_to() {
    let (fx, signs) = (fixture(), Keys::new());
    let app = open(&fx, &signs, "garden", everyone());
    allowed(&fx, &app, json!({}));
    let started = begin(&app, START, json!({ "access": "open" }));
    let (_, late) = asked(&fx);
    assert!(fx.sessions.withdraw_consent("garden", catalog::DEVICE_HTTP));
    late(Said::Yes);
    assert_eq!(answer(&started)["code"], "not_consented");
    assert!(fx.sessions.consents().unwrap().is_empty());
    // They are asked again, for both.
    allowed(&fx, &app, json!({ "access": "open" }));
}

/// The App was described before its grant changed, and starts after.
#[test]
fn a_grant_that_changes_while_the_app_opens_is_read_again() {
    for (then, code) in [(json!([]), Some("permission_denied")), (link(), None)] {
        let (fx, signs) = (fixture(), Keys::new());
        signs.serve_app(&fx.stub, "garden", 4);
        serve(&fx, "garden", link());
        let trust = "POST /api/rpc/hatch.platform.v1.AppService/GetAppRuntimeTrust";
        let root = &signs.trust(None).roots[0];
        let roots = json!([{ "keyId": root.key_id, "publicKey": root.public_key }]);
        let trusted = json!({ "trust": { "initialized": true, "roots": roots } });
        let gate = Gate::new();
        (fx.stub).route(trust, Answer::json(200, trusted).gated(&gate));
        let opened = fx.ask(json!({ "appId": "garden", "surface": "app" }));
        gate.wait_reached();
        serve(&fx, "garden", then);
        fx.runtime.block_on(fx.sessions.check_grants());
        gate.open();
        let app = fx.start_native();
        answer(&opened);
        show(&fx, &[&app.session]);
        match code {
            Some(code) => assert_eq!(call(&app, START, json!({}))["code"], code),
            None => drop(allowed(&fx, &app, json!({}))),
        }
    }
}

/// The disk refuses: what was taken back is over all the same, stays in the
/// list to be taken back again, and the key does not come back.
#[test]
fn what_is_taken_back_is_over_though_the_disk_refuses() {
    let (fx, signs) = (fixture(), Keys::new());
    let app = open(&fx, &signs, "garden", link());
    let started = allowed(&fx, &app, json!({}));
    let file = fx.sessions.account.storage.join(keys::FILE);
    let withdraw = || fx.sessions.withdraw_consent("garden", catalog::DEVICE_HTTP);
    let refuse = || {
        let _ = std::fs::remove_file(&file);
        std::fs::create_dir(&file).unwrap();
    };
    refuse();
    assert!(!withdraw());
    until("the port closes", || !answers_at(port(&started)));
    assert_eq!(fx.sessions.consents().unwrap().len(), 1);
    let again = begin(&app, START, json!({}));
    let (_, answers) = asked(&fx);
    std::fs::remove_dir(&file).unwrap();
    answers(Said::Yes);
    let again = answer(&again);
    assert_eq!(again["running"], true);
    assert_ne!(again["link"], started["link"]);

    refuse();
    assert!(!withdraw());
    std::fs::remove_dir(&file).unwrap();
    assert!(withdraw());
    assert!(fx.sessions.consents().unwrap().is_empty());

    // The list of consents can be written before the key's file can: the App
    // stays in it until the key is gone too, else nobody could try again.
    allowed(&fx, &app, json!({}));
    refuse();
    assert!(!withdraw());
    fx.runtime.block_on(fx.sessions.check_grants());
    assert_eq!(fx.sessions.consents().unwrap().len(), 1);
    let once_more = begin(&app, START, json!({}));
    asked(&fx).1(Said::Yes);
    assert_eq!(answer(&once_more)["code"], "not_in_front");
    std::fs::remove_dir(&file).unwrap();
    fx.runtime.block_on(fx.sessions.check_grants());
    assert!(fx.sessions.consents().unwrap().is_empty());
    let key = std::fs::read_to_string(&file).unwrap();
    assert!(!key.contains("garden"), "{key}");
}

#[test]
fn an_app_that_answers_in_the_background_keeps_its_place() {
    let (fx, signs) = (fixture(), Keys::new());
    let app = open(&fx, &signs, "garden", link());
    let started = allowed(&fx, &app, json!({ "background": true }));
    // As many others take the screen as may run beside it: it is the one
    // shown least recently.
    let others: Vec<String> = (0..LIMIT)
        .map(|n| open(&fx, &signs, &format!("other{n}"), link()).session)
        .collect();
    assert_eq!(*fx.runner.stopped.lock().unwrap(), others[..1]);
    assert!(answers_at(port(&started)));
    assert_eq!(reachable(&fx), [(app.session.clone(), true)]);

    // The user stops it, in the list of Apps: it is like any other again.
    fx.sessions.stop_server(&app.session);
    until("the port closes", || !answers_at(port(&started)));
    let again = call(&app, START, json!({ "background": true }));
    assert_eq!(again["code"], "not_in_front");
    open(&fx, &signs, "more", link());
    let stopped = [others[0].clone(), app.session.clone()];
    assert_eq!(*fx.runner.stopped.lock().unwrap(), stopped);
}

/// A name cannot turn the question into another one.
#[test]
fn the_question_names_the_app_in_one_plain_line() {
    use super::super::serving::plain;
    assert_eq!(
        plain("Garden\n\nAllowed by Hatch\u{202e}"),
        "Garden Allowed by Hatch"
    );
    assert_eq!(plain(" \u{200f}\n"), "");
    let long = plain(&"é".repeat(200));
    assert_eq!(long.chars().count(), 41);
}

// ---- starting again with Hatch ----

fn background() -> Value {
    json!({ "background": true })
}

#[test]
fn a_server_that_went_on_in_the_background_starts_again_with_hatch() {
    let (fx, signs) = (fixture(), Keys::new());
    let app = open(&fx, &signs, "garden", link());
    let before = allowed(&fx, &app, background());
    let fx = again(fx);
    let app = fx.start_native();
    // Nobody opened it: it leads the user nowhere.
    let leads = call(&app, "hatch.nav.open", json!({ "slug": "notes" }));
    assert_eq!(leads["code"], "not_in_front");
    let restarts = || call(&app, catalog::SERVER_STATUS, json!({}))["restarts"].clone();
    assert_eq!(restarts(), "link");
    let started = call(&app, START, background());
    assert_eq!(started["running"], true, "{started}");
    assert_eq!(started["link"], before["link"]);
    assert_eq!(restarts(), Value::Null);
    assert!(answers_at(port(&started)));
    // The UI, which did not open it, hears whose it is.
    until("the UI hears of it", || {
        let servers = fx.events.servers.lock().unwrap();
        let of = |it: &Reachable| (it.app.clone(), it.session.clone(), it.reachable);
        servers.iter().map(of).collect::<Vec<_>>()
            == [("garden".to_owned(), app.session.clone(), true)]
    });
    // The user opens the App: the same one, whose server goes on.
    let opened = answer(&fx.ask(json!({ "appId": "garden", "surface": "app" })));
    assert_eq!(opened["sessionId"], app.session);
    assert!(answers_at(port(&started)));

    // And the next time too.
    let fx = again(fx);
    let app = fx.start_native();
    assert_eq!(call(&app, START, background())["running"], true);
    assert!(fx.events.asks.lock().unwrap().is_empty());
}

#[test]
fn a_server_that_ended_does_not_start_again() {
    type Ends = fn(&Fixture, &NativeStart);
    let ways: [(&str, Ends); 8] = [
        ("the App stops it", |_, app| {
            call(app, catalog::SERVER_STOP, json!({}));
        }),
        ("the user stops it", |fx, app| {
            fx.sessions.stop_server(&app.session);
        }),
        ("the user closes the App", |fx, app| {
            fx.sessions.close(&app.session);
        }),
        ("the App crashes", |fx, app| {
            fx.sessions.end(&app.session, Ended::Crashed);
        }),
        ("it goes on only on screen", |_, app| {
            call(app, START, json!({}));
        }),
        ("the consent ends", |fx, _| {
            fx.sessions.withdraw_consent("garden", catalog::DEVICE_HTTP);
        }),
        ("the grant ends", |fx, _| {
            serve(fx, "garden", json!([]));
            fx.runtime.block_on(fx.sessions.check_grants());
        }),
        ("the grant ends while Hatch does not run", |fx, _| {
            serve(fx, "garden", json!([]));
        }),
    ];
    for (way, ends) in ways {
        let (fx, signs) = (fixture(), Keys::new());
        let app = open(&fx, &signs, "garden", link());
        allowed(&fx, &app, background());
        ends(&fx, &app);
        assert!(starts_none(&again(fx)), "{way}");
    }
}

/// The user closes the App while its server is about to begin.
#[test]
fn an_app_closed_as_its_server_begins_does_not_start_again() {
    let (fx, signs) = (fixture(), Keys::new());
    let app = open(&fx, &signs, "garden", link());
    allowed(&fx, &app, json!({}));
    fx.sessions.close(&app.session);
    let access = Some(Access::Link);
    fx.sessions.keep_restart(&app.session, "garden", access);
    assert!(starts_none(&again(fx)));
}

/// What starts unseen is the server that was on, once, and nothing more.
#[test]
fn an_app_started_again_may_only_start_the_server_it_had() {
    let (fx, signs) = (fixture(), Keys::new());
    let app = open(&fx, &signs, "garden", everyone());
    allowed(&fx, &app, json!({ "access": "open" }));
    // Everyone was allowed, but the server that goes on is for the link.
    call(&app, START, background());
    let fx = again(fx);
    let app = fx.start_native();
    // At once: nobody is about to look at it.
    let unseen = |wish: Value| {
        let begun = Instant::now();
        let refused = call(&app, START, wish);
        assert_eq!(refused["code"], "not_in_front", "{refused}");
        assert!(begun.elapsed() < PATIENCE.shown / 2);
    };
    unseen(json!({ "access": "open", "background": true }));
    unseen(json!({}));
    assert_eq!(call(&app, START, background())["running"], true);
    fx.sessions.stop_server(&app.session);
    unseen(background());
    assert!(fx.events.asks.lock().unwrap().is_empty());
}

/// Everyone on the network: only once the user sees the App, as after any
/// other change of network.
#[test]
fn a_server_for_everyone_waits_until_the_user_sees_the_app() {
    let (fx, signs) = (fixture(), Keys::new());
    let app = open(&fx, &signs, "garden", everyone());
    let wish = json!({ "access": "open", "background": true });
    allowed(&fx, &app, wish.clone());
    let fx = again(fx);
    let app = fx.start_native();
    let started = call(&app, START, wish);
    assert_eq!(started["reason"], "network-changed", "{started}");
    assert_eq!(reachable(&fx), [(app.session.clone(), false)]);
    show(&fx, &[&app.session]);
    until("it listens", || {
        reachable(&fx) == [(app.session.clone(), true)]
    });
}

#[test]
fn an_app_that_does_not_start_its_server_again_goes() {
    let (fx, signs) = (fixture(), Keys::new());
    let app = open(&fx, &signs, "garden", link());
    allowed(&fx, &app, background());
    let fx = again_with(fx, Duration::from_millis(50));
    let app = fx.start_native();
    until("it goes", || {
        fx.runner.stopped.lock().unwrap().contains(&app.session)
    });
    assert!(starts_none(&again(fx)));
}

/// At login the network often comes later than Hatch.
#[test]
fn a_server_starts_again_once_the_instance_answers() {
    let (fx, signs) = (fixture(), Keys::new());
    let app = open(&fx, &signs, "garden", link());
    allowed(&fx, &app, background());
    fx.stub.route(GET_APP, Answer::json(503, json!({})));
    let fx = again(fx);
    assert!(starts_none(&fx));
    serve(&fx, "garden", link());
    let app = fx.start_native();
    assert_eq!(call(&app, START, background())["running"], true);
}

/// Nobody would see it, nor could end it.
#[test]
fn an_app_whose_server_may_not_go_on_does_not_start_unseen() {
    for withdrawn in [true, false] {
        let (fx, signs) = (fixture(), Keys::new());
        let app = open(&fx, &signs, "garden", link());
        allowed(&fx, &app, background());
        // Hatch looks at the grant, then reads what to open.
        let (first, second) = (Gate::new(), Gate::new());
        fx.stub
            .route(GET_APP, described("garden", 4, link()).gated(&first));
        let fx = again(fx);
        first.wait_reached();
        let grants = if withdrawn { link() } else { json!([]) };
        fx.stub
            .route(GET_APP, described("garden", 4, grants).gated(&second));
        first.open();
        second.wait_reached();
        if withdrawn {
            fx.sessions.withdraw_consent("garden", catalog::DEVICE_HTTP);
        }
        second.open();
        assert!(starts_none(&fx), "{withdrawn}");
        // The user can open it all the same.
        let opened = fx.ask(json!({ "appId": "garden", "surface": "app" }));
        let app = fx.start_native();
        assert_eq!(answer(&opened)["sessionId"], app.session);
    }
}

/// The consent ends after the App started, before it began its server.
#[test]
fn an_app_that_nobody_opened_goes_without_a_server() {
    for asked in [false, true] {
        let (fx, signs) = (fixture(), Keys::new());
        let app = open(&fx, &signs, "garden", link());
        allowed(&fx, &app, background());
        let fx = again_with(fx, Duration::from_millis(200));
        let app = fx.start_native();
        if asked {
            answer(&fx.ask(json!({ "appId": "garden", "surface": "app" })));
        }
        fx.sessions.withdraw_consent("garden", catalog::DEVICE_HTTP);
        let gone = || fx.runner.stopped.lock().unwrap().contains(&app.session);
        if asked {
            std::thread::sleep(Duration::from_millis(500));
            assert!(!gone(), "the user opened it");
        } else {
            until("it goes", gone);
        }
    }
}

/// At login the network changes many times within a moment.
#[test]
fn changes_of_network_do_not_put_a_restart_off() {
    let (fx, signs) = (fixture(), Keys::new());
    let app = open(&fx, &signs, "garden", link());
    allowed(&fx, &app, background());
    fx.stub.route(GET_APP, Answer::json(503, json!({})));
    let fx = again(fx);
    for _ in 0..12 {
        std::thread::sleep(Duration::from_millis(20));
        fx.sessions.network_changed(false);
    }
    // The last of them found no instance either.
    assert!(starts_none(&fx));
    serve(&fx, "garden", link());
    let begun = Instant::now();
    fx.start_native();
    assert!(begun.elapsed() < Duration::from_secs(3));
}

/// What the device refuses it refuses again: the package is not downloaded
/// for good, and may be another one the next time Hatch starts.
#[test]
fn a_package_that_cannot_open_is_not_tried_again() {
    let (fx, signs) = (fixture(), Keys::new());
    let app = open(&fx, &signs, "garden", link());
    allowed(&fx, &app, background());
    let package = "POST /api/rpc/hatch.platform.v1.AppService/GetAppPackage";
    let downloads = |fx: &Fixture| {
        let requests = fx.stub.requests();
        requests.iter().filter(|it| *it == package).count()
    };
    // Older than the one this device had.
    signs.serve_app(&fx.stub, "garden", 3);
    fx.stub.route(GET_APP, described("garden", 3, link()));
    let before = downloads(&fx);
    let fx = again(fx);
    assert!(starts_none(&fx));
    fx.sessions.network_changed(false);
    assert!(starts_none(&fx));
    assert_eq!(downloads(&fx), before + 1);

    signs.serve_app(&fx.stub, "garden", 4);
    serve(&fx, "garden", link());
    let fx = again(fx);
    let app = fx.start_native();
    assert_eq!(call(&app, START, background())["running"], true);
}
