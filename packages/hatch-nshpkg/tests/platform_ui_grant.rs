//! Checks the platform UI's grant check (check 5 of
//! `docs/platform-ui-host.md`) against NSH 0.11.0 itself: every vector of
//! `packages/hatch-platform-ui/grant-vectors.json`, which `scripts/grant.ts`
//! and the Swift and Kotlin cores run, is read by NSH's own parse and tried
//! with NSH's own permission checks. A vector the check covers must allow
//! nothing the grant does not; one it refuses as wider must allow something
//! the grant does not. The keys NSH reads are compared with the vectors'
//! `keys`, so an NSH release that reads another key fails here first.

use std::collections::BTreeSet;
use std::path::Path;

use nsh_core::access::{Access, Capabilities, TrustedPaths, WebMedia};
use nsh_core::desktop::{WindowAttributes, WindowKind, WindowLevel, WindowPointerEvents};
use serde_json::{Map, Value, json};

fn vectors() -> Value {
    let file =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../hatch-platform-ui/grant-vectors.json");
    serde_json::from_str(&std::fs::read_to_string(file).expect("grant-vectors.json"))
        .expect("grant-vectors.json is JSON")
}

fn access(declared: &Capabilities) -> Access {
    Access {
        declared: declared.clone(),
        granted: None,
    }
}

/// Every string in `value`, for probes made of what a vector names.
fn strings(value: &Value, out: &mut BTreeSet<String>) {
    match value {
        Value::String(s) => {
            out.insert(s.clone());
        }
        Value::Array(items) => items.iter().for_each(|v| strings(v, out)),
        Value::Object(map) => map.values().for_each(|v| strings(v, out)),
        _ => {}
    }
}

type Probe = (String, Box<dyn Fn(&Access) -> bool>);

