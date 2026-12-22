//! The central server's answers, checked with the vectors every client shares
//! (`packages/hatch-platform-ui/announcement-vectors.json`), and what a feed
//! makes of them over time.

use super::*;
use crate::test_server::{Gate, Reply, Request, StubInstance};
use ed25519_dalek::{Signer as _, SigningKey};

const MINUTE: u64 = 60 * 1000;
const HOUR: u64 = 60 * MINUTE;
const DAY: u64 = 24 * HOUR;
const START: u64 = 1_797_897_600_000;

const APP: Client = Client {
    name: "macos",
    version: "0.1.0",
    build: "4",
    channel: "stable",
    os_version: "15.2",
};

fn vectors() -> Value {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../../packages/hatch-platform-ui/announcement-vectors.json"
    );
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn vector_keys(vectors: &Value) -> String {
    let keys = vectors["keys"].as_array().unwrap().iter();
    let keys: Vec<_> = keys.map(|k| k["public_key"].as_str().unwrap()).collect();
    keys.join(" ")
}

#[test]
fn reads_every_answer_as_the_vectors_say() {
    let vectors = vectors();
    let server = CentralServer::new("https://central.example", &vector_keys(&vectors), false);
    let server = server.unwrap().unwrap();
    for key in vectors["keys"].as_array().unwrap() {
        assert!(server.keys.contains_key(key["id"].as_str().unwrap()));
    }
    let cases = vectors["cases"].as_array().unwrap();
    assert!(cases.len() > 60);
    for case in cases {
        let name = &case["name"];
        let mut body = case["body"].as_str().unwrap().as_bytes().to_vec();
        if let Some(size) = case["pad_to"].as_u64() {
            body.resize(size as usize, b' ');
        }
        let now = case["now"].as_u64().unwrap();
        let newest = case["newest"].as_u64().unwrap_or(0);
        let client = vectors["client"].as_str().unwrap();
        match Payload::read(&body, client, &server, now, newest) {
            Err(refusal) => assert_eq!(case["refused"], refusal.name(), "{name}"),
            Ok(payload) => {
                let accepted = &case["accepted"];
                assert_eq!(accepted["issued_at"], payload.issued_at, "{name}");
                assert_eq!(
                    accepted["poll_after_s"],
                    payload.poll_after / 1000,
                    "{name}"
                );
                assert_eq!(accepted["shown"], Value::from(payload.shown(now)), "{name}");
            }
        }
    }
}

#[test]
fn actions_open_web_pages_only() {
    for link in vectors()["links"].as_array().unwrap() {
        let url = link["url"].as_str().unwrap();
        assert_eq!(link["opens"], is_web_link(url), "{url}");
    }
}

#[test]
fn tells_the_server_only_what_the_protocol_names() {
    let vectors = vectors();
    for request in vectors["requests"].as_array().unwrap() {
        let field = |name: &str| request[name].as_str().unwrap();
        let url = format!("{}/", field("server"));
        let server = CentralServer::new(&url, &vector_keys(&vectors), false);
        let client = Client {
            name: field("client"),
            version: field("version"),
            build: field("build"),
            channel: field("channel"),
            os_version: field("os_version"),
        };
        assert_eq!(server.unwrap().unwrap().address(&client), field("url"));
    }
}

#[test]
fn a_build_without_a_server_or_a_key_asks_nobody_and_a_mistake_is_told() {
    let key = public_key();
    let new = |url: &str, keys: &str, development| {
        CentralServer::new(url, keys, development).map(|server| server.is_some())
    };
    assert_eq!(new("https://central.example", &key, false), Ok(true));
    assert_eq!(new("", &key, false), Ok(false));
    assert_eq!(new("https://central.example", " ", false), Ok(false));
    assert_eq!(new("http://127.0.0.1:4000", &key, true), Ok(true));
    for (url, development) in [
        ("http://127.0.0.1:4000", false),
        ("http://central.example", true),
        ("https://user@central.example", false),
        ("https://central.example?a=b", false),
        ("central.example", false),
    ] {
        assert!(new(url, &key, development).is_err(), "{url}");
    }
    assert!(new("https://central.example", "AAAA", false).is_err());
    assert!(new("https://central.example", &format!("{key} AAAA"), false).is_err());
}

// ---- A server for tests ----

fn signing_key() -> SigningKey {
    SigningKey::from_bytes(&[7; 32])
}

pub(crate) fn public_key() -> String {
    BASE64.encode(signing_key().verifying_key().as_bytes())
}

/// An announcement that shows from `starts_at` until `ends_at`.
pub(crate) fn entry(id: &str, starts_at: u64, ends_at: u64) -> Value {
    json!({
        "id": id,
        "severity": "critical",
        "title": { "en": id },
        "body": { "en": "Text" },
        "starts_at": starts_at,
        "ends_at": ends_at,
    })
}

fn lasting(id: &str) -> Value {
    entry(id, 0, 100_000_000_000_000)
}

