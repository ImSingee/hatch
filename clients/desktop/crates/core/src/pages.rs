//! The instance's own web pages that show inside the app
//! (`docs/platform-ui-host.md`, "Pages of the instance"): what an address is
//! to such a page. The platform UI decides the same way
//! (`packages/hatch-platform-ui/app/core/pages.ts`), and
//! `packages/hatch-platform-ui/page-vectors.json` holds the cases every side
//! must agree on.

use crate::apps::web::{decode_once, normalize_path};
use crate::links;
use url::Url;

/// Added to the user agent of a page's view, and of no App's: the web draws
/// the page alone, without the Desk around it. It says how to draw, never
/// who asks.
pub const USER_AGENT_TOKEN: &str = "HatchPage/1";
/// The longest path `apps.open` takes for a page, in UTF-16 units.
pub const MAX_PATH: usize = 4096;

/// What an address is to a page of the instance.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Place {
    /// A page only the web has: it shows inside the app.
    Page,
    /// The platform UI has a screen for it, which this `hatch:` link opens.
    /// An App never runs in a page's view.
    Screen(String),
    /// The sign-in page: the page's browser session ended.
    SignIn,
    /// A file the instance answers.
    Download,
    /// An endpoint, a page of another client, or an address that hides
    /// where it leads.
    Refused,
    /// Not on this instance.
    Elsewhere,
}

/// Whether `apps.open` may name `path` as a page's first address.
pub fn opens(path: &str, origin: &str) -> bool {
    path.starts_with('/')
        && !path.starts_with("//")
        && path.encode_utf16().count() <= MAX_PATH
        && !path
            .chars()
            .any(|c| c == '\\' || c == '\u{feff}' || c.is_whitespace() || c.is_control())
        && place(&format!("{origin}{path}"), origin) == Place::Page
}

/// What `value` is to a page of the instance at `origin`.
pub fn place(value: &str, origin: &str) -> Place {
    let Some(url) = on_instance(value, origin) else {
        return Place::Elsewhere;
    };
    // The parser resolves an escaped dot segment: only the address as
    // written still has it.
    if hides(&written_path(value)) || hides(url.path()) {
        return Place::Refused;
    }
    let segments = segments(url.path());
    // The routes match the fixed words in any case.
    let words: Vec<String> = segments.iter().map(|s| s.to_ascii_lowercase()).collect();
    let words: Vec<&str> = words.iter().map(String::as_str).collect();
    let screen = |link: String| Place::Screen(format!("hatch:{link}"));
    match words.as_slice() {
        [] => screen("dashboard".into()),
        [first, ..] if first.starts_with(['.', '_']) => Place::Refused,
        ["api", "app", _, "download"] | ["api", "agent", "attachments", _] => Place::Download,
        ["api" | "cli" | "mobile", ..] => Place::Refused,
        ["login"] => Place::SignIn,
        [first @ ("dashboard" | "dashboards")] => screen((*first).into()),
        ["dashboard", _] if links::is_name(&segments[1], 256) => {
            screen(format!("dashboard/{}", segments[1]))
        }
        ["apps" | "app"] => screen("apps".into()),
        ["app", _, rest @ ..] if links::is_name(&segments[1], 191) => match rest {
            [] | ["embed"] => {
                let route = match url.fragment() {
                    Some(route) if !route.is_empty() => format!("#{route}"),
                    _ => String::new(),
                };
                screen(format!("app/{}{route}", segments[1]))
            }
            ["manage" | "tasks", ..] => management(&url, &segments),
            _ => Place::Refused,
        },
        // Words no link can carry, as too many: the web's page takes them
        // whole.
        ["agent"] => screen_or_page(format!("hatch:agent{}", new_chat(&url))),
        ["agent", _] if links::is_name(&segments[1], 256) => {
            screen(format!("agent/{}", segments[1]))
        }
        ["notifications"] => screen("notifications".into()),
        ["notifications", "log"] => screen("notifications/log".into()),
        ["notifications", "log", _] if links::is_name(&segments[2], 256) => {
            screen(format!("notifications/log/{}", segments[2]))
        }
        [
            "login" | "dashboard" | "dashboards" | "apps" | "app" | "agent" | "notifications",
            ..,
        ] => Place::Refused,
        _ => management(&url, &segments),
    }
}

