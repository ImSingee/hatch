//! What the host asks an instance itself, with its own credentials: the
//! anonymous probe, Better Auth's device login, the session's user, the
//! platform UI package's host contract, the theme, and sign-out.
//!
//! Every request goes through [`http_client`], which follows no redirect: a
//! 3xx is an answer the host cannot use (`docs/platform-ui-host.md`, "The
//! instance picker"). A loopback instance is reached directly, never
//! through a proxy the system names: its plain `http://` requests carry the
//! session in the clear, and must not leave the device.

use serde_json::{Value, json};
use std::io::Write as _;
use std::path::Path;
use std::time::Duration;
use url::Url;

use crate::apps::OpenFailure;
use crate::apps::packages::DownloadFailure;
use crate::downloads;
use crate::ground::Ground;
use crate::origin::is_loopback;
use crate::store::Session;
use crate::trust::RuntimeTrust;
use crate::ui_package::PackageInfo;
use sha2::Digest as _;

/// The device-login client the approval page names. Its approval page
/// brings this app back to the front (`src/auth/device-clients.ts`).
pub const DEVICE_CLIENT_ID: &str = "hatch-desktop";

const DEVICE_VERIFICATION_PATH: &str = "/cli/authorize";
const DEVICE_GRANT_TYPE: &str = "urn:ietf:params:oauth:grant-type:device_code";
/// About 15 seconds per request (the probe's limit in the contract).
const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
/// The longest answer read from a call that expects a small JSON body.
const MAX_SMALL_BODY: usize = 1024 * 1024;
/// The longest page of notifications, with what each says.
const MAX_NOTIFICATIONS: usize = 8 * 1024 * 1024;
/// A connection to the platform events is replaced after a day.
const EVENTS_TIMEOUT: Duration = Duration::from_secs(24 * 60 * 60);
/// The longest answer read from a unary call: one App's description alone
/// can pass 1 MiB (every host takes this much).
const MAX_ANSWER: usize = 32 * 1024 * 1024;
/// The largest icon of an App: the instance keeps small PNGs.
const MAX_ICON: usize = 4 * 1024 * 1024;
/// A platform UI package download ends here.
const PACKAGE_TIMEOUT: Duration = Duration::from_secs(120);
/// The largest package accepted (the platform's are a few MB).
pub const MAX_PACKAGE: usize = 64 * 1024 * 1024;
/// Its stream: the bytes in base64, and the frames around them.
const MAX_PACKAGE_STREAM: usize = MAX_PACKAGE / 3 * 4 + 1024 * 1024;
/// A download may take this long in all, wait this long for its answer, and
/// this long for more of it.
const FILE_TIMEOUT: Duration = Duration::from_secs(24 * 60 * 60);
const FILE_ANSWER: Duration = Duration::from_secs(150);
const FILE_IDLE: Duration = Duration::from_secs(60);
/// A device login waits at most this long, whatever the instance says.
pub const MAX_SIGN_IN: Duration = Duration::from_secs(30 * 60);

/// The HTTP client of the host: no redirects, bounded requests, and the
/// system's proxy settings.
pub fn http_client(user_agent: &str) -> reqwest::Client {
    client_builder(user_agent)
        .build()
        .expect("the HTTP client builds")
}

/// [`http_client`] without any proxy: for loopback instances.
pub fn direct_client(user_agent: &str) -> reqwest::Client {
    client_builder(user_agent)
        .no_proxy()
        .build()
        .expect("the HTTP client builds")
}

pub(crate) fn client_builder(user_agent: &str) -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        .user_agent(user_agent)
        .timeout(REQUEST_TIMEOUT)
        .connect_timeout(REQUEST_TIMEOUT)
        // Every call names a fixed endpoint; a redirect elsewhere is refused.
        .redirect(reqwest::redirect::Policy::none())
}

/// A token as the host keeps one: printable ASCII, at most 8 KiB.
pub fn valid_token(value: &str) -> bool {
    !value.is_empty() && value.len() <= 8192 && value.bytes().all(|b| (0x21..=0x7e).contains(&b))
}

/// The signed-in user, as `session.get` names them.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct User {
    pub id: String,
    pub name: String,
    pub email: Option<String>,
}

