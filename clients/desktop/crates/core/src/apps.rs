//! App sessions (`docs/platform-ui-host.md`, "App sessions"): what the
//! platform UI asks `apps.open` for, why an App does not open, what the
//! instance says of an App, and the pieces a session is made of. The
//! session manager ([`sessions::AppSessions`]) decides which sessions run;
//! the platform layer shows them.

pub mod addresses;
pub mod app_actions;
pub mod bridge;
pub mod catalog;
pub mod consent;
pub mod data;
pub mod device;
pub mod device_http;
pub mod fullscreen;
pub mod ledger;
pub mod packages;
pub mod sessions;
pub mod web;

use crate::instance::{PackageError, RpcError};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

/// The native component the platform UI renders a session in
/// (`APP_SURFACE_COMPONENT` in `packages/hatch-platform-ui`), with one
/// prop, `viewId`.
pub const APP_SURFACE_COMPONENT: &str = "HatchAppSurface";

/// The longest route an App is opened at or sets (`hatch.nav.setRoute`).
pub const MAX_ROUTE: usize = 4096;

/// Whether `value` is a plain App id: it names a directory and a URL
/// segment, so nothing else is let near a path.
pub fn is_app_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 191
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// The NSH app id a Hatch App's packages are signed for: the App id with
/// every character but `[a-wyz0-9]` written as `x` and two hex digits, so
/// the mapping is reversible (`nshAppId` in `src/app-native-config.ts`).
pub fn nsh_app_id(app_id: &str) -> String {
    let mut encoded = String::with_capacity(app_id.len());
    for c in app_id.chars() {
        if matches!(c, 'a'..='w' | 'y' | 'z' | '0'..='9') {
            encoded.push(c);
        } else {
            let mut buffer = [0u8; 4];
            for byte in c.encode_utf8(&mut buffer).bytes() {
                encoded.push_str(&format!("x{byte:02x}"));
            }
        }
    }
    format!("dev.hatch.app.{encoded}")
}

/// A widget's footprint on the Desk grid: up to 12 columns and 100 rows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WidgetUnits {
    pub w: u8,
    pub h: u8,
}

impl WidgetUnits {
    /// Units as the UI sends them; `None` for any off the grid.
    pub fn read(value: &Value) -> Option<Self> {
        let side = |name: &str, most: u64| {
            let units = value.get(name)?;
            // A JavaScript number: 4 may come as 4.0.
            let units = units.as_u64().or_else(|| {
                let units = units.as_f64()?;
                (units.fract() == 0.0 && units >= 0.0).then_some(units as u64)
            })?;
            u8::try_from(units)
                .ok()
                .filter(|units| (1..=most).contains(&u64::from(*units)))
        };
        Some(Self {
            w: side("w", 12)?,
            h: side("h", 100)?,
        })
    }

    pub fn json(self) -> Value {
        serde_json::json!({ "w": self.w, "h": self.h })
    }
}

/// `apps.open`'s `widget`: the Desk placement a `widget:<id>` surface
/// shows, and its units at the open.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WidgetOpen {
    /// The widget's id in the App's manifest.
    pub widget_id: String,
    /// The placement: a widget placed twice runs twice. A plain name
    /// ([`is_app_id`]), as it names a directory.
    pub instance_id: String,
    pub units: WidgetUnits,
}

/// What the platform UI asks `apps.open` for: a surface of one App.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenRequest {
    pub app_id: String,
    pub slug: Option<String>,
    pub name: Option<String>,
    /// The runtime the UI read; the host checks it again from `GetApp`.
    pub runtime: Option<String>,
    /// `app`, or `widget:<id>` with [`Self::widget`].
    pub surface: String,
    pub route: String,
    /// With a `widget:<id>` surface only.
    pub widget: Option<WidgetOpen>,
}

impl OpenRequest {
    /// Of App `app_id` itself, at its home.
    pub fn app(app_id: &str) -> Self {
        Self {
            app_id: app_id.to_owned(),
            slug: None,
            name: None,
            runtime: None,
            surface: "app".to_owned(),
            route: String::new(),
            widget: None,
        }
    }

