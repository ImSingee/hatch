//! The platform's catalog of native capabilities
//! (`packages/hatch-manifest/src/native-capabilities.ts`): its version and
//! ids, which a repository test keeps equal, which are sensitive, and the
//! grants an App holds.
//!
//! An App declares the capabilities it uses; the platform grants them; the
//! shell grants NSH the host calls of a granted capability by its prefix,
//! `hatch.native.<id>.*`, so the shell needs no list of each capability's
//! calls.

use serde_json::Value;
use std::collections::{BTreeMap, HashSet};

/// A capability's static params: each name a list of values.
pub type Params = BTreeMap<String, Vec<String>>;

pub const CATALOG_VERSION: u32 = 1;

pub const IDS: [&str; 11] = [
    "background-task",
    "menu-bar",
    "live-activity",
    "media",
    "fullscreen",
    "widget",
    "shortcut",
    "device-http",
    "siri",
    "alarm",
    "health",
];

/// The capabilities this shell implements. None yet: each capability adds
/// its id when its implementation lands.
pub const OFFERED: [&str; 0] = [];

/// Sensitive whatever their params.
const ALWAYS_SENSITIVE: [&str; 3] = ["device-http", "alarm", "health"];
/// Sensitive only when the App uses a value of this param.
const SENSITIVE_PARAMS: [(&str, &str); 1] = [("media", "capture")];

pub fn is_catalog_id(id: &str) -> bool {
    IDS.contains(&id)
}

/// The param through which `id` is sensitive (`media` capturing), if any.
pub fn sensitive_param(id: &str) -> Option<&'static str> {
    SENSITIVE_PARAMS
        .iter()
        .find(|(capability, _)| *capability == id)
        .map(|(_, param)| *param)
}

/// Whether `id` with `params` needs the device user's consent.
pub fn is_sensitive(id: &str, params: &Params) -> bool {
    if ALWAYS_SENSITIVE.contains(&id) {
        return true;
    }
    sensitive_param(id).is_some_and(|param| params.get(param).is_some_and(|v| !v.is_empty()))
}

/// The host-call pattern that grants every call of `id`.
pub fn host_pattern(id: &str) -> String {
    format!("hatch.native.{id}.*")
}

/// The catalog ids among `ids`, in catalog order, each once; anything else
/// is dropped.
pub fn ordered<'a>(ids: impl IntoIterator<Item = &'a str>) -> Vec<&'static str> {
    let members: HashSet<&str> = ids.into_iter().collect();
    IDS.into_iter().filter(|id| members.contains(id)).collect()
}

/// A native capability granted to an App, with the params in effect.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NativeGrant {
    pub capability: String,
    pub params: Params,
}

/// The native capabilities an App holds, as `GetApp` reports them
/// (`frontend.nativeGrants`), in the platform's order: what the shell grants
/// NSH when it opens the App. Read again whenever an engine starts (an open
/// while the App is not running, or a reload), so a grant change applies
/// from the next start.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct NativeGrants {
    grants: Vec<NativeGrant>,
}

impl NativeGrants {
    /// Parses `nativeGrants`: only catalog ids, the first entry of an id,
    /// well-formed params. Anything else (a missing or malformed field) is
    /// no grant.
    pub fn parse(value: &Value) -> Self {
        let Value::Array(entries) = value else {
            return Self::default();
        };
        let mut grants: Vec<NativeGrant> = Vec::new();
        for entry in entries {
            let Some(capability) = entry
                .get("capability")
                .and_then(Value::as_str)
                .filter(|id| is_catalog_id(id))
            else {
                continue;
            };
            if grants.iter().any(|g| g.capability == capability) {
                continue;
            }
            let Some(params) = parse_params(entry.get("params")) else {
                continue;
            };
            grants.push(NativeGrant {
                capability: capability.to_owned(),
                params,
            });
        }
        Self { grants }
    }

    /// The granted ids, in grant order.
    pub fn ids(&self) -> impl Iterator<Item = &str> {
        self.grants.iter().map(|g| g.capability.as_str())
    }

    pub fn holds(&self, id: &str) -> bool {
        self.grants.iter().any(|g| g.capability == id)
    }

    pub fn params(&self, id: &str) -> Option<&Params> {
        self.grants
            .iter()
            .find(|g| g.capability == id)
            .map(|g| &g.params)
    }

    /// The host-call patterns of the granted capabilities, in grant order.
    pub fn host_patterns(&self) -> Vec<String> {
        self.ids().map(host_pattern).collect()
    }
}

