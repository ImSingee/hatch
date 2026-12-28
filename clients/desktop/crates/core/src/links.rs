//! `hatch:` links, read as the pages they name (`docs/platform-ui-host.md`,
//! "Links"): the grammar the Web and the Mobile app share
//! (`parseHatchLink` and `hatchLinkPath` in
//! `packages/hatch-platform-api/deep-link.ts`),
//! `hatch://<path>[?instance=<origin>][#<fragment>]`. Every side runs
//! `packages/hatch-platform-api/deep-link-vectors.json`.

use crate::apps::is_app_id;
use crate::apps::web::decode_ascii;
use crate::origin::instance_origin;
use std::borrow::Cow;
use url::Url;

/// The scheme a development build registers with the system, so it never
/// takes the links of an installed Hatch (the iOS and Android development
/// builds use the same one).
pub const DEVELOPMENT_SCHEME: &str = "hatch-next-dev";

/// Lengths are in UTF-16 units, as the Web counts them.
const MAX_LENGTH: usize = 4096;
const MAX_FRAGMENT: usize = 2048;
/// Sign-in, device login and API endpoints are never pages a link opens.
const RESERVED_ROOTS: [&str; 3] = ["api", "cli", "login"];

/// The page a link names.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Link {
    /// The canonical origin the link names; `None` for the instance shown.
    pub instance: Option<String>,
    /// The page's path on the instance with its query and fragment
    /// (`hatchLinkPath`), as `link.open` carries it.
    pub path: String,
}

/// A link the system handed the app, with this build's own scheme written
/// as `hatch:`.
pub fn from_system(value: &str) -> Cow<'_, str> {
    match strip_scheme(value, DEVELOPMENT_SCHEME) {
        Some(rest) => Cow::Owned(format!("hatch:{rest}")),
        None => Cow::Borrowed(value),
    }
}

/// Whether `value` is a `hatch:` link at all (it may still be invalid).
pub fn is_link(value: &str) -> bool {
    strip_scheme(value, "hatch").is_some()
}

/// Reads a `hatch:` link; `None` for anything malformed or unsafe. It may
/// name a loopback instance over plain HTTP, which this host signs in to.
pub fn parse(value: &str) -> Option<Link> {
    parse_with(value, true)
}

fn parse_with(value: &str, allow_loopback_http: bool) -> Option<Link> {
    if length(value) > MAX_LENGTH || has_forbidden(value) {
        return None;
    }
    let rest = strip_scheme(value, "hatch")?;
    let rest = match rest.strip_prefix("//") {
        // The Expo development client opens its own links.
        Some(rest) if is_dev_client(rest) => return None,
        Some(rest) => rest,
        None => rest,
    };
    let (rest, fragment) = rest.split_once('#').unwrap_or((rest, ""));
    let (path, query) = rest.split_once('?').unwrap_or((rest, ""));
    let mut instance = None;
    let mut kept = Vec::new();
    for pair in query.split('&').filter(|pair| !pair.is_empty()) {
        let (key, named) = pair.split_once('=').unwrap_or((pair, ""));
        if key != "instance" {
            kept.push(pair);
            continue;
        }
        // A link naming two instances names neither.
        if instance.is_some() {
            return None;
        }
        instance = Some(named_instance(
            &percent_decode(named)?,
            allow_loopback_http,
        )?);
    }
    let segments = path_segments(path)?;
    if length(fragment) > MAX_FRAGMENT {
        return None;
    }
    if let Some(first) = segments.first()
        && RESERVED_ROOTS.contains(&first.to_ascii_lowercase().as_str())
    {
        return None;
    }
    let mut path = format!("/{}", segments.join("/"));
    if !kept.is_empty() {
        path.push('?');
        path.push_str(&kept.join("&"));
    }
    if !fragment.is_empty() {
        path.push('#');
        path.push_str(fragment);
    }
    Some(Link { instance, path })
}