/// What an app may try, made of the names both sides use and of names
/// neither does.
fn probes(declared: &Value, grant: &Value) -> Vec<Probe> {
    let mut tokens = BTreeSet::new();
    strings(declared, &mut tokens);
    strings(grant, &mut tokens);
    let mut probes: Vec<Probe> = Vec::new();
    let mut add = |name: String, f: Box<dyn Fn(&Access) -> bool>| probes.push((name, f));

    for (name, f) in [
        (
            "statusBar",
            Access::allows_status_bar as fn(&Access) -> bool,
        ),
        ("clipboard", Access::allows_clipboard),
        ("picker", Access::allows_picker),
        ("share", Access::allows_share),
        ("speech", Access::allows_speech),
        ("notifications", Access::allows_notifications),
        ("audio", Access::allows_audio),
        ("mediaSession", Access::allows_media_session),
        ("application", Access::allows_application),
        ("homeDir", Access::allows_home_dir),
        ("exit", Access::allows_exit),
        ("webviews", Access::allows_webviews),
        ("runtimeOrigin", Access::allows_runtime_origin),
        ("webInput", Access::allows_web_input),
    ] {
        add(name.into(), Box::new(f));
    }
    add(
        "mediaLibrary".into(),
        Box::new(|a| a.allows_media("content://media/external/images/media/1")),
    );
    for media in [WebMedia::Microphone, WebMedia::Camera] {
        add(
            format!("webMedia {media:?}"),
            Box::new(move |a| a.allows_web_media(media)),
        );
    }

    let mut words: BTreeSet<String> = tokens.clone();
    words.extend(["sh", "/bin/sh", "SECRET_TOKEN", "hatch.rpc", "x"].map(String::from));
    for word in &words {
        let w = word.clone();
        add(
            format!("process {w}"),
            Box::new(move |a| a.allows_process(&w)),
        );
        let w = word.clone();
        add(format!("env {w}"), Box::new(move |a| a.allows_env(&w)));
        for name in [word.clone(), format!("{}probe", word.trim_end_matches('*'))] {
            add(
                format!("host {name}"),
                Box::new(move |a| a.allows_host(&name)),
            );
        }
    }

    let mut hosts: BTreeSet<String> = ["evil.test", "api.example.test", "cdn.example.test"]
        .map(String::from)
        .into();
    let mut paths: BTreeSet<String> = ["/", "/v1", "/v1/users", "/v2/x"].map(String::from).into();
    let mut sockets = vec![
        ("db.example.test".to_owned(), 5432),
        ("evil.test".to_owned(), 22),
    ];
    for token in &tokens {
        if token == "*" {
            hosts.insert("anything.test".into());
        } else if let Some(rest) = token.strip_prefix("*.") {
            hosts.insert(format!("probe.{rest}"));
        } else if token.starts_with('/') {
            paths.insert(token.clone());
        } else if let Some((host, port)) = token.rsplit_once(':')
            && let Ok(port) = port.parse::<u16>()
        {
            sockets.push((host.to_owned(), port));
        } else if token.contains('.') {
            hosts.insert(token.clone());
        }
    }
    for host in &hosts {
        for scheme in ["http", "https"] {
            let url = format!("{scheme}://{host}/");
            add(
                format!("webview {url}"),
                Box::new(move |a| a.allows_webview(&url)),
            );
            for port in ["", ":8443"] {
                for path in &paths {
                    for method in ["GET", "POST", "DELETE"] {
                        let url = format!("{scheme}://{host}{port}{path}");
                        add(
                            format!("{method} {url}"),
                            Box::new(move |a| a.allows_http(method, &url)),
                        );
                    }
                }
            }
        }
    }
    for (host, port) in sockets {
        add(
            format!("socket {host}:{port}"),
            Box::new(move |a| a.allows_socket(&host, port)),
        );
    }

    let mut schemes: BTreeSet<String> = ["https", "http", "mailto", "file", "tel", "javascript"]
        .map(String::from)
        .into();
    schemes.extend(tokens.iter().map(|t| t.to_ascii_lowercase()));
    for scheme in schemes {
        let url = format!("{scheme}:probe");
        add(
            format!("openUrl {url}"),
            Box::new(move |a| a.allows_open_url(&url)),
        );
    }

    let data_dir = Path::new("/hatch-oracle-data");
    let mut trusted = TrustedPaths::default();
    trusted.cache_dir = Some("/hatch-oracle-cache".into());
    // `${dataDir}` and `${cacheDir}` as written and as the absolute paths a
    // host resolves them to.
    let mut files: BTreeSet<String> = [
        "/",
        "/etc/hatch-probe",
        "${dataDir}/probe",
        "/hatch-oracle-data/probe",
        "${cacheDir}/probe",
        "/hatch-oracle-cache/probe",
    ]
    .map(String::from)
    .into();
    for token in &tokens {
        if token.starts_with('/') || token.starts_with("${") {
            files.insert(token.clone());
            files.insert(format!("{token}/probe"));
        }
    }
    for file in files {
        for write in [false, true] {
            let file = file.clone();
            let trusted = trusted.clone();
            add(
                format!("fs {} {file}", if write { "write" } else { "read" }),
                Box::new(move |a| {
                    a.authorize_file_with_paths(Path::new(&file), data_dir, &trusted, write)
                        .is_ok()
                }),
            );
        }
    }

    let kinds = [
        WindowKind::Normal,
        WindowKind::Dialog,
        WindowKind::Panel,
        WindowKind::Popup,
        WindowKind::Overlay,
    ];
    let levels = [
        None,
        Some(WindowLevel::Normal),
        Some(WindowLevel::Floating),
        Some(WindowLevel::AboveDock),
        Some(WindowLevel::DesktopIcon),
        Some(WindowLevel::ScreenSaver),
    ];
    for kind in kinds {
        for level in levels {
            for through in [false, true] {
                let mut attributes = WindowAttributes::default();
                attributes.level = level;
                if through {
                    attributes.pointer_events = Some(WindowPointerEvents::None);
                }
                let denied = attributes.clone();
                add(
                    format!("main window {level:?} through={through}"),
                    Box::new(move |a| a.deny_window_attributes(&mut denied.clone()).is_empty()),
                );
                for open in [0, 1, 2, 5, 1000] {
                    let attributes = attributes.clone();
                    add(
                        format!("window {kind:?} {level:?} through={through} open={open}"),
                        Box::new(move |a| a.check_window(kind, &attributes, open).is_ok()),
                    );
                }
            }
        }
    }
    probes
}

