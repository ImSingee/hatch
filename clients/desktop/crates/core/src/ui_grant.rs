//! What a capability declaration or grant allows, as NSH 0.11.0 reads it:
//! check 5 of `docs/platform-ui-host.md` ("How check 5 reads
//! capabilities" lists every leaf). `scripts/grant.ts` and the Swift and
//! Kotlin cores read the same way; `packages/hatch-platform-ui/grant-vectors.json`
//! holds the vectors all four run, which `packages/hatch-nshpkg` checks
//! against NSH itself. A declaration NSH would not read whole (an unknown
//! capability or key, a value of another type or one NSH refuses) is
//! refused, though NSH would drop some of what it cannot read: the check
//! does not depend on the runtime.
//!
//! Values are compared as written, so a value NSH would rewrite
//! (` Example.com `, `get`) is covered only by the same spelling.

use crate::strict_json::{Json, utf16_order};

/// Where a declaration cannot be read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refused(pub String);

/// The keys NSH 0.11.0 reads in each object of `capabilities`, in its order.
pub const KEYS: [(&str, &[&str]); 8] = [
    (
        "capabilities",
        &[
            "windows",
            "network",
            "webview",
            "statusBar",
            "clipboard",
            "picker",
            "share",
            "speech",
            "notifications",
            "audio",
            "mediaSession",
            "mediaLibrary",
            "application",
            "homeDir",
            "openUrl",
            "process",
            "fs",
            "host",
        ],
    ),
    ("network", &["hosts", "http", "sockets"]),
    (
        "network.http[]",
        &[
            "host",
            "methods",
            "scheme",
            "schemes",
            "port",
            "paths",
            "pathPrefix",
            "pathPrefixes",
            "path_prefixes",
        ],
    ),
    ("webview", &["hosts", "input", "media", "runtimeOrigin"]),
    ("openUrl", &["schemes"]),
    ("process", &["execute", "exit", "env"]),
    ("fs", &["read", "write"]),
    ("windows", &["kinds", "levels", "max", "overlay"]),
];

fn keys(section: &str) -> &'static [&'static str] {
    KEYS.iter()
        .find(|(name, _)| *name == section)
        .map(|(_, keys)| *keys)
        .expect("a known section")
}

const FLAGS: [&str; 11] = [
    "statusBar",
    "clipboard",
    "picker",
    "share",
    "speech",
    "notifications",
    "audio",
    "mediaSession",
    "mediaLibrary",
    "application",
    "homeDir",
];

const WINDOW_KINDS: [&str; 5] = ["normal", "dialog", "panel", "popup", "overlay"];
const WINDOW_LEVELS: [&str; 5] = [
    "normal",
    "floating",
    "aboveDock",
    "desktopIcon",
    "screenSaver",
];
const WEB_MEDIA: [&str; 2] = ["microphone", "camera"];
const HTTP_SCHEMES: [&str; 4] = ["http", "https", "ws", "wss"];
const HOME_PREFIXES: [&str; 6] = [
    "$HOME",
    "${HOME}",
    "$USERPROFILE",
    "${USERPROFILE}",
    "%USERPROFILE%",
    "~",
];
const PLACEHOLDERS: [&str; 4] = ["${dataDir}", "${pluginDir}", "${homeDir}", "${cacheDir}"];

/// Every one of a list (`None`), or the names listed.
type SomeOrAll = Option<Vec<String>>;

#[derive(Debug, Clone)]
struct Windows {
    kinds: SomeOrAll,
    levels: SomeOrAll,
    max: Option<u32>,
    overlay: bool,
}

#[derive(Debug, Clone)]
struct WebView {
    hosts: Vec<String>,
    input: bool,
    media: Vec<String>,
    runtime_origin: bool,
}

