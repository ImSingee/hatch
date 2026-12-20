//! Instance origins, written as the platform UI writes them
//! (`instanceOrigin` in `packages/hatch-platform-ui/app/host/contract.ts`):
//! `https://host[:port]` as the URL standard serializes an origin, and
//! plain `http://` only on loopback, which never leaves the device.

use url::Url;

/// Hosts that take plain `http://`: the desktop app reaches them on this
/// machine only (`docs/platform-ui-host.md`, `session.get`).
const LOOPBACK: [&str; 3] = ["localhost", "127.0.0.1", "[::1]"];

/// The longest address the UI sends.
const MAX_LENGTH: usize = 300;

/// `scheme://authority[/]`, with nothing the authority grammar below does not
/// allow, before the URL parser drops or rewrites anything.
fn plain_address(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    let rest = if let Some(rest) = lower.strip_prefix("https://") {
        rest
    } else if let Some(rest) = lower.strip_prefix("http://") {
        rest
    } else {
        return false;
    };
    let rest = rest.strip_suffix('/').unwrap_or(rest);
    let port = if let Some(inner) = rest.strip_prefix('[') {
        let Some(end) = inner.find(']') else {
            return false;
        };
        let address = &inner[..end];
        if address.is_empty()
            || !address
                .bytes()
                .all(|b| b.is_ascii_hexdigit() || b == b':' || b == b'.')
        {
            return false;
        }
        &inner[end + 1..]
    } else {
        let end = rest.find(':').unwrap_or(rest.len());
        let host = &rest[..end];
        if host.is_empty()
            || !host
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
        {
            return false;
        }
        &rest[end..]
    };
    match port.strip_prefix(':') {
        None => port.is_empty(),
        Some(digits) => {
            (1..=5).contains(&digits.len()) && digits.bytes().all(|b| b.is_ascii_digit())
        }
    }
}

/// The instance origin `value` names, or `None` when it is not one the
/// platform UI would take: `https://` anywhere, `http://` only on loopback,
/// nothing after the authority.
pub fn instance_origin(value: &str) -> Option<String> {
    if value.is_empty() || value.len() > MAX_LENGTH || !plain_address(value) {
        return None;
    }
    let url = Url::parse(value).ok()?;
    let scheme = url.scheme();
    if scheme != "https" && scheme != "http" {
        return None;
    }
    if url.path() != "/" || url.query().is_some() || url.fragment().is_some() {
        return None;
    }
    if !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    let origin = url.origin();
    if !origin.is_tuple() {
        return None;
    }
    if scheme == "http" {
        let host = url.host_str()?;
        if !LOOPBACK.contains(&host) {
            return None;
        }
    }
    Some(origin.ascii_serialization())
}

/// Whether `origin` is a loopback origin (plain HTTP allowed).
pub fn is_loopback(origin: &str) -> bool {
    Url::parse(origin)
        .ok()
        .and_then(|url| url.host_str().map(|host| LOOPBACK.contains(&host)))
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_origins_as_the_url_standard_does() {
        assert_eq!(
            instance_origin("https://Hatch.Example.com/").as_deref(),
            Some("https://hatch.example.com")
        );
        assert_eq!(
            instance_origin("https://hatch.example.com:443").as_deref(),
            Some("https://hatch.example.com")
        );
        assert_eq!(
            instance_origin("https://hatch.example.com:8443").as_deref(),
            Some("https://hatch.example.com:8443")
        );
        assert_eq!(
            instance_origin("https://127.1").as_deref(),
            Some("https://127.0.0.1")
        );
        assert_eq!(
            instance_origin("https://[0:0::1]").as_deref(),
            Some("https://[::1]")
        );
    }

    #[test]
    fn takes_plain_http_only_on_loopback() {
        assert_eq!(
            instance_origin("http://localhost:3000").as_deref(),
            Some("http://localhost:3000")
        );
        assert_eq!(
            instance_origin("http://127.0.0.1:3000/").as_deref(),
            Some("http://127.0.0.1:3000")
        );
        assert_eq!(
            instance_origin("http://[::1]:3000").as_deref(),
            Some("http://[::1]:3000")
        );
        assert_eq!(instance_origin("http://192.168.1.10:3000"), None);
        assert_eq!(instance_origin("http://hatch.example.com"), None);
        assert_eq!(instance_origin("http://localhost.:3000"), None);
    }

    #[test]
    fn refuses_anything_after_the_authority_or_another_scheme() {
        for value in [
            "",
            "hatch.example.com",
            "ftp://hatch.example.com",
            "https://hatch.example.com/path",
            "https://hatch.example.com/?q",
            "https://hatch.example.com/#x",
            "https://user@hatch.example.com",
            "https://user:pw@hatch.example.com",
            "https://hatch.example.com:99999",
            "https://hatch.example.com:",
            "https://hatch example.com",
            "https://hatch.example.com\\",
            "https://[]",
            "https://[::1",
            "javascript:alert(1)",
        ] {
            assert_eq!(instance_origin(value), None, "{value}");
        }
        assert_eq!(
            instance_origin(&format!("https://{}.com", "a".repeat(300))),
            None
        );
    }

    #[test]
    fn loopback_is_by_host() {
        assert!(is_loopback("http://localhost:3000"));
        assert!(is_loopback("https://[::1]"));
        assert!(!is_loopback("https://hatch.example.com"));
    }
}
