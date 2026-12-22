//! What the central server announces to every user of the app
//! (`docs/central-server-protocol.md`, "Announcements"): the server the app
//! was built with, the checks an answer passes, what is kept of it, and when
//! to ask again. Who hears of it is the host's part
//! (`host/announcements.rs`).
//!
//! A [`Feed`] never reads the clock: every `now` is the caller's, in
//! milliseconds since the epoch.

use crate::instance::{direct_client, http_client};
use crate::origin::is_loopback;
use crate::strict_json::Json;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use ed25519_dalek::{Signature, VerifyingKey};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha2::{Digest as _, Sha256};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::time::Duration;
use url::Url;

/// The largest answer, in bytes.
const MAX_BODY: usize = 262_144;
/// The most announcements shown, and actions of one.
const MAX_SHOWN: usize = 8;
const MAX_ACTIONS: usize = 3;
/// How far ahead of this computer's clock an answer may be issued.
const MAX_AHEAD: u64 = 24 * 60 * 60 * 1000;
/// What a signature covers in front of the payload.
const CONTEXT: &[u8] = b"hatch.announcements.v1\n";
/// The wait after a failure, which doubles up to the longest.
const FIRST_RETRY: u64 = 60 * 1000;
const LONGEST_RETRY: u64 = 6 * 60 * 60 * 1000;
/// An answer as a whole, its body included.
const TIMEOUT: Duration = Duration::from_secs(15);

/// The central server this build asks, and the public keys its answers may
/// be signed with, both compiled in.
pub struct CentralServer {
    /// Without a trailing slash.
    url: String,
    /// By the id a signature names.
    keys: HashMap<String, VerifyingKey>,
}

/// What the app tells the server about itself, and nothing else.
#[derive(Debug, Clone, Copy)]
pub struct Client<'a> {
    /// `macos` or `windows`.
    pub name: &'a str,
    pub version: &'a str,
    pub build: &'a str,
    /// `stable` or `beta`.
    pub channel: &'a str,
    pub os_version: &'a str,
}

impl CentralServer {
    /// `keys` are base64, 32 bytes each, separated by spaces. `None` without
    /// a URL or without a key: there is nothing to ask, or nothing to
    /// believe.
    pub fn new(url: &str, keys: &str, development: bool) -> Result<Option<Self>, String> {
        if url.is_empty() || keys.trim().is_empty() {
            return Ok(None);
        }
        let parsed = Url::parse(url)
            .ok()
            .filter(|parsed| {
                parsed.scheme() == "https"
                    || (parsed.scheme() == "http" && development && is_loopback(url))
            })
            .filter(|parsed| {
                parsed.username().is_empty()
                    && parsed.password().is_none()
                    && parsed.query().is_none()
                    && parsed.fragment().is_none()
            })
            .ok_or_else(|| format!("{url:?} is not a server's address"))?;
        let keys = keys
            .split_whitespace()
            .map(|key| {
                let raw: Option<[u8; 32]> = BASE64.decode(key).ok().and_then(|k| k.try_into().ok());
                raw.and_then(|raw| VerifyingKey::from_bytes(&raw).ok())
                    .map(|key| (key_id(&key), key))
                    .ok_or_else(|| format!("{key:?} is not a public key"))
            })
            .collect::<Result<_, _>>()?;
        Ok(Some(Self {
            url: parsed.as_str().trim_end_matches('/').to_owned(),
            keys,
        }))
    }

    /// Where `client` asks, with everything it tells the server.
    fn address(&self, client: &Client) -> String {
        let query = [
            ("client", client.name),
            ("version", client.version),
            ("build", client.build),
            ("channel", client.channel),
            ("os_version", client.os_version),
        ]
        .map(|(name, value)| format!("{name}={}", parameter(value)));
        format!("{}/v1/announcements?{}", self.url, query.join("&"))
    }
}