/// Whether the platform UI has a screen for the page a link's `path` names
/// (`linkTarget` in `packages/hatch-platform-ui/app/core/links.ts`, other
/// than a page it opens outside). Any other page of the instance needs a
/// browser session the system's browser may not have.
pub fn has_screen(path: &str) -> bool {
    let end = path.find(['?', '#']).unwrap_or(path.len());
    let Some(segments) = path_segments(&path[..end]) else {
        return false;
    };
    let id = |value: &str| is_name(value, 256);
    let segments: Vec<&str> = segments.iter().map(String::as_str).collect();
    match segments.as_slice() {
        []
        | ["dashboard" | "dashboards" | "apps" | "app" | "agent" | "notifications"]
        | ["notifications", "log"] => true,
        ["app", slug] | ["app", slug, "embed"] if is_name(slug, 191) => true,
        ["dashboard" | "agent", of]
        | ["mobile", "dashboard", of]
        | ["notifications", "log", of]
        | ["more", "notification-history", of] => id(of),
        ["executions" | "settings", ..] => management_path(&segments).is_some(),
        // A link names them in this case only.
        ["app", ..] => management_path(&segments).is_some_and(|path| path == segments.join("/")),
        _ => false,
    }
}

/// The pages of the settings the platform UI has (`SETTINGS_PAGES` in
/// `packages/hatch-platform-ui/app/core/links.ts`).
const SETTINGS: [&str; 10] = [
    "about",
    "account",
    "agent-runner",
    "appearance",
    "backends",
    "builder",
    "notifications",
    "providers",
    "tailscale",
    "users",
];

/// The path, as a link writes it, of the page of the settings, of an App's
/// management or of runs that `segments` name, their fixed words in any case;
/// `None` where the platform UI has no screen for it.
pub(crate) fn management_path(segments: &[&str]) -> Option<String> {
    let words: Vec<String> = segments.iter().map(|s| s.to_ascii_lowercase()).collect();
    let words: Vec<&str> = words.iter().map(String::as_str).collect();
    match words.as_slice() {
        ["executions"] | ["settings"] => Some(words[0].into()),
        ["settings", page] if SETTINGS.contains(page) => Some(format!("settings/{page}")),
        ["app", _, rest @ ..] if is_name(segments[1], 191) => {
            let app = format!("app/{}", segments[1]);
            match rest {
                ["manage"] | ["tasks"] => Some(format!("{app}/{}", rest[0])),
                ["tasks", "runs"] => Some(format!("{app}/tasks/runs")),
                ["tasks", "runs", _] if is_name(segments[4], 256) => {
                    Some(format!("{app}/tasks/runs/{}", segments[4]))
                }
                ["tasks", _] if is_name(segments[3], 256) => {
                    Some(format!("{app}/tasks/{}", segments[3]))
                }
                _ => None,
            }
        }
        _ => None,
    }
}

pub(crate) fn is_name(value: &str, longest: usize) -> bool {
    (1..=longest).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// The slug of the App a link's `path` opens (`/app/<slug>`, with a route
/// perhaps); `None` for any other page, an App's own pages about it too.
pub fn app_slug(path: &str) -> Option<&str> {
    let end = path.find(['?', '#']).unwrap_or(path.len());
    let slug = path[..end].strip_prefix("/app/")?;
    // The address of the App's own page, which the UI takes for it.
    let slug = slug.strip_suffix("/embed").unwrap_or(slug);
    is_app_id(slug).then_some(slug)
}

/// The `hatch:` link that opens `path` ([`Link::path`]) on `origin`, which
/// [`parse`] reads back.
pub fn write(origin: &str, path: &str) -> String {
    let (page, fragment) = match path.find('#') {
        Some(at) => path.split_at(at),
        None => (path, ""),
    };
    let named: String = url::form_urlencoded::byte_serialize(origin.as_bytes()).collect();
    let more = if page.contains('?') { '&' } else { '?' };
    format!("hatch:/{page}{more}instance={named}{fragment}")
}

fn length(value: &str) -> usize {
    value.encode_utf16().count()
}

/// What follows `scheme:`, in any letter case.
fn strip_scheme<'a>(value: &'a str, scheme: &str) -> Option<&'a str> {
    let (written, rest) = value.split_once(':')?;
    written.eq_ignore_ascii_case(scheme).then_some(rest)
}

/// URL controls, whitespace and backslashes are never part of a link.
fn has_forbidden(value: &str) -> bool {
    value.bytes().any(|b| b <= 0x20 || b == 0x7f || b == b'\\')
}

fn is_dev_client(rest: &str) -> bool {
    let host = rest.split(['/', '?', '#']).next().unwrap_or_default();
    host.eq_ignore_ascii_case("expo-development-client")
}

/// `decodeURIComponent`: `None` when an escape is malformed or the bytes
/// are not UTF-8.
fn percent_decode(value: &str) -> Option<String> {
    let mut bytes = value.bytes();
    let mut out = Vec::with_capacity(value.len());
    while let Some(byte) = bytes.next() {
        if byte != b'%' {
            out.push(byte);
            continue;
        }
        let mut digit = || (bytes.next()? as char).to_digit(16);
        out.push((digit()? * 16 + digit()?) as u8);
    }
    String::from_utf8(out).ok()
}