impl User {
    pub fn to_json(&self) -> Value {
        json!({ "id": self.id, "name": self.name, "email": self.email })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Probe {
    /// Anonymous `GetStatus` answered 401 `unauthenticated`: a Hatch instance.
    Hatch,
    /// No answer, a timeout, or a certificate the system refuses.
    Unreachable,
    /// It answered, but not as a Hatch instance (a redirect included).
    NotHatch,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceCode {
    pub device_code: String,
    pub user_code: String,
    /// The instance's `verification_uri_complete`, checked with
    /// [`sign_in_page`].
    pub verification_url: String,
    pub expires_in: Duration,
    pub interval: Duration,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BeginError {
    Unreachable,
    /// It answered that it cannot serve now (a 5xx, too many requests): no
    /// word on whether it knows this app.
    Unavailable,
    Refused,
    /// The instance named its sign-in page on another origin: it knows
    /// itself by another address than the one saved (`localhost` for
    /// `127.0.0.1`, say).
    OtherOrigin,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Poll {
    Pending,
    SlowDown,
    /// No usable answer (no answer, a 5xx, a body it cannot read): ask again
    /// at the next interval. Only the grant's own answers end a sign-in.
    Unavailable,
    Approved(String),
    Denied,
    Expired,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StatusError {
    /// HTTP 401. The session ended when it is the instance's own answer to
    /// [`Instances::session_user`]; to anything else it says only that the
    /// session may have.
    Unauthorized,
    /// No answer, or one the host cannot read: the session is kept.
    Unavailable,
    /// The instance answered, but the credential names no sign-in session.
    NotASession,
}

/// The approval page `value` names, when it is exactly this instance's
/// `/cli/authorize?user_code=<user_code>` (`signInPage` in the contract).
pub fn sign_in_page(origin: &str, value: &str, user_code: &str) -> Option<String> {
    if value.is_empty()
        || value.len() > 2048
        || value
            .chars()
            .any(|c| c <= ' ' || c == '\u{7f}' || c == '\\')
    {
        return None;
    }
    let url = Url::parse(value).ok()?;
    if url.origin().ascii_serialization() != origin
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || url.path() != DEVICE_VERIFICATION_PATH
    {
        return None;
    }
    let pairs: Vec<_> = url.query_pairs().collect();
    if pairs.len() != 1 || pairs[0].0 != "user_code" || pairs[0].1 != user_code {
        return None;
    }
    Some(url.to_string())
}

/// Whether `value` is a sign-in page on an origin other than `origin`.
fn sign_in_page_elsewhere(origin: &str, value: &str) -> bool {
    Url::parse(value).is_ok_and(|url| {
        matches!(url.scheme(), "http" | "https")
            && url.path() == DEVICE_VERIFICATION_PATH
            && url.origin().ascii_serialization() != origin
    })
}

fn user_code_ok(value: &str) -> bool {
    (1..=64).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

fn rpc_url(origin: &str, method: &str) -> String {
    format!("{origin}/api/rpc/hatch.platform.v1.{method}")
}

/// An answer's body, read piece by piece; `None` once it passes
/// [`MAX_SMALL_BODY`] (stopping there, whatever length it gave or did not
/// give) or fails.
async fn small_body(response: reqwest::Response) -> Option<Vec<u8>> {
    body(response, MAX_SMALL_BODY).await
}

/// [`small_body`] with its own limit.
async fn body(mut response: reqwest::Response, max: usize) -> Option<Vec<u8>> {
    if response
        .content_length()
        .is_some_and(|length| length > max as u64)
    {
        return None;
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if body.len() + chunk.len() > max {
            return None;
        }
        body.extend_from_slice(&chunk);
    }
    Some(body)
}

/// Reads at most [`MAX_SMALL_BODY`] bytes of an answer as JSON; `Null` when
/// it is not JSON or too long.
async fn small_json(response: reqwest::Response) -> Value {
    small_body(response)
        .await
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or(Value::Null)
}

/// Why a file was not downloaded.
#[derive(Debug)]
pub struct FileError {
    /// Its name, when the instance gave it.
    pub name: Option<String>,
    pub why: String,
    /// With HTTP 401: the session may have ended.
    pub refused: bool,
}

impl FileError {
    pub fn failed(why: &str) -> Self {
        Self {
            name: None,
            why: why.to_owned(),
            refused: false,
        }
    }
}

/// A theme as the instance's `/api/theme/native` answers it: `theme`, which
/// NSH draws, with its `appearance` and a `key` that names it.
#[derive(Debug, Clone, PartialEq)]
pub struct NativeTheme(Value);

impl NativeTheme {
    /// `None` for an answer without a theme.
    pub fn of(answer: Value) -> Option<Self> {
        answer["theme"]["cssVars"]["light"]
            .is_object()
            .then_some(Self(answer))
    }

    pub fn answer(&self) -> &Value {
        &self.0
    }

    /// What the host sends as `hatch.theme`.
    pub fn theme(&self) -> &Value {
        &self.0["theme"]
    }

    pub fn ground(&self) -> Ground {
        Ground::of_answer(&self.0)
    }

    pub fn card(&self) -> Ground {
        Ground::of_card(&self.0)
    }
}

/// The host's requests to instances.
#[derive(Clone)]
pub struct Instances {
    remote: reqwest::Client,
    direct: reqwest::Client,
}

impl Instances {
    /// Requests under `user_agent`: [`http_client`] and [`direct_client`].
    pub fn new(user_agent: &str) -> Self {
        Self::with_clients(http_client(user_agent), direct_client(user_agent))
    }

    /// `remote` for every instance but a loopback one, which `direct`
    /// reaches.
    pub fn with_clients(remote: reqwest::Client, direct: reqwest::Client) -> Self {
        Self { remote, direct }
    }

    fn client(&self, origin: &str) -> &reqwest::Client {
        if is_loopback(origin) {
            &self.direct
        } else {
            &self.remote
        }
    }

    fn connect(&self, origin: &str, method: &str, token: Option<&str>) -> reqwest::RequestBuilder {
        let request = self
            .client(origin)
            .post(rpc_url(origin, method))
            .header("content-type", "application/json")
            .header("connect-protocol-version", "1");
        match token {
            Some(token) => request.bearer_auth(token),
            None => request,
        }
    }

    /// Whether `origin` is a Hatch instance: an anonymous
    /// `AuthService.GetStatus` must be refused with HTTP 401 and Connect's
    /// `unauthenticated`.
    pub async fn probe(&self, origin: &str) -> Probe {
        let Ok(response) = self
            .connect(origin, "AuthService/GetStatus", None)
            .body("{}")
            .send()
            .await
        else {
            return Probe::Unreachable;
        };
        let status = response.status().as_u16();
        let body = small_json(response).await;
        if refuses(status, &body) {
            Probe::Hatch
        } else {
            Probe::NotHatch
        }
    }

    /// Starts a device login under [`DEVICE_CLIENT_ID`].
    pub async fn device_code(&self, origin: &str) -> Result<DeviceCode, BeginError> {
        let response = self
            .client(origin)
            .post(format!("{origin}/api/auth/device/code"))
            .json(&json!({ "client_id": DEVICE_CLIENT_ID }))
            .send()
            .await
            .map_err(|_| BeginError::Unreachable)?;
        let status = response.status();
        let body = small_json(response).await;
        if status.is_server_error() || status.as_u16() == 429 {
            return Err(BeginError::Unavailable);
        }
        if !status.is_success() {
            return Err(BeginError::Refused);
        }
        let text = |key: &str| body.get(key).and_then(Value::as_str);
        let device_code = text("device_code").filter(|v| !v.is_empty() && v.len() <= 8192);
        let user_code = text("user_code").filter(|v| user_code_ok(v));
        let verification = text("verification_uri_complete");
        let expires_in = body
            .get("expires_in")
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite() && *v > 0.0);
        // Never shorter than the instance asks for: an interval longer than
        // the sign-in lasts ends it without a poll. Both are bounded before
        // they become durations, which panic past their range.
        let longest = MAX_SIGN_IN.as_secs_f64();
        let interval = body
            .get("interval")
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite() && *v > 0.0)
            .unwrap_or(5.0)
            .clamp(1.0, longest);
        let (Some(device_code), Some(user_code), Some(verification), Some(expires_in)) =
            (device_code, user_code, verification, expires_in)
        else {
            return Err(BeginError::Refused);
        };
        let verification_url = sign_in_page(origin, verification, user_code).ok_or(
            if sign_in_page_elsewhere(origin, verification) {
                BeginError::OtherOrigin
            } else {
                BeginError::Refused
            },
        )?;
        Ok(DeviceCode {
            device_code: device_code.to_owned(),
            user_code: user_code.to_owned(),
            verification_url,
            expires_in: Duration::from_secs_f64(expires_in.min(longest)),
            interval: Duration::from_secs_f64(interval),
        })
    }

    /// Asks once whether the device login was approved.
    pub async fn device_poll(&self, origin: &str, device_code: &str) -> Poll {
        let Ok(response) = self
            .client(origin)
            .post(format!("{origin}/api/auth/device/token"))
            .json(&json!({
                "client_id": DEVICE_CLIENT_ID,
                "device_code": device_code,
                "grant_type": DEVICE_GRANT_TYPE,
            }))
            .send()
            .await
        else {
            return Poll::Unavailable;
        };
        let status = response.status().as_u16();
        let body = small_json(response).await;
        read_poll(status, &body)
    }

    /// The instance's platform events (`/api/events`), as they come: the
    /// caller watches over a connection that went quiet.
    pub async fn events(&self, session: &Session) -> Result<reqwest::Response, StatusError> {
        let request = self
            .client(&session.origin)
            .get(format!("{}/api/events", session.origin))
            .header("accept", "text/event-stream")
            .bearer_auth(&session.token)
            .timeout(EVENTS_TIMEOUT)
            .send();
        let response = tokio::time::timeout(REQUEST_TIMEOUT, request)
            .await
            .ok()
            .and_then(Result::ok)
            .ok_or(StatusError::Unavailable)?;
        match response.status().as_u16() {
            200 => Ok(response),
            401 => Err(StatusError::Unauthorized),
            _ => Err(StatusError::Unavailable),
        }
    }

    /// The newest `limit` notifications, the last pushed or edited first
    /// (`NotificationService.ListNotifications`).
    pub async fn notifications(
        &self,
        session: &Session,
        limit: usize,
    ) -> Result<Vec<Value>, StatusError> {
        let answer = self
            .notification_call(
                session,
                "ListNotifications",
                json!({ "order": "activity", "limit": limit }),
            )
            .await?;
        // An empty list is left out, as Connect does.
        match answer.get("notifications") {
            None => Ok(Vec::new()),
            Some(Value::Array(items)) => Ok(items.clone()),
            Some(_) => Err(StatusError::Unavailable),
        }
    }

    /// How far the user has read (`NotificationService.GetNotificationReadState`).
    pub async fn notifications_read(&self, session: &Session) -> Result<Value, StatusError> {
        self.notification_call(session, "GetNotificationReadState", json!({}))
            .await
    }

    async fn notification_call(
        &self,
        session: &Session,
        method: &str,
        request: Value,
    ) -> Result<Value, StatusError> {
        let method = format!("NotificationService/{method}");
        let response = self
            .connect(&session.origin, &method, Some(&session.token))
            .body(request.to_string())
            .send()
            .await
            .map_err(|_| StatusError::Unavailable)?;
        match response.status().as_u16() {
            200 => {}
            401 => return Err(StatusError::Unauthorized),
            _ => return Err(StatusError::Unavailable),
        }
        body(response, MAX_NOTIFICATIONS)
            .await
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .ok_or(StatusError::Unavailable)
    }

    /// The user of `token`'s sign-in session (`AuthService.GetStatus`).
    pub async fn session_user(&self, origin: &str, token: &str) -> Result<User, StatusError> {
        let response = self
            .connect(origin, "AuthService/GetStatus", Some(token))
            .body("{}")
            .send()
            .await
            .map_err(|_| StatusError::Unavailable)?;
        let status = response.status().as_u16();
        let body = small_json(response).await;
        read_status(status, &body)
    }

    /// The host contract major of the instance's platform UI package
    /// (`ServerService.GetPlatformUiPackage`, description only), or `None`
    /// when it serves none or did not say: the host then runs its built-in
    /// copy there.
    pub async fn platform_ui_major(&self, origin: &str, token: &str) -> Option<i64> {
        let response = self
            .client(origin)
            .post(rpc_url(origin, "ServerService/GetPlatformUiPackage"))
            .header("content-type", "application/connect+json")
            .header("connect-protocol-version", "1")
            .bearer_auth(token)
            .body(connect_envelope(&json!({ "descriptionOnly": true })))
            .send()
            .await
            .ok()?;
        if !response.status().is_success() {
            return None;
        }
        let bytes = small_body(response).await?;
        let first = read_connect_stream(&bytes).ok()?.into_iter().next()?;
        first.pointer("/package/hostApi/major")?.as_i64()
    }

    /// The instance's platform UI package: its description
    /// (`ServerService.GetPlatformUiPackage` with `descriptionOnly`).
    pub async fn platform_ui_description(
        &self,
        origin: &str,
        token: &str,
    ) -> Result<PackageInfo, PackageError> {
        let messages = self
            .platform_ui_stream(origin, token, true, MAX_SMALL_BODY)
            .await?;
        messages
            .first()
            .and_then(|first| first.get("package"))
            .and_then(PackageInfo::from_json)
            .ok_or_else(|| PackageError::Transient("the description is unreadable".into()))
    }

    /// The instance's platform UI package and its description, whole: its
    /// bytes match the description's size and SHA-256 (check 1).
    pub async fn platform_ui_package(
        &self,
        origin: &str,
        token: &str,
    ) -> Result<(PackageInfo, Vec<u8>), PackageError> {
        let messages = self
            .platform_ui_stream(origin, token, false, MAX_PACKAGE_STREAM)
            .await?;
        assemble_package(messages)
    }

    async fn platform_ui_stream(
        &self,
        origin: &str,
        token: &str,
        description_only: bool,
        max: usize,
    ) -> Result<Vec<Value>, PackageError> {
        let unreachable = |e: reqwest::Error| PackageError::Transient(e.to_string());
        let response = self
            .client(origin)
            .post(rpc_url(origin, "ServerService/GetPlatformUiPackage"))
            .header("content-type", "application/connect+json")
            .header("connect-protocol-version", "1")
            .bearer_auth(token)
            .timeout(if description_only {
                REQUEST_TIMEOUT
            } else {
                PACKAGE_TIMEOUT
            })
            .body(connect_envelope(
                &json!({ "descriptionOnly": description_only }),
            ))
            .send()
            .await
            .map_err(unreachable)?;
        let status = response.status().as_u16();
        let body = body_up_to(response, max).await.map_err(|e| match e {
            Body::TooLarge if !description_only => PackageError::TooLarge(None),
            Body::TooLarge => PackageError::Transient("the answer is too large".into()),
            Body::Failed(why) => PackageError::Transient(why),
        })?;
        if !(200..300).contains(&status) {
            let error = serde_json::from_slice(&body).unwrap_or(Value::Null);
            return Err(package_error(&error, status));
        }
        read_connect_stream(&body).map_err(|error| match error {
            StreamError::Said(error) => package_error(&error, status),
            StreamError::Broken(why) => PackageError::Transient(why.into()),
        })
    }

    /// The instance's trust material (`AppService.GetAppRuntimeTrust`).
    pub async fn runtime_trust(&self, origin: &str, token: &str) -> Result<RuntimeTrust, String> {
        let response = self
            .connect(origin, "AppService/GetAppRuntimeTrust", Some(token))
            .body("{}")
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let status = response.status().as_u16();
        let body = small_json(response).await;
        if !(200..300).contains(&status) {
            return Err(format!("the instance answered {status}"));
        }
        serde_json::from_value(body.get("trust").cloned().unwrap_or(Value::Null))
            .map_err(|e| format!("the trust material is unreadable: {e}"))
    }

    /// Ends `token`'s session on the instance (`/api/auth/sign-out`) within
    /// `deadline`; whether the instance took it (a 401 counts: it was over).
    pub async fn revoke(&self, origin: &str, token: &str, deadline: Duration) -> bool {
        let request = self
            .client(origin)
            .post(format!("{origin}/api/auth/sign-out"))
            .bearer_auth(token)
            .header("content-type", "application/json")
            .header("origin", origin)
            .timeout(deadline)
            .body("{}");
        match request.send().await {
            Ok(response) => {
                let status = response.status().as_u16();
                (200..300).contains(&status) || status == 401
            }
            Err(_) => false,
        }
    }

    /// The user's theme as NSH draws it, or the one of the App `app_id` for
    /// them: the instance's `/api/theme/native`.
    pub async fn native_theme(
        &self,
        origin: &str,
        token: &str,
        app_id: Option<&str>,
    ) -> Result<NativeTheme, StatusError> {
        let query = app_id.map_or_else(String::new, |id| {
            let id: String = url::form_urlencoded::byte_serialize(id.as_bytes()).collect();
            format!("?app={id}")
        });
        let response = self
            .client(origin)
            .get(format!("{origin}/api/theme/native{query}"))
            .bearer_auth(token)
            .send()
            .await
            .map_err(|_| StatusError::Unavailable)?;
        let status = response.status().as_u16();
        if status == 401 {
            return Err(StatusError::Unauthorized);
        }
        if !(200..300).contains(&status) {
            return Err(StatusError::Unavailable);
        }
        NativeTheme::of(small_json(response).await).ok_or(StatusError::Unavailable)
    }

    /// Writes the instance's file at `url` to `to`, a new file, with
    /// `session`: the name the instance gives it. As long as it keeps coming
    /// it may take its time.
    pub async fn file(
        &self,
        session: &Session,
        url: &Url,
        to: &Path,
    ) -> Result<Option<String>, FileError> {
        // The instance packs an App's archive before it answers.
        let request = self
            .client(&session.origin)
            .get(url.clone())
            .bearer_auth(&session.token)
            .timeout(FILE_TIMEOUT)
            .send();
        let mut response = match tokio::time::timeout(FILE_ANSWER, request).await {
            Ok(Ok(response)) => response,
            _ => return Err(FileError::failed("The instance did not answer.")),
        };
        let status = response.status().as_u16();
        let name = response
            .headers()
            .get("content-disposition")
            .and_then(|value| value.to_str().ok())
            .and_then(downloads::disposition_name);
        if !(200..300).contains(&status) {
            return Err(FileError {
                name,
                why: format!("The instance answered {status}."),
                refused: status == 401,
            });
        }
        let failed = |why: String| FileError {
            name: name.clone(),
            why,
            refused: false,
        };
        let unsaved = |e: std::io::Error| failed(format!("It could not be saved: {e}."));
        let mut file = std::fs::File::create_new(to).map_err(unsaved)?;
        loop {
            match tokio::time::timeout(FILE_IDLE, response.chunk()).await {
                Ok(Ok(Some(chunk))) => file.write_all(&chunk).map_err(unsaved)?,
                Ok(Ok(None)) => break,
                _ => return Err(failed("The connection to the instance broke off.".into())),
            }
        }
        file.sync_all().map_err(unsaved)?;
        Ok(name)
    }

    // ---- Apps ----

    /// The client that reaches `origin` ([`Self::client`]): for requests an
    /// App's bridge makes on the App's behalf.
    pub fn http(&self, origin: &str) -> &reqwest::Client {
        self.client(origin)
    }

    /// A unary Connect call with `token`: its answer, or the instance's
    /// error.
    pub async fn unary(
        &self,
        origin: &str,
        token: &str,
        method: &str,
        body: &Value,
    ) -> Result<Value, RpcError> {
        let response = self
            .connect(origin, method, Some(token))
            .body(body.to_string())
            .send()
            .await
            .map_err(|e| RpcError::unavailable(e.to_string()))?;
        let status = response.status().as_u16();
        if (200..300).contains(&status) {
            // An answer that broke off or is not JSON says nothing about
            // what was asked: never read as an empty one.
            return body_up_to(response, MAX_ANSWER)
                .await
                .ok()
                .and_then(|body| serde_json::from_slice(&body).ok())
                .ok_or_else(|| RpcError::unavailable("the instance's answer could not be read"));
        }
        Err(RpcError::of(&small_json(response).await, status))
    }

    /// Calls `method` like [`Self::unary`]: the HTTP status and what came as
    /// JSON (`Null` for anything else), for a caller that tells the
    /// instance's own refusal from a proxy's. `None` without an answer.
    pub async fn answer(
        &self,
        origin: &str,
        token: &str,
        method: &str,
        body: &Value,
    ) -> Option<(u16, Value)> {
        let request = self.connect(origin, method, Some(token));
        let response = request.body(body.to_string()).send().await.ok()?;
        let status = response.status().as_u16();
        let body = body_up_to(response, MAX_ANSWER).await.unwrap_or_default();
        Some((status, serde_json::from_slice(&body).unwrap_or(Value::Null)))
    }

    /// The icon the instance serves at `path` (`GetApp`'s `iconPath`), `size`
    /// pixels wide: 256 is its largest.
    pub async fn app_icon(
        &self,
        origin: &str,
        token: &str,
        path: &str,
        size: u32,
    ) -> Result<Vec<u8>, RpcError> {
        let unusable = |why: &str| RpcError {
            code: "invalid_argument".into(),
            message: why.into(),
            from_instance: false,
            public_code: None,
        };
        if !path.starts_with("/api/app/") {
            return Err(unusable("it is not the instance's"));
        }
        let response = self
            .client(origin)
            .get(format!("{origin}{path}&size={size}"))
            .bearer_auth(token)
            .send()
            .await
            .map_err(|e| RpcError::unavailable(e.to_string()))?;
        let status = response.status().as_u16();
        // The route is no RPC: this is all it says of an icon it has not.
        if status == 404 {
            return Err(RpcError {
                code: "not_found".into(),
                message: "HTTP 404".into(),
                from_instance: false,
                public_code: None,
            });
        }
        if !(200..300).contains(&status) {
            return Err(RpcError::of(&small_json(response).await, status));
        }
        match body_up_to(response, MAX_ICON).await {
            Ok(bytes) => Ok(bytes),
            Err(Body::TooLarge) => Err(unusable("it is too large")),
            Err(Body::Failed(why)) => Err(RpcError::unavailable(why)),
        }
    }

    /// The live package of App `id` (`AppService.GetAppPackage`): its
    /// description and its bytes, whole. One larger than [`MAX_PACKAGE`] is
    /// refused as soon as its description says so, before its bytes come.
    pub async fn app_package(
        &self,
        origin: &str,
        token: &str,
        id: &str,
    ) -> Result<(crate::apps::AppPackageInfo, Vec<u8>), DownloadFailure> {
        let mut response = self
            .client(origin)
            .post(rpc_url(origin, "AppService/GetAppPackage"))
            .header("content-type", "application/connect+json")
            .header("connect-protocol-version", "1")
            .bearer_auth(token)
            .timeout(PACKAGE_TIMEOUT)
            .body(connect_envelope(&json!({ "id": id })))
            .send()
            .await
            .map_err(|e| PackageError::Transient(e.to_string()))?;
        let status = response.status().as_u16();
        if !(200..300).contains(&status) {
            let error = small_json(response).await;
            return Err(RpcError::of(&error, status).into());
        }
        // Read by hand, not with [`body_up_to`]: the first message says how
        // large the rest is, and which build that was, whatever length the
        // answer declares.
        let mut body = Vec::new();
        let mut described: Option<crate::apps::AppPackageInfo> = None;
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|e| PackageError::Transient(e.to_string()))?
        {
            body.extend_from_slice(&chunk);
            if described.is_none() {
                described = first_message(&body)
                    .and_then(|first| crate::apps::AppPackageInfo::read(first.get("package")?));
            }
            let too_large = body.len() > MAX_PACKAGE_STREAM;
            if let Some(info) = described.take_if(|info| info.size > MAX_PACKAGE as u64) {
                return Err(DownloadFailure::TooLarge(Box::new(info)));
            }
            // More than it described: that says nothing about the build.
            if too_large {
                return Err(PackageError::TooLarge(None).into());
            }
        }
        let messages = read_connect_stream(&body).map_err(|error| match error {
            StreamError::Said(error) => OpenFailure::from(RpcError::of(&error, status)),
            StreamError::Broken(why) => PackageError::Transient(why.into()).into(),
        })?;
        let mut parts = messages.into_iter();
        let info = parts
            .next()
            .and_then(|first| {
                first
                    .get("package")
                    .and_then(crate::apps::AppPackageInfo::read)
            })
            .ok_or_else(|| {
                PackageError::Transient("the package stream had no description".into())
            })?;
        let bytes = whole_package(parts, info.size, &info.sha256)
            .map_err(|why| package_refusal(why, &info.sha256))?;
        Ok((info, bytes))
    }
}

/// One Connect envelope (flags 0) holding `message` as JSON.
pub fn connect_envelope(message: &Value) -> Vec<u8> {
    let bytes = serde_json::to_vec(message).expect("JSON serializes");
    let mut framed = Vec::with_capacity(5 + bytes.len());
    framed.push(0);
    framed.extend_from_slice(&(bytes.len() as u32).to_be_bytes());
    framed.extend_from_slice(&bytes);
    framed
}

/// Why a Connect stream gave no messages.
#[derive(Debug)]
pub enum StreamError {
    /// The error in its end: the instance's own word.
    Said(Value),
    /// It is no whole Connect stream.
    Broken(&'static str),
}

/// The messages of a Connect JSON server stream. The end-of-stream frame
/// (flag 2) ends it; one with an error is that error.
pub fn read_connect_stream(bytes: &[u8]) -> Result<Vec<Value>, StreamError> {
    let mut messages = Vec::new();
    let mut at = 0;
    while at + 5 <= bytes.len() {
        let flags = bytes[at];
        let length =
            u32::from_be_bytes([bytes[at + 1], bytes[at + 2], bytes[at + 3], bytes[at + 4]])
                as usize;
        let start = at + 5;
        let Some(end) = start.checked_add(length).filter(|end| *end <= bytes.len()) else {
            return Err(StreamError::Broken("truncated stream"));
        };
        let value: Value = serde_json::from_slice(&bytes[start..end])
            .map_err(|_| StreamError::Broken("unreadable message"))?;
        at = end;
        if flags & 0x02 != 0 {
            if let Some(error) = value.get("error").filter(|e| !e.is_null()) {
                return Err(StreamError::Said(error.clone()));
            }
            return Ok(messages);
        }
        messages.push(value);
    }
    Ok(messages)
}

/// The first message of a Connect stream, once all of it is in `bytes`.
fn first_message(bytes: &[u8]) -> Option<Value> {
    let (head, rest) = bytes.split_first_chunk::<5>()?;
    let length = u32::from_be_bytes([head[1], head[2], head[3], head[4]]) as usize;
    serde_json::from_slice(rest.get(..length)?).ok()
}

/// Why an instance gave no platform UI package, or no App's (never
/// [`PackageError::Definite`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PackageError {
    /// It has none for hosts (`PLATFORM_UI_UNAVAILABLE`), or it is older
    /// than the method (`unimplemented`, `not_found`): this holds until the
    /// instance changes.
    Definite(String),
    /// Asking again may succeed: no answer, a broken stream,
    /// `PLATFORM_UI_CHANGED`, any other error.
    Transient(String),
    /// The package would be larger than [`MAX_PACKAGE`]: the digest its
    /// stream described, when it got that far. Downloading it again would
    /// end the same way.
    TooLarge(Option<String>),
}

impl std::fmt::Display for PackageError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            PackageError::Definite(why) | PackageError::Transient(why) => f.write_str(why),
            PackageError::TooLarge(_) => f.write_str("the package is too large"),
        }
    }
}

/// A Connect call's failure: its code, and its message for logs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RpcError {
    pub code: String,
    pub message: String,
    /// The instance itself said so. Not in the answer of a proxy in front of
    /// it, whose HTTP status is no word on what was asked.
    pub from_instance: bool,
    /// The platform's own code (`APP_ARCHIVED`), where it gave one.
    pub public_code: Option<String>,
}

