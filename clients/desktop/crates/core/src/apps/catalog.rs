//! The platform's catalog of native capabilities
//! (`packages/hatch-manifest/src/native-capabilities.ts`), the grants an
//! App holds, and the grant an App's engine runs under. A repository test
//! (`src/server/apps/native/native-shell-host-calls.test.ts`) keeps the
//! lists below equal to the platform's.
//!
//! The shell grants NSH the host calls of a granted capability by its
//! prefix, `hatch.native.<id>.*`, so it needs no list of each capability's
//! calls.

use super::device::DEVICE_CALLS;
#[cfg(doc)]
use super::device::DEVICE_FEATURES;
use crate::media;
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};

pub const CATALOG_VERSION: u32 = 1;

pub const IDS: [&str; 10] = [
    "background-task",
    "menu-bar",
    "live-activity",
    "media",
    "fullscreen",
    "widget",
    "device-http",
    "actions",
    "alarm",
    "health",
];

/// The App's item in the menu bar ([`crate::menu_bar`]).
pub const MENU_BAR: &str = "menu-bar";
/// The App alone in the window, full screen ([`super::fullscreen`]).
pub const FULLSCREEN: &str = "fullscreen";
/// The App's HTTP server on this device ([`super::device_http`]).
pub const DEVICE_HTTP: &str = "device-http";

/// The App's actions in the system's Shortcuts ([`super::app_actions`]).
pub const ACTIONS: &str = "actions";

/// `offered` as an engine that runs an action has them: a server is that of
/// the App.
pub fn for_action(offered: &[&'static str]) -> Vec<&'static str> {
    let its = offered.iter().filter(|id| **id != DEVICE_HTTP);
    its.copied().collect()
}

/// Sensitive whatever their params.
pub const ALWAYS_SENSITIVE: [&str; 3] = ["device-http", "alarm", "health"];
/// Sensitive only when the App uses a value of this param.
pub const SENSITIVE_PARAMS: [(&str, &str); 1] = [("media", "capture")];

/// The host calls every native App may make: the platform's list
/// (`NATIVE_HOST_CALLS` in `src/server/apps/native/nsh-config.ts`), the same
/// on every shell. A held capability adds its prefix in [`grant`].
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

/// The calls only a Desk widget's engine may make besides, to report
/// whether it refreshes and a refresh it finished
/// (`NATIVE_WIDGET_HOST_CALLS` in `src/app-native-config.ts`).
pub const WIDGET_HOST_CALLS: [&str; 2] = ["hatch.widget.refreshable", "hatch.widget.refreshed"];

/// The calls a session's channel answers: a widget's too when it runs one.
pub fn host_calls(widget: bool) -> impl Iterator<Item = &'static str> {
    let of_widgets: &[&str] = if widget { &WIDGET_HOST_CALLS } else { &[] };
    HOST_CALLS.iter().chain(of_widgets).copied()
}

/// How an App answers an action of its menu bar item: the only call of the
/// capability.
pub const ACTION_DONE: &str = "hatch.native.menu-bar.actionDone";
/// The event an open App gets for it.
pub const ACTION_EVENT: &str = "hatch.glance-action";
/// How it answers one that Shortcuts runs, also the only one.
pub const APP_ACTION_DONE: &str = "hatch.native.actions.actionDone";

/// A way to have an App act without the user opening it.
#[derive(Debug, PartialEq, Eq)]
pub struct Acts {
    /// What the App must hold.
    pub capability: &'static str,
    /// The event a running App gets for it; its payload is what an engine
    /// started for it alone has in `host.params`, under `param`.
    pub event: &'static str,
    pub param: &'static str,
    /// `host.params.surface` of that engine.
    pub surface: &'static str,
    /// The call that answers it.
    pub done: &'static str,
    /// Whether an answer has to say `ok`. One that need not, and does not, is
    /// an answer that it failed.
    pub strict: bool,
}

/// A press in the App's menu bar item (`docs/glance.md`, "Taps").
pub static MENU_BAR_ACTS: Acts = Acts {
    capability: MENU_BAR,
    event: ACTION_EVENT,
    param: "glanceAction",
    surface: "glance-action",
    done: ACTION_DONE,
    strict: true,
};
/// One of the App's actions (`docs/app-actions.md`, "A run").
pub static APP_ACTS: Acts = Acts {
    capability: ACTIONS,
    event: "hatch.app-action",
    param: "appAction",
    surface: "app-action",
    done: APP_ACTION_DONE,
    strict: false,
};
pub static ACTS: [&Acts; 2] = [&MENU_BAR_ACTS, &APP_ACTS];

/// How an App enters and leaves full screen.
pub const FULLSCREEN_ENTER: &str = "hatch.native.fullscreen.enter";
pub const FULLSCREEN_EXIT: &str = "hatch.native.fullscreen.exit";

/// The calls for an App's server on this device, and the events it hears.
pub const SERVER_START: &str = "hatch.native.device-http.start";
pub const SERVER_STOP: &str = "hatch.native.device-http.stop";
pub const SERVER_STATUS: &str = "hatch.native.device-http.status";
pub const SERVER_RENEW_LINK: &str = "hatch.native.device-http.renewLink";
pub const SERVER_RESPOND: &str = "hatch.native.device-http.respond";
pub const SERVER_CALLS: [&str; 5] = [
    SERVER_START,
    SERVER_STOP,
    SERVER_STATUS,
    SERVER_RENEW_LINK,
    SERVER_RESPOND,
];
pub const SERVER_REQUEST_EVENT: &str = "hatch.native.device-http.request";
pub const SERVER_LEFT_EVENT: &str = "hatch.native.device-http.left";
pub const SERVER_CHANGED_EVENT: &str = "hatch.native.device-http.changed";

pub fn is_catalog_id(id: &str) -> bool {
    IDS.contains(&id)
}

/// The catalog ids among `ids`, in catalog order, each once.
pub fn ordered<'a>(ids: impl IntoIterator<Item = &'a str>) -> Vec<&'static str> {
    let members: HashSet<&str> = ids.into_iter().collect();
    IDS.into_iter().filter(|id| members.contains(id)).collect()
}