/// The first 8 bytes of the key's SHA-256, in hexadecimal.
fn key_id(key: &VerifyingKey) -> String {
    Sha256::digest(key.as_bytes())[..8]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// At most 64 characters of `A-Z a-z 0-9 . + - _`; any other is `_`.
fn parameter(value: &str) -> String {
    let mut out = String::new();
    for c in value.chars().take(64) {
        match c {
            '+' => out.push_str("%2B"),
            '.' | '-' | '_' => out.push(c),
            c if c.is_ascii_alphanumeric() => out.push(c),
            _ => out.push('_'),
        }
    }
    out
}

/// Why an answer is refused, in the order the checks run.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Refusal {
    TooLarge,
    Malformed,
    UnknownKey,
    BadSignature,
    Invalid,
    WrongClient,
    FromFuture,
    Expired,
    Older,
}

impl Refusal {
    /// Its name in the protocol.
    fn name(self) -> &'static str {
        match self {
            Refusal::TooLarge => "too_large",
            Refusal::Malformed => "malformed",
            Refusal::UnknownKey => "unknown_key",
            Refusal::BadSignature => "bad_signature",
            Refusal::Invalid => "invalid",
            Refusal::WrongClient => "wrong_client",
            Refusal::FromFuture => "from_future",
            Refusal::Expired => "expired",
            Refusal::Older => "older",
        }
    }
}

struct Announcement {
    id: String,
    critical: bool,
    /// It shows from `starts_at` until just before `ends_at`.
    starts_at: u64,
    ends_at: u64,
    /// As the platform UI reads it (contract 1.9).
    entry: Value,
}

/// An answer that passed every check.
struct Payload {
    issued_at: u64,
    expires_at: u64,
    poll_after: u64,
    announcements: Vec<Announcement>,
}

impl Payload {
    /// Reads an answer for the client named `client`. `newest` is the newest
    /// `issued_at` accepted from this server before.
    fn read(
        body: &[u8],
        client: &str,
        server: &CentralServer,
        now: u64,
        newest: u64,
    ) -> Result<Self, Refusal> {
        if body.len() > MAX_BODY {
            return Err(Refusal::TooLarge);
        }
        let (payload, signatures) = envelope(body).ok_or(Refusal::Malformed)?;
        let known: Vec<_> = signatures
            .iter()
            .filter_map(|(id, signature)| Some((server.keys.get(id)?, signature)))
            .collect();
        if known.is_empty() {
            return Err(Refusal::UnknownKey);
        }
        let covered = [CONTEXT, &payload].concat();
        if !known
            .iter()
            .any(|(key, signature)| key.verify_strict(&covered, signature).is_ok())
        {
            return Err(Refusal::BadSignature);
        }

        let json = Json::read(&payload).map_err(|_| Refusal::Invalid)?;
        let (named, read) = Self::parse(&json).ok_or(Refusal::Invalid)?;
        if named != client {
            return Err(Refusal::WrongClient);
        }
        if read.issued_at > now.saturating_add(MAX_AHEAD) {
            return Err(Refusal::FromFuture);
        }
        if now >= read.expires_at {
            return Err(Refusal::Expired);
        }
        if read.issued_at < newest {
            return Err(Refusal::Older);
        }
        Ok(read)
    }

    /// The payload and the client it is for.
    fn parse(json: &Json) -> Option<(&str, Self)> {
        if whole(json.get("v")?)? != 1 {
            return None;
        }
        let mut seen = HashSet::new();
        let payload = Self {
            issued_at: whole(json.get("issued_at")?)?,
            expires_at: whole(json.get("expires_at")?)?,
            poll_after: whole(json.get("poll_after_s")?)?.clamp(60, 86_400) * 1000,
            // One that breaks a rule is left out: the payload is signed, so
            // it is the server's mistake, and the others still matter.
            announcements: list(json.get("announcements")?)?
                .iter()
                .filter_map(Announcement::read)
                .filter(|announcement| seen.insert(announcement.id.clone()))
                .collect(),
        };
        Some((text(json.get("client")?)?, payload))
    }

    /// What shows at `now`: the critical ones first, otherwise in the
    /// server's order.
    fn shown(&self, now: u64) -> Vec<Value> {
        if now >= self.expires_at {
            return Vec::new();
        }
        let (critical, important): (Vec<_>, Vec<_>) = self
            .announcements
            .iter()
            .filter(|a| (a.starts_at..a.ends_at).contains(&now))
            .partition(|a| a.critical);
        critical
            .into_iter()
            .chain(important)
            .take(MAX_SHOWN)
            .map(|a| a.entry.clone())
            .collect()
    }