    /// `None` for a request the UI could not have sent.
    pub fn read(input: &Value) -> Option<Self> {
        let app_id = input
            .get("appId")
            .and_then(Value::as_str)
            .filter(|id| is_app_id(id))?;
        let optional = |key: &str, limit: usize| -> Option<Option<String>> {
            match input.get(key) {
                None | Some(Value::Null) => Some(None),
                Some(Value::String(value)) if value.len() <= limit => Some(Some(value.clone())),
                Some(_) => None,
            }
        };
        let slug = optional("slug", 191)?;
        let name = optional("name", 1024)?;
        let runtime = optional("runtime", 64)?;
        let surface = optional("surface", 256)??;
        let route = optional("route", MAX_ROUTE)?.unwrap_or_default();
        // A widget surface names a widget and comes with its placement and
        // units.
        let widget = match surface.strip_prefix("widget:") {
            None => None,
            Some(widget_id) => {
                let open = input.get("widget")?;
                let instance_id = open.get("instanceId")?.as_str()?;
                if !is_app_id(widget_id) || !is_app_id(instance_id) {
                    return None;
                }
                Some(WidgetOpen {
                    widget_id: widget_id.to_owned(),
                    instance_id: instance_id.to_owned(),
                    units: WidgetUnits::read(open.get("units")?)?,
                })
            }
        };
        Some(Self {
            app_id: app_id.to_owned(),
            slug,
            name,
            runtime,
            surface,
            route,
            widget,
        })
    }
}

/// Why an App did not open: one of the contract's codes, and a message for
/// logs (the UI shows the code).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenFailure {
    pub code: &'static str,
    pub message: String,
    /// The call was refused the session (`unauthenticated`), which the
    /// contract's codes do not say: the host asks whether it ended.
    pub session_refused: bool,
    /// It was the way to the instance that failed, not the instance.
    pub unreachable: bool,
}

impl std::fmt::Display for OpenFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl OpenFailure {
    pub const NOT_FOUND: &str = "not_found";
    pub const NOT_DEPLOYED: &str = "not_deployed";
    pub const UNSUPPORTED_RUNTIME: &str = "unsupported_runtime";
    pub const PACKAGE_UNAVAILABLE: &str = "package_unavailable";
    pub const UNTRUSTED_PACKAGE: &str = "untrusted_package";
    pub const INCOMPATIBLE_PACKAGE: &str = "incompatible_package";
    /// The App or the page was led to one its view may not show.
    pub const PAGE_REFUSED: &str = "page_refused";
    pub const TOO_MANY: &str = "too_many";
    /// An action only, none of the contract's: the App runs since before it
    /// was granted the capability, and has to be opened again.
    pub const OPENED_BEFORE: &str = "opened_before";

    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            session_refused: false,
            unreachable: false,
        }
    }

    /// The view's rules refused a load its page could not come without
    /// ([`web::WebSurface::refusal_ends_open`]).
    pub fn page_refused() -> Self {
        Self::new(
            Self::PAGE_REFUSED,
            "The instance led to a page the App may not show.",
        )
    }

    /// No App opens once the user signed out or the engine stopped: the
    /// contract has no code of its own for it, and the UI is going away.
    pub fn signed_out() -> Self {
        Self::new(Self::PACKAGE_UNAVAILABLE, "Signed out.")
    }

    /// The instance's `GetApp` failed.
    pub fn describing(error: RpcError) -> Self {
        match error.code.as_str() {
            "not_found" | "permission_denied" | "invalid_argument" if error.from_instance => {
                Self::new(Self::NOT_FOUND, error.message)
            }
            _ => error.into(),
        }
    }

    /// The trust store refused the package. NSH says why in words: a
    /// package for a newer runtime, or older than a build the store
    /// accepted, is incompatible; any other refusal (its signature, a
    /// revoked or unknown key, a damaged file) failed verification.
    pub fn refused(message: &str) -> Self {
        const INCOMPATIBLE: [&str; 8] = [
            "or newer; the host runs",
            "or newer; this runtime is",
            "a newer runtime does",
            "this runtime reads",
            "this runtime knows",
            "which the host does not link",
            "is older than build",
            "is not newer than the installed build",
        ];
        let code = if INCOMPATIBLE.iter().any(|words| message.contains(words)) {
            Self::INCOMPATIBLE_PACKAGE
        } else {
            Self::UNTRUSTED_PACKAGE
        };
        Self::new(code, message)
    }

    /// The `apps.open` answer for it.
    pub fn answer(&self) -> Value {
        serde_json::json!({ "error": { "code": self.code, "message": self.message } })
    }
}

/// A call an App's open needed failed.
impl From<RpcError> for OpenFailure {
    fn from(error: RpcError) -> Self {
        Self {
            session_refused: error.code == "unauthenticated",
            unreachable: !error.from_instance,
            ..Self::new(Self::PACKAGE_UNAVAILABLE, error.to_string())
        }
    }
}

/// No usable package came. What the instance itself says of one is an
/// [`RpcError`].
impl From<PackageError> for OpenFailure {
    fn from(why: PackageError) -> Self {
        let unreachable = matches!(why, PackageError::Transient(_));
        let code = match why {
            PackageError::TooLarge(_) => Self::INCOMPATIBLE_PACKAGE,
            _ => Self::PACKAGE_UNAVAILABLE,
        };
        Self {
            unreachable,
            ..Self::new(code, why.to_string())
        }
    }
}

/// The runtime of an App's live frontend.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Runtime {
    Native,
    Web,
}

