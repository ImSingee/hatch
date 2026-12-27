//! What Hatch lets in, before an App sees anything of it, and what it lets
//! out of the App's answer (`docs/device-http.md`): no network and no state,
//! so that every rule is a function of the request.

use super::{COOKIES, DeviceAnswer};
use crate::apps::catalog::Params;
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use hyper::header::{
    AUTHORIZATION, CONTENT_LENGTH, COOKIE, HOST, HeaderName, HeaderValue, ORIGIN, REFERER,
    SET_COOKIE, TRANSFER_ENCODING,
};
use hyper::http::request::Parts;
use hyper::{HeaderMap, Method, StatusCode};
use serde_json::{Map, Value};
use std::net::SocketAddrV4;
use subtle::ConstantTimeEq;

/// The largest body of a request, and of an App's answer.
pub const MAX_BODY: u64 = 1024 * 1024;
pub const MAX_ANSWER: usize = 4 * 1024 * 1024;

/// The query parameter with the key. It is Hatch's, whoever may ask.
pub(super) const KEY: &str = "key";
/// How long a browser that had the link gets in without it: a year.
const COOKIE_AGE: u32 = 365 * 24 * 60 * 60;

/// Headers about one connection, which is Hatch's and not the App's.
const HOP_BY_HOP: [&str; 9] = [
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "proxy-connection",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
];

/// Who may reach a server; the later one allows more.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Access {
    /// Who has the key.
    Link,
    /// Everyone on the network.
    Open,
}

impl Access {
    /// What the user consents to with it. Who opens a server to everyone
    /// may also give it a key.
    pub fn consent(self) -> Params {
        let values: &[&str] = match self {
            Self::Link => &["link"],
            Self::Open => &["link", "open"],
        };
        let values = values.iter().map(|value| (*value).to_owned()).collect();
        Params::from([("access".to_owned(), values)])
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Link => "link",
            Self::Open => "open",
        }
    }

    pub fn read(value: &str) -> Option<Self> {
        match value {
            "link" => Some(Self::Link),
            "open" => Some(Self::Open),
            _ => None,
        }
    }
}

/// 128 random bits, as text that needs no escape in an address.
pub fn new_key() -> String {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).expect("the system has randomness");
    URL_SAFE_NO_PAD.encode(bytes)
}

/// Compared in a time that says nothing of where they differ.
fn is_key(given: impl AsRef<[u8]>, key: &str) -> bool {
    given.as_ref().ct_eq(key.as_bytes()).into()
}

/// The request as the App hears of it, without its body.
#[derive(Debug, PartialEq)]
pub struct Let {
    pub query: String,
    pub headers: Map<String, Value>,
    /// The length its body has at most.
    pub body: u64,
}

#[derive(Debug, PartialEq)]
pub enum Judged {
    In(Let),
    /// A browser that had the key in the address: it keeps the key in a
    /// cookie, and goes on at the address without it.
    Remember {
        location: String,
        cookie: String,
    },
}

/// The only value of header `name`; an error when it is there twice or is no
/// text.
fn one<'a>(headers: &'a HeaderMap, name: &HeaderName) -> Result<Option<&'a str>, StatusCode> {
    let mut values = headers.get_all(name).iter();
    let first = values.next();
    if values.next().is_some() {
        return Err(StatusCode::BAD_REQUEST);
    }
    first
        .map(|value| value.to_str().map_err(|_| StatusCode::BAD_REQUEST))
        .transpose()
}