/// A declaration or a grant as NSH 0.11.0 reads it.
#[derive(Debug, Clone)]
pub struct Grant {
    windows: Option<Windows>,
    hosts: Vec<String>,
    /// Each `network.http` entry: its host, and its whole as written.
    http: Vec<(String, String)>,
    sockets: Vec<String>,
    webview: Option<WebView>,
    flags: Vec<&'static str>,
    /// `None`: no URL; `Some(None)`: every scheme.
    open_url: Option<SomeOrAll>,
    execute: Vec<String>,
    exit: bool,
    env: Vec<String>,
    read: Vec<String>,
    write: Vec<String>,
    host: Vec<String>,
}

impl Grant {
    /// The host's grant: the JSON of its built-in copy's `nsh.json`
    /// `capabilities`. `None` when it is not plain JSON or NSH 0.11.0
    /// would not read it whole.
    pub fn from_json(bytes: &[u8]) -> Option<Grant> {
        Grant::read(&Json::read(bytes).ok()?).ok()
    }

    pub fn read(value: &Json) -> Result<Grant, Refused> {
        let caps = section(value, "", keys("capabilities"))?;
        let windows = match caps.get("windows") {
            Some(Json::Bool(true)) => Some(Windows {
                kinds: None,
                levels: None,
                max: None,
                overlay: false,
            }),
            Some(w) if !is_false(w) => {
                let s = section(w, "windows", keys("windows"))?;
                let max = match s.get("max") {
                    None => None,
                    Some(Json::Number(text))
                        if text.bytes().all(|c| c.is_ascii_digit())
                            && (text == "0" || !text.starts_with('0')) =>
                    {
                        Some(
                            text.parse::<u32>()
                                .map_err(|_| Refused("windows.max".into()))?,
                        )
                    }
                    Some(_) => return Err(Refused("windows.max".into())),
                };
                Some(Windows {
                    kinds: some_or_all(s.get("kinds"), "windows.kinds", |n| {
                        WINDOW_KINDS.contains(&n)
                    })?,
                    levels: some_or_all(s.get("levels"), "windows.levels", |n| {
                        WINDOW_LEVELS.contains(&n)
                    })?,
                    max,
                    overlay: flag(s.get("overlay"), "windows.overlay")?,
                })
            }
            _ => None,
        };
        let empty = Json::Object(vec![]);
        let n = match caps.get("network") {
            Some(n) => section(n, "network", keys("network"))?,
            None => &empty,
        };
        let hosts = names(n.get("hosts"), "network.hosts", host_pattern)?;
        let mut http = Vec::new();
        if let Some(list) = n.get("http") {
            let Json::Array(entries) = list else {
                return Err(Refused("network.http".into()));
            };
            let known = keys("network.http[]");
            for entry in entries {
                // An entry is refused whole, at the list: NSH drops it whole.
                let readable = entry.members().is_some_and(|members| {
                    members.iter().all(|(k, _)| known.contains(&k.as_str()))
                }) && http_entry(entry);
                let Some(Json::String(host)) = entry.get("host").filter(|_| readable) else {
                    return Err(Refused("network.http".into()));
                };
                http.push((host.clone(), entry.canonical()));
            }
        }
        let sockets = names(n.get("sockets"), "network.sockets", socket)?;
        let webview = match caps.get("webview") {
            Some(w) => {
                let s = section(w, "webview", keys("webview"))?;
                Some(WebView {
                    hosts: names(s.get("hosts"), "webview.hosts", host_pattern)?,
                    input: flag(s.get("input"), "webview.input")?,
                    media: names(s.get("media"), "webview.media", |n| WEB_MEDIA.contains(&n))?,
                    runtime_origin: flag(s.get("runtimeOrigin"), "webview.runtimeOrigin")?,
                })
            }
            None => None,
        };
        let mut flags = Vec::new();
        for key in FLAGS {
            if flag(caps.get(key), key)? {
                flags.push(key);
            }
        }
        let open_url = match caps.get("openUrl") {
            Some(Json::Bool(true)) => Some(None),
            Some(o) if !is_false(o) => {
                let s = section(o, "openUrl", keys("openUrl"))?;
                Some(
                    some_or_all(s.get("schemes"), "openUrl.schemes", url_scheme)?
                        .map(|list| list.iter().map(|s| s.to_ascii_lowercase()).collect()),
                )
            }
            _ => None,
        };
        let p = match caps.get("process") {
            Some(p) => section(p, "process", keys("process"))?,
            None => &empty,
        };
        let f = match caps.get("fs") {
            Some(f) => section(f, "fs", keys("fs"))?,
            None => &empty,
        };
        let host = match caps.get("host") {
            Some(Json::Bool(true)) => vec!["*".to_owned()],
            Some(Json::Bool(false)) => vec![],
            h => names(h, "host", host_function)?,
        };
        Ok(Grant {
            windows,
            hosts,
            http,
            sockets,
            webview,
            flags,
            open_url,
            execute: names(p.get("execute"), "process.execute", command)?,
            exit: flag(p.get("exit"), "process.exit")?,
            env: names(p.get("env"), "process.env", env_name)?,
            read: names(f.get("read"), "fs.read", path_pattern)?,
            write: names(f.get("write"), "fs.write", path_pattern)?,
            host,
        })
    }