/// The live deployment of an App, as `AppService.GetApp` describes it.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct AppDescription {
    pub app_id: String,
    pub slug: String,
    pub name: String,
    /// `native` or `web`; `None` without a live frontend.
    pub runtime: Option<String>,
    /// The signed package's build number (its activation counter).
    pub package_build: Option<u64>,
    /// Where the instance serves its icon; `None` while it shows its
    /// monogram.
    pub icon_path: Option<String>,
    pub deployment_id: Option<String>,
    /// Unary methods by fully-qualified service name.
    pub rpc_methods: BTreeMap<String, BTreeSet<String>>,
    pub has_data: bool,
    /// Archived Apps keep their deployment but no longer open.
    pub archived: bool,
    /// The native capabilities the App holds (`frontend.nativeGrants`).
    pub native_grants: catalog::NativeGrants,
}

impl AppDescription {
    /// Reads `GetApp`'s answer; `None` when it names no App.
    pub fn read(answer: &Value) -> Option<Self> {
        let view = answer.pointer("/resource/view")?;
        let app_id = view.get("id")?.as_str()?.to_owned();
        let frontend = view.get("frontend");
        let text = |value: Option<&Value>| value.and_then(Value::as_str).map(str::to_owned);
        let mut rpc_methods = BTreeMap::new();
        let services = view
            .pointer("/manifest/api/services")
            .and_then(Value::as_array);
        for service in services.into_iter().flatten() {
            let Some(name) = service.get("name").and_then(Value::as_str) else {
                continue;
            };
            let unary = service
                .get("methods")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter(|method| {
                    method.get("clientStreaming").and_then(Value::as_bool) != Some(true)
                        && method.get("serverStreaming").and_then(Value::as_bool) != Some(true)
                })
                .filter_map(|method| method.get("name").and_then(Value::as_str))
                .map(str::to_owned)
                .collect();
            rpc_methods.insert(name.to_owned(), unary);
        }
        Some(Self {
            app_id,
            slug: text(view.get("slug")).unwrap_or_default(),
            name: text(view.get("name")).unwrap_or_default(),
            runtime: text(frontend.and_then(|f| f.get("runtime"))),
            package_build: frontend
                .and_then(|f| f.get("packageBuild"))
                .and_then(Value::as_u64),
            icon_path: text(answer.pointer("/resource/iconPath")),
            deployment_id: text(view.get("currentDeploymentId")),
            rpc_methods,
            has_data: view
                .get("capabilities")
                .and_then(Value::as_array)
                .is_some_and(|c| c.iter().any(|c| c.as_str() == Some("dataTable"))),
            archived: view.get("status").and_then(Value::as_str) == Some("archived"),
            native_grants: catalog::NativeGrants::parse(
                frontend
                    .and_then(|f| f.get("nativeGrants"))
                    .unwrap_or(&Value::Null),
            ),
        })
    }

    /// The runtime of its live deployment, or why it has none the host can
    /// show.
    pub fn runtime(&self) -> Result<Runtime, OpenFailure> {
        if self.archived || self.deployment_id.is_none() {
            return Err(OpenFailure::new(
                OpenFailure::NOT_DEPLOYED,
                "The App has no live deployment.",
            ));
        }
        match self.runtime.as_deref() {
            // The UI checks this before it asks; a deployment that changed
            // since has, for the contract, nothing live to run.
            None => Err(OpenFailure::new(
                OpenFailure::NOT_DEPLOYED,
                "The App's live deployment has no frontend.",
            )),
            Some("native") => Ok(Runtime::Native),
            Some("web") => Ok(Runtime::Web),
            Some(other) => Err(OpenFailure::new(
                OpenFailure::UNSUPPORTED_RUNTIME,
                format!("This app cannot show a {other} frontend."),
            )),
        }
    }
}

/// `AppPackage`, the first message of `GetAppPackage`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppPackageInfo {
    pub app_id: String,
    pub deployment_id: String,
    pub build: u64,
    pub nsh_app_id: String,
    pub sha256: String,
    pub size: u64,
}

impl AppPackageInfo {
    pub fn read(object: &Value) -> Option<Self> {
        let text = |key: &str| object.get(key).and_then(Value::as_str).map(str::to_owned);
        Some(Self {
            app_id: text("appId")?,
            deployment_id: text("deploymentId")?,
            build: object.get("build")?.as_u64()?,
            nsh_app_id: text("nshAppId")?,
            sha256: text("sha256")?.to_ascii_lowercase(),
            size: object.get("size")?.as_u64()?,
        })
    }
}