/// Judges the request `parts`, which came to the server's address `at`.
pub fn judge(
    parts: &Parts,
    at: SocketAddrV4,
    access: Access,
    key: &str,
) -> Result<Judged, StatusCode> {
    let Parts {
        method,
        uri,
        headers,
        ..
    } = parts;
    // Only `GET /path`: neither a proxy's `GET http://…` nor a tunnel.
    if uri.scheme().is_some()
        || uri.authority().is_some()
        || !uri.path().starts_with('/')
        || matches!(*method, Method::CONNECT | Method::TRACE)
    {
        return Err(StatusCode::BAD_REQUEST);
    }
    // A name someone points at this device is not the device's: a page of
    // theirs would read the answers as its own (DNS rebinding).
    let host = one(headers, &HOST)?.ok_or(StatusCode::BAD_REQUEST)?;
    if host != at.to_string() {
        return Err(StatusCode::MISDIRECTED_REQUEST);
    }
    let own = format!("http://{at}");
    let mut origins = headers.get_all(ORIGIN).iter();
    if origins.any(|origin| origin.as_bytes() != own.as_bytes()) {
        return Err(StatusCode::FORBIDDEN);
    }

    let query = uri.query().unwrap_or_default();
    let (keys, rest): (Vec<&str>, Vec<&str>) = query
        .split('&')
        .filter(|pair| !pair.is_empty())
        .partition(|pair| pair.split_once('=').map_or(*pair, |(name, _)| name) == KEY);
    let in_query = keys
        .iter()
        .filter_map(|pair| pair.split_once('='))
        .any(|(_, given)| is_key(given, key));
    if access == Access::Link {
        let own_cookie = cookie_name(at.port());
        let in_cookie = || {
            let own = |cookie: &[u8]| {
                let given = cookie.strip_prefix(own_cookie.as_bytes())?;
                Some(is_key(given.strip_prefix(b"=")?, key))
            };
            cookies(headers).any(|cookie| own(cookie) == Some(true))
        };
        let in_header = || {
            headers
                .get_all(AUTHORIZATION)
                .iter()
                .any(|value| is_bearer(value, key))
        };
        if !(in_query || in_cookie() || in_header()) {
            return Err(StatusCode::UNAUTHORIZED);
        }
    }
    let rest = rest.join("&");
    if access == Access::Link && in_query && *method == Method::GET && shows_pages(headers) {
        let query = if rest.is_empty() {
            String::new()
        } else {
            format!("?{rest}")
        };
        return Ok(Judged::Remember {
            // Whole: a path that begins with `//` would name another host.
            location: format!("{own}{}{query}", uri.path()),
            cookie: format!(
                "{}={key}; Path=/; Max-Age={COOKIE_AGE}; HttpOnly; SameSite=Lax",
                cookie_name(at.port())
            ),
        });
    }
    // Two rules for the end of a body are one too many: only a length.
    if headers.contains_key(TRANSFER_ENCODING) {
        return Err(StatusCode::LENGTH_REQUIRED);
    }
    let body = match one(headers, &CONTENT_LENGTH)? {
        Some(length) => length.parse().map_err(|_| StatusCode::BAD_REQUEST)?,
        None => 0,
    };
    if body > MAX_BODY {
        return Err(StatusCode::PAYLOAD_TOO_LARGE);
    }
    Ok(Judged::In(Let {
        query: rest,
        headers: heard(headers, key, at.port()),
        body,
    }))
}

/// The cookie with the key: cookies go to every port of a host, so each
/// server's has its own name.
fn cookie_name(port: u16) -> String {
    format!("{COOKIES}{port}")
}

/// What the names of the App's cookies start with in a browser. Without it
/// the App would hear those of other servers on this device, and give them
/// its own.
fn app_cookies(port: u16) -> String {
    format!("{COOKIES}{port}-")
}

/// Gives the cookies an App sets the names they have in a browser. One
/// without a name is none.
pub fn name_cookies(headers: &mut HeaderMap, port: u16) {
    let given: Vec<HeaderValue> = headers.get_all(SET_COOKIE).iter().cloned().collect();
    headers.remove(SET_COOKIE);
    for cookie in given {
        let cookie = cookie.as_bytes().trim_ascii_start();
        let end = cookie.iter().position(|byte| b"=;".contains(byte));
        if end.is_some_and(|end| end > 0 && cookie[end] == b'=') {
            let named = [app_cookies(port).as_bytes(), cookie].concat();
            let named = HeaderValue::from_bytes(&named).expect("two parts that are values");
            headers.append(SET_COOKIE, named);
        }
    }
}

/// As bytes: a page may have set one that is not ASCII, and a browser sends
/// them all in one line.
fn cookies(headers: &HeaderMap) -> impl Iterator<Item = &[u8]> {
    headers
        .get_all(COOKIE)
        .iter()
        .flat_map(|value| value.as_bytes().split(|byte| *byte == b';'))
        .map(<[u8]>::trim_ascii)
        .filter(|cookie| !cookie.is_empty())
}

fn is_bearer(value: &HeaderValue, key: &str) -> bool {
    value
        .to_str()
        .ok()
        .and_then(|value| value.split_once(' '))
        .is_some_and(|(scheme, given)| {
            scheme.eq_ignore_ascii_case("bearer") && is_key(given.trim(), key)
        })
}

/// A browser that opens an address asks for a page; one that loads a picture
/// or runs a script does not, nor does a command line tool.
fn shows_pages(headers: &HeaderMap) -> bool {
    headers
        .get(hyper::header::ACCEPT)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.contains("text/html"))
}

