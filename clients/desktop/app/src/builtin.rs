//! The copy of the platform UI the binary carries (`build.rs`), and the
//! bundle each engine runs it from.

use hatch_desktop_core::contract::{CONTRACT_MAX, CONTRACT_MIN, PICKER_HANDLED, SIGNED_IN_HANDLED};
use hatch_desktop_core::host::{EngineStart, Role};
use hatch_desktop_core::ui_grant::Grant;
use hatch_desktop_core::ui_package::HostTerms;
use nsh_core::access::Capabilities;
use nsh_engine::{Bundle, Policy};
use serde_json::Value;

/// The NSH id the platform UI keeps its data under.
pub const APP_ID: &str = "dev.hatch.app.platform-ui";

const BYTECODE: &[u8] = include_bytes!(concat!(env!("HATCH_PLATFORM_UI_DIR"), "/bundle.nshc"));
const CAPABILITIES: &str =
    include_str!(concat!(env!("HATCH_PLATFORM_UI_DIR"), "/capabilities.json"));

/// What the built-in copy declares.
fn declared() -> Value {
    serde_json::from_str(CAPABILITIES).expect("build.rs embeds the capabilities nsh build wrote")
}

/// The host calls and posts the built-in copy may make: the names an
/// engine's channel answers.
pub fn host_calls() -> Vec<String> {
    declared()
        .get("host")
        .and_then(Value::as_array)
        .map(|calls| {
            calls
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

/// What an engine of `role` is granted: what the copy declares, narrowed
/// ("The grant it runs under"). Narrowing only removes:
///
/// - Each engine's grant names only the host calls its role may make
///   ([`PICKER_HANDLED`], [`SIGNED_IN_HANDLED`]), so NSH refuses any other
///   before it reaches the host: a second wall behind the host's own
///   refusal.
/// - The picker reaches no host itself (the host probes and signs in for
///   it) and shows no web content: no network host and no web views.
/// - A signed-in engine reaches only its own instance: its scheme, host and
///   port (`network.hosts` would grant every port and scheme of the host
///   name), and no WebSocket.
///
/// One entry widens: a signed-in engine may read any local file (on Windows
/// `/` is every local drive, and no network share). NSH opens a file the
/// user pastes or drops at its exact path, whatever the app declares, but
/// only within the host's grant, and the user may take one from anywhere.
/// The declaration names no file ([`without_files`] sees to a served
/// package's), so no other file is readable, and none is writable.
pub fn grant(role: &Role) -> Value {
    let mut grant = declared();
    let handled: &[&str] = match role {
        Role::Picker => &PICKER_HANDLED,
        Role::SignedIn { .. } => &SIGNED_IN_HANDLED,
    };
    if let Some(calls) = grant.get_mut("host").and_then(Value::as_array_mut) {
        calls.retain(|call| call.as_str().is_some_and(|name| handled.contains(&name)));
    }
    let rules = match role {
        Role::Picker => {
            if let Some(object) = grant.as_object_mut() {
                object.remove("webview");
            }
            vec![]
        }
        Role::SignedIn { origin } => {
            grant["fs"]["read"] = serde_json::json!(["/"]);
            origin_rule(origin).into_iter().collect()
        }
    };
    if let Some(network) = grant.get_mut("network").and_then(Value::as_object_mut) {
        network.insert("hosts".into(), Value::Array(vec![]));
        network.insert("http".into(), Value::from(rules));
    }
    grant
}

/// A `network.http` rule for an instance origin: its host as NSH matches
/// requests (no port, an IPv6 literal in brackets), its scheme, and its
/// port, the scheme's default when the origin has none.
fn origin_rule(origin: &str) -> Option<Value> {
    let (scheme, authority) = origin.split_once("://")?;
    let (host, port) = match authority.strip_prefix('[') {
        Some(v6) => {
            let (inner, tail) = v6.split_once(']')?;
            (format!("[{inner}]"), tail.strip_prefix(':'))
        }
        None => match authority.split_once(':') {
            Some((host, port)) => (host.to_owned(), Some(port)),
            None => (authority.to_owned(), None),
        },
    };
    let default_port = match scheme {
        "https" => 443,
        "http" => 80,
        _ => return None,
    };
    let port = match port {
        Some(port) => port.parse::<u16>().ok()?,
        None => default_port,
    };
    (!host.is_empty()).then(|| {
        serde_json::json!({
            "host": host.to_ascii_lowercase(),
            "schemes": [scheme],
            "port": port,
        })
    })
}

/// Drops the files a served package declares. Check 5 refuses a package that
/// declares any; the grant no longer would.
fn without_files(policy: &mut Policy) {
    let declared = policy.declared.get_or_insert_default();
    declared.fs = Default::default();
}

/// What tells this build of the app from another of the same version, as
/// the instance's package cache keys what it refused: the built-in copy and
/// its grant.
pub fn build_parts() -> [&'static [u8]; 2] {
    [BYTECODE, CAPABILITIES.as_bytes()]
}

/// What an instance's package is checked against: the contracts this host
/// serves, and the built-in copy's capabilities before any narrowing
/// (check 5, "The grant it runs under").
pub fn terms() -> HostTerms {
    HostTerms {
        majors: CONTRACT_MIN..=CONTRACT_MAX,
        grant: Grant::from_json(CAPABILITIES.as_bytes())
            .expect("the built-in grant reads as NSH does"),
    }
}

/// The bundle an engine runs, and where its assets are: the instance's
/// package with its own code and declaration, or the built-in copy. Both
/// run under the built-in copy's grant, as [`grant`] adapts it to the
/// engine's role: never under the package's declaration alone.
pub fn engine_bundle(start: &EngineStart) -> (Bundle, Option<std::path::PathBuf>) {
    match &start.package {
        Some(chosen) => {
            let mut bundle = chosen.loaded.bundle.clone().with_app_id(Some(APP_ID));
            let granted =
                Capabilities::from_json(&grant(&start.role)).expect("the built-in grant parses");
            bundle.policy.granted = Some(granted);
            without_files(&mut bundle.policy);
            (bundle, Some(chosen.loaded.assets.clone()))
        }
        None => (bundle(&start.role), None),
    }
}

/// The bundle an engine of `role` runs from the built-in copy.
pub fn bundle(role: &Role) -> Bundle {
    // SAFETY: the bytecode is the binary's own: `build.rs` embeds what the
    // pinned NSH release compiled from the repository's sources, and refuses
    // a copy another release compiled.
    let mut bundle = unsafe { Bundle::bytecode(BYTECODE.to_vec()) }.with_app_id(Some(APP_ID));
    let declared = Capabilities::from_json(&declared()).expect("the built-in grant parses");
    let granted = Capabilities::from_json(&grant(role)).expect("the built-in grant parses");
    bundle.policy.declared = Some(declared);
    bundle.policy.granted = Some(granted);
    bundle
}

#[cfg(test)]
mod files_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use hatch_desktop_core::contract::PICKER_CALLS;

    /// Each engine is granted the declared calls its role is answered, and
    /// the picker no web views.
    #[test]
    fn each_engine_is_granted_only_the_calls_its_role_is_answered() {
        let calls = |role: &Role| -> Vec<String> {
            grant(role)["host"]
                .as_array()
                .unwrap()
                .iter()
                .map(|c| c.as_str().unwrap().to_owned())
                .collect()
        };
        let signed_in_role = Role::SignedIn {
            origin: "https://hatch.example".into(),
        };
        for (role, handled) in [
            (Role::Picker, &PICKER_HANDLED[..]),
            (signed_in_role.clone(), &SIGNED_IN_HANDLED[..]),
        ] {
            let expected: Vec<String> = host_calls()
                .into_iter()
                .filter(|call| handled.contains(&call.as_str()))
                .collect();
            assert_eq!(calls(&role), expected);
            // The built-in copy declares every call the host answers.
            assert_eq!(expected.len(), handled.len(), "{role:?}");
        }
        for call in PICKER_CALLS {
            assert!(!calls(&signed_in_role).iter().any(|c| c == call), "{call}");
        }
        assert!(grant(&Role::Picker).get("webview").is_none());
        assert!(grant(&signed_in_role).get("webview").is_some());
        // Both parse as NSH reads them.
        let _ = bundle(&Role::Picker);
        let _ = bundle(&signed_in_role);
    }

    /// The grant an instance's package is checked against reads, and the
    /// built-in copy passes its own check.
    #[test]
    fn the_built_in_copy_declares_what_its_grant_allows() {
        let declared =
            hatch_desktop_core::strict_json::Json::read(CAPABILITIES.as_bytes()).unwrap();
        assert_eq!(
            hatch_desktop_core::ui_grant::grant_excess(&declared, &terms().grant),
            None
        );
        assert!(terms().majors.contains(&CONTRACT_MAX));
    }

    #[test]
    fn each_engine_reaches_only_its_own_instance() {
        let access = |role: &Role| nsh_core::access::Access {
            declared: Capabilities::from_json(&declared()).unwrap(),
            granted: Some(Capabilities::from_json(&grant(role)).unwrap()),
        };
        let picker = access(&Role::Picker);
        assert!(!picker.allows_http("GET", "https://hatch.example/"));
        assert_eq!(
            grant(&Role::Picker)["network"]["http"],
            serde_json::json!([])
        );
        // Each origin, then what shares its host name but not its origin.
        for (origin, reached, refused) in [
            (
                "https://hatch.example",
                &["https://hatch.example:443/api/rpc"][..],
                &[
                    "wss://hatch.example/live",
                    "http://hatch.example/api/rpc",
                    "https://hatch.example:8443/api/rpc",
                    "https://elsewhere.example/",
                ][..],
            ),
            (
                "https://hatch.example:8443",
                &["https://hatch.example:8443/api/rpc"][..],
                &[
                    "https://hatch.example/api/rpc",
                    "http://hatch.example:8443/",
                ][..],
            ),
            (
                "http://127.0.0.1:3000",
                &["http://127.0.0.1:3000/api/rpc"][..],
                &[
                    "ws://127.0.0.1:3000/live",
                    "http://127.0.0.1:3001/",
                    "https://127.0.0.1:3000/",
                    "http://127.0.0.1/",
                ][..],
            ),
            (
                "http://[::1]:3000",
                &["http://[::1]:3000/api/rpc"][..],
                &["http://[::1]:3001/", "http://[::2]:3000/"][..],
            ),
        ] {
            // As NSH checks a request: the copy's declaration and this grant.
            let signed = access(&Role::SignedIn {
                origin: origin.into(),
            });
            for url in reached {
                assert!(signed.allows_http("POST", url), "{origin}: {url}");
            }
            for url in refused {
                assert!(!signed.allows_http("POST", url), "{origin}: {url}");
            }
        }
    }
}