/// A signed answer for `client`, asked for again an hour later.
pub(crate) fn signed(client: &str, entries: &[Value], issued_at: u64, expires_at: u64) -> Vec<u8> {
    let payload = json!({
        "v": 1,
        "client": client,
        "issued_at": issued_at,
        "expires_at": expires_at,
        "poll_after_s": 3600,
        "announcements": entries,
    });
    let payload = payload.to_string().into_bytes();
    let key = signing_key();
    let signature = key.sign(&[CONTEXT, &payload].concat());
    let envelope = json!({
        "payload": BASE64.encode(&payload),
        "signatures": [{
            "key": key_id(&key.verifying_key()),
            "sig": BASE64.encode(signature.to_bytes()),
        }],
    });
    envelope.to_string().into_bytes()
}

fn status(status: u16, body: Vec<u8>) -> Answer {
    Answer {
        status,
        etag: Some("\"1\"".into()),
        body,
        conditional: false,
    }
}

fn answer(entries: &[Value], now: u64) -> Answer {
    status(200, signed("macos", entries, now, now + 30 * DAY))
}

fn not_modified() -> Answer {
    Answer {
        conditional: true,
        ..status(304, Vec::new())
    }
}

fn feed_of(url: &str, version: &str, kept: Option<&[u8]>, now: u64) -> Feed {
    let server = CentralServer::new(url, &public_key(), false)
        .unwrap()
        .unwrap();
    Feed::new(server, &Client { version, ..APP }, kept, now)
}

fn feed(kept: Option<&[u8]>, now: u64) -> Feed {
    feed_of("https://central.example", "0.1.0", kept, now)
}

/// The ids that show at `now`.
fn ids(feed: &mut Feed, now: u64) -> Vec<String> {
    feed.refresh(now);
    let event = feed.event();
    let shown = event["announcements"].as_array().unwrap().iter();
    shown
        .map(|a| a["id"].as_str().unwrap().to_owned())
        .collect()
}

// ---- Over time ----

#[test]
fn only_a_signed_answer_withdraws_what_shows() {
    let mut feed = feed(None, START);
    assert!(feed.due_at(START) <= START);
    feed.take(Ok(answer(&[lasting("a")], START)), START)
        .unwrap();
    assert_eq!(ids(&mut feed, START), ["a"]);
    assert_eq!(feed.due_at(START), START + HOUR);
    assert_eq!(feed.etag(START).as_deref(), Some("\"1\""));

    let mut now = START + HOUR;
    feed.take(Ok(not_modified()), now).unwrap();
    assert_eq!(feed.due_at(now), now + HOUR);
    // Neither a page in its place, an old answer, an error whatever its body
    // says, nor a 304 nobody asked for.
    now += HOUR;
    for refused in [
        status(200, b"[]".to_vec()),
        answer(&[], START - DAY),
        status(500, answer(&[], now).body),
        status(302, answer(&[], now).body),
        status(304, Vec::new()),
    ] {
        assert!(feed.take(Ok(refused), now).is_err());
        assert_eq!(ids(&mut feed, now), ["a"]);
    }
    feed.take(Ok(answer(&[], now)), now).unwrap();
    assert!(ids(&mut feed, now).is_empty());
    assert_eq!(feed.due_at(now), now + HOUR);
}

#[test]
fn follows_the_clock_without_an_answer() {
    let entries = [
        entry("a", 0, START + 10 * MINUTE),
        entry("b", START + 5 * MINUTE, START + DAY),
    ];
    let mut feed = feed(None, START);
    let body = signed("macos", &entries, START, START + 20 * MINUTE);
    feed.take(Ok(status(200, body)), START).unwrap();
    let mut now = START;
    let mut seen = vec![ids(&mut feed, now)];
    while let Some(next) = feed.next_change(now) {
        assert!(!feed.refresh(next - 1));
        assert!(feed.refresh(next));
        now = next;
        seen.push(ids(&mut feed, now));
    }
    // It expires: nothing of it shows, whatever its end.
    assert_eq!(now, START + 20 * MINUTE);
    assert_eq!(seen, [vec!["a"], vec!["a", "b"], vec!["b"], vec![]]);
    // The next request asks for a whole one: a 304 would bring nothing back.
    assert_eq!(feed.etag(now), None);
    assert_eq!(feed.due_at(now), START + HOUR);
}

#[test]
fn waits_longer_after_each_failure_and_not_for_a_clock_that_went_back() {
    let mut feed = feed(None, START);
    let mut now = START;
    let mut waits = Vec::new();
    for _ in 0..11 {
        assert!(feed.take(Err("offline".into()), now).is_err());
        waits.push((feed.due_at(now) - now) / MINUTE);
        now = feed.due_at(now);
    }
    assert_eq!(waits, [1, 2, 4, 8, 16, 32, 64, 128, 256, 360, 360]);
    assert!(feed.due_at(START - DAY) <= START - DAY);

    feed.take(Ok(answer(&[], now)), now).unwrap();
    assert_eq!(feed.due_at(now), now + HOUR);
    assert!(feed.due_at(now - DAY) <= now - DAY);
}