/// A page of the settings, of an App's management or of runs: the screen the
/// platform UI has for it, else the web's page. The link keeps the part of
/// the App's page and the task whose runs show, and nothing else: one that
/// is too long for a link shows on the web's page.
fn management(url: &Url, segments: &[String]) -> Place {
    let segments: Vec<&str> = segments.iter().map(String::as_str).collect();
    let Some(path) = links::management_path(&segments) else {
        return Place::Page;
    };
    // By count: a task or a run may be called `manage`.
    let count = segments.len();
    let rest = match url.fragment() {
        Some(part) if count == 3 && path.ends_with("/manage") && !part.is_empty() => {
            format!("#{part}")
        }
        _ if count == 4 && path.ends_with("/tasks/runs") => kept(url, &["task"]),
        _ => String::new(),
    };
    screen_or_page(format!("hatch:{path}{rest}"))
}

/// The screen `link` opens, or the web's page where that is no link.
fn screen_or_page(link: String) -> Place {
    match links::parse(&link) {
        Some(_) => Place::Screen(link),
        None => Place::Page,
    }
}

/// What the address asks a new chat to start with, as the link's query:
/// words and an App.
fn new_chat(url: &Url) -> String {
    kept(url, &["prompt", "appId"])
}

/// The pairs of the query with one of `names`, as a link's query. A link
/// names another instance there (`instance`): nothing else goes along.
fn kept(url: &Url, names: &[&str]) -> String {
    let pairs: Vec<&str> = url
        .query()
        .unwrap_or_default()
        .split('&')
        .filter(|pair| {
            url::form_urlencoded::parse(pair.as_bytes())
                .any(|(name, _)| names.contains(&name.as_ref()))
        })
        .collect();
    match pairs.is_empty() {
        true => String::new(),
        false => format!("?{}", pairs.join("&")),
    }
}

/// Whether `value` is an App's own document: what its web player loads
/// (`/app/<slug>/embed/…`), or the same from the App's backend
/// (`/api/app/<id>/app/…`). A frame of a page never shows it: the page's
/// view holds the user's session on the platform. An address that hides its
/// path is one when it reads so at any depth of its escapes.
pub fn is_app_content(value: &str, origin: &str) -> bool {
    let Some(url) = on_instance(value, origin) else {
        return false;
    };
    let mut path = url.path().to_owned();
    for _ in 0..5 {
        let segments = segments(&path);
        let words: Vec<String> = segments.iter().map(|s| s.to_ascii_lowercase()).collect();
        let words: Vec<&str> = words.iter().map(String::as_str).collect();
        if matches!(
            words.as_slice(),
            ["app", _, "embed", ..] | ["api", "app", _, "app", ..]
        ) {
            return true;
        }
        let decoded = decode_once(&path);
        if decoded == path {
            return false;
        }
        path = decoded;
    }
    true
}

/// `value` when it is on the instance and carries no credentials.
fn on_instance(value: &str, origin: &str) -> Option<Url> {
    Url::parse(value).ok().filter(|url| {
        matches!(url.scheme(), "http" | "https")
            && url.username().is_empty()
            && url.password().is_none()
            && url.origin().ascii_serialization() == origin
    })
}

/// The path of a web address as written, but for the tabs and line breaks
/// every parser of addresses drops.
fn written_path(value: &str) -> String {
    let value = value.replace(['\t', '\n', '\r'], "");
    let rest = value.split_once(':').map_or("", |(_, rest)| rest);
    let rest = rest.trim_start_matches(['/', '\\']);
    let rest = &rest[..rest.find(['?', '#']).unwrap_or(rest.len())];
    rest.find(['/', '\\'])
        .map_or_else(String::new, |at| rest[at..].to_owned())
}

