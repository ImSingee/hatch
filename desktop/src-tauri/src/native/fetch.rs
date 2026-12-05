//! What a native App needs from the instance, over its public Connect API
//! with the app's session: the trust material
//! (`AppService.GetAppRuntimeTrust`), the App's live deployment and the
//! native capabilities it holds (`AppService.GetApp`), and the live signed
//! package (`AppService.GetAppPackage`, a server stream: a description,
//! then the bytes in chunks).

use base64::Engine as _;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::Digest;
use std::time::Duration;

use super::capabilities::NativeGrants;
use super::package::RuntimeTrust;

/// Packages are small; a stalled download ends here.
const PACKAGE_TIMEOUT: Duration = Duration::from_secs(120);
/// A unary call (trust, `GetApp`) to a stalled instance ends here, so it
/// fails the open instead of hanging it.
const UNARY_TIMEOUT: Duration = Duration::from_secs(30);
/// The largest package accepted (the platform's are a few MB).
const MAX_PACKAGE_BYTES: usize = 64 * 1024 * 1024;

/// The description `GetAppPackage` sends first.
#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PackageInfo {
    pub app_id: String,
    pub deployment_id: String,
    #[serde(default)]
    pub version: u32,
    #[serde(default)]
    pub build: u32,
    pub nsh_app_id: String,
    pub sha256: String,
    #[serde(default)]
    pub size: u32,
}

/// A failure, as the page shows it.
#[derive(Debug, Clone, PartialEq)]
pub struct FetchError {
    /// The platform's code (`APP_PACKAGE_UNAVAILABLE`, ...) or a Connect
    /// code.
    pub code: String,
    pub message: String,
}

impl FetchError {
    fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_owned(),
            message: message.into(),
        }
    }
}

fn network(error: reqwest::Error) -> FetchError {
    FetchError::new(
        "unavailable",
        format!("Could not reach the instance: {error}"),
    )
}

/// A Connect error body: `{ code, message, details }`; the platform's own
/// code rides in `message` or as a detail, so both are kept.
fn connect_error(status: u16, body: &Value) -> FetchError {
    let code = body
        .get("code")
        .and_then(Value::as_str)
        .unwrap_or(if status == 401 {
            "unauthenticated"
        } else {
            "unknown"
        });
    let message = body
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or("The instance refused the request.");
    FetchError::new(code, message)
}

fn endpoint(origin: &str, method: &str) -> String {
    format!("{origin}/api/rpc/hatch.platform.v1.{method}")
}

/// A unary Connect call (JSON) and its answer.
async fn unary(
    http: &reqwest::Client,
    origin: &str,
    token: &str,
    method: &str,
    request: &Value,
) -> Result<Value, FetchError> {
    unary_within(http, origin, token, method, request, UNARY_TIMEOUT).await
}

async fn unary_within(
    http: &reqwest::Client,
    origin: &str,
    token: &str,
    method: &str,
    request: &Value,
    timeout: Duration,
) -> Result<Value, FetchError> {
    let response = http
        .post(endpoint(origin, method))
        .timeout(timeout)
        .header("content-type", "application/json")
        .header("connect-protocol-version", "1")
        .bearer_auth(token)
        .body(request.to_string())
        .send()
        .await
        .map_err(network)?;
    let status = response.status().as_u16();
    let body: Value = response.json().await.unwrap_or(Value::Null);
    if !(200..300).contains(&status) {
        return Err(connect_error(status, &body));
    }
    Ok(body)
}

pub async fn runtime_trust(
    http: &reqwest::Client,
    origin: &str,
    token: &str,
) -> Result<RuntimeTrust, FetchError> {
    let body = unary(
        http,
        origin,
        token,
        "AppService/GetAppRuntimeTrust",
        &json!({}),
    )
    .await?;
    serde_json::from_value(body.get("trust").cloned().unwrap_or(Value::Null))
        .map_err(|e| FetchError::new("internal", format!("Unreadable trust answer: {e}")))
}

/// The live deployment of an App, as `GetApp` describes it.
#[derive(Debug, Clone, PartialEq)]
pub struct AppDescription {
    pub app_id: String,
    /// None without a live deployment.
    pub deployment_id: Option<String>,
    /// What the App holds (`frontend.nativeGrants`); a missing or malformed
    /// field is no grant.
    pub native_grants: NativeGrants,
}