/// The minutes a session off screen keeps running (`GetDeskPreferences`),
/// when the answer names them.
pub fn background_minutes(answer: &Value) -> Option<u32> {
    answer
        .pointer("/preferences/backgroundAppMinutes")
        .and_then(Value::as_u64)
        .and_then(|minutes| u32::try_from(minutes).ok())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn nsh_app_ids_are_written_as_the_platform_writes_them() {
        assert_eq!(nsh_app_id("abc123"), "dev.hatch.app.abc123");
        // `x` itself, capitals, `-` and `_` are escaped, so the mapping
        // reverses.
        assert_eq!(nsh_app_id("aXx-_"), "dev.hatch.app.ax58x78x2dx5f");
    }

    #[test]
    fn an_open_request_reads_as_the_ui_sends_it_and_refuses_the_rest() {
        let full = OpenRequest::read(&json!({
            "appId": "app_1", "slug": "notes", "name": "Notes", "runtime": "native",
            "surface": "app", "route": "/a?b#c",
        }))
        .unwrap();
        assert_eq!(full.route, "/a?b#c");
        assert_eq!(full.widget, None);
        let widget = |surface: &str, placement: &str, w: Value, h: Value| {
            json!({
                "appId": "a", "surface": surface, "route": "",
                "widget": { "instanceId": placement, "units": { "w": w, "h": h } },
            })
        };
        assert_eq!(
            OpenRequest::read(&widget("widget:todo", "p1", json!(4), json!(2.0)))
                .unwrap()
                .widget,
            Some(WidgetOpen {
                widget_id: "todo".into(),
                instance_id: "p1".into(),
                units: WidgetUnits { w: 4, h: 2 },
            })
        );
        for bad in [
            json!({}),
            json!({ "appId": "../x", "surface": "app" }),
            json!({ "appId": "a", "route": "" }),
            json!({ "appId": "a", "surface": "app", "route": 3 }),
            json!({ "appId": "a", "surface": "app", "route": "r".repeat(MAX_ROUTE + 1) }),
            // A widget comes with its placement, a plain name, and units on
            // the grid.
            json!({ "appId": "a", "surface": "widget:todo" }),
            widget("widget:", "p1", json!(4), json!(2)),
            widget("widget:../x", "p1", json!(4), json!(2)),
            widget("widget:todo", "../p1", json!(4), json!(2)),
            widget("widget:todo", "p1", json!(13), json!(2)),
            widget("widget:todo", "p1", json!(4), json!(0)),
            widget("widget:todo", "p1", json!(4), json!(101)),
            widget("widget:todo", "p1", json!(4), json!(1.5)),
            widget("widget:todo", "p1", json!("4"), json!(2)),
        ] {
            assert_eq!(OpenRequest::read(&bad), None, "{bad}");
        }
    }

    #[test]
    fn a_refusal_in_nsh_words_maps_to_its_code() {
        assert_eq!(
            OpenFailure::refused("build 2 is older than build 99, which was accepted before").code,
            OpenFailure::INCOMPATIBLE_PACKAGE
        );
        for newer in [
            "not a valid nsh package: format 3, this runtime reads 1 and 2",
            "not a valid nsh package: flags 0x2, this runtime knows 0x1",
        ] {
            assert_eq!(
                OpenFailure::refused(newer).code,
                OpenFailure::INCOMPATIBLE_PACKAGE,
                "{newer}"
            );
        }
        assert_eq!(
            OpenFailure::refused("the signature does not verify").code,
            OpenFailure::UNTRUSTED_PACKAGE
        );
    }

    #[test]
    fn get_app_reads_the_live_frontend_and_its_unary_methods() {
        let answer = json!({ "resource": { "view": {
            "id": "app_1", "slug": "notes", "name": "Notes", "currentDeploymentId": "d1",
            "status": "active", "capabilities": ["dataTable"],
            "frontend": { "runtime": "native", "packageBuild": 7,
                "nativeGrants": [{ "capability": "widget" }] },
            "manifest": { "api": { "services": [{ "name": "notes.v1.Notes", "methods": [
                { "name": "List" }, { "name": "Watch", "serverStreaming": true },
            ] }] } },
        } } });
        let app = AppDescription::read(&answer).unwrap();
        assert_eq!(app.runtime(), Ok(Runtime::Native));
        assert_eq!(app.package_build, Some(7));
        assert!(app.has_data);
        assert_eq!(
            app.rpc_methods["notes.v1.Notes"].iter().collect::<Vec<_>>(),
            ["List"]
        );
        assert!(app.native_grants.holds("widget"));
        let archived = AppDescription {
            archived: true,
            ..app.clone()
        };
        assert_eq!(
            archived.runtime().unwrap_err().code,
            OpenFailure::NOT_DEPLOYED
        );
        let other = AppDescription {
            runtime: Some("tui".into()),
            ..app
        };
        assert_eq!(
            other.runtime().unwrap_err().code,
            OpenFailure::UNSUPPORTED_RUNTIME
        );
    }
}