/// Whether decoding `path` would change its structure: an escaped slash,
/// backslash or percent sign, or a `.` or `..` written with an escape. The
/// browser and the instance's routes read such a path each in their own
/// way, and none of the pages has one.
fn hides(path: &str) -> bool {
    let path = path.to_ascii_lowercase();
    ["%2f", "%5c", "%25"].iter().any(|e| path.contains(e))
        || path.split(['/', '\\']).any(|segment| {
            segment.contains('%') && matches!(&*segment.replace("%2e", "."), "." | "..")
        })
}

/// The segments of `path` as the instance's routes match them: backslashes
/// as slashes, dot segments resolved, empty ones dropped, then each decoded
/// once.
fn segments(path: &str) -> Vec<String> {
    normalize_path(path)
        .split('/')
        .filter(|segment| !segment.is_empty())
        .map(decode_once)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn vectors() -> Value {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../../packages/hatch-platform-ui/page-vectors.json"
        );
        serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap()
    }

    fn cases(vectors: &Value, list: &str) -> Vec<Value> {
        vectors[list].as_array().cloned().unwrap_or_default()
    }

    #[test]
    fn every_shared_case_has_its_place() {
        let vectors = vectors();
        let origin = vectors["origin"].as_str().unwrap();
        let addresses = cases(&vectors, "addresses");
        let paths = cases(&vectors, "paths");
        let frames = cases(&vectors, "frames");
        assert!(addresses.len() > 100 && paths.len() > 40 && frames.len() > 10);
        for case in addresses {
            let address = case["address"].as_str().unwrap();
            let expected = match case["place"].as_str().unwrap() {
                "page" => Place::Page,
                "screen" => Place::Screen(case["link"].as_str().unwrap().to_owned()),
                "signIn" => Place::SignIn,
                "download" => Place::Download,
                "refused" => Place::Refused,
                "elsewhere" => Place::Elsewhere,
                other => panic!("a place this host does not know: {other}"),
            };
            assert_eq!(place(address, origin), expected, "{address}");
            // The app opens the link, with all it asks for.
            if let Place::Screen(link) = expected {
                let path = links::parse(&link).unwrap().path;
                assert!(links::has_screen(&path), "{link}");
                assert_eq!(path, link.replacen("hatch:", "/", 1));
            }
        }
        for case in paths {
            let path = case["path"].as_str().unwrap();
            assert_eq!(opens(path, origin), case["opens"], "{path:?}");
        }
        for case in frames {
            let address = case["address"].as_str().unwrap();
            assert_eq!(is_app_content(address, origin), case["app"], "{address}");
        }
    }

    /// No App runs in a frame of a page, whichever address serves it and
    /// however it is written.
    #[test]
    fn a_frame_of_a_page_never_shows_an_app() {
        const ORIGIN: &str = "https://hatch.example";
        for (path, app) in [
            ("/app/notes/embed/", true),
            ("/APP/notes/Embed", true),
            ("/app/notes%2Fembed%2Fx", true),
            ("/app/notes/%2565mbed/", true),
            ("/api/app/a1/app/", true),
            ("/api/app/a1/app/index.html", true),
            ("/api/app/a1%252Fapp/x", true),
            ("/%25252525252561pp", true),
            ("/api/app/a1/widget/w1", false),
            ("/api/app/a1/icon", false),
            ("/app/notes/manage", false),
            ("/settings", false),
        ] {
            let address = format!("{ORIGIN}{path}");
            assert_eq!(is_app_content(&address, ORIGIN), app, "{path}");
        }
        assert!(!is_app_content("https://evil.example/app/a/embed", ORIGIN));
    }

    /// Longest path, and what a parser drops before it reads an escape.
    #[test]
    fn a_page_path_is_bounded_and_hides_nothing() {
        const ORIGIN: &str = "https://hatch.example";
        let long = |n: usize| format!("/s{}", "x".repeat(n - 2));
        assert!(opens(&long(MAX_PATH), ORIGIN));
        assert!(!opens(&long(MAX_PATH + 1), ORIGIN));
        assert!(!opens("/settings\u{feff}", ORIGIN));
        assert_eq!(
            place("https://hatch.example/settings/%2\te%2e/api/rpc", ORIGIN),
            Place::Refused
        );
    }
}