/// `{ "<name>": ["<value>", ...] }`; absent or null is none, anything else
/// malformed.
fn parse_params(value: Option<&Value>) -> Option<Params> {
    match value {
        None | Some(Value::Null) => Some(Params::new()),
        Some(Value::Object(map)) => map
            .iter()
            .map(|(name, values)| {
                let values = values
                    .as_array()?
                    .iter()
                    .map(|v| v.as_str().map(str::to_owned))
                    .collect::<Option<Vec<_>>>()?;
                Some((name.clone(), values))
            })
            .collect(),
        Some(_) => None,
    }
}

/// Native components of a capability render only for an App that holds it,
/// in a shell that offers it; anything else gets an empty placeholder.
pub struct NativeComponentGate;

impl NativeComponentGate {
    pub fn make<T>(
        capability: &str,
        grants: &NativeGrants,
        offered: &[&str],
        make: impl FnOnce() -> T,
        placeholder: impl FnOnce() -> T,
    ) -> T {
        if grants.holds(capability) && offered.contains(&capability) {
            make()
        } else {
            placeholder()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn params(pairs: &[(&str, &[&str])]) -> Params {
        pairs
            .iter()
            .map(|(name, values)| {
                (
                    (*name).to_owned(),
                    values.iter().map(|v| (*v).to_owned()).collect(),
                )
            })
            .collect()
    }

    #[test]
    fn sensitivity_follows_the_catalog() {
        for id in ["device-http", "alarm", "health"] {
            assert!(is_sensitive(id, &Params::new()), "{id}");
        }
        assert!(!is_sensitive("media", &Params::new()));
        assert!(!is_sensitive("media", &params(&[("capture", &[])])));
        assert!(is_sensitive("media", &params(&[("capture", &["camera"])])));
        assert!(is_sensitive(
            "media",
            &params(&[("capture", &["microphone"])])
        ));
        for id in ["widget", "background-task", "menu-bar", "siri"] {
            assert!(!is_sensitive(id, &Params::new()), "{id}");
        }
    }

    #[test]
    fn parse_keeps_catalog_ids_once_and_drops_malformed_entries() {
        let grants = NativeGrants::parse(&json!([
            { "capability": "health", "params": { "types": ["steps", "sleep"] } },
            { "capability": "camera" },
            { "capability": 3 },
            "widget",
            { "params": {} },
            { "capability": "widget", "params": ["x"] },
            { "capability": "media", "params": { "capture": "camera" } },
            { "capability": "media", "params": { "capture": [1] } },
            { "capability": "widget", "params": null },
            { "capability": "health", "params": { "types": ["weight"] } },
            { "capability": "alarm" },
        ]));
        assert_eq!(
            grants.ids().collect::<Vec<_>>(),
            ["health", "widget", "alarm"]
        );
        assert_eq!(
            grants.params("health"),
            Some(&params(&[("types", &["steps", "sleep"])]))
        );
        assert_eq!(grants.params("widget"), Some(&Params::new()));
        assert!(grants.holds("alarm"));
        assert!(!grants.holds("media"));
        assert!(!grants.holds("camera"));
        assert_eq!(
            grants.host_patterns(),
            [
                "hatch.native.health.*",
                "hatch.native.widget.*",
                "hatch.native.alarm.*"
            ]
        );
    }

    #[test]
    fn anything_but_a_list_is_no_grant() {
        for value in [
            Value::Null,
            json!({}),
            json!("health"),
            json!({ "capability": "health" }),
            json!(1),
        ] {
            assert_eq!(
                NativeGrants::parse(&value),
                NativeGrants::default(),
                "{value}"
            );
        }
    }

    #[test]
    fn the_component_gate_needs_a_grant_and_an_offer() {
        let grants = NativeGrants::parse(&json!([{ "capability": "widget" }]));
        let gate = |capability: &str, grants: &NativeGrants, offered: &[&str]| {
            NativeComponentGate::make(capability, grants, offered, || "made", || "empty")
        };
        assert_eq!(gate("widget", &grants, &["widget"]), "made");
        assert_eq!(gate("widget", &grants, &[]), "empty");
        assert_eq!(
            gate("widget", &NativeGrants::default(), &["widget"]),
            "empty"
        );
        assert_eq!(gate("health", &grants, &["widget", "health"]), "empty");
        assert_eq!(gate("widget", &grants, &OFFERED), "empty");
    }
}