    /// When [`Self::shown`] next changes on its own.
    fn next_change(&self, now: u64) -> Option<u64> {
        self.announcements
            .iter()
            .flat_map(|a| [a.starts_at, a.ends_at])
            .chain([self.expires_at])
            .filter(|at| *at > now && *at <= self.expires_at)
            .min()
    }
}

/// A signature and the id of its key.
type Signed = (String, Signature);

/// The payload's bytes and the signatures.
fn envelope(body: &[u8]) -> Option<(Vec<u8>, Vec<Signed>)> {
    let json = Json::read(body).ok()?;
    let payload = BASE64.decode(text(json.get("payload")?)?).ok()?;
    let signatures = list(json.get("signatures")?)?;
    if !(1..=8).contains(&signatures.len()) {
        return None;
    }
    let signatures = signatures
        .iter()
        .map(|entry| {
            let key = text(entry.get("key")?)?;
            if key.len() != 16 || !key.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
                return None;
            }
            let signature = BASE64.decode(text(entry.get("sig")?)?).ok()?;
            Some((key.to_owned(), Signature::from_slice(&signature).ok()?))
        })
        .collect::<Option<_>>()?;
    Some((payload, signatures))
}

impl Announcement {
    /// `None` for one that breaks a rule.
    fn read(json: &Json) -> Option<Self> {
        let id = text(json.get("id")?).filter(|id| {
            (1..=100).contains(&id.len())
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        })?;
        let critical = text(json.get("severity")?)? == "critical";
        let title = words(json.get("title")?, 400, true)?;
        let body = words(json.get("body")?, 16_384, false)?;
        let actions: Vec<Value> = match json.get("actions") {
            None => Vec::new(),
            Some(actions) => list(actions)?
                .iter()
                .filter_map(|action| {
                    let label = words(action.get("label")?, 120, true)?;
                    let url = text(action.get("url")?).filter(|url| is_web_link(url))?;
                    Some(json!({ "label": label, "url": url }))
                })
                .take(MAX_ACTIONS)
                .collect(),
        };
        Some(Self {
            id: id.to_owned(),
            critical,
            starts_at: whole(json.get("starts_at")?)?,
            ends_at: whole(json.get("ends_at")?)?,
            entry: json!({
                "id": id,
                "severity": if critical { "critical" } else { "important" },
                "title": title,
                "body": body,
                "actions": actions,
            }),
        })
    }
}

/// Text by language, always with `en`; one entry that breaks a rule breaks
/// the whole.
fn words(json: &Json, max: usize, one_line: bool) -> Option<Map<String, Value>> {
    let members = json.members()?;
    if members.len() > 16 {
        return None;
    }
    let mut out = Map::new();
    for (language, value) in members {
        let value = text(value)?;
        if !is_language(language)
            || !(1..=max).contains(&value.len())
            || (one_line && value.bytes().any(|b| b < 0x20 || b == 0x7f))
        {
            return None;
        }
        out.insert(language.clone(), value.into());
    }
    out.contains_key("en").then_some(out)
}

/// `en`, `zh-CN`: letters, then parts of letters and digits.
fn is_language(tag: &str) -> bool {
    let mut parts = tag.split('-');
    let first = parts.next().unwrap_or_default();
    (2..=8).contains(&first.len())
        && first.bytes().all(|b| b.is_ascii_alphabetic())
        && parts.all(|part| {
            (1..=8).contains(&part.len()) && part.bytes().all(|b| b.is_ascii_alphanumeric())
        })
}

/// Whether an action may open `url`: a web page and nothing else, in
/// printable ASCII, without a user name in front of the host.
fn is_web_link(url: &str) -> bool {
    if url.len() > 2048 || !url.bytes().all(|b| matches!(b, 0x21..=0x7e) && b != b'\\') {
        return false;
    }
    let Some((scheme, rest)) = url.split_once("://") else {
        return false;
    };
    let host = rest.split(['/', '?', '#']).next().unwrap_or_default();
    ["https", "http"]
        .iter()
        .any(|s| scheme.eq_ignore_ascii_case(s))
        && !host.is_empty()
        && !host.contains('@')
}