/// Reads `GetApp`'s answer: `{ resource: { view: { id, currentDeploymentId,
/// frontend: { nativeGrants } } } }`.
pub fn read_description(body: &Value) -> Result<AppDescription, FetchError> {
    let wrong = || FetchError::new("internal", "The instance described the App wrongly.");
    let view = body
        .get("resource")
        .and_then(|resource| resource.get("view"))
        .filter(|view| view.is_object())
        .ok_or_else(wrong)?;
    let app_id = view.get("id").and_then(Value::as_str).ok_or_else(wrong)?;
    Ok(AppDescription {
        app_id: app_id.to_owned(),
        deployment_id: view
            .get("currentDeploymentId")
            .and_then(Value::as_str)
            .map(str::to_owned),
        native_grants: NativeGrants::parse(
            view.get("frontend")
                .and_then(|frontend| frontend.get("nativeGrants"))
                .unwrap_or(&Value::Null),
        ),
    })
}

pub async fn describe_app(
    http: &reqwest::Client,
    origin: &str,
    token: &str,
    app_id: &str,
) -> Result<AppDescription, FetchError> {
    let body = unary(
        http,
        origin,
        token,
        "AppService/GetApp",
        &json!({ "id": app_id }),
    )
    .await?;
    let description = read_description(&body)?;
    if description.app_id != app_id {
        return Err(FetchError::new(
            "internal",
            "The instance described another App.",
        ));
    }
    Ok(description)
}

/// One Connect envelope: flags and its JSON.
fn envelope(payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(payload.len() + 5);
    out.push(0);
    out.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    out.extend_from_slice(payload);
    out
}

/// Splits a Connect stream's body into its messages; the end-of-stream
/// message (flag `0x02`) turns into an error when it carries one.
pub fn read_stream(body: &[u8]) -> Result<Vec<Value>, FetchError> {
    let mut messages = Vec::new();
    let mut rest = body;
    while !rest.is_empty() {
        if rest.len() < 5 {
            return Err(FetchError::new(
                "internal",
                "The package stream was cut short.",
            ));
        }
        let flags = rest[0];
        let length = u32::from_be_bytes([rest[1], rest[2], rest[3], rest[4]]) as usize;
        if rest.len() < 5 + length {
            return Err(FetchError::new(
                "internal",
                "The package stream was cut short.",
            ));
        }
        let value: Value = serde_json::from_slice(&rest[5..5 + length])
            .map_err(|e| FetchError::new("internal", format!("Unreadable package stream: {e}")))?;
        rest = &rest[5 + length..];
        if flags & 0x02 != 0 {
            if let Some(error) = value.get("error") {
                return Err(connect_error(0, error));
            }
            return Ok(messages);
        }
        messages.push(value);
    }
    Err(FetchError::new(
        "internal",
        "The package stream did not end.",
    ))
}