/// The headers the App hears: by name in small letters, without those of the
/// connection, without what let the sender in, and without the cookies of
/// other servers.
fn heard(headers: &HeaderMap, key: &str, port: u16) -> Map<String, Value> {
    let mut found = Map::new();
    for name in headers.keys() {
        if HOP_BY_HOP.contains(&name.as_str()) || *name == COOKIE {
            continue;
        }
        let values: Vec<String> = headers
            .get_all(name)
            .iter()
            .filter(|value| *name != AUTHORIZATION || !is_bearer(value, key))
            .map(|value| String::from_utf8_lossy(value.as_bytes()).into_owned())
            .filter(|value| *name != REFERER || !value.contains(key))
            .collect();
        if !values.is_empty() {
            found.insert(name.as_str().to_owned(), values.join(", ").into());
        }
    }
    let own = app_cookies(port);
    let kept: Vec<_> = cookies(headers)
        .filter_map(|cookie| cookie.strip_prefix(own.as_bytes()))
        .map(String::from_utf8_lossy)
        .collect();
    if !kept.is_empty() {
        found.insert(COOKIE.as_str().to_owned(), kept.join("; ").into());
    }
    found
}

/// The headers of the App's answer that Hatch passes on, and its own; an
/// error says which one is none.
pub fn told(given: &Map<String, Value>) -> Result<HeaderMap, String> {
    let mut headers = HeaderMap::new();
    for (name, value) in given {
        let wrong = || format!("{name:?} is no header with text or a list of texts.");
        let known = HeaderName::try_from(name.as_str()).map_err(|_| wrong())?;
        let values = match value {
            Value::Array(values) => values.iter().collect(),
            value => vec![value],
        };
        for value in values {
            let text = value.as_str().ok_or_else(wrong)?;
            let value = HeaderValue::from_str(text).map_err(|_| wrong())?;
            if !is_hatchs(&known) {
                headers.append(&known, value);
            }
        }
    }
    // Pages here have the server's address and no more: the App's pages may
    // need it, other sites do not. (`no-referrer` would send their forms
    // with `Origin: null`, which is refused.)
    let same = HeaderValue::from_static("same-origin");
    headers.insert(hyper::header::REFERRER_POLICY, same);
    // Else a page elsewhere could lay itself over the App's, and have the
    // user press what they do not see. A browser goes by the policy alone
    // where that says who may.
    let policies = headers.get_all(hyper::header::CONTENT_SECURITY_POLICY);
    if !policies.iter().any(names_frames) {
        headers
            .entry(hyper::header::X_FRAME_OPTIONS)
            .or_insert(HeaderValue::from_static("SAMEORIGIN"));
    }
    Ok(headers)
}

/// Whether a policy, or one of several, says who may show the page in a
/// frame.
fn names_frames(policies: &HeaderValue) -> bool {
    let directives = policies.as_bytes().split(|byte| b",;".contains(byte));
    directives
        .filter_map(|directive| {
            let mut words = directive.split(u8::is_ascii_whitespace);
            words.find(|word| !word.is_empty())
        })
        .any(|name| name.eq_ignore_ascii_case(b"frame-ancestors"))
}

/// Whether the header is one that only Hatch sets, or nobody.
fn is_hatchs(name: &HeaderName) -> bool {
    HOP_BY_HOP.contains(&name.as_str())
        || *name == CONTENT_LENGTH
        || name.as_str().starts_with("access-control-")
}

impl DeviceAnswer {
    /// Reads `respond`'s arguments; an error says what is wrong with them.
    pub fn read(input: &Map<String, Value>) -> Result<Self, String> {
        let status = input
            .get("status")
            .and_then(Value::as_u64)
            .and_then(|status| u16::try_from(status).ok())
            .filter(|status| (200..=599).contains(status))
            .and_then(|status| StatusCode::from_u16(status).ok())
            .ok_or("The status of an answer is a number from 200 to 599.")?;
        let headers = match input.get("headers") {
            None | Some(Value::Null) => told(&Map::new())?,
            Some(Value::Object(headers)) => told(headers)?,
            Some(_) => return Err("The headers of an answer are an object.".into()),
        };
        let body = match input.get("body") {
            None | Some(Value::Null) => "",
            Some(Value::String(body)) => body,
            Some(_) => return Err("The body of an answer is a text.".into()),
        };
        let body = match input.get("encoding").and_then(Value::as_str) {
            None | Some("utf8") => body.as_bytes().to_vec(),
            Some("base64") => base64::engine::general_purpose::STANDARD
                .decode(body)
                .map_err(|_| "The body of the answer is no base64.")?,
            Some(_) => return Err("A body is encoded as utf8 or base64.".into()),
        };
        if body.len() > MAX_ANSWER {
            let most = MAX_ANSWER / 1024 / 1024;
            return Err(format!("An answer is at most {most} MiB."));
        }
        Ok(Self {
            status,
            headers,
            body,
        })
    }
}
