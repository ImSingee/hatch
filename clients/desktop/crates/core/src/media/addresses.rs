//! Where one App's player may go (`docs/media.md`, "Where the token goes"):
//! the App's own webhook with the session's token, and public `https:`
//! addresses without it. It decides on the finished URL, and again on that of
//! every redirect. The cases it is tested with are
//! `clients/phone-core/fixtures/media/addresses.json`.

use crate::apps::is_app_id;
use url::Url;

/// The most redirects one request follows.
const MAX_HOPS: u8 = 5;

/// A request the player may make: the URL that was checked, which is the one
/// to request, and whether the session's token goes with it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MediaRequest {
    pub url: Url,
    pub token: bool,
    /// How many redirects led here.
    hops: u8,
}

/// What an address of an App is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Use {
    Path,
    Url,
    Artwork,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MediaAddresses {
    origin: Url,
    webhook: String,
}

impl MediaAddresses {
    /// `origin` is the instance's, as the host writes it. `None` for an id
    /// that is not a plain App id (it becomes a URL segment).
    pub fn new(origin: &str, app_id: &str) -> Option<Self> {
        let origin = Url::parse(origin).ok().filter(Url::has_host)?;
        is_app_id(app_id).then(|| Self {
            origin,
            webhook: format!("/api/app/{app_id}/hook"),
        })
    }

    /// The first request for an address the App gave; `None` when it is
    /// refused.
    pub fn request(&self, address: &str, usage: Use) -> Option<MediaRequest> {
        let own = match usage {
            Use::Path => true,
            Use::Url => false,
            Use::Artwork => address.starts_with('/'),
        };
        if !own {
            let url = whole(address).filter(|url| url.scheme() == "https")?;
            return Some(MediaRequest {
                url,
                token: false,
                hops: 0,
            });
        }
        let (path, query) = match address.split_once('?') {
            Some((path, query)) => (path, Some(query)),
            None => (address, None),
        };
        if !is_strict(address) || !is_clean(path) {
            return None;
        }
        let mut url = self.origin.clone();
        url.set_path(&format!("{}{path}", self.webhook));
        url.set_query(query);
        self.is_own(&url).then_some(MediaRequest {
            url,
            token: true,
            hops: 0,
        })
    }

    /// The request a redirect of `request` leads to; `None` when it is
    /// refused. A chain that left the App's webhook has no token again.
    pub fn redirect(&self, request: &MediaRequest, location: &str) -> Option<MediaRequest> {
        let location = location.split('#').next().unwrap_or_default();
        if request.hops >= MAX_HOPS || location.is_empty() {
            return None;
        }
        let url = address(location, |text| request.url.join(text).ok())?;
        let token = request.token && self.is_own(&url);
        (token || url.scheme() == "https").then(|| MediaRequest {
            url,
            token,
            hops: request.hops + 1,
        })
    }

    /// Whether a finished URL is under the App's own webhook.
    fn is_own(&self, url: &Url) -> bool {
        url.origin() == self.origin.origin()
            && !has_credential(url)
            && url.path().strip_prefix(&self.webhook).is_some_and(is_clean)
    }
}

fn has_credential(url: &Url) -> bool {
    !url.username().is_empty() || url.password().is_some()
}

/// A whole URL with a host and without a user, from strict text.
fn whole(text: &str) -> Option<Url> {
    address(text, |text| Url::parse(text).ok())
}

fn address(text: &str, read: impl FnOnce(&str) -> Option<Url>) -> Option<Url> {
    let url = Some(text)
        .filter(|text| is_strict(text) && names_host_plainly(text))
        .and_then(read)?;
    (url.has_host() && !has_credential(&url)).then_some(url)
}

/// Printable ASCII without the signs an address may not hold as they are,
/// every `%` an escape and none of a control character: what no URL parser
/// reads its own way.
fn is_strict(text: &str) -> bool {
    let bytes = text.as_bytes();
    let plain = |byte: &u8| (0x21..=0x7e).contains(byte) && !b"\"<>\\^`{|}#".contains(byte);
    bytes.iter().all(plain)
        && (0..bytes.len())
            .filter(|at| bytes[*at] == b'%')
            .all(|at| escaped(&bytes[at..]).is_some_and(|byte| byte >= 0x20 && byte != 0x7f))
}