    /// The first path where `self` allows what `grant` does not, in NSH's
    /// order, or `None` when `grant` covers all of it.
    pub fn excess(&self, grant: &Grant) -> Option<&'static str> {
        if let Some(d) = &self.windows {
            let Some(g) = &grant.windows else {
                return Some("windows");
            };
            if !some_within(&d.kinds, &g.kinds) {
                return Some("windows.kinds");
            }
            if !levels_within(&d.levels, &g.levels) {
                return Some("windows.levels");
            }
            if let Some(gmax) = g.max
                && d.max.is_none_or(|dmax| dmax > gmax)
            {
                return Some("windows.max");
            }
            if d.overlay && !g.overlay {
                return Some("windows.overlay");
            }
        }
        if !hosts_within(&self.hosts, &grant.hosts) {
            return Some("network.hosts");
        }
        let http_covered = self.http.iter().all(|(host, key)| {
            hosts_within(std::slice::from_ref(host), &grant.hosts)
                || grant.http.iter().any(|(_, k)| k == key)
        });
        if !http_covered {
            return Some("network.http");
        }
        if !listed(&self.sockets, &grant.sockets) {
            return Some("network.sockets");
        }
        if let Some(d) = &self.webview {
            let Some(g) = &grant.webview else {
                return Some("webview");
            };
            if !hosts_within(&d.hosts, &g.hosts) {
                return Some("webview.hosts");
            }
            if d.input && !g.input {
                return Some("webview.input");
            }
            if !listed(&d.media, &g.media) {
                return Some("webview.media");
            }
            if d.runtime_origin && !g.runtime_origin {
                return Some("webview.runtimeOrigin");
            }
        }
        for key in FLAGS {
            if self.flags.contains(&key) && !grant.flags.contains(&key) {
                return Some(key);
            }
        }
        if let Some(d) = &self.open_url {
            let Some(g) = &grant.open_url else {
                return Some("openUrl");
            };
            if !some_within(d, g) {
                return Some("openUrl.schemes");
            }
        }
        if !listed(&self.execute, &grant.execute) {
            return Some("process.execute");
        }
        if self.exit && !grant.exit {
            return Some("process.exit");
        }
        if !listed(&self.env, &grant.env) {
            return Some("process.env");
        }
        if !listed(&self.read, &grant.read) {
            return Some("fs.read");
        }
        if !listed(&self.write, &grant.write) {
            return Some("fs.write");
        }
        if !host_functions_within(&self.host, &grant.host) {
            return Some("host");
        }
        None
    }
}

/// The first thing `declared` allows that `grant` does not, as a path, or
/// `None` when `grant` covers all of it.
pub fn grant_excess(declared: &Json, grant: &Grant) -> Option<String> {
    match Grant::read(declared) {
        Ok(declared) => declared.excess(grant).map(str::to_owned),
        Err(Refused(path)) => Some(path),
    }
}