#[test]
fn every_capability_vector_reads_as_nsh_reads_it() {
    let vectors = vectors();
    let grants = vectors["grants"].as_object().expect("grants");
    for (name, grant) in grants {
        let (_, dropped) = Capabilities::from_json_lenient(grant).expect("grant");
        assert!(dropped.is_empty(), "grant {name} drops {dropped:?}");
        Capabilities::from_json(grant).unwrap_or_else(|e| panic!("grant {name}: {e}"));
    }
    let cases = vectors["capabilities"].as_array().expect("capabilities");
    assert!(!cases.is_empty());
    for case in cases {
        let declared = &case["declared"];
        let grant_name = case["grant"].as_str().unwrap_or("platformUi");
        let grant_json = &grants[grant_name];
        let grant = access(&Capabilities::from_json(grant_json).unwrap());
        let nsh = case["nsh"].as_str().expect("nsh");
        let excess = &case["excess"];
        assert_eq!(
            excess.is_null(),
            nsh == "within",
            "{declared}: `excess` null exactly when `nsh` is within"
        );
        let parsed = Capabilities::from_json(declared);
        if nsh == "unreadable" {
            assert!(parsed.is_err(), "{declared}: NSH reads it ({parsed:?})");
            continue;
        }
        let parsed = parsed.unwrap_or_else(|e| panic!("{declared}: NSH refuses it: {e}"));
        let declared_access = access(&parsed);
        let beyond: Vec<String> = probes(declared, grant_json)
            .into_iter()
            .filter(|(_, allows)| allows(&declared_access) && !allows(&grant))
            .map(|(name, _)| name)
            .collect();
        match nsh {
            "within" | "conservative" => assert!(
                beyond.is_empty(),
                "{declared} against {grant_name}: NSH allows {beyond:?} beyond the grant"
            ),
            "wider" => assert!(
                !beyond.is_empty(),
                "{declared} against {grant_name}: NSH allows nothing beyond the grant"
            ),
            other => panic!("{declared}: unknown nsh `{other}`"),
        }
    }
}

/// The keys `from_json` names for an unknown one in `value`.
fn known_keys(value: Value) -> BTreeSet<String> {
    let error = Capabilities::from_json(&value).expect_err("an unknown key");
    let (_, known) = error
        .split_once("(known: ")
        .unwrap_or_else(|| panic!("{value}: {error}"));
    known
        .trim_end_matches(')')
        .split(", ")
        .map(String::from)
        .collect()
}

#[test]
fn the_vectors_name_every_key_nsh_reads() {
    let vectors = vectors();
    let keys: &Map<String, Value> = vectors["keys"].as_object().expect("keys");
    let probe = "zzUnknown";
    for (section, value) in [
        ("capabilities", json!({ probe: true })),
        ("network", json!({ "network": { probe: true } })),
        (
            "network.http[]",
            json!({ "network": { "http": [{ "host": "a.test", probe: true }] } }),
        ),
        ("webview", json!({ "webview": { probe: true } })),
        ("openUrl", json!({ "openUrl": { probe: true } })),
        ("process", json!({ "process": { probe: true } })),
        ("fs", json!({ "fs": { probe: true } })),
        ("windows", json!({ "windows": { probe: true } })),
    ] {
        let expected: BTreeSet<String> = keys[section]
            .as_array()
            .unwrap_or_else(|| panic!("keys.{section}"))
            .iter()
            .map(|k| k.as_str().unwrap().to_owned())
            .collect();
        assert_eq!(known_keys(value), expected, "keys.{section}");
    }
    assert_eq!(keys.len(), 8, "every object NSH reads keys of");
}

#[test]
fn headers_refused_as_no_json_are_exactly_those_nsh_cannot_read() {
    let vectors = vectors();
    for case in vectors["headers"].as_array().expect("headers") {
        let header = case["header"].as_str().unwrap();
        let unreadable = case["unreadable"].as_bool() == Some(true);
        assert_eq!(
            serde_json::from_str::<Map<String, Value>>(header).is_err(),
            unreadable,
            "{header}: NSH's reading differs from the vector's"
        );
    }
}

/// The oracle is NSH's own parse only while it is the release the platform
/// runs: `nsh-core` (pinned for these tests alone), `nsh-package` (what
/// `hatch-nshpkg` packs for) and the platform's `NSH_VERSION` must agree, so
/// moving to another release fails here until the vectors are checked
/// against it.
#[test]
fn the_oracle_is_the_nsh_release_the_platform_runs() {
    let toolchain =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../src/server/apps/native/nsh-toolchain.ts");
    let source = std::fs::read_to_string(toolchain).expect("nsh-toolchain.ts");
    let platform = source
        .lines()
        .find_map(|line| line.strip_prefix("export const NSH_VERSION = '"))
        .and_then(|rest| rest.strip_suffix("';"))
        .expect("nsh-toolchain.ts names NSH_VERSION");
    assert_eq!(nsh_core::element::description::VERSION, platform);
    assert_eq!(nsh_package::RUNTIME_VERSION, platform);
}