/// An instance origin, or a bare host that means HTTPS. Only an origin: no
/// credentials, path, query or fragment (`canonicalLinkInstance`).
fn named_instance(value: &str, allow_loopback_http: bool) -> Option<String> {
    let has_scheme = value.split_once("://").is_some_and(|(scheme, _)| {
        scheme.starts_with(|c: char| c.is_ascii_alphabetic())
            && scheme
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'.' | b'-'))
    });
    let text = if has_scheme {
        value.to_owned()
    } else {
        format!("https://{value}")
    };
    if has_forbidden(&text) || text.contains(['?', '#', '@']) {
        return None;
    }
    let (_, authority) = text.split_once("://")?;
    let authority = authority.strip_suffix('/').unwrap_or(authority);
    if authority.is_empty() || authority.contains('/') {
        return None;
    }
    // Written as the URL standard does, then held to what this host takes:
    // HTTPS anywhere, plain HTTP on loopback alone.
    let origin = Url::parse(&text).ok()?.origin();
    let origin = instance_origin(&origin.ascii_serialization())?;
    (allow_loopback_http || origin.starts_with("https://")).then_some(origin)
}

/// Splits a raw path into decoded segments (`linkPathSegments`): split
/// before decoding, so an encoded slash is never a separator, and dot
/// segments refused rather than resolved.
fn path_segments(path: &str) -> Option<Vec<String>> {
    let trimmed = path.trim_start_matches('/');
    let trimmed = trimmed.strip_suffix('/').unwrap_or(trimmed);
    if trimmed.is_empty() {
        return Some(Vec::new());
    }
    trimmed
        .split('/')
        .map(|raw| {
            decode_ascii(raw).filter(|segment| {
                segment != "."
                    && segment != ".."
                    && (1..=256).contains(&segment.len())
                    && segment.bytes().all(|b| {
                        b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'~' | b'-')
                    })
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The vectors the grammar's own TypeScript, the platform UI and the
    /// phone hosts run: the path this host sends is the one the Web would
    /// open, and the UI has a screen for the paths it says.
    #[test]
    fn a_written_link_opens_the_same_page() {
        for (origin, path) in [
            ("https://a.example.com", "/app/todo"),
            ("https://a.example.com:8443", "/app/todo?x=1#/bed/2?y=3"),
            ("http://localhost:3000", "/notifications/log/n1"),
            ("https://a.example.com", "/"),
        ] {
            assert_eq!(
                parse(&write(origin, path)),
                Some(Link {
                    instance: Some(origin.into()),
                    path: path.into(),
                })
            );
        }
    }

    #[test]
    fn only_an_app_itself_has_a_slug() {
        assert_eq!(app_slug("/app/todo"), Some("todo"));
        assert_eq!(app_slug("/app/todo?x=1#/bed/2"), Some("todo"));
        assert_eq!(app_slug("/app/todo/embed"), Some("todo"));
        for path in ["/app/todo/manage", "/app/", "/apps", "/", "/app"] {
            assert_eq!(app_slug(path), None, "{path}");
        }
    }

    #[test]
    fn reads_every_vector_as_the_shared_grammar_does() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../../packages/hatch-platform-api/deep-link-vectors.json"
        );
        let vectors: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let vectors = vectors["vectors"].as_array().unwrap();
        assert!(vectors.len() > 50);
        for vector in vectors {
            let input = vector["input"].as_str().unwrap();
            let loopback = vector["allowLoopbackHttp"].as_bool().unwrap_or(false);
            let expected = vector["link"].as_object().map(|link| Link {
                instance: link["instance"].as_str().map(str::to_owned),
                path: link["path"].as_str().unwrap().to_owned(),
            });
            assert_eq!(parse_with(input, loopback), expected, "{input:?}");
            if let Some(link) = expected {
                assert_eq!(
                    Some(has_screen(&link.path)),
                    vector["link"]["screen"].as_bool(),
                    "{input:?}"
                );
            }
        }
    }

    #[test]
    fn a_development_builds_own_scheme_reads_as_hatch() {
        assert_eq!(from_system("Hatch-Next-Dev://agent/c1"), "hatch://agent/c1");
        for kept in [
            "hatch://agent/c1",
            "hatch-next-devs://agent",
            "https://a.example",
        ] {
            assert_eq!(from_system(kept), kept);
        }
    }
}