/// A capability's static params: each name a list of values.
pub type Params = BTreeMap<String, Vec<String>>;

/// A native capability granted to an App, with the params in effect.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NativeGrant {
    pub capability: String,
    pub params: Params,
}

/// The native capabilities an App holds, as `GetApp` reports them
/// (`frontend.nativeGrants`), in the platform's order. Read whenever a
/// session starts, so a grant change applies from the next one.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct NativeGrants {
    grants: Vec<NativeGrant>,
}

impl NativeGrants {
    /// Only catalog ids, the first entry of an id, well-formed params;
    /// anything else is no grant.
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
        self.params(id).is_some()
    }

    /// The params `id` is granted with; `None` without a grant.
    pub fn params(&self, id: &str) -> Option<&Params> {
        let grant = self.grants.iter().find(|g| g.capability == id);
        grant.map(|grant| &grant.params)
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

/// What NSH itself guards that a capability brings
/// (`NATIVE_CAPABILITY_NSH_PERMISSIONS` in `src/app-native-config.ts`): the
/// sound of the App's own clips.
const NSH_PERMISSIONS: [(&str, &str); 1] = [("media", "audio")];

/// The grant an App's engine runs under, as NSH's capabilities JSON: `host`
/// with the base calls ([`host_calls`]), files, links and the clipboard for
/// the App itself ([`DEVICE_CALLS`]), then `hatch.native.<id>.*` for each
/// capability the App holds, what NSH itself guards for it
/// ([`NSH_PERMISSIONS`]), and nothing else (no network, and none of NSH's
/// own clipboard, files or URLs). It is always given: without one NSH lets a package do whatever it
/// declared.
pub fn grant(grants: &NativeGrants, widget: bool) -> Value {
    let device: &[&str] = if widget { &[] } else { &DEVICE_CALLS };
    let host = host_calls(widget).chain(device.iter().copied());
    let mut host: Vec<String> = host.map(str::to_owned).collect();
    host.extend(grants.ids().map(|id| format!("hatch.native.{id}.*")));
    let mut grant = serde_json::json!({ "host": host });
    for (id, permission) in NSH_PERMISSIONS {
        if grants.holds(id) {
            grant[permission] = true.into();
        }
    }
    grant
}

/// The grant of an engine started for one action: the base calls, the one that
/// answers it (`done`), and those for full screen and for sound and video
/// where the App holds that, which say that nobody sees this engine, and what
/// the App plays.
pub fn action_grant(grants: &NativeGrants, done: &'static str) -> Value {
    let fullscreen: &[&str] = if grants.holds(FULLSCREEN) {
        &[FULLSCREEN_ENTER, FULLSCREEN_EXIT]
    } else {
        &[]
    };
    let media: &[&str] = if grants.holds(media::CAPABILITY) {
        &media::CALLS
    } else {
        &[]
    };
    let host: Vec<&str> = host_calls(false)
        .chain([done])
        .chain(fullscreen.iter().chain(media).copied())
        .collect();
    serde_json::json!({ "host": host })
}

/// `hatch.native.supports`: what the App can use here, where the host has
/// `offered`, and which [`DEVICE_FEATURES`] the session has.
pub fn supports(grants: &NativeGrants, offered: &[&str], device: &[&str]) -> Value {
    let granted: Vec<&str> = grants.ids().collect();
    let usable = ordered(granted.iter().copied().filter(|id| offered.contains(id)));
    serde_json::json!({
        "ok": true,
        "capabilities": usable,
        "offered": ordered(offered.iter().copied()),
        "granted": ordered(granted),
        "catalogVersion": CATALOG_VERSION,
        "device": device,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn an_app_is_granted_its_bridge_and_the_capabilities_it_holds_only() {
        let grants = NativeGrants::parse(&json!([
            { "capability": "widget" },
            { "capability": "widget", "params": { "kinds": ["x"] } },
            { "capability": "nope" },
            { "capability": "media", "params": { "capture": "camera" } },
            { "capability": "alarm", "params": null },
        ]));
        assert_eq!(grants.ids().collect::<Vec<_>>(), ["widget", "alarm"]);
        let granted = grant(&grants, false);
        let host: Vec<&str> = granted["host"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c.as_str().unwrap())
            .collect();
        let (base, rest) = host.split_at(HOST_CALLS.len());
        assert_eq!(base, HOST_CALLS);
        let (device, held) = rest.split_at(DEVICE_CALLS.len());
        assert_eq!(device, DEVICE_CALLS);
        assert_eq!(held, ["hatch.native.widget.*", "hatch.native.alarm.*"]);
        // Not to what has no window of the App's.
        for less in [grant(&grants, true), action_grant(&grants, ACTION_DONE)] {
            let less = less["host"].to_string();
            assert!(!DEVICE_CALLS.iter().any(|call| less.contains(call)));
        }
        assert_eq!(granted.as_object().unwrap().len(), 1);
        // A package that declared everything NSH knows still gets only
        // this.
        let declared = nsh_engine::parse_capabilities(
            r#"{ "network": { "hosts": ["*"], "http": ["*"] }, "clipboard": true,
                 "openUrl": true, "application": true, "host": ["*"] }"#,
        )
        .unwrap();
        let access = nsh_engine::Access {
            declared,
            granted: Some(nsh_engine::parse_capabilities(&granted.to_string()).unwrap()),
        };
        assert!(!access.allows_http("GET", "https://elsewhere.example/"));
        assert!(access.allows_host("hatch.rpc"));
        assert!(access.allows_host("hatch.native.alarm.set"));
        assert!(!access.allows_host("hatch.native.health.read"));
        assert!(!access.allows_host("hatch.host.session.get"));
        // Nor NSH's `Tray` for its menu bar item (`application`): the host
        // draws that one.
        assert!(!access.allows_application());
        let action = action_grant(&grants, ACTION_DONE);
        assert_eq!(action.as_object().unwrap().len(), 1);
    }

    #[test]
    fn media_brings_the_sound_of_the_apps_clips() {
        let held = grant(
            &NativeGrants::parse(&json!([{ "capability": "media" }])),
            false,
        );
        assert_eq!(held["audio"], json!(true));
        assert_eq!(held.as_object().unwrap().len(), 2);
        let none = grant(&NativeGrants::parse(&json!([])), false);
        assert_eq!(none.get("audio"), None);
    }
}
