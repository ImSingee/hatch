//! The host side of a native App's bridge (`host.call`): the same calls and
//! answers as the web player's host (`sdk-internal/app/src/native-player.ts`,
//! `docs/app-native-runtime.md` "Host bridge"), and as the iOS and Android
//! shells' `HostBridge`.
//!
//! Every call is checked here before anything is sent, and every request is
//! scoped to the App the session was opened for: its id and deployment are
//! bound when the session starts and never read from a call's arguments.
//! `hatch.rpc` reaches only `/api/app/<id>/rpc/<service>/<method>` and the
//! data calls only `/api/app/<id>/data/*`, all on the signed-in instance
//! with the signed-in session. Every answer is an envelope (`{ ok: true,
//! ... }` or `{ ok: false, code, message }`): a rejected host call would
//! reach the App with its message only.

use serde_json::{Map, Value, json};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tokio::sync::watch;

use super::catalog::{self, Acts, NativeGrants};
use super::device::{
    self, DEVICE_CALLS, DEVICE_FEATURES, Device, DeviceCall, Pick, Picked, Share, Unpicked, Wanted,
};
use super::device_http::check::Access;
use super::device_http::{DeviceAnswer, Wish};
use super::fullscreen::Entered;
use crate::downloads::{Download, Stop};
use crate::media;

/// How long one `hatch.data.events` call waits before answering "none".
pub const DATA_EVENTS_WAIT: Duration = Duration::from_secs(25);
/// A backend call ends here.
const RPC_TIMEOUT: Duration = Duration::from_secs(60);
/// The largest answer a backend call reads.
const MAX_ANSWER: usize = 16 * 1024 * 1024;
const MAX_TITLE_LENGTH: usize = 256;
/// Hatch App slugs: `[a-z0-9]` then `[a-z0-9-]`, at most 64.
const MAX_SLUG_LENGTH: usize = 64;
const DATA_DEPLOYMENT_HEADER: &str = "x-hatch-data-deployment";
const NATIVE_PREFIX: &str = "hatch.native.";

/// The longest route `hatch.nav.open` passes on, in UTF-16 units: the
/// platform UI drops an `apps.navigate` with a longer one.
const MAX_NAVIGATE_ROUTE: usize = 2048;
/// The longest refresh id a widget answers ([`WidgetReport::Refreshed`]).
pub const MAX_REQUEST_ID: usize = 200;

/// Events the host sends a native App.
pub const THEME_EVENT: &str = "hatch.theme";
pub const VISIBILITY_EVENT: &str = "hatch.visibility";
pub const UPDATE_EVENT: &str = "hatch.update";
/// `{ active }`: the App entered or left full screen, whoever ended it.
pub const FULLSCREEN_EVENT: &str = "hatch.fullscreen";
/// Events the host sends a Desk widget's engine.
pub const WIDGET_UNITS_EVENT: &str = "hatch.widget.units";
pub const WIDGET_REFRESH_EVENT: &str = "hatch.widget.refresh";

/// What a Desk widget's engine says, for the `widgets.*` events.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WidgetReport {
    /// Its entry module ran.
    Started,
    /// `hatch.widget.refreshable`.
    Refreshable(bool),
    /// `hatch.widget.refreshed`.
    Refreshed { request_id: String, ok: bool },
}

/// The App a session runs: what every request of its bridge is scoped to,
/// and the native capabilities it holds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppScope {
    pub app_id: String,
    pub deployment_id: String,
    pub native_grants: NativeGrants,
    /// Whether the session runs one of the App's Desk widgets.
    pub widget: bool,
    /// Whether the session is the App's own, with a window: it has files,
    /// links and the clipboard.
    pub device: bool,
    /// Whether it can also have the user share something.
    pub shares: bool,
    /// The native capabilities the host implements.
    pub offered: Vec<&'static str>,
}

/// An answer that never reached the network.
#[derive(Debug, Clone, PartialEq)]
pub struct Refusal {
    pub code: &'static str,
    pub message: String,
}

impl Refusal {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    /// A capability the App holds that this host does not implement.
    pub fn unavailable(capability: &str) -> Self {
        Self::new(
            "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM",
            format!("{capability} is not available in this app."),
        )
    }

    pub fn envelope(&self) -> Value {
        json!({ "ok": false, "code": self.code, "message": self.message })
    }
}

/// Which instance endpoint a request goes to, which decides how its answer
/// is read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Endpoint {
    Rpc,
    DataQuery,
    DataMutate,
    DataEvents,
}