impl RpcError {
    /// No answer, or one that is not Connect's.
    pub fn unavailable(message: impl Into<String>) -> Self {
        Self {
            code: "unavailable".into(),
            message: message.into(),
            from_instance: false,
            public_code: None,
        }
    }

    /// The instance's error `{ code, message }` (inside `error` in a
    /// stream's end), or the code of the HTTP status.
    fn of(error: &Value, status: u16) -> Self {
        let error = error.get("error").unwrap_or(error);
        let said = error.get("code").and_then(Value::as_str);
        let code = said
            .map(str::to_owned)
            // A 404 without a code is not the instance's word that the
            // thing asked for is gone.
            .unwrap_or_else(|| match status {
                404 => "unknown".to_owned(),
                _ => crate::apps::bridge::code_for_status(status).to_owned(),
            });
        let message = error
            .get("message")
            .and_then(Value::as_str)
            .map(str::to_owned)
            .unwrap_or_else(|| format!("HTTP {status}"));
        let details = error.get("details").and_then(Value::as_array);
        let mut details = details.into_iter().flatten();
        let public_code = details.find_map(|it| it.pointer("/debug/code")?.as_str());
        Self {
            code,
            message,
            from_instance: said.is_some(),
            public_code: public_code.map(str::to_owned),
        }
    }
}

