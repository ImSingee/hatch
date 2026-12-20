//! The copy of the platform UI the binary carries (`build.rs`), and the
//! bundle each engine runs it from.

use hatch_desktop_core::contract::PICKER_CALLS;
use hatch_desktop_core::host::Role;
use nsh_core::access::Capabilities;
use nsh_engine::Bundle;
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

/// What an engine of `role` is granted: what the copy declares, narrowed.
/// The picker reaches no host itself (the host probes and signs in for
/// it). A signed-in engine reaches only its own instance (its scheme, host
/// and port: `network.hosts` would grant every port and scheme of the host
/// name), and loses the picker's calls, which the host refuses by role as
/// well.
pub fn grant(role: &Role) -> Value {
    let mut grant = declared();
    let rules = match role {
        Role::Picker => vec![],
        Role::SignedIn { origin } => {
            if let Some(calls) = grant.get_mut("host").and_then(Value::as_array_mut) {
                calls.retain(|call| {
                    !call
                        .as_str()
                        .is_some_and(|name| PICKER_CALLS.contains(&name))
                });
            }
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
/// requests (no port, an IPv6 literal in brackets), its scheme with the
/// matching WebSocket one, and its port, the scheme's default when the
/// origin has none.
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
    let (schemes, default_port) = match scheme {
        "https" => (["https", "wss"], 443),
        "http" => (["http", "ws"], 80),
        _ => return None,
    };
    let port = match port {
        Some(port) => port.parse::<u16>().ok()?,
        None => default_port,
    };
    (!host.is_empty()).then(|| {
        serde_json::json!({
            "host": host.to_ascii_lowercase(),
            "schemes": schemes,
            "port": port,
        })
    })
}

/// The bundle an engine of `role` runs.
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
mod tests {
    use super::*;
    use hatch_desktop_core::contract::{HELLO, INSTANCES_CHOOSE, SESSION_GET};

    #[test]
    fn a_signed_in_engine_is_not_granted_the_pickers_calls() {
        let calls = |role: &Role| -> Vec<String> {
            grant(role)["host"]
                .as_array()
                .unwrap()
                .iter()
                .map(|c| c.as_str().unwrap().to_owned())
                .collect()
        };
        let picker = calls(&Role::Picker);
        let signed_in = calls(&Role::SignedIn {
            origin: "https://hatch.example".into(),
        });
        for call in PICKER_CALLS {
            assert!(picker.iter().any(|c| c == call), "{call}");
            assert!(!signed_in.iter().any(|c| c == call), "{call}");
        }
        for call in [HELLO, SESSION_GET, INSTANCES_CHOOSE] {
            assert!(signed_in.iter().any(|c| c == call), "{call}");
        }
        assert_eq!(host_calls(), picker);
        // Both parse as NSH reads them.
        let _ = bundle(&Role::Picker);
        let _ = bundle(&Role::SignedIn {
            origin: "https://hatch.example".into(),
        });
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
                &[
                    "https://hatch.example:443/api/rpc",
                    "wss://hatch.example/live",
                ][..],
                &[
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
                &["http://127.0.0.1:3000/api/rpc", "ws://127.0.0.1:3000/live"][..],
                &[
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