/// A request to the instance, relative to its origin.
#[derive(Debug, Clone, PartialEq)]
pub struct InstanceRequest {
    pub endpoint: Endpoint,
    pub method: &'static str,
    /// Path and query, starting with `/api/app/<id>/`.
    pub path: String,
    pub headers: Vec<(&'static str, String)>,
    pub body: Option<String>,
}

/// What a call needs.
#[derive(Debug, Clone, PartialEq)]
pub enum Planned {
    /// Answered at once with this envelope.
    Answer(Value),
    /// The current theme (`hatch.theme.get`).
    Theme,
    /// The platform UI opens another App (`hatch.nav.open`).
    Navigate { slug: String, route: String },
    /// What a widget posted.
    Report(WidgetReport),
    /// The App finished an action, and its whole answer.
    ActionDone {
        acts: &'static Acts,
        request_id: String,
        answer: Value,
    },
    /// The App enters full screen, or leaves it.
    Fullscreen(bool),
    /// The App plays sound or video, or asks what it plays
    /// ([`media::CALLS`]).
    Media { name: &'static str, args: Value },
    /// Files, links, the clipboard and sharing.
    Device(DeviceCall),
    /// The App's server on this device.
    Server(ServerCall),
    /// A request to the instance.
    Instance(InstanceRequest),
}

/// What an App asks of its server on this device.
#[derive(Debug, Clone, PartialEq)]
pub enum ServerCall {
    Start(Wish),
    Stop,
    Status,
    RenewLink,
    /// The answer to a request, or why that cannot be sent.
    Respond {
        request_id: String,
        answer: Result<DeviceAnswer, String>,
    },
}

/// The access an App with `grants` may give its server at most.
pub fn server_access(grants: &NativeGrants) -> Option<Access> {
    let params = grants.params(catalog::DEVICE_HTTP)?;
    let open = params.get("access").is_some_and(|values| {
        let mut values = values.iter().map(String::as_str);
        values.any(|value| Access::read(value) == Some(Access::Open))
    });
    Some(if open { Access::Open } else { Access::Link })
}

fn is_identifier(value: &str) -> bool {
    let mut chars = value.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_alphabetic() || c == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// A protobuf service's full name: dot-separated identifiers.
fn is_service_name(value: &str) -> bool {
    !value.is_empty() && value.split('.').all(is_identifier)
}

/// `[a-z0-9][a-z0-9-]{0,63}`, as `APP_SLUG_RE` in `@hatch/manifest`.
fn is_slug(value: &str) -> bool {
    let bytes = value.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= MAX_SLUG_LENGTH
        && (bytes[0].is_ascii_lowercase() || bytes[0].is_ascii_digit())
        && bytes
            .iter()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
}

/// Percent-encodes a query value (RFC 3986 unreserved characters stay).
fn encode_component(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

impl AppScope {
    /// Hatch ids only ([`super::is_app_id`]): anything else could leave
    /// the App's path.
    pub fn new(app_id: &str, deployment_id: &str, native_grants: NativeGrants) -> Option<Self> {
        (super::is_app_id(app_id) && super::is_app_id(deployment_id)).then(|| Self {
            app_id: app_id.to_owned(),
            deployment_id: deployment_id.to_owned(),
            native_grants,
            widget: false,
            device: false,
            shares: false,
            offered: Vec::new(),
        })
    }

    /// The scope on a host that implements the capabilities `offered`.
    pub fn offering(self, offered: Vec<&'static str>) -> Self {
        Self { offered, ..self }
    }

    /// The scope of an engine that runs one of the App's Desk widgets.
    pub fn for_widget(self) -> Self {
        Self {
            widget: true,
            ..self
        }
    }

    /// The scope of the App itself, in a window, on a system that has a
    /// share sheet or not.
    pub fn for_app(self, shares: bool) -> Self {
        Self {
            device: true,
            shares,
            ..self
        }
    }

    fn base(&self) -> String {
        format!("/api/app/{}", self.app_id)
    }

    /// Checks call `name` with `args` and says what answers it.
    pub fn plan(&self, name: &str, args: &Value) -> Result<Planned, Refusal> {
        let empty = Map::new();
        let input = match args {
            Value::Null => &empty,
            Value::Object(map) => map,
            _ => {
                return Err(Refusal::new(
                    "invalid_argument",
                    format!("{name} takes an object."),
                ));
            }
        };
        let ok = || Ok(Planned::Answer(json!({ "ok": true })));
        match name {
            "hatch.rpc" => self.rpc(input),
            "hatch.data.query" => self.data(Endpoint::DataQuery, "query", input),
            "hatch.data.mutate" => self.data(Endpoint::DataMutate, "mutate", input),
            "hatch.data.events" => self.events(input),
            "hatch.theme.get" => Ok(Planned::Theme),
            // The platform UI draws the App's frame and keeps no title or
            // route of it: the call is checked and changes nothing.
            "hatch.nav.setTitle" => match input.get("title") {
                Some(Value::Null) => ok(),
                Some(Value::String(title)) if title.chars().count() <= MAX_TITLE_LENGTH => ok(),
                _ => Err(Refusal::new(
                    "invalid_argument",
                    format!(
                        "hatch.nav.setTitle needs {{ title }} (a string of at most {MAX_TITLE_LENGTH} characters, or null)."
                    ),
                )),
            },
            "hatch.nav.setRoute" => match input.get("route") {
                Some(Value::String(route))
                    if route.chars().count() <= super::MAX_ROUTE && !route.starts_with('#') =>
                {
                    ok()
                }
                _ => Err(Refusal::new(
                    "invalid_argument",
                    "hatch.nav.setRoute needs { route }: a fragment without \"#\".",
                )),
            },
            // The platform UI opens the App (`apps.navigate`).
            "hatch.nav.open" => {
                let route = match input.get("route") {
                    None | Some(Value::Null) => Some(""),
                    Some(route) => route.as_str(),
                };
                match (input.get("slug").and_then(Value::as_str), route) {
                    (Some(slug), Some(route))
                        if is_slug(slug) && route.encode_utf16().count() <= MAX_NAVIGATE_ROUTE =>
                    {
                        Ok(Planned::Navigate {
                            slug: slug.to_owned(),
                            route: route.to_owned(),
                        })
                    }
                    _ => Err(Refusal::new(
                        "invalid_argument",
                        format!(
                            "hatch.nav.open needs {{ slug, route? }}, the route at most {MAX_NAVIGATE_ROUTE} characters."
                        ),
                    )),
                }
            }
            "hatch.widget.refreshable" if self.widget => {
                match input.get("supported").and_then(Value::as_bool) {
                    Some(supported) => Ok(Planned::Report(WidgetReport::Refreshable(supported))),
                    None => Err(Refusal::new(
                        "invalid_argument",
                        "hatch.widget.refreshable needs { supported }.",
                    )),
                }
            }
            "hatch.widget.refreshed" if self.widget => {
                let request_id = input
                    .get("requestId")
                    .and_then(Value::as_str)
                    .filter(|id| (1..=MAX_REQUEST_ID).contains(&id.len()));
                match (request_id, input.get("ok").and_then(Value::as_bool)) {
                    (Some(request_id), Some(ok)) => Ok(Planned::Report(WidgetReport::Refreshed {
                        request_id: request_id.to_owned(),
                        ok,
                    })),
                    _ => Err(Refusal::new(
                        "invalid_argument",
                        "hatch.widget.refreshed needs { requestId, ok }.",
                    )),
                }
            }
            "hatch.native.supports" => Ok(Planned::Answer(catalog::supports(
                &self.native_grants,
                &self.offered,
                match (self.device, self.shares) {
                    (false, _) => &[],
                    (true, true) => &DEVICE_FEATURES,
                    (true, false) => &DEVICE_FEATURES[..3],
                },
            ))),
            _ if self.device && DEVICE_CALLS.contains(&name) => {
                device::plan(name, input).map(Planned::Device)
            }
            _ if let Some(acts) = self.answers().find(|acts| acts.done == name) => {
                let request_id = input
                    .get("requestId")
                    .and_then(Value::as_str)
                    .filter(|id| (1..=MAX_REQUEST_ID).contains(&id.len()));
                let says = !acts.strict || input.get("ok").is_some_and(Value::is_boolean);
                match request_id.filter(|_| says) {
                    Some(request_id) => Ok(Planned::ActionDone {
                        acts,
                        request_id: request_id.to_owned(),
                        answer: args.clone(),
                    }),
                    None => Err(Refusal::new(
                        "invalid_argument",
                        format!("{name} needs {{ requestId, ok }}."),
                    )),
                }
            }
            catalog::FULLSCREEN_ENTER | catalog::FULLSCREEN_EXIT if self.fills_screen() => {
                Ok(Planned::Fullscreen(name == catalog::FULLSCREEN_ENTER))
            }
            _ if catalog::SERVER_CALLS.contains(&name) && self.has_server() => {
                self.server(name, input)
            }
            _ if name.starts_with(NATIVE_PREFIX) => {
                let media = media::CALLS.into_iter().find(|call| *call == name);
                match media.filter(|_| self.plays_media()) {
                    Some(name) => Ok(Planned::Media {
                        name,
                        args: args.clone(),
                    }),
                    None => Err(self.native(name)),
                }
            }
            _ => Err(Refusal::new(
                "unimplemented",
                format!("{name} is not a host function."),
            )),
        }
    }

    /// The kinds of action the App may answer.
    pub fn answers(&self) -> impl Iterator<Item = &'static Acts> {
        let all = catalog::ACTS.into_iter();
        all.filter(|acts| !self.widget && self.has(acts.capability))
    }

    /// Whether the App may be full screen here.
    pub fn fills_screen(&self) -> bool {
        self.has(catalog::FULLSCREEN)
    }

    /// Whether the App may play sound and video here.
    pub fn plays_media(&self) -> bool {
        self.has(media::CAPABILITY)
    }

    /// Whether the App may have a server on this device.
    pub fn has_server(&self) -> bool {
        self.has(catalog::DEVICE_HTTP)
    }

    fn server(&self, name: &str, input: &Map<String, Value>) -> Result<Planned, Refusal> {
        let invalid = |why: String| Refusal::new("invalid_argument", why);
        Ok(Planned::Server(match name {
            catalog::SERVER_START => {
                let wish = Wish::read(input).map_err(invalid)?;
                if Some(wish.access) > server_access(&self.native_grants) {
                    return Err(Refusal::new(
                        "permission_denied",
                        "This App may not open its server to everyone: it declares device-http \
                         without access: ['open'], or was not granted it.",
                    ));
                }
                ServerCall::Start(wish)
            }
            catalog::SERVER_STOP => ServerCall::Stop,
            catalog::SERVER_STATUS => ServerCall::Status,
            catalog::SERVER_RENEW_LINK => ServerCall::RenewLink,
            _ => ServerCall::Respond {
                request_id: input
                    .get("requestId")
                    .and_then(Value::as_str)
                    .ok_or_else(|| invalid(format!("{name} needs {{ requestId }}.")))?
                    .to_owned(),
                answer: DeviceAnswer::read(input),
            },
        }))
    }

    /// Whether the App holds `capability` and the host implements it.
    fn has(&self, capability: &str) -> bool {
        self.offered.contains(&capability) && self.native_grants.holds(capability)
    }

    /// A capability's call this host has no answer for,
    /// `hatch.native.<id>.<method>`: one the App holds is unavailable, any
    /// other denied.
    fn native(&self, name: &str) -> Refusal {
        let rest = &name[NATIVE_PREFIX.len()..];
        let Some((id, _)) = rest.split_once('.').filter(|(_, m)| !m.is_empty()) else {
            return Refusal::new("unimplemented", format!("{name} is not a host function."));
        };
        if !self.native_grants.holds(id) {
            return Refusal::new(
                "ERR_ACCESS_DENIED",
                format!("This App does not hold the native capability {id}."),
            );
        }
        Refusal::unavailable(id)
    }

    fn rpc(&self, input: &Map<String, Value>) -> Result<Planned, Refusal> {
        let invalid = || {
            Refusal::new(
                "invalid_argument",
                "hatch.rpc needs { service, method, message }.",
            )
        };
        let service = input
            .get("service")
            .and_then(Value::as_str)
            .ok_or_else(invalid)?;
        let method = input
            .get("method")
            .and_then(Value::as_str)
            .ok_or_else(invalid)?;
        // Any JSON value: a message's JSON form need not be an object
        // (`google.protobuf.Value`, wrappers). The backend checks its shape.
        let message = input.get("message").ok_or_else(invalid)?;
        if !is_service_name(service) || !is_identifier(method) {
            return Err(invalid());
        }
        Ok(Planned::Instance(InstanceRequest {
            endpoint: Endpoint::Rpc,
            method: "POST",
            path: format!("{}/rpc/{service}/{method}", self.base()),
            headers: vec![
                ("content-type", "application/json".into()),
                ("connect-protocol-version", "1".into()),
            ],
            body: Some(message.to_string()),
        }))
    }

    fn data(
        &self,
        endpoint: Endpoint,
        action: &str,
        input: &Map<String, Value>,
    ) -> Result<Planned, Refusal> {
        let body = match input.get("body") {
            Some(body @ Value::Object(_)) => body,
            _ => {
                return Err(Refusal::new(
                    "invalid_argument",
                    format!("hatch.data.{action} needs {{ body }}."),
                ));
            }
        };
        Ok(Planned::Instance(InstanceRequest {
            endpoint,
            method: "POST",
            path: format!("{}/data/{action}", self.base()),
            headers: vec![
                ("content-type", "application/json".into()),
                (DATA_DEPLOYMENT_HEADER, self.deployment_id.clone()),
            ],
            body: Some(body.to_string()),
        }))
    }

    fn events(&self, input: &Map<String, Value>) -> Result<Planned, Refusal> {
        let table = input.get("table").and_then(Value::as_str);
        let since = input.get("since").and_then(Value::as_i64);
        let safe = |n: i64| (0..=9_007_199_254_740_991).contains(&n);
        match (table, since) {
            (Some(table), Some(since))
                if !table.is_empty()
                    && safe(since)
                    && input.get("since").is_some_and(|v| v.is_i64() || v.is_u64()) =>
            {
                Ok(Planned::Instance(InstanceRequest {
                    endpoint: Endpoint::DataEvents,
                    method: "GET",
                    path: format!(
                        "{}/data/events?since={since}&table={}",
                        self.base(),
                        encode_component(table)
                    ),
                    headers: vec![(DATA_DEPLOYMENT_HEADER, self.deployment_id.clone())],
                    body: None,
                }))
            }
            _ => Err(Refusal::new(
                "invalid_argument",
                "hatch.data.events needs { table, since }.",
            )),
        }
    }
}

/// Connect code for an HTTP status the instance answered with.
pub fn code_for_status(status: u16) -> &'static str {
    match status {
        400 => "invalid_argument",
        401 => "unauthenticated",
        403 => "permission_denied",
        404 => "not_found",
        409 => "already_exists",
        429 => "resource_exhausted",
        503 => "unavailable",
        504 => "deadline_exceeded",
        s if s >= 500 => "internal",
        _ => "unknown",
    }
}

/// The envelope for the instance's answer to a request to `endpoint`.
pub fn answer(endpoint: Endpoint, status: u16, headers: &[(String, String)], text: &str) -> Value {
    let ok = (200..300).contains(&status);
    match endpoint {
        Endpoint::Rpc => {
            let parsed: Option<Value> = if text.is_empty() {
                Some(json!({}))
            } else {
                serde_json::from_str(text).ok()
            };
            if !ok {
                let failure = parsed.as_ref().and_then(Value::as_object);
                let code = failure
                    .and_then(|f| f.get("code"))
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                    .unwrap_or_else(|| code_for_status(status).to_owned());
                let message = failure
                    .and_then(|f| f.get("message"))
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                    .unwrap_or_else(|| format!("HTTP {status}"));
                return json!({ "ok": false, "code": code, "message": message });
            }
            match parsed {
                Some(message) => {
                    let header: Map<String, Value> = headers
                        .iter()
                        .map(|(k, v)| (k.clone(), Value::String(v.clone())))
                        .collect();
                    json!({ "ok": true, "message": message, "header": header })
                }
                None => Refusal::new("internal", "The backend answered with no JSON message.")
                    .envelope(),
            }
        }
        Endpoint::DataQuery | Endpoint::DataMutate | Endpoint::DataEvents => {
            if !ok {
                let message = if text.is_empty() {
                    format!("HTTP {status}")
                } else {
                    text.to_owned()
                };
                return json!({ "ok": false, "code": code_for_status(status), "message": message });
            }
            if endpoint == Endpoint::DataEvents {
                return json!({ "ok": true, "events": parse_events(text) });
            }
            match serde_json::from_str::<Value>(text) {
                Ok(result) => json!({ "ok": true, "result": result }),
                Err(_) => {
                    Refusal::new("internal", "The Data API answered with no JSON.").envelope()
                }
            }
        }
    }
}

/// The change events in a server-sent event stream's text:
/// `[{ revision?, reset }]`.
pub fn parse_events(text: &str) -> Vec<Value> {
    let mut found = Vec::new();
    for block in text.split("\n\n") {
        let mut kind = None;
        let mut id = None;
        for line in block.lines() {
            if let Some(rest) = line.strip_prefix("event:") {
                kind = Some(rest.trim().to_owned());
            } else if let Some(rest) = line.strip_prefix("id:") {
                id = rest.trim().parse::<u64>().ok();
            }
        }
        let Some(kind) = kind else { continue };
        let mut event = Map::new();
        if let Some(id) = id.filter(|id| *id <= 9_007_199_254_740_991) {
            event.insert("revision".into(), json!(id));
        }
        event.insert("reset".into(), json!(kind == "reset"));
        found.push(Value::Object(event));
    }
    found
}

/// What `hatch.nav.open` came to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Navigated {
    Opened,
    /// The user does not see the App that asked.
    NotInFront,
    /// Its session ended.
    Ended,
}

/// What the bridge asks of the session around it.
pub trait BridgeShell: Send + Sync {
    /// The signed-in user's theme, `None` when it could not be read.
    fn theme(&self, reply: Box<dyn FnOnce(Option<Value>) + Send>);
    /// A call was refused with HTTP 401: the session may have ended.
    fn unauthorized(&self);
    /// The Data API says the deployment is no longer live (HTTP 409).
    fn deployment_stale(&self);
    /// The App asked to open the App `slug` at `route`.
    fn navigate(&self, slug: &str, route: &str) -> Navigated;
    /// What the session's widget says of itself.
    fn report(&self, report: WidgetReport);
    /// The App finished the action `request_id` with `answer`; `false` when
    /// nobody waits for that one.
    fn action_done(&self, acts: &'static Acts, request_id: &str, answer: Value) -> bool;
    /// The App asked to enter full screen, or to leave it.
    fn fullscreen(&self, enter: bool, reply: Box<dyn FnOnce(Entered) + Send>);
    /// Call `name` of [`media::CALLS`].
    fn media(&self, name: &'static str, args: Value, reply: Box<dyn FnOnce(Value) + Send>);
    /// Whether the user sees the App now.
    fn on_screen(&self) -> bool;
    /// Sends the App an event.
    fn send(&self, event: &str, data: Value);
    /// Has the user pick files.
    fn pick(&self, pick: Pick, reply: Box<dyn FnOnce(Picked) + Send>);
    /// Opens `url` outside; `false` when nothing takes it.
    fn open_link(&self, url: &str) -> bool;
    /// Puts `text` on the clipboard; whether it is there.
    fn copy(&self, text: &str) -> bool;
    /// Has the user share something, and says whether a sheet shows; what
    /// they do with it, nobody hears. None shows once it is not `wanted`,
    /// which the platform layer asks last of all.
    fn share(
        &self,
        share: Share,
        wanted: Wanted,
        reply: Box<dyn FnOnce(Result<(), Unpicked>) + Send>,
    );
    /// A new directory for a file to share; `None` when nobody is signed in.
    fn begin_share(&self) -> Option<PathBuf>;
    /// As [`crate::host::Host::begin_download`].
    fn begin_save(&self, stop: Stop) -> Option<Download>;
    /// As [`crate::host::Host::end_download`], but `heard` hears how it
    /// ended, and not the user.
    fn end_save(
        &self,
        download: Download,
        name: Option<String>,
        ended: Result<(), String>,
        heard: Box<dyn FnOnce(Result<(), String>) + Send>,
    );
    /// Stops the save `id` on its way to the folder, unless it is there.
    fn stop_save(&self, id: u64);
    /// What the App asks of its server; the reply is an envelope.
    fn server(&self, call: ServerCall, reply: Box<dyn FnOnce(Value) + Send>);
}

/// One native session's bridge: its calls, scoped to its App, on the
/// signed-in instance with the signed-in session.
pub struct Bridge {
    pub(super) scope: AppScope,
    pub(super) origin: String,
    pub(super) token: String,
    pub(super) http: reqwest::Client,
    pub(super) runtime: tokio::runtime::Handle,
    /// Holds the session weakly: a bridge outlives nothing.
    pub(super) shell: Arc<dyn BridgeShell>,
    /// Closed when the session ends.
    pub(super) session: watch::Receiver<()>,
    pub(super) device: Device,
    /// Its widget has reported [`WidgetReport::Started`].
    started: AtomicBool,
}

pub(super) fn session_ended() -> Refusal {
    Refusal::new("unavailable", "The App's session ended.")
}

pub(super) fn session_over() -> Value {
    session_ended().envelope()
}

impl Bridge {
    pub fn new(
        scope: AppScope,
        origin: String,
        token: String,
        http: reqwest::Client,
        runtime: tokio::runtime::Handle,
        shell: Arc<dyn BridgeShell>,
        session: watch::Receiver<()>,
    ) -> Arc<Self> {
        Arc::new(Self {
            scope,
            origin,
            token,
            http,
            runtime,
            shell,
            session,
            device: Device::default(),
            started: AtomicBool::new(false),
        })
    }

    /// Answers call `name` with `args`: at once, or from the runtime.
    pub fn call(self: &Arc<Self>, name: &str, args: &Value, reply: Box<dyn FnOnce(Value) + Send>) {
        match self.scope.plan(name, args) {
            Err(refusal) => reply(refusal.envelope()),
            Ok(Planned::Answer(answer)) => reply(answer),
            Ok(Planned::Theme) => {
                // `@hatch/ui` asks for the theme as it starts, on every
                // surface, also with the one it was started with: a widget's
                // first read says its module ran (NSH has no hook for that).
                if self.scope.widget && !self.started.swap(true, Ordering::SeqCst) {
                    self.shell.report(WidgetReport::Started);
                }
                self.shell.theme(Box::new(move |theme| {
                    reply(match theme {
                        Some(theme) => json!({ "ok": true, "theme": theme }),
                        None => {
                            Refusal::new("unavailable", "The theme could not be read.").envelope()
                        }
                    })
                }));
            }
            Ok(Planned::Navigate { slug, route }) => {
                reply(match self.shell.navigate(&slug, &route) {
                    Navigated::Opened => json!({ "ok": true }),
                    Navigated::NotInFront => {
                        Refusal::new("not_in_front", "The App is not on screen.").envelope()
                    }
                    Navigated::Ended => session_over(),
                });
            }
            Ok(Planned::Report(report)) => {
                self.shell.report(report);
                reply(json!({}));
            }
            Ok(Planned::ActionDone {
                acts,
                request_id,
                answer,
            }) => {
                reply(if self.shell.action_done(acts, &request_id, answer) {
                    json!({ "ok": true })
                } else {
                    let message = format!("No action {request_id} waits for an answer.");
                    Refusal::new("not_found", message).envelope()
                });
            }
            Ok(Planned::Fullscreen(enter)) => self.shell.fullscreen(
                enter,
                Box::new(move |entered| {
                    reply(match entered {
                        Ok(()) => json!({ "ok": true }),
                        Err(why) => Refusal::new(why.code(), why.message()).envelope(),
                    });
                }),
            ),
            Ok(Planned::Media { name, args }) => self.shell.media(name, args, reply),
            Ok(Planned::Device(call)) => self.device_call(call, reply),
            Ok(Planned::Server(call)) => self.shell.server(call, reply),
            Ok(Planned::Instance(request)) => {
                let bridge = self.clone();
                self.runtime.spawn(async move {
                    // What the App saves is saved, though it closes at once:
                    // only a wait for changes ends with the session.
                    let waits = request.endpoint == Endpoint::DataEvents;
                    let mut session = bridge.session.clone();
                    let over = async { while session.changed().await.is_ok() {} };
                    let (status, answer) = tokio::select! {
                        answered = bridge.send(request) => answered,
                        () = over, if waits => (0, session_over()),
                    };
                    match status {
                        401 => bridge.shell.unauthorized(),
                        409 => bridge.shell.deployment_stale(),
                        _ => {}
                    }
                    reply(answer);
                });
            }
        }
    }

    /// Sends a planned request with the session and reads its answer; the
    /// status (0 without one) and the envelope.
    async fn send(&self, request: InstanceRequest) -> (u16, Value) {
        let url = format!("{}{}", self.origin, request.path);
        let mut builder = match request.method {
            "GET" => self.http.get(url),
            _ => self.http.post(url),
        }
        .bearer_auth(&self.token)
        .timeout(if request.endpoint == Endpoint::DataEvents {
            DATA_EVENTS_WAIT + Duration::from_secs(10)
        } else {
            RPC_TIMEOUT
        });
        for (name, value) in &request.headers {
            builder = builder.header(*name, value);
        }
        if let Some(body) = request.body {
            builder = builder.body(body);
        }
        let unavailable =
            |message: String| json!({ "ok": false, "code": "unavailable", "message": message });
        let response = match builder.send().await {
            Ok(response) => response,
            Err(error) => return (0, unavailable(error.to_string())),
        };
        let status = response.status().as_u16();
        if request.endpoint == Endpoint::DataEvents && (200..300).contains(&status) {
            return match read_events(response).await {
                Ok(events) => (status, json!({ "ok": true, "events": events })),
                Err(why) => (status, unavailable(why)),
            };
        }
        let headers: Vec<(String, String)> = response
            .headers()
            .iter()
            .filter_map(|(k, v)| Some((k.as_str().to_owned(), v.to_str().ok()?.to_owned())))
            .collect();
        match crate::instance::body_up_to(response, MAX_ANSWER).await {
            Ok(body) => (
                status,
                answer(
                    request.endpoint,
                    status,
                    &headers,
                    &String::from_utf8_lossy(&body),
                ),
            ),
            Err(why) => (status, unavailable(why.to_string())),
        }
    }
}

/// Reads a change stream until its first events, or "none" after the wait;
/// why the stream broke off before any.
async fn read_events(mut response: reqwest::Response) -> Result<Vec<Value>, String> {
    let mut text = String::new();
    let wait = tokio::time::timeout(DATA_EVENTS_WAIT, async {
        while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
            text.push_str(&String::from_utf8_lossy(&chunk));
            if text.len() > MAX_ANSWER {
                break;
            }
            // Only whole blocks count.
            if let Some(end) = text.rfind("\n\n") {
                let events = parse_events(&text[..end + 2]);
                if !events.is_empty() {
                    return Ok(events);
                }
            }
        }
        Ok(Vec::new())
    });
    wait.await.unwrap_or_else(|_| Ok(Vec::new()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scope() -> AppScope {
        AppScope::new(
            "01m8f6110hdf7rm7hbgrh239ae",
            "01m8f614x5k3kz5pm9xfydbvnf",
            NativeGrants::parse(&json!([{ "capability": "widget" }])),
        )
        .unwrap()
    }

    fn refused(name: &str, args: Value) -> Refusal {
        scope().plan(name, &args).expect_err(name)
    }

    fn instance(name: &str, args: Value) -> InstanceRequest {
        match scope().plan(name, &args).expect(name) {
            Planned::Instance(request) => request,
            other => panic!("{name}: {other:?}"),
        }
    }

    #[test]
    fn rpc_reaches_only_the_apps_own_backend() {
        let request = instance(
            "hatch.rpc",
            json!({ "service": "counter.v1.CounterService", "method": "Increment",
                    "message": { "amount": 1 }, "appId": "other" }),
        );
        assert_eq!(
            request.path,
            "/api/app/01m8f6110hdf7rm7hbgrh239ae/rpc/counter.v1.CounterService/Increment"
        );
        assert_eq!(request.body.as_deref(), Some(r#"{"amount":1}"#));
        for (service, method) in [
            ("../other", "Call"),
            ("a.B/../../x", "C"),
            ("a.B", "C/D"),
            ("a..B", "C"),
            ("a.B", "../../../api/rpc"),
            ("", "C"),
            ("a.B", "C?x=1"),
            ("a.B%2F", "C"),
        ] {
            let refusal = refused(
                "hatch.rpc",
                json!({ "service": service, "method": method, "message": {} }),
            );
            assert_eq!(refusal.code, "invalid_argument", "{service}/{method}");
        }
    }

    #[test]
    fn data_calls_are_scoped_to_the_app_and_its_deployment() {
        let query = instance("hatch.data.query", json!({ "body": { "table": "notes" } }));
        assert_eq!(query.path, "/api/app/01m8f6110hdf7rm7hbgrh239ae/data/query");
        assert!(query.headers.contains(&(
            "x-hatch-data-deployment",
            "01m8f614x5k3kz5pm9xfydbvnf".into()
        )));
        let events = instance(
            "hatch.data.events",
            json!({ "table": "notes/../x&y=1", "since": 4 }),
        );
        assert_eq!(
            events.path,
            "/api/app/01m8f6110hdf7rm7hbgrh239ae/data/events?since=4&table=notes%2F..%2Fx%26y%3D1"
        );
        for (name, args) in [
            ("hatch.data.query", json!({ "body": "select" })),
            ("hatch.data.events", json!({ "table": "t", "since": -1 })),
            ("hatch.data.events", json!({ "table": "t", "since": 1.5 })),
            ("hatch.data.events", json!({ "table": "t", "since": "1" })),
        ] {
            assert_eq!(
                refused(name, args.clone()).code,
                "invalid_argument",
                "{name} {args}"
            );
        }
    }

    #[test]
    fn capability_calls_are_denied_unless_held_and_unavailable_when_held() {
        assert_eq!(
            refused("hatch.native.widget.reload", json!({})).code,
            "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM"
        );
        assert_eq!(
            refused("hatch.native.health.read", json!({})).code,
            "ERR_ACCESS_DENIED"
        );
        assert_eq!(
            refused("hatch.native.widget", json!({})).code,
            "unimplemented"
        );
        assert_eq!(refused("hatch.fetch", json!({})).code, "unimplemented");
        assert_eq!(
            scope().plan("hatch.native.supports", &Value::Null),
            Ok(Planned::Answer(json!({
                "ok": true, "capabilities": [], "offered": [], "granted": ["widget"],
                "catalogVersion": 1, "device": [],
            })))
        );
    }

    #[test]
    fn answers_are_envelopes() {
        assert_eq!(
            answer(
                Endpoint::Rpc,
                200,
                &[("x-a".into(), "1".into())],
                r#"{"count":2}"#
            ),
            json!({ "ok": true, "message": { "count": 2 }, "header": { "x-a": "1" } })
        );
        assert_eq!(
            answer(
                Endpoint::Rpc,
                400,
                &[],
                r#"{"code":"invalid_argument","message":"amount must be positive"}"#
            ),
            json!({ "ok": false, "code": "invalid_argument", "message": "amount must be positive" })
        );
        assert_eq!(
            answer(Endpoint::Rpc, 502, &[], "<html>bad gateway</html>"),
            json!({ "ok": false, "code": "internal", "message": "HTTP 502" })
        );
        assert_eq!(
            answer(Endpoint::DataQuery, 409, &[], "stale"),
            json!({ "ok": false, "code": "already_exists", "message": "stale" })
        );
        assert_eq!(
            answer(
                Endpoint::DataEvents,
                200,
                &[],
                "event: change\nid: 7\ndata: {}\n\nevent: reset\ndata: {}\n\n"
            ),
            json!({ "ok": true, "events": [{ "revision": 7, "reset": false }, { "reset": true }] })
        );
    }

    /// A change stream that breaks off before any event is a failure the
    /// SDK backs off from, not "nothing changed"; and the session's end ends
    /// the wait.
    #[test]
    fn a_change_stream_that_breaks_off_is_unavailable() {
        use crate::test_server::{Gate, Reply, StubInstance};
        struct Shell;
        impl BridgeShell for Shell {
            fn theme(&self, _: Box<dyn FnOnce(Option<Value>) + Send>) {}
            fn unauthorized(&self) {}
            fn deployment_stale(&self) {}
            fn navigate(&self, _: &str, _: &str) -> Navigated {
                Navigated::Ended
            }
            fn report(&self, _: WidgetReport) {}
            fn action_done(&self, _: &'static Acts, _: &str, _: Value) -> bool {
                false
            }
            fn fullscreen(&self, _: bool, _: Box<dyn FnOnce(Entered) + Send>) {}
            fn media(&self, _: &'static str, _: Value, _: Box<dyn FnOnce(Value) + Send>) {}
            fn on_screen(&self) -> bool {
                true
            }
            fn send(&self, _: &str, _: Value) {}
            fn pick(&self, _: Pick, _: Box<dyn FnOnce(Picked) + Send>) {}
            fn open_link(&self, _: &str) -> bool {
                false
            }
            fn copy(&self, _: &str) -> bool {
                false
            }
            fn share(&self, _: Share, _: Wanted, _: Box<dyn FnOnce(Result<(), Unpicked>) + Send>) {}
            fn begin_share(&self) -> Option<PathBuf> {
                None
            }
            fn begin_save(&self, _: Stop) -> Option<Download> {
                None
            }
            fn end_save(
                &self,
                _: Download,
                _: Option<String>,
                _: Result<(), String>,
                _: Box<dyn FnOnce(Result<(), String>) + Send>,
            ) {
            }
            fn stop_save(&self, _: u64) {}
            fn server(&self, _: ServerCall, _: Box<dyn FnOnce(Value) + Send>) {}
        }
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let stub = StubInstance::start();
        let (alive, session) = watch::channel(());
        let bridge = Bridge::new(
            scope(),
            stub.origin(),
            "sample-token".into(),
            reqwest::Client::new(),
            runtime.handle().clone(),
            Arc::new(Shell),
            session,
        );
        let waits = json!({ "table": "t", "since": 1 });
        let request = instance("hatch.data.events", waits.clone());
        let route = format!("GET {}", request.path.split('?').next().unwrap());
        let quiet = Reply::bytes(200, "text/event-stream", b": hello\n\n".to_vec());
        stub.route(&route, quiet.clone());
        assert_eq!(
            runtime.block_on(bridge.send(request.clone())).1,
            json!({ "ok": true, "events": [] })
        );
        stub.route(&route, quiet.clone().cut_short());
        assert_eq!(
            runtime.block_on(bridge.send(request)).1["code"],
            "unavailable"
        );

        // A wait ends with the session, and a call an App made goes on.
        let (held, saves) = (Gate::new(), Gate::new());
        stub.route(&route, quiet.gated(&held));
        let call = |name: &str, args: &Value| {
            let (tx, rx) = std::sync::mpsc::channel();
            bridge.call(name, args, Box::new(move |answer| tx.send(answer).unwrap()));
            rx
        };
        let wait = call("hatch.data.events", &waits);
        held.wait_reached();
        let query = json!({ "body": { "table": "notes" } });
        let path = instance("hatch.data.query", query.clone()).path;
        let rows = Reply::json(200, json!({ "rows": [] })).gated(&saves);
        stub.route(&format!("POST {path}"), rows);
        let saved = call("hatch.data.query", &query);
        saves.wait_reached();
        drop(alive);
        let limit = Duration::from_secs(10);
        assert_eq!(wait.recv_timeout(limit).unwrap(), session_over());
        saves.open();
        assert_eq!(saved.recv_timeout(limit).unwrap()["ok"], true);
    }
}