impl std::fmt::Display for RpcError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

/// A Connect error (`{ code, message, details }`, inside `error` in a
/// stream's end): the platform's own code rides in a detail's `debug`.
fn package_error(error: &Value, status: u16) -> PackageError {
    let error = error.get("error").unwrap_or(error);
    let code = error
        .get("code")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .unwrap_or_else(|| format!("HTTP {status}"));
    let public = error
        .get("details")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .find_map(|detail| detail.pointer("/debug/code").and_then(Value::as_str));
    // An instance older than the method answers `unimplemented`, or, before
    // the method's route existed, `not_found`. A 404 without a Connect code
    // (a proxy's page) may pass: it is asked again. The phone hosts take
    // any 404 for `not_found`; this host only the instance's own code.
    if code == "unimplemented" || code == "not_found" || public == Some("PLATFORM_UI_UNAVAILABLE") {
        PackageError::Definite(code)
    } else {
        PackageError::Transient(public.map(str::to_owned).unwrap_or(code))
    }
}

/// The description, then the bytes in base64 chunks, checked against the
/// description's size and SHA-256: a cut or mixed-up download never reaches
/// the trust store as a package.
fn assemble_package(messages: Vec<Value>) -> Result<(PackageInfo, Vec<u8>), PackageError> {
    let broken = |why: &str| PackageError::Transient(why.to_owned());
    let mut parts = messages.into_iter();
    let info = parts
        .next()
        .and_then(|first| first.get("package").and_then(PackageInfo::from_json))
        .ok_or_else(|| broken("the package stream had no description"))?;
    let bytes = whole_package(parts, info.size, &info.sha256)
        .map_err(|why| package_refusal(why, &info.sha256))?;
    Ok((info, bytes))
}