fn text(json: &Json) -> Option<&str> {
    match json {
        Json::String(text) => Some(text),
        _ => None,
    }
}

fn list(json: &Json) -> Option<&[Json]> {
    match json {
        Json::Array(items) => Some(items),
        _ => None,
    }
}

/// A number written as 1 to 15 digits.
fn whole(json: &Json) -> Option<u64> {
    match json {
        Json::Number(digits)
            if digits.len() <= 15 && digits.bytes().all(|b| b.is_ascii_digit()) =>
        {
            digits.parse().ok()
        }
        _ => None,
    }
}

/// What is kept between launches. The address says which version of the app
/// and the system the answer was for.
#[derive(Clone, Serialize, Deserialize)]
struct Record {
    v: u32,
    server: String,
    address: String,
    /// The answer as it came, in base64.
    body: String,
    etag: Option<String>,
    answered_at: u64,
    /// The newest `issued_at` ever accepted from `server`.
    newest: u64,
}

/// What the server answered.
pub struct Answer {
    status: u16,
    etag: Option<String>,
    body: Vec<u8>,
    /// The request named what is kept, so a `304` says that it stands.
    conditional: bool,
}

/// What there is to show, and when to ask again.
pub struct Feed {
    server: CentralServer,
    client: String,
    address: String,
    record: Option<Record>,
    payload: Option<Payload>,
    /// When the last answer for `address` came.
    answered_at: Option<u64>,
    failures: u32,
    failed_at: u64,
    shown: Vec<Value>,
}

impl Feed {
    /// Starts from what an earlier run kept, if it passes every check again.
    fn new(server: CentralServer, client: &Client, kept: Option<&[u8]>, now: u64) -> Self {
        let mut feed = Self {
            address: server.address(client),
            client: client.name.to_owned(),
            record: None,
            payload: None,
            answered_at: None,
            failures: 0,
            failed_at: 0,
            shown: Vec::new(),
            server,
        };
        let record = kept
            .and_then(|kept| serde_json::from_slice::<Record>(kept).ok())
            .filter(|record| record.v == 1 && record.server == feed.server.url);
        let Some(record) = record else {
            return feed;
        };
        if record.address == feed.address
            && let Ok(body) = BASE64.decode(&record.body)
            && let Ok(payload) =
                Payload::read(&body, &feed.client, &feed.server, now, record.newest)
        {
            feed.payload = Some(payload);
            feed.answered_at = Some(record.answered_at);
        }
        // Also of an answer that no longer counts: nothing older is taken
        // after it.
        feed.record = Some(record);
        feed.refresh(now);
        feed
    }

    /// Brings [`Self::event`] up to `now`; whether it changed.
    pub fn refresh(&mut self, now: u64) -> bool {
        let shown = self.payload.as_ref().map(|payload| payload.shown(now));
        let shown = shown.unwrap_or_default();
        let changed = shown != self.shown;
        self.shown = shown;
        changed
    }

    /// `hatch.host.announcements.changed`'s payload.
    pub fn event(&self) -> Value {
        json!({ "announcements": self.shown })
    }

    /// When what shows next changes without an answer.
    pub fn next_change(&self, now: u64) -> Option<u64> {
        self.payload.as_ref()?.next_change(now)
    }

    /// When to ask next; `now` or before it: at once. A clock that went back
    /// would put that off for as long, so it asks at once too.
    pub fn due_at(&self, now: u64) -> u64 {
        if self.failures > 0 {
            let wait = FIRST_RETRY << (self.failures - 1).min(20);
            return if self.failed_at > now {
                now
            } else {
                self.failed_at + wait.min(LONGEST_RETRY)
            };
        }
        match (&self.payload, self.answered_at) {
            (Some(payload), Some(at)) if at <= now => at + payload.poll_after,
            _ => now,
        }
    }

