//! What a native App may do in this app: the host calls of its bridge, plus
//! the calls of the native capabilities the App holds, and nothing else.
//!
//! NSH treats a missing grant as "whatever the App declared", so the grant
//! is always given explicitly: an App whose package declared the network,
//! the clipboard, files or URLs still gets none of them here. NSH allows a
//! host call only when both the package's declaration and this grant name
//! it.

use nsh_engine::{parse_capabilities, Policy};

use super::capabilities::NativeGrants;

/// The base host calls every native App may make: the platform's list
/// (`NATIVE_HOST_CALLS` in `src/server/apps/native/nsh-config.ts`), the same
/// on every shell. Exact names; a held capability adds its prefix
/// (`hatch.native.<id>.*`) in [`grant_json`].
pub const HOST_CALLS: [&str; 9] = [
    "hatch.rpc",
    "hatch.data.query",
    "hatch.data.mutate",
    "hatch.data.events",
    "hatch.theme.get",
    "hatch.nav.setTitle",
    "hatch.nav.setRoute",
    "hatch.nav.open",
    "hatch.native.supports",
];

/// The grant as NSH's capabilities JSON: `{ "host": [...] }` with the base
/// calls in order, then `hatch.native.<id>.*` for each capability in
/// `grants`, in grant order; every other capability denied.
pub fn grant_json(grants: &NativeGrants) -> String {
    let mut host: Vec<String> = HOST_CALLS.iter().map(|name| (*name).to_owned()).collect();
    host.extend(grants.host_patterns());
    serde_json::json!({ "host": host }).to_string()
}

/// The policy a verified package runs under: what it declared (from its
/// signed capabilities), at most the grant for the App's `grants`.
pub fn policy(declared: Policy, grants: &NativeGrants) -> Policy {
    let granted = parse_capabilities(&grant_json(grants)).expect("the grant parses");
    Policy {
        granted: Some(granted),
        ..declared
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn no_grants() -> NativeGrants {
        NativeGrants::default()
    }

    fn holding(ids: &[&str]) -> NativeGrants {
        NativeGrants::parse(&json!(ids
            .iter()
            .map(|id| json!({ "capability": id }))
            .collect::<Vec<_>>()))
    }

    /// What an App could declare at most: every capability NSH knows.
    fn greedy_declaration() -> Policy {
        let declared = parse_capabilities(
            r#"{
                "network": { "hosts": ["*"], "http": ["*"] },
                "fs": { "read": ["*"], "write": ["*"] },
                "clipboard": true,
                "picker": true,
                "share": true,
                "notifications": true,
                "statusBar": true,
                "openUrl": true,
                "webview": ["*"],
                "host": ["*"]
            }"#,
        )
        .expect("declaration parses");
        Policy {
            declared: Some(declared),
            ..Policy::default()
        }
    }

    #[test]
    fn grants_exactly_the_bridge() {
        let access = policy(greedy_declaration(), &no_grants()).access();
        for name in HOST_CALLS {
            assert!(access.allows_host(name), "{name} should be granted");
        }
        for name in [
            "hatch.native.camera.take",
            "hatch.rpcx",
            "hatch.data",
            "hatch.data.query.more",
            "hatch.theme.set",
            "other.call",
        ] {
            assert!(!access.allows_host(name), "{name} must not be granted");
        }
    }

    #[test]
    fn denies_everything_a_package_declares_beyond_the_bridge() {
        let access = policy(greedy_declaration(), &no_grants()).access();
        assert!(!access.allows_http("GET", "https://example.com/"));
        assert!(!access.allows_http("POST", "http://localhost:3000/api/rpc"));
        assert!(!access.allows_websocket("wss://example.com/"));
        assert!(!access.allows_clipboard());
        assert!(!access.allows_picker());
        assert!(!access.allows_share());
        assert!(!access.allows_notifications());
        assert!(!access.allows_open_url("https://example.com/"));
        assert!(!access.allows_open_url("mailto:someone@example.com"));
        assert!(!access.allows_webviews());
        assert!(!access.allows_home_dir());
    }

    #[test]
    fn an_undeclared_package_gets_nothing() {
        // No declaration at all: without the grant NSH would give every
        // capability but host calls, which always need a declaration.
        let access = policy(Policy::default(), &holding(&["health"])).access();
        assert!(!access.allows_host("hatch.rpc"));
        assert!(!access.allows_http("GET", "https://example.com/"));
        assert!(!access.allows_clipboard());
        assert!(!access.allows_open_url("https://example.com/"));
    }

    #[test]
    fn the_grant_cannot_widen_a_narrow_declaration() {
        let declared = parse_capabilities(r#"{ "host": ["hatch.rpc"] }"#).unwrap();
        let access = policy(
            Policy {
                declared: Some(declared),
                ..Policy::default()
            },
            &holding(&["health"]),
        )
        .access();
        assert!(access.allows_host("hatch.rpc"));
        assert!(!access.allows_host("hatch.data.query"));
        assert!(!access.allows_host("hatch.native.health.read"));
    }

    #[test]
    fn without_grants_the_document_is_the_base_calls() {
        assert_eq!(
            grant_json(&no_grants()),
            json!({ "host": HOST_CALLS }).to_string()
        );
    }

    #[test]
    fn each_granted_capability_adds_its_prefix() {
        let document: serde_json::Value =
            serde_json::from_str(&grant_json(&holding(&["widget", "health"]))).unwrap();
        let mut expected: Vec<String> = HOST_CALLS.iter().map(|n| (*n).to_owned()).collect();
        expected.push("hatch.native.widget.*".into());
        expected.push("hatch.native.health.*".into());
        assert_eq!(document, json!({ "host": expected }));
    }

    #[test]
    fn only_granted_prefixes_reach_nsh() {
        let declared = parse_capabilities(
            &json!({
                "host": HOST_CALLS
                    .iter()
                    .map(|n| (*n).to_owned())
                    .chain(["hatch.native.health.*".into(), "hatch.native.widget.*".into()])
                    .collect::<Vec<String>>()
            })
            .to_string(),
        )
        .unwrap();
        let access = policy(
            Policy {
                declared: Some(declared),
                ..Policy::default()
            },
            &holding(&["health"]),
        )
        .access();
        assert!(access.allows_host("hatch.native.health.read"));
        assert!(!access.allows_host("hatch.native.widget.reload"));
        assert!(!access.allows_host("hatch.native.healthx.read"));
        assert!(!access.allows_host("hatch.native.health"));
        assert!(access.allows_host("hatch.rpc"));
    }

    #[test]
    fn a_greedy_declaration_gets_only_the_held_prefixes() {
        let access = policy(greedy_declaration(), &holding(&["alarm"])).access();
        assert!(access.allows_host("hatch.native.alarm.set"));
        assert!(!access.allows_host("hatch.native.health.read"));
        assert!(!access.allows_host("hatch.nativex"));
    }
}