/// Why [`whole_package`] refuses a package larger than [`MAX_PACKAGE`].
const TOO_LARGE: &str = "the package is too large";

/// Why [`whole_package`] refused the package of digest `sha256`.
fn package_refusal(why: &str, sha256: &str) -> PackageError {
    if why == TOO_LARGE {
        PackageError::TooLarge(Some(sha256.to_owned()))
    } else {
        PackageError::Transient(why.to_owned())
    }
}

/// A package's bytes from its stream's base64 chunks, checked against the
/// size and SHA-256 its description gave.
fn whole_package(
    parts: impl Iterator<Item = Value>,
    size: u64,
    sha256: &str,
) -> Result<Vec<u8>, &'static str> {
    use base64::Engine as _;
    if size > MAX_PACKAGE as u64 {
        return Err(TOO_LARGE);
    }
    let mut bytes = Vec::with_capacity(size as usize);
    for part in parts {
        let chunk = part
            .get("chunk")
            .and_then(Value::as_str)
            .ok_or("the package stream sent something else")?;
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(chunk)
            .map_err(|_| "a package chunk is not base64")?;
        bytes.extend_from_slice(&decoded);
        if bytes.len() > MAX_PACKAGE {
            return Err(TOO_LARGE);
        }
    }
    let digest: String = sha2::Sha256::digest(&bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    if bytes.len() as u64 != size || digest != sha256 {
        return Err("the package did not arrive whole");
    }
    Ok(bytes)
}