// Reading

/// An object of `keys` at `path` (`""`: `capabilities` itself): no object
/// is refused at `path`, another key at its own.
fn section<'a>(value: &'a Json, path: &str, keys: &[&str]) -> Result<&'a Json, Refused> {
    let Some(members) = value.members() else {
        return Err(Refused(if path.is_empty() {
            "capabilities".into()
        } else {
            path.into()
        }));
    };
    let mut unknown: Vec<&str> = members
        .iter()
        .map(|(k, _)| k.as_str())
        .filter(|k| !keys.contains(k))
        .collect();
    unknown.sort_by(|a, b| utf16_order(a, b));
    if let Some(key) = unknown.first() {
        return Err(Refused(if path.is_empty() {
            (*key).to_owned()
        } else {
            format!("{path}.{key}")
        }));
    }
    Ok(value)
}

fn is_false(value: &Json) -> bool {
    matches!(value, Json::Bool(false))
}

fn flag(value: Option<&Json>, path: &str) -> Result<bool, Refused> {
    match value {
        None => Ok(false),
        Some(Json::Bool(b)) => Ok(*b),
        Some(_) => Err(Refused(path.into())),
    }
}

/// A list of strings, each one `valid` accepts.
fn names(
    value: Option<&Json>,
    path: &str,
    valid: impl Fn(&str) -> bool,
) -> Result<Vec<String>, Refused> {
    let Some(value) = value else {
        return Ok(vec![]);
    };
    let Json::Array(items) = value else {
        return Err(Refused(path.into()));
    };
    items
        .iter()
        .map(|item| match item {
            Json::String(s) if valid(s) => Ok(s.clone()),
            _ => Err(Refused(path.into())),
        })
        .collect()
}

/// A list where none listed means every one (`None`).
fn some_or_all(
    value: Option<&Json>,
    path: &str,
    valid: impl Fn(&str) -> bool,
) -> Result<SomeOrAll, Refused> {
    let list = names(value, path, valid)?;
    Ok((!list.is_empty()).then_some(list))
}

// Values: what NSH 0.11.0's strict parse accepts in each leaf (`access.rs`),
// read as on a Unix-like host.

fn alphanumeric(c: char) -> bool {
    c.is_ascii_alphanumeric()
}

/// `HostPattern::new`: `*`, or a host of `[a-z0-9.:[]-]`, after `*.`.
fn host_pattern(pattern: &str) -> bool {
    let p = pattern.trim().to_ascii_lowercase();
    if p == "*" {
        return true;
    }
    let host = p.strip_prefix("*.").unwrap_or(&p);
    !host.is_empty() && host.chars().all(|c| alphanumeric(c) || ".:[]-".contains(c))
}

/// `SocketGrant::new`: an exact `host:port`, `[v6]:port` for IPv6.
fn socket(grant: &str) -> bool {
    let text = grant.trim();
    let Some((host, port)) = text.rsplit_once(':') else {
        return false;
    };
    let port = port.strip_prefix('+').unwrap_or(port);
    if port.is_empty() || !port.bytes().all(|c| c.is_ascii_digit()) {
        return false;
    }
    let digits = port.trim_start_matches('0');
    if digits.len() > 5
        || !digits
            .parse::<u32>()
            .is_ok_and(|n| (1..=65535).contains(&n))
    {
        return false;
    }
    let host = host.to_ascii_lowercase();
    if host.chars().count() >= 2 && host.starts_with('[') && host.ends_with(']') {
        let v6 = &host[1..host.len() - 1];
        return !v6.is_empty()
            && v6
                .chars()
                .all(|c| c.is_ascii_digit() || ('a'..='f').contains(&c) || ":.".contains(c));
    }
    !host.is_empty() && host.chars().all(|c| alphanumeric(c) || ".-".contains(c))
}

