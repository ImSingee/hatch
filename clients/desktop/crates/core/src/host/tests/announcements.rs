//! The central server's announcements, from its answer to the platform UI.

use super::*;
use crate::announcements::tests::{entry, public_key, signed};
use crate::announcements::{Announcements, CentralServer, Client};
use crate::test_server::Request;

const KEY: &str = "GET /v1/announcements";
const MONTH: u64 = 30 * 24 * 60 * 60 * 1000;

struct Central {
    server: StubInstance,
    dir: tempfile::TempDir,
}

impl Central {
    fn new(entries: &[Value]) -> Self {
        let central = Self {
            server: StubInstance::start(),
            dir: tempfile::tempdir().unwrap(),
        };
        central.announce(entries);
        central
    }

    fn announce(&self, entries: &[Value]) {
        let now = now_ms();
        let body = signed("macos", entries, now, now + MONTH);
        self.server
            .route(KEY, Answer::bytes(200, "application/json", body));
    }

    fn serve(&self, fixture: &Fixture) {
        let server = CentralServer::new(&self.server.origin(), &public_key(), true);
        let client = Client {
            name: "macos",
            version: "0.1.0",
            build: "0.1.0",
            channel: "stable",
            os_version: "15.2",
        };
        let file = self.dir.path().join("announcements.json");
        let announcements = Announcements::new(server.unwrap().unwrap(), &client, file);
        fixture.host.serve_announcements(announcements);
    }

    fn request(&self) -> Option<Request> {
        self.server.last(KEY)
    }
}

fn hello(fixture: &Fixture, minor: u64) -> Value {
    let contract = json!({ "contract": { "major": 1, "minor": minor } });
    fixture.call(fixture.engine(), HELLO, contract).unwrap()
}

/// The ids each event of the running engine named.
fn heard(fixture: &Fixture) -> Vec<Vec<String>> {
    let engine = fixture.engine();
    let events = fixture.shell.sent(ANNOUNCEMENTS_CHANGED).into_iter();
    events
        .filter(|(to, _)| *to == engine)
        .map(|(_, event)| {
            let shown = event["announcements"].as_array().unwrap().iter();
            shown.map(|a| a["id"].as_str().unwrap().into()).collect()
        })
        .collect()
}

fn wait_heard(fixture: &Fixture, expected: &[&[&str]]) {
    fixture.wait_until("the announcements", |f| heard(f).len() >= expected.len());
    assert_eq!(heard(fixture), expected);
}

#[test]
fn every_engine_whose_ui_knows_them_hears_what_shows() {
    let central = Central::new(&[entry("a", 0, now_ms() + MONTH)]);
    let f = fixture_unlaunched(signed_in("https://a.example.com", "t1"));
    central.serve(&f);
    f.host.launch();
    let lists = |hello: Value| {
        let capabilities = hello["capabilities"].as_array().unwrap().clone();
        capabilities.contains(&json!("announcements"))
    };
    assert!(lists(hello(&f, 9)));
    // An answer that comes after `hello` is a change; one before it is not.
    f.wait_until("the announcement", |f| {
        heard(f).last().is_some_and(|shown| shown == &["a"])
    });

    f.call(f.engine(), INSTANCES_CHOOSE, Value::Null).unwrap();
    assert_eq!(f.shell.last_start().role, Role::Picker);
    assert!(lists(hello(&f, 9)));
    wait_heard(&f, &[&["a"]]);

    // An instance's package of an older contract.
    let old = fixture_unlaunched(|_| {});
    central.serve(&old);
    old.host.launch();
    hello(&old, 8);
    assert!(old.host.state().announced.engine.is_none());
    assert!(heard(&old).is_empty());

    // An app built without a server.
    assert!(!lists(hello(&fixture(), 9)));
}

#[test]
fn an_announcement_ends_by_the_clock_and_a_kept_one_shows_at_the_next_launch() {
    let ends = now_ms() + 3_000;
    let central = Central::new(&[entry("a", 0, ends), entry("b", 0, now_ms() + MONTH)]);
    let f = fixture_unlaunched(|_| {});
    central.serve(&f);
    f.host.launch();
    let file = central.dir.path().join("announcements.json");
    f.wait_until("the record", |_| file.exists());
    hello(&f, 9);
    // Without another answer. On a busy machine it may have ended before
    // `hello`.
    f.wait_until("the end of the first", |f| {
        heard(f).last().is_some_and(|shown| shown == &["b"])
    });
    assert!(now_ms() >= ends);
    assert_eq!(central.server.requests().len(), 1);
    drop(f);

    let again = fixture_unlaunched(|_| {});
    central.serve(&again);
    again.host.launch();
    hello(&again, 9);
    assert_eq!(heard(&again), [["b"]]);
    // It was asked for within the hour: nobody asks again.
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(central.server.requests().len(), 1);
}

#[test]
fn asks_only_while_the_window_is_in_view() {
    let central = Central::new(&[]);
    let f = fixture_unlaunched(|_| {});
    central.serve(&f);
    f.host.window_shown(false);
    f.host.launch();
    std::thread::sleep(Duration::from_millis(200));
    assert!(central.request().is_none());
    f.host.window_shown(true);
    f.wait_until("a request", |_| central.request().is_some());
}