/// The byte the escape at the start of `bytes` stands for.
fn escaped(bytes: &[u8]) -> Option<u8> {
    let digit = |at: usize| char::from(*bytes.get(at)?).to_digit(16);
    (bytes.first() == Some(&b'%')).then_some(())?;
    Some((digit(1)? << 4 | digit(2)?) as u8)
}

/// An address that has a scheme or begins with `//` names its host right
/// after two slashes, and nobody before it: no `@`, which also a name and a
/// password that are empty have. The URL standard would take `https:x` and
/// `https:///x` for the host `x`.
fn names_host_plainly(text: &str) -> bool {
    let first = text.split(['/', '?']).next().unwrap_or_default();
    let rest = match first.split_once(':') {
        Some((scheme, _)) => &text[scheme.len() + 1..],
        None if text.starts_with("//") => text,
        // A path beside the one it is resolved against.
        None => return true,
    };
    rest.strip_prefix("//").is_some_and(|rest| {
        let host = rest.split(['/', '?']).next().unwrap_or_default();
        !host.is_empty() && !host.contains('@')
    })
}

/// A path that begins with `/` and whose segments stay what they are however
/// often they are decoded: none is `.` or `..`, holds a slash, is not UTF-8
/// or is empty, but for the last.
fn is_clean(path: &str) -> bool {
    let Some(path) = path.strip_prefix('/') else {
        return false;
    };
    let mut segments = path.split('/').peekable();
    while let Some(segment) = segments.next() {
        if segment.is_empty() && segments.peek().is_some() {
            return false;
        }
        let mut bytes = segment.as_bytes().to_vec();
        loop {
            // Bytes that are no text are read in more than one way.
            let text = std::str::from_utf8(&bytes);
            if text.is_err()
                || matches!(text, Ok("." | ".."))
                || bytes.iter().any(|byte| matches!(byte, b'/' | b'\\'))
            {
                return false;
            }
            let decoded = decode(&bytes);
            if decoded.len() == bytes.len() {
                break;
            }
            bytes = decoded;
        }
    }
    true
}

/// Decodes every escape once. A `%` that begins none stays, and hides no
/// other.
pub(super) fn decode(bytes: &[u8]) -> Vec<u8> {
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        let escape = escaped(&bytes[at..]);
        decoded.push(escape.unwrap_or(bytes[at]));
        at += if escape.is_some() { 3 } else { 1 };
    }
    decoded
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn addresses(case: &Value) -> MediaAddresses {
        let instance = case.get("instance").and_then(Value::as_str);
        MediaAddresses::new(instance.unwrap_or("https://hatch.example"), "podcasts").unwrap()
    }

    /// An upload is not among them: this client has none.
    fn usage(name: &str) -> Option<Use> {
        match name {
            "path" => Some(Use::Path),
            "url" => Some(Use::Url),
            "artwork" => Some(Use::Artwork),
            "upload" => None,
            other => panic!("an unknown use: {other}"),
        }
    }

    fn name(request: Option<&MediaRequest>) -> &'static str {
        match request {
            Some(request) if request.token => "token",
            Some(_) => "open",
            None => "refused",
        }
    }

    #[test]
    fn the_token_goes_to_the_apps_webhook_only() {
        let cases = crate::media::cases("addresses.json");
        let list = |key: &str| cases[key].as_array().unwrap().clone();
        let mut wrong = Vec::new();
        for case in list("addresses") {
            let value = case["value"].as_str().unwrap();
            for one in case["use"].as_array().unwrap() {
                let Some(usage) = usage(one.as_str().unwrap()) else {
                    continue;
                };
                let request = addresses(&case).request(value, usage);
                if name(request.as_ref()) != case["expected"] {
                    wrong.push(format!("{} as {usage:?}: {request:?}", case["name"]));
                }
            }
        }
        for case in list("redirects") {
            let addresses = addresses(&case);
            let Some(usage) = usage(case["use"].as_str().unwrap()) else {
                continue;
            };
            let mut request = addresses.request(case["start"].as_str().unwrap(), usage);
            for (hop, to) in case["hops"].as_array().unwrap().iter().enumerate() {
                let from = request.expect("a request to redirect");
                request = addresses.redirect(&from, to["location"].as_str().unwrap());
                if name(request.as_ref()) != to["expected"] {
                    wrong.push(format!("{}, hop {hop}: {request:?}", case["name"]));
                    break;
                }
            }
        }
        assert!(wrong.is_empty(), "{wrong:#?}");
    }
}