/// `valid_command`: an exact executable name, a rooted path or a bundled
/// program (`asset:/…`).
fn command(name: &str) -> bool {
    if name.is_empty() || name.contains(['\0', '*']) {
        return false;
    }
    if name.starts_with('/') || name.starts_with("asset:/") {
        return true;
    }
    !name.contains(['/', '\\', ':']) && name != "." && name != ".."
}

/// `process.env`: a nonempty name without `=`.
fn env_name(name: &str) -> bool {
    !name.is_empty() && !name.contains(['=', '\0'])
}

/// `validate_path_pattern`: a root with a known placeholder, no `..`.
fn path_pattern(path: &str) -> bool {
    let home = HOME_PREFIXES.iter().any(|prefix| {
        path.strip_prefix(prefix)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with(['/', '\\']))
    });
    if home || path.is_empty() || path.contains(['\0', '*']) {
        return false;
    }
    if let Some(rest) = PLACEHOLDERS.iter().find_map(|p| path.strip_prefix(p)) {
        if (!rest.is_empty() && !rest.starts_with('/')) || rest.contains("${") {
            return false;
        }
    } else if path.contains("${") {
        return false;
    }
    !path.split('/').any(|segment| segment == "..")
}

/// `valid_host_name`: 1 to 128 of `[A-Za-z0-9_.:-]`, without `..`.
fn host_name(name: &str) -> bool {
    (1..=128).contains(&name.chars().count())
        && name.chars().all(|c| alphanumeric(c) || "_.:-".contains(c))
        && !name.contains("..")
}

/// `capabilities.host`: a name, or a prefix of one ending in `*`.
fn host_function(name: &str) -> bool {
    match name.strip_suffix('*') {
        Some(prefix) => prefix.is_empty() || host_name(prefix),
        None => host_name(name),
    }
}

/// `openUrl.schemes`: a URL scheme.
fn url_scheme(scheme: &str) -> bool {
    scheme.starts_with(|c: char| c.is_ascii_alphabetic())
        && scheme.chars().all(|c| alphanumeric(c) || "+-.".contains(c))
}

/// `http_grant`: whether NSH reads a `network.http` entry. Each key but
/// `host` and `port` takes a string or a list of them.
fn http_entry(entry: &Json) -> bool {
    let list = |key: &str| -> Option<Vec<&str>> {
        match entry.get(key) {
            None => Some(vec![]),
            Some(Json::String(s)) => Some(vec![s.as_str()]),
            Some(Json::Array(items)) => items
                .iter()
                .map(|item| match item {
                    Json::String(s) => Some(s.as_str()),
                    _ => None,
                })
                .collect(),
            Some(_) => None,
        }
    };
    let Some(Json::String(host)) = entry.get("host") else {
        return false;
    };
    if !host_pattern(host) {
        return false;
    }
    let methods_ok = list("methods").is_some_and(|methods| {
        methods
            .iter()
            .all(|m| !m.is_empty() && m.chars().all(|c| c.is_ascii_alphabetic() || c == '-'))
    });
    if !methods_ok {
        return false;
    }
    for key in ["scheme", "schemes"] {
        let ok = list(key).is_some_and(|schemes| {
            schemes
                .iter()
                .all(|s| HTTP_SCHEMES.contains(&s.to_ascii_lowercase().as_str()))
        });
        if !ok {
            return false;
        }
    }
    if let Some(port) = entry.get("port") {
        let ok = matches!(port, Json::Number(text)
            if text.bytes().all(|c| c.is_ascii_digit())
                && text.parse::<u64>().is_ok_and(|n| (1..=65535).contains(&n)));
        if !ok {
            return false;
        }
    }
    ["paths", "pathPrefix", "pathPrefixes", "path_prefixes"]
        .iter()
        .all(|key| list(key).is_some_and(|paths| paths.iter().all(|p| http_path(p))))
}