/// The package's description and bytes, checked against the description's
/// size and SHA-256 (a cut or mixed-up download never reaches the verifier
/// as a package).
pub fn assemble(messages: Vec<Value>) -> Result<(PackageInfo, Vec<u8>), FetchError> {
    let mut parts = messages.into_iter();
    let info: PackageInfo = parts
        .next()
        .and_then(|first| first.get("package").cloned())
        .and_then(|package| serde_json::from_value(package).ok())
        .ok_or_else(|| FetchError::new("internal", "The package stream had no description."))?;
    let mut bytes = Vec::with_capacity(info.size as usize);
    for part in parts {
        let chunk = part.get("chunk").and_then(Value::as_str).ok_or_else(|| {
            FetchError::new("internal", "The package stream sent something else.")
        })?;
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(chunk)
            .map_err(|_| FetchError::new("internal", "A package chunk is not base64."))?;
        bytes.extend_from_slice(&decoded);
        if bytes.len() > MAX_PACKAGE_BYTES {
            return Err(FetchError::new(
                "resource_exhausted",
                "The package is too large.",
            ));
        }
    }
    let sha: String = sha2::Sha256::digest(&bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    if bytes.len() != info.size as usize || sha != info.sha256.to_ascii_lowercase() {
        return Err(FetchError::new(
            "data_loss",
            "The package did not arrive whole. Try again.",
        ));
    }
    Ok((info, bytes))
}

pub async fn app_package(
    http: &reqwest::Client,
    origin: &str,
    token: &str,
    app_id: &str,
) -> Result<(PackageInfo, Vec<u8>), FetchError> {
    let request = json!({ "id": app_id }).to_string();
    let response = http
        .post(endpoint(origin, "AppService/GetAppPackage"))
        .header("content-type", "application/connect+json")
        .header("connect-protocol-version", "1")
        .bearer_auth(token)
        .timeout(PACKAGE_TIMEOUT)
        .body(envelope(request.as_bytes()))
        .send()
        .await
        .map_err(network)?;
    let status = response.status().as_u16();
    let body = response.bytes().await.map_err(network)?;
    if !(200..300).contains(&status) {
        let value: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
        return Err(connect_error(status, &value));
    }
    let (info, bytes) = assemble(read_stream(&body)?)?;
    if info.app_id != app_id {
        return Err(FetchError::new(
            "internal",
            "The instance sent another App's package.",
        ));
    }
    Ok((info, bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stalled_instance_ends_a_unary_call() {
        // Accepts the connection and never answers.
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            std::thread::sleep(Duration::from_secs(5));
            drop(stream);
        });
        let http = reqwest::Client::new();
        let started = std::time::Instant::now();
        let error = tauri::async_runtime::block_on(unary_within(
            &http,
            &origin,
            "token",
            "AppService/GetApp",
            &json!({ "id": "app" }),
            Duration::from_millis(300),
        ))
        .unwrap_err();
        assert_eq!(error.code, "unavailable");
        assert!(started.elapsed() < Duration::from_secs(3));
    }

    fn end(error: Option<Value>) -> Vec<u8> {
        let body = match error {
            Some(error) => json!({ "error": error }),
            None => json!({}),
        };
        let payload = body.to_string();
        let mut out = vec![0x02];
        out.extend_from_slice(&(payload.len() as u32).to_be_bytes());
        out.extend_from_slice(payload.as_bytes());
        out
    }

    fn stream(bytes: &[u8], sha: &str, size: usize) -> Vec<u8> {
        let mut out = envelope(
            json!({ "package": { "appId": "a", "deploymentId": "d", "build": 2, "nshAppId": "dev.hatch.app.a", "sha256": sha, "size": size } })
                .to_string()
                .as_bytes(),
        );
        for chunk in bytes.chunks(3) {
            let encoded = base64::engine::general_purpose::STANDARD.encode(chunk);
            out.extend(envelope(json!({ "chunk": encoded }).to_string().as_bytes()));
        }
        out.extend(end(None));
        out
    }

    fn sha(bytes: &[u8]) -> String {
        sha2::Sha256::digest(bytes)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect()
    }

    #[test]
    fn reassembles_a_streamed_package() {
        let package = b"nshpkg-bytes-for-test";
        let (info, bytes) =
            assemble(read_stream(&stream(package, &sha(package), package.len())).unwrap()).unwrap();
        assert_eq!(bytes, package);
        assert_eq!(info.build, 2);
    }

    #[test]
    fn refuses_a_package_that_does_not_match_its_description() {
        let package = b"nshpkg-bytes-for-test";
        let wrong = assemble(read_stream(&stream(package, &sha(b"other"), package.len())).unwrap());
        assert_eq!(wrong.unwrap_err().code, "data_loss");
        let short =
            assemble(read_stream(&stream(package, &sha(package), package.len() + 1)).unwrap());
        assert_eq!(short.unwrap_err().code, "data_loss");
        let mut cut = stream(package, &sha(package), package.len());
        cut.truncate(cut.len() - 3);
        assert!(read_stream(&cut).is_err());
    }

    #[test]
    fn reads_the_grants_of_the_live_deployment() {
        let description = read_description(&json!({
            "resource": { "view": {
                "id": "app-tracker",
                "currentDeploymentId": "dep-2",
                "frontend": {
                    "runtime": "native",
                    "nativeGrants": [
                        { "capability": "health", "params": { "types": ["steps"] } },
                        { "capability": "teleport", "params": {} },
                    ],
                },
            } },
        }))
        .unwrap();
        assert_eq!(description.app_id, "app-tracker");
        assert_eq!(description.deployment_id.as_deref(), Some("dep-2"));
        assert_eq!(
            description.native_grants.ids().collect::<Vec<_>>(),
            ["health"]
        );
        // No frontend, or grants that are not a list: no grant.
        for view in [
            json!({ "id": "a", "frontend": null }),
            json!({ "id": "a" }),
            json!({ "id": "a", "frontend": { "nativeGrants": { "capability": "health" } } }),
        ] {
            let description = read_description(&json!({ "resource": { "view": view } })).unwrap();
            assert_eq!(description.native_grants, NativeGrants::default());
            assert_eq!(description.deployment_id, None);
        }
        assert_eq!(
            read_description(&json!({ "resource": {} }))
                .unwrap_err()
                .code,
            "internal"
        );
    }

    #[test]
    fn reports_the_streams_error() {
        let body = end(Some(
            json!({ "code": "failed_precondition", "message": "APP_PACKAGE_UNAVAILABLE: deploy again" }),
        ));
        let error = read_stream(&body).unwrap_err();
        assert_eq!(error.code, "failed_precondition");
        assert!(error.message.contains("APP_PACKAGE_UNAVAILABLE"));
    }
}