#[test]
fn keeps_the_answer_for_the_next_launch_until_the_app_is_updated() {
    let url = "https://central.example";
    let kept = feed(None, START).take(Ok(answer(&[lasting("a")], START)), START);
    let kept = kept.unwrap();

    // Shown at once, and nobody is asked before the hour is over.
    let now = START + MINUTE;
    let mut again = feed(Some(&kept), now);
    assert_eq!(ids(&mut again, now), ["a"]);
    assert_eq!(again.due_at(now), START + HOUR);
    assert!(again.etag(now).is_some());

    // Another server's record counts for nothing, not even its age.
    let old = || Ok(answer(&[lasting("old")], START - DAY));
    let mut elsewhere = feed_of("https://other.example", "0.1.0", Some(&kept), now);
    assert!(ids(&mut elsewhere, now).is_empty());
    elsewhere.take(old(), now).unwrap();
    assert_eq!(ids(&mut elsewhere, now), ["old"]);

    // Updated: it asks at once and as if for the first time, but takes
    // nothing older than what it accepted before.
    let mut updated = feed_of(url, "0.2.0", Some(&kept), now);
    assert!(ids(&mut updated, now).is_empty());
    assert!(updated.due_at(now) <= now);
    assert_eq!(updated.etag(now), None);
    assert_eq!(updated.take(old(), now), Err("older".into()));
    updated.take(Ok(answer(&[lasting("b")], now)), now).unwrap();
    assert_eq!(ids(&mut updated, now), ["b"]);
}

#[test]
fn a_kept_answer_is_checked_again() {
    let body = signed("macos", &[lasting("a")], START, START + MINUTE);
    let kept = feed(None, START)
        .take(Ok(status(200, body)), START)
        .unwrap();
    let now = START + MINUTE;
    let mut expired = feed(Some(&kept), now);
    assert!(ids(&mut expired, now).is_empty());
    assert!(expired.due_at(now) <= now);
    assert_eq!(expired.etag(now), None);

    // Signed with a key the app no longer has.
    let other = SigningKey::from_bytes(&[8; 32]);
    let other = BASE64.encode(other.verifying_key().as_bytes());
    let server = CentralServer::new("https://central.example", &other, false);
    let mut rotated = Feed::new(server.unwrap().unwrap(), &APP, Some(&kept), START);
    assert!(ids(&mut rotated, START).is_empty());

    // A record that is no record.
    assert!(ids(&mut feed(Some(b"{}"), START), START).is_empty());
}

// ---- On the wire ----

const KEY: &str = "GET /v1/announcements";

fn asked(stub: &StubInstance, etag: Option<&str>, timeout: Duration) -> Result<Answer, String> {
    let server = CentralServer::new(&stub.origin(), &public_key(), true);
    let file = PathBuf::from("/nonexistent/announcements.json");
    let mut source = Announcements::new(server.unwrap().unwrap(), &APP, file).source;
    source.timeout = timeout;
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    runtime.block_on(source.ask(etag.map(str::to_owned)))
}

#[test]
fn a_request_says_nothing_but_its_address() {
    let stub = StubInstance::start();
    let reply = Reply::bytes(200, "application/json", b"{}".to_vec());
    stub.route(KEY, reply.with_header("etag", "\"2\""));
    let answer = asked(&stub, None, TIMEOUT).unwrap();
    assert_eq!((answer.status, answer.body), (200, b"{}".to_vec()));
    assert_eq!(answer.etag.as_deref(), Some("\"2\""));
    assert!(!answer.conditional);

    let sent = |stub: &StubInstance| {
        let Request { query, headers, .. } = stub.last(KEY).unwrap();
        assert_eq!(
            query,
            "client=macos&version=0.1.0&build=4&channel=stable&os_version=15.2"
        );
        let mut headers = headers;
        headers.retain(|(name, _)| name != "host");
        headers.sort();
        headers
    };
    let header = |name: &str, value: &str| (name.to_owned(), value.to_owned());
    let mut fixed = vec![
        header("accept", "application/json"),
        header("accept-language", "*"),
        header("user-agent", "Hatch"),
    ];
    assert_eq!(sent(&stub), fixed);

    stub.route(KEY, Reply::bytes(304, "application/json", Vec::new()));
    assert!(asked(&stub, Some("\"2\""), TIMEOUT).unwrap().conditional);
    fixed.insert(2, header("if-none-match", "\"2\""));
    assert_eq!(sent(&stub), fixed);
}

#[test]
fn a_redirect_is_not_followed_and_an_answer_without_an_end_is_given_up() {
    let stub = StubInstance::start();
    stub.route(KEY, Reply::redirect("/elsewhere"));
    assert_eq!(asked(&stub, None, TIMEOUT).unwrap().status, 302);
    assert_eq!(stub.requests(), [KEY]);

    let endless = Reply::bytes(200, "application/json", vec![b' '; 4096]).endless();
    stub.route(KEY, endless);
    let refused = asked(&stub, None, TIMEOUT).err();
    assert_eq!(refused.as_deref(), Some("too_large"));

    // Nor is one waited for that does not come.
    let gate = Gate::new();
    let late = Reply::bytes(200, "application/json", Vec::new());
    stub.route(KEY, late.gated(&gate));
    assert!(asked(&stub, None, Duration::from_millis(300)).is_err());
    gate.wait_reached();
    gate.open();
}