/// A `network.http` path or prefix: from `/`, without `*`, `?` or `#`, and
/// no `.` or `..` segment as a URL parser splits it (`path_as_sent`).
fn http_path(path: &str) -> bool {
    if !path.starts_with('/') || path.contains(['*', '?', '#']) {
        return false;
    }
    let sent: String = path
        .chars()
        .filter(|c| !"\t\n\r".contains(*c))
        .map(|c| if c == '\\' { '/' } else { c })
        .collect();
    !sent.split('/').any(|segment| {
        let decoded = segment.to_ascii_lowercase().replace("%2e", ".");
        decoded == "." || decoded == ".."
    })
}

// Comparing

fn listed(declared: &[String], grant: &[String]) -> bool {
    declared.iter().all(|name| grant.contains(name))
}

fn some_within(declared: &SomeOrAll, grant: &SomeOrAll) -> bool {
    match (declared, grant) {
        (_, None) => true,
        (None, Some(_)) => false,
        (Some(declared), Some(grant)) => listed(declared, grant),
    }
}

/// `windows.levels`: NSH reads every level in an empty list but
/// `screenSaver`, which a grant allows only by naming it.
fn levels_within(declared: &SomeOrAll, grant: &SomeOrAll) -> bool {
    match grant {
        None => !declared
            .as_ref()
            .is_some_and(|levels| levels.iter().any(|l| l == "screenSaver")),
        Some(_) => some_within(declared, grant),
    }
}

fn hosts_within(declared: &[String], grant: &[String]) -> bool {
    grant.iter().any(|g| g == "*") || listed(declared, grant)
}

/// `nsh/host` functions: a name, or a prefix ending in `*`.
fn host_functions_within(declared: &[String], grant: &[String]) -> bool {
    declared.iter().all(|name| {
        let wanted = name.strip_suffix('*').unwrap_or(name);
        grant.iter().any(|g| match g.strip_suffix('*') {
            Some(prefix) => wanted.starts_with(prefix),
            None => g == name,
        })
    })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// `packages/hatch-platform-ui/grant-vectors.json`, which the
    /// TypeScript, Swift and Kotlin checks run too.
    pub fn vectors() -> Json {
        let file = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../../packages/hatch-platform-ui/grant-vectors.json");
        Json::read(&std::fs::read(&file).expect("the vectors are in the repository"))
            .expect("the vectors are plain JSON")
    }

    pub fn grant_named(vectors: &Json, name: &str) -> Grant {
        Grant::read(vectors.get("grants").and_then(|g| g.get(name)).expect(name)).expect(name)
    }

    #[test]
    fn reads_capabilities_as_nsh_does() {
        let vectors = vectors();
        let file_keys = vectors.get("keys").and_then(Json::members).unwrap();
        assert_eq!(file_keys.len(), KEYS.len());
        for (section, names) in file_keys {
            let Json::Array(names) = names else {
                panic!("{section}")
            };
            let names: Vec<&str> = names
                .iter()
                .map(|n| match n {
                    Json::String(s) => s.as_str(),
                    _ => panic!("{section}"),
                })
                .collect();
            assert_eq!(names, keys(section), "{section}");
        }
        let Some(Json::Array(cases)) = vectors.get("capabilities") else {
            panic!("capabilities")
        };
        assert!(!cases.is_empty());
        for vector in cases {
            let name = match vector.get("grant") {
                Some(Json::String(name)) => name.as_str(),
                _ => "platformUi",
            };
            let grant = grant_named(&vectors, name);
            let excess = match vector.get("excess") {
                Some(Json::String(path)) => Some(path.clone()),
                _ => None,
            };
            let declared = vector.get("declared").unwrap();
            assert_eq!(
                grant_excess(declared, &grant),
                excess,
                "{} against {name}",
                declared.canonical()
            );
        }
    }

    #[test]
    fn the_hosts_grant_reads_as_json() {
        assert!(Grant::from_json(br#"{"picker":true,"openUrl":{"schemes":["https"]}}"#).is_some());
        assert!(Grant::from_json(br#"{"picker":true,"picker":false}"#).is_none());
        assert!(Grant::from_json(br#"{"bluetooth":true}"#).is_none());
    }
}