/// Why a body was not read.
pub(crate) enum Body {
    TooLarge,
    Failed(String),
}

impl std::fmt::Display for Body {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Body::TooLarge => f.write_str("the answer is too large"),
            Body::Failed(why) => f.write_str(why),
        }
    }
}

/// A body of at most `max` bytes.
pub(crate) async fn body_up_to(
    mut response: reqwest::Response,
    max: usize,
) -> Result<Vec<u8>, Body> {
    if response
        .content_length()
        .is_some_and(|length| length > max as u64)
    {
        return Err(Body::TooLarge);
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| Body::Failed(e.to_string()))?
    {
        if body.len() + chunk.len() > max {
            return Err(Body::TooLarge);
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

fn read_poll(status: u16, body: &Value) -> Poll {
    // The status first: a server error or a throttle is asked again,
    // whatever its body says.
    if status >= 500 {
        return Poll::Unavailable;
    }
    if status == 429 {
        return Poll::SlowDown;
    }
    // A proxy that wants credentials, a request that timed out, or one
    // sent too early: asking again may get through (as iOS asks).
    if matches!(status, 407 | 408 | 425) {
        return Poll::Unavailable;
    }
    if (200..300).contains(&status)
        && let Some(token) = body.get("access_token").and_then(Value::as_str)
    {
        return if valid_token(token) {
            Poll::Approved(token.to_owned())
        } else {
            Poll::Failed
        };
    }
    match body.get("error").and_then(Value::as_str) {
        Some("authorization_pending") => Poll::Pending,
        Some("slow_down") => Poll::SlowDown,
        Some("access_denied") => Poll::Denied,
        Some("expired_token") => Poll::Expired,
        // A refusal the grant does not name, readable or not (a 404 page),
        // will not change by asking again.
        _ if (400..500).contains(&status) => Poll::Failed,
        _ if !body.is_object() => Poll::Unavailable,
        _ => Poll::Failed,
    }
}

/// Whether an answer is the instance's own refusal of a token, and not that
/// of a proxy before it.
fn refuses(status: u16, body: &Value) -> bool {
    status == 401 && body.get("code").and_then(Value::as_str) == Some("unauthenticated")
}

fn read_status(status: u16, body: &Value) -> Result<User, StatusError> {
    if refuses(status, body) {
        return Err(StatusError::Unauthorized);
    }
    if !(200..300).contains(&status) || !body.is_object() {
        return Err(StatusError::Unavailable);
    }
    let user = body
        .pointer("/session/user")
        .ok_or(StatusError::NotASession)?;
    let id = user
        .get("id")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty() && id.len() <= 256)
        .ok_or(StatusError::NotASession)?;
    let name = user
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .chars()
        .take(256)
        .collect();
    let email = user
        .get("email")
        .and_then(Value::as_str)
        .filter(|email| email.len() <= 320)
        .map(str::to_owned);
    Ok(User {
        id: id.to_owned(),
        name,
        email,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_server::{Reply, StubInstance};
    use std::time::Instant;

    /// The instance's interval is never shortened, and no expiry, however
    /// large, panics on its way to a duration.
    #[test]
    fn a_sign_in_keeps_the_instances_timing_within_bounds() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let stub = StubInstance::start();
        let origin = stub.origin();
        stub.route(
            "POST /api/auth/device/code",
            Reply::json(
                200,
                json!({
                    "device_code": "dev-code",
                    "user_code": "ABCD-1234",
                    "verification_uri_complete": format!("{origin}/cli/authorize?user_code=ABCD-1234"),
                    "expires_in": 1e100,
                    "interval": 120,
                }),
            ),
        );
        let instances = Instances::new("HatchDesktopTest/0");
        let code = runtime.block_on(instances.device_code(&origin)).unwrap();
        assert_eq!(code.expires_in, MAX_SIGN_IN);
        assert_eq!(code.interval, Duration::from_secs(120));
    }

    /// An instance that names its sign-in page under another address than
    /// the one saved is told apart from one that refuses to sign in.
    #[test]
    fn a_sign_in_page_on_another_origin_is_named_so() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let stub = StubInstance::start();
        let origin = stub.origin();
        let elsewhere = origin.replace("127.0.0.1", "localhost");
        assert_ne!(elsewhere, origin);
        let instances = Instances::new("HatchDesktopTest/0");
        for (page, expected) in [
            (
                format!("{elsewhere}/cli/authorize?user_code=ABCD-1234"),
                BeginError::OtherOrigin,
            ),
            (
                format!("{origin}/elsewhere?user_code=ABCD-1234"),
                BeginError::Refused,
            ),
            (
                format!("{origin}/cli/authorize?user_code=WXYZ-9876"),
                BeginError::Refused,
            ),
        ] {
            stub.route(
                "POST /api/auth/device/code",
                Reply::json(
                    200,
                    json!({
                        "device_code": "dev-code",
                        "user_code": "ABCD-1234",
                        "verification_uri_complete": page,
                        "expires_in": 600,
                    }),
                ),
            );
            assert_eq!(
                runtime
                    .block_on(instances.device_code(&origin))
                    .unwrap_err(),
                expected,
                "{page}"
            );
        }
    }

    /// A proxy the system names never sees a loopback instance's session:
    /// the request goes straight to the instance. Another instance's goes
    /// through the proxy, which shows the proxy is in force.
    #[test]
    fn a_loopback_session_never_goes_through_a_proxy() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let proxy = StubInstance::start();
        let instance = StubInstance::start();
        let through_proxy = client_builder("HatchDesktopTest/0")
            .proxy(reqwest::Proxy::all(proxy.origin()).unwrap())
            .build()
            .unwrap();
        let instances = Instances::with_clients(through_proxy, direct_client("HatchDesktopTest/0"));
        let _ = runtime.block_on(instances.session_user(&instance.origin(), "sample-token"));
        assert_eq!(
            instance
                .header_of(
                    "POST /api/rpc/hatch.platform.v1.AuthService/GetStatus",
                    "authorization"
                )
                .as_deref(),
            Some("Bearer sample-token")
        );
        assert!(proxy.requests().is_empty(), "{:?}", proxy.requests());
        let _ = runtime.block_on(instances.session_user("https://hatch.invalid", "sample-token"));
        assert!(
            !proxy.requests().is_empty(),
            "the proxy is in force elsewhere"
        );
    }

    /// An answer that never ends is read only to the limit: the host stops
    /// there instead of holding all of it until the request times out.
    #[test]
    fn an_answer_with_no_end_is_read_only_to_the_limit() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let stub = StubInstance::start();
        let refused = br#"{"code":"unauthenticated"}"#.to_vec();
        stub.route(
            "POST /api/rpc/hatch.platform.v1.AuthService/GetStatus",
            Reply::bytes(401, "application/json", refused).endless(),
        );
        stub.route(
            "POST /api/rpc/hatch.platform.v1.ServerService/GetPlatformUiPackage",
            Reply::bytes(200, "application/connect+json", Vec::new()).endless(),
        );
        let instances = Instances::new("HatchDesktopTest/0");
        let started = Instant::now();
        let probe = runtime.block_on(instances.probe(&stub.origin()));
        assert_eq!(probe, Probe::NotHatch);
        let major = runtime.block_on(instances.platform_ui_major(&stub.origin(), "t1"));
        assert_eq!(major, None);
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "read to the end: {:?}",
            started.elapsed()
        );
    }

    #[test]
    fn the_approval_page_must_be_the_instances_own() {
        let origin = "https://hatch.example.com";
        assert_eq!(
            sign_in_page(
                origin,
                "https://hatch.example.com/cli/authorize?user_code=AB-12",
                "AB-12"
            )
            .as_deref(),
            Some("https://hatch.example.com/cli/authorize?user_code=AB-12")
        );
        for page in [
            "https://evil.example.com/cli/authorize?user_code=AB-12",
            "https://hatch.example.com:444/cli/authorize?user_code=AB-12",
            "http://hatch.example.com/cli/authorize?user_code=AB-12",
            "https://hatch.example.com/cli/authorize?user_code=OTHER",
            "https://hatch.example.com/cli/authorize?user_code=AB-12&next=x",
            "https://hatch.example.com/cli/authorize?user_code=AB-12#x",
            "https://u@hatch.example.com/cli/authorize?user_code=AB-12",
            "https://hatch.example.com/login?user_code=AB-12",
            "https://hatch.example.com/cli/authorize?user_code=AB-12 ",
            "https://hatch.example.com\\cli/authorize?user_code=AB-12",
        ] {
            assert_eq!(sign_in_page(origin, page, "AB-12"), None, "{page}");
        }
    }

    #[test]
    fn only_the_grants_own_answers_end_a_sign_in() {
        assert_eq!(
            read_poll(400, &json!({ "error": "authorization_pending" })),
            Poll::Pending
        );
        assert_eq!(
            read_poll(400, &json!({ "error": "slow_down" })),
            Poll::SlowDown
        );
        assert_eq!(read_poll(429, &json!({})), Poll::SlowDown);
        assert_eq!(
            read_poll(400, &json!({ "error": "access_denied" })),
            Poll::Denied
        );
        assert_eq!(
            read_poll(400, &json!({ "error": "expired_token" })),
            Poll::Expired
        );
        assert_eq!(read_poll(502, &json!({})), Poll::Unavailable);
        assert_eq!(read_poll(200, &Value::Null), Poll::Unavailable);
        // A proxy, a timeout or an early request is asked again too.
        for status in [407, 408, 425] {
            assert_eq!(read_poll(status, &json!({})), Poll::Unavailable);
        }
        // A refusal in a body it cannot read (a 404 page): no grant answer
        // will come.
        assert_eq!(read_poll(404, &Value::Null), Poll::Failed);
        assert_eq!(read_poll(400, &json!("Bad Request")), Poll::Failed);
        // A server error or a throttle is asked again whatever its body.
        assert_eq!(
            read_poll(503, &json!({ "error": "expired_token" })),
            Poll::Unavailable
        );
        assert_eq!(
            read_poll(500, &json!({ "access_token": "tok_123" })),
            Poll::Unavailable
        );
        assert_eq!(
            read_poll(429, &json!({ "error": "access_denied" })),
            Poll::SlowDown
        );
        assert_eq!(
            read_poll(400, &json!({ "error": "invalid_grant" })),
            Poll::Failed
        );
        assert_eq!(
            read_poll(200, &json!({ "access_token": "tok_123" })),
            Poll::Approved("tok_123".into())
        );
        assert_eq!(
            read_poll(200, &json!({ "access_token": "has space" })),
            Poll::Failed
        );
        assert_eq!(
            read_poll(200, &json!({ "access_token": "x".repeat(8193) })),
            Poll::Failed
        );
    }

    #[test]
    fn a_session_must_name_its_user() {
        let user = read_status(
            200,
            &json!({ "session": { "user": { "id": "u1", "name": "Ada", "email": "ada@example.com" } } }),
        )
        .unwrap();
        assert_eq!(user.id, "u1");
        assert_eq!(user.email.as_deref(), Some("ada@example.com"));
        let refusal = json!({ "code": "unauthenticated" });
        assert_eq!(read_status(401, &refusal), Err(StatusError::Unauthorized));
        for (status, body) in [(401, &Value::Null), (401, &json!({})), (503, &refusal)] {
            assert_eq!(read_status(status, body), Err(StatusError::Unavailable));
        }
        assert_eq!(
            read_status(200, &json!({ "apiKey": {} })),
            Err(StatusError::NotASession)
        );
        assert_eq!(
            read_status(200, &json!({ "session": { "user": { "id": "" } } })),
            Err(StatusError::NotASession)
        );
    }

    #[test]
    fn reads_a_connect_stream() {
        let mut bytes = connect_envelope(&json!({ "package": { "hostApi": { "major": 1 } } }));
        let end = serde_json::to_vec(&json!({})).unwrap();
        bytes.push(2);
        bytes.extend_from_slice(&(end.len() as u32).to_be_bytes());
        bytes.extend_from_slice(&end);
        let messages = read_connect_stream(&bytes).unwrap();
        assert_eq!(messages.len(), 1);
        assert_eq!(
            messages[0].pointer("/package/hostApi/major"),
            Some(&json!(1))
        );

        let error = serde_json::to_vec(&json!({ "error": { "code": "unimplemented" } })).unwrap();
        let mut failed = vec![2];
        failed.extend_from_slice(&(error.len() as u32).to_be_bytes());
        failed.extend_from_slice(&error);
        let Err(StreamError::Said(said)) = read_connect_stream(&failed) else {
            panic!("the instance's own error");
        };
        assert_eq!(said["code"], "unimplemented");

        let mut truncated = connect_envelope(&json!({}));
        truncated.truncate(6);
        let cut = read_connect_stream(&truncated);
        assert!(matches!(cut, Err(StreamError::Broken(_))));
    }

    #[test]
    fn tokens_are_printable_and_bounded() {
        assert!(valid_token("abc.DEF-123_~"));
        assert!(!valid_token(""));
        assert!(!valid_token("a b"));
        assert!(!valid_token("é"));
        assert!(!valid_token(&"a".repeat(8193)));
    }

    /// The package arrives whole or not at all, and the instance's answers
    /// sort into those that hold until it changes and those worth asking
    /// again.
    #[test]
    fn reads_the_platform_ui_package_and_sorts_the_instances_refusals() {
        use base64::Engine as _;
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let stub = StubInstance::start();
        let origin = stub.origin();
        let instances = Instances::new("HatchDesktopTest/0");
        const ROUTE: &str = "POST /api/rpc/hatch.platform.v1.ServerService/GetPlatformUiPackage";
        let bytes = b"NSHP package bytes".to_vec();
        let sha: String = sha2::Sha256::digest(&bytes)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        let description = |sha: &str| {
            json!({ "package": {
                "nshAppId": "dev.hatch.app.platform-ui",
                "version": "0.1.0+hostapi.1.1.30741956de20",
                "build": "7",
                "hostApi": { "major": 1, "minor": 1 },
                "sha256": sha,
                "size": "18",
            }})
        };
        let stream = |messages: &[Value], end: Value| {
            let mut body: Vec<u8> = messages.iter().flat_map(connect_envelope).collect();
            let mut last = connect_envelope(&end);
            last[0] = 2;
            body.extend(last);
            Reply::bytes(200, "application/connect+json", body)
        };
        let chunk = |part: &[u8]| json!({ "chunk": base64::engine::general_purpose::STANDARD.encode(part) });

        stub.route(
            ROUTE,
            stream(
                &[description(&sha), chunk(&bytes[..5]), chunk(&bytes[5..])],
                json!({}),
            ),
        );
        let (info, package) = runtime
            .block_on(instances.platform_ui_package(&origin, "sample-token"))
            .unwrap();
        assert_eq!(
            (info.build, info.sha256.as_str(), package),
            (7, sha.as_str(), bytes.clone())
        );
        assert_eq!(
            stub.header_of(ROUTE, "authorization").as_deref(),
            Some("Bearer sample-token")
        );
        assert_eq!(
            runtime
                .block_on(instances.platform_ui_description(&origin, "sample-token"))
                .map(|info| info.sha256),
            Ok(sha.clone())
        );

        // Cut short, or other bytes than described: never a package.
        for broken in [
            stream(&[description(&sha), chunk(&bytes[..5])], json!({})),
            stream(&[description(&"0".repeat(64)), chunk(&bytes)], json!({})),
        ] {
            stub.route(ROUTE, broken);
            assert!(matches!(
                runtime.block_on(instances.platform_ui_package(&origin, "sample-token")),
                Err(PackageError::Transient(_))
            ));
        }

        // Larger than the host takes: the digest it described, to refuse.
        let mut large = description(&sha);
        large["package"]["size"] = json!((MAX_PACKAGE + 1).to_string());
        stub.route(ROUTE, stream(&[large], json!({})));
        assert_eq!(
            runtime
                .block_on(instances.platform_ui_package(&origin, "sample-token"))
                .map(|_| ()),
            Err(PackageError::TooLarge(Some(sha.clone())))
        );

        let refusal = |code: &str, public: &str| {
            json!({ "error": { "code": code, "message": "no", "details": [
                { "type": "hatch.platform.v1.ErrorInfo", "value": "", "debug": { "code": public } }
            ]}})
        };
        for (reply, definite) in [
            (
                stream(
                    &[],
                    refusal("failed_precondition", "PLATFORM_UI_UNAVAILABLE"),
                ),
                true,
            ),
            (
                Reply::json(404, json!({ "code": "unimplemented", "message": "no" })),
                true,
            ),
            // An instance from before the method's route (#390).
            (
                Reply::json(404, json!({ "code": "not_found", "message": "no" })),
                true,
            ),
            (Reply::bytes(404, "text/html", b"<html>".to_vec()), false),
            (
                stream(&[], refusal("aborted", "PLATFORM_UI_CHANGED")),
                false,
            ),
            (Reply::json(503, json!({ "code": "unavailable" })), false),
            (Reply::bytes(502, "text/html", b"<html>".to_vec()), false),
        ] {
            stub.route(ROUTE, reply);
            let answer =
                runtime.block_on(instances.platform_ui_description(&origin, "sample-token"));
            assert_eq!(
                matches!(answer, Err(PackageError::Definite(_))),
                definite,
                "{answer:?}"
            );
            assert!(answer.is_err());
        }
    }
}