    /// What the next request names as kept: nothing unless it still counts,
    /// or a `304` would leave nothing.
    pub fn etag(&self, now: u64) -> Option<String> {
        self.payload
            .as_ref()
            .filter(|payload| now < payload.expires_at)?;
        self.record.as_ref()?.etag.clone()
    }

    /// Takes what came of a request: what to keep, or why it was not taken,
    /// which changes nothing that shows.
    pub fn take(&mut self, answer: Result<Answer, String>, now: u64) -> Result<Vec<u8>, String> {
        let taken = answer.and_then(|answer| self.accept(answer, now));
        match &taken {
            Ok(_) => self.failures = 0,
            Err(_) => {
                self.failures += 1;
                self.failed_at = now;
            }
        }
        taken
    }

    fn accept(&mut self, answer: Answer, now: u64) -> Result<Vec<u8>, String> {
        let record = match (answer.status, &self.record) {
            (304, Some(kept)) if answer.conditional => Record {
                answered_at: now,
                ..kept.clone()
            },
            (200, kept) => {
                let newest = kept.as_ref().map_or(0, |kept| kept.newest);
                let payload = Payload::read(&answer.body, &self.client, &self.server, now, newest)
                    .map_err(|refusal| refusal.name().to_owned())?;
                let newest = payload.issued_at;
                self.payload = Some(payload);
                Record {
                    v: 1,
                    server: self.server.url.clone(),
                    address: self.address.clone(),
                    body: BASE64.encode(&answer.body),
                    etag: answer.etag.filter(|etag| {
                        (1..=256).contains(&etag.len())
                            && etag.bytes().all(|b| matches!(b, 0x20..=0x7e))
                    }),
                    answered_at: now,
                    newest,
                }
            }
            (status, _) => return Err(format!("HTTP {status}")),
        };
        self.answered_at = Some(now);
        let kept = serde_json::to_vec(&record).expect("the record serializes");
        self.record = Some(record);
        Ok(kept)
    }
}

/// How the app asks, and where it keeps the answer.
pub struct Source {
    http: reqwest::Client,
    address: String,
    pub(crate) file: PathBuf,
    /// [`TIMEOUT`], shorter in tests.
    pub(crate) timeout: Duration,
}

impl Source {
    /// Sends one request. It carries nothing but the address and fixed
    /// headers, and follows no redirect.
    pub(crate) async fn ask(&self, etag: Option<String>) -> Result<Answer, String> {
        let mut request = self
            .http
            .get(&self.address)
            .header("accept", "application/json")
            .header("accept-language", "*")
            .timeout(self.timeout);
        if let Some(etag) = &etag {
            request = request.header("if-none-match", etag);
        }
        let failed = |error: reqwest::Error| error.without_url().to_string();
        let mut response = request.send().await.map_err(failed)?;
        let mut body = Vec::new();
        if response.status() == 200 {
            while let Some(chunk) = response.chunk().await.map_err(failed)? {
                body.extend_from_slice(&chunk);
                if body.len() > MAX_BODY {
                    return Err(Refusal::TooLarge.name().into());
                }
            }
        }
        Ok(Answer {
            status: response.status().as_u16(),
            etag: response
                .headers()
                .get("etag")
                .and_then(|etag| etag.to_str().ok())
                .map(str::to_owned),
            body,
            conditional: etag.is_some(),
        })
    }
}

/// The announcements of `server`, with the last answer kept in `file`.
pub struct Announcements {
    pub(crate) feed: Feed,
    pub(crate) source: Source,
}

impl Announcements {
    pub fn new(server: CentralServer, client: &Client, file: PathBuf) -> Self {
        const USER_AGENT: &str = "Hatch";
        let kept = std::fs::read(&file).ok();
        let http = if is_loopback(&server.url) {
            direct_client(USER_AGENT)
        } else {
            http_client(USER_AGENT)
        };
        let feed = Feed::new(server, client, kept.as_deref(), crate::host::now_ms());
        let source = Source {
            http,
            address: feed.address.clone(),
            file,
            timeout: TIMEOUT,
        };
        Self { feed, source }
    }
}

#[cfg(test)]
pub(crate) mod tests;
