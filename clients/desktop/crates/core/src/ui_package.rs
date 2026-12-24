//! The platform UI package an instance serves (`docs/platform-ui-host.md`,
//! "The instance's package"): its description, and the checks a host makes
//! once the instance's trust store verified it (checks 3 to 5).

use crate::strict_json::{Json, Refused as JsonRefused};
use crate::ui_grant::{Grant, grant_excess};
use serde_json::{Value, json};

/// The id of the platform UI, built-in and served: no App's package has it.
pub const NSH_APP_ID: &str = "dev.hatch.app.platform-ui";

/// `PlatformUiPackage`, the first message of
/// `ServerService.GetPlatformUiPackage`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PackageInfo {
    pub nsh_app_id: String,
    /// `<release>+hostapi.<major>.<minor>.<commit>`; the package header
    /// signs it.
    pub version: String,
    pub build: u64,
    /// The host contract it was built for.
    pub host_api: (u32, u32),
    pub nsh_version: String,
    /// Lower case.
    pub sha256: String,
    pub size: u64,
    pub key_id: String,
}

/// A number as Connect's JSON writes one: a number, or a string for 64-bit
/// fields.
fn number(value: Option<&Value>) -> Option<u64> {
    match value? {
        Value::Number(n) => n.as_u64(),
        Value::String(s) if !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit()) => {
            s.parse().ok()
        }
        _ => None,
    }
}

impl PackageInfo {
    /// Reads the description as the instance sends it, or as the host kept
    /// it beside its cached package ([`PackageInfo::to_json`]). A field
    /// Connect leaves out at its default reads as that default, except the
    /// ones a package cannot do without.
    pub fn from_json(object: &Value) -> Option<PackageInfo> {
        let text = |key: &str| object.get(key).and_then(Value::as_str).map(str::to_owned);
        let host_api = object.get("hostApi");
        let major = number(host_api.and_then(|h| h.get("major")))?;
        let minor = number(host_api.and_then(|h| h.get("minor"))).unwrap_or(0);
        let sha256 = text("sha256")?.to_ascii_lowercase();
        if sha256.len() != 64 || !sha256.bytes().all(|c| c.is_ascii_hexdigit()) {
            return None;
        }
        Some(PackageInfo {
            nsh_app_id: text("nshAppId")?,
            version: text("version")?,
            build: number(object.get("build"))?,
            host_api: (u32::try_from(major).ok()?, u32::try_from(minor).ok()?),
            nsh_version: text("nshVersion").unwrap_or_default(),
            sha256,
            size: number(object.get("size"))?,
            key_id: text("keyId").unwrap_or_default(),
        })
    }

    /// The fields [`PackageInfo::from_json`] reads.
    pub fn to_json(&self) -> Value {
        json!({
            "nshAppId": self.nsh_app_id,
            "version": self.version,
            "build": self.build,
            "hostApi": { "major": self.host_api.0, "minor": self.host_api.1 },
            "nshVersion": self.nsh_version,
            "sha256": self.sha256,
            "size": self.size,
            "keyId": self.key_id,
        })
    }
}

/// Why a host runs its built-in platform UI instead of a package the trust
/// store verified.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    /// The verified package is not the platform UI.
    NotThePlatformUi(String),
    /// Its signed version is not the one the instance described.
    VersionMismatch,
    /// Its signed version names no host contract (or another than
    /// described).
    UnreadableVersion,
    /// The host does not serve the contract major it needs.
    UnsupportedContract(u32),
    /// Its header is not plain JSON, or the bytes are no package.
    UnreadableHeader,
    /// Its header has a key twice, at the path: readers keep either copy.
    DuplicateKey(String),
    /// Its signed header declares no capabilities, which NSH reads as
    /// everything.
    UndeclaredCapabilities,
    /// It declares a capability the host's grant does not allow, at the
    /// path, or one NSH 0.11.0 would not read whole.
    ExceedsGrant(String),
}

impl std::fmt::Display for Refusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Refusal::NotThePlatformUi(id) => write!(f, "the package is {id}, not the platform UI"),
            Refusal::VersionMismatch => f.write_str("the package is not the version described"),
            Refusal::UnreadableVersion => f.write_str("the package's version names no contract"),
            Refusal::UnsupportedContract(major) => {
                write!(f, "the package needs host contract {major}")
            }
            Refusal::UnreadableHeader => f.write_str("the package's header is unreadable"),
            Refusal::DuplicateKey(path) => write!(f, "the package's header has {path} twice"),
            Refusal::UndeclaredCapabilities => f.write_str("the package declares no capabilities"),
            Refusal::ExceedsGrant(path) => {
                write!(f, "the package declares more than {path} allows")
            }
        }
    }
}

/// The host contract a platform UI version names
/// (`<release>+hostapi.<major>.<minor>.<commit>`, `scripts/identity.ts`).
/// ASCII only, as the TypeScript, Swift and Kotlin readers read it.
pub fn host_api_of_version(version: &str) -> Option<(u32, u32)> {
    let (release, build) = version.split_once('+')?;
    let (core, prerelease) = match release.split_once('-') {
        Some((core, prerelease)) => (core, Some(prerelease)),
        None => (release, None),
    };
    let parts: Vec<&str> = core.split('.').collect();
    if parts.len() != 3
        || parts
            .iter()
            .any(|p| p.is_empty() || !p.bytes().all(|c| c.is_ascii_digit()))
    {
        return None;
    }
    if prerelease.is_some_and(|p| {
        p.is_empty()
            || !p
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'.' || c == b'-')
    }) {
        return None;
    }
    let rest = build.strip_prefix("hostapi.")?;
    let mut fields = rest.splitn(3, '.');
    let (major, minor, commit) = (fields.next()?, fields.next()?, fields.next()?);
    let contract = |text: &str| -> Option<u32> {
        let ok = text == "0"
            || (!text.starts_with('0')
                && (1..=6).contains(&text.len())
                && text.bytes().all(|c| c.is_ascii_digit()));
        ok.then(|| text.parse().ok()).flatten()
    };
    let commit_ok = commit == "dev"
        || (commit.len() == 12
            && commit
                .bytes()
                .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)));
    if !commit_ok {
        return None;
    }
    Some((contract(major)?, contract(minor)?))
}

/// The capabilities a package's header declares, read strictly. The header
/// is read without checking its signature: pass only bytes the trust store
/// verified, whose signature covers it.
pub fn declared_capabilities(package: &[u8]) -> Result<Json, Refusal> {
    // `NSHP`, format 2 (u16 LE), 2 reserved bytes, the header's length
    // (u32 LE), the header (UTF-8 JSON), the files, a 64-byte signature.
    if package.len() < 12 || &package[..4] != b"NSHP" || package[4] != 2 || package[5] != 0 {
        return Err(Refusal::UnreadableHeader);
    }
    let length = u32::from_le_bytes([package[8], package[9], package[10], package[11]]) as usize;
    if length > 16 << 20 || package.len() < 64 || 12 + length > package.len() - 64 {
        return Err(Refusal::UnreadableHeader);
    }
    capabilities_of_header(&package[12..12 + length])
}

/// [`declared_capabilities`] for a header's JSON.
pub fn capabilities_of_header(header: &[u8]) -> Result<Json, Refusal> {
    let value = match Json::read(header) {
        Ok(value) => value,
        Err(JsonRefused::Duplicate(path)) => return Err(Refusal::DuplicateKey(path)),
        Err(JsonRefused::NotJson) => return Err(Refusal::UnreadableHeader),
    };
    if value.members().is_none() {
        return Err(Refusal::UnreadableHeader);
    }
    value
        .get("capabilities")
        .cloned()
        .ok_or(Refusal::UndeclaredCapabilities)
}

/// What a check needs from the host: the contract majors it serves and the
/// grant it runs the platform UI under (its built-in copy's `nsh.json`
/// `capabilities`, before any narrowing).
#[derive(Debug, Clone)]
pub struct HostTerms {
    pub majors: std::ops::RangeInclusive<u32>,
    pub grant: Grant,
}

/// `None` when the host may start the package: `verified_id` and
/// `verified_version` are what the trust store read from it, `package` the
/// very bytes it verified (checks 3 to 5).
pub fn refusal(
    verified_id: &str,
    verified_version: &str,
    described: &PackageInfo,
    package: &[u8],
    host: &HostTerms,
) -> Option<Refusal> {
    if verified_id != NSH_APP_ID {
        return Some(Refusal::NotThePlatformUi(verified_id.to_owned()));
    }
    if verified_version != described.version {
        return Some(Refusal::VersionMismatch);
    }
    match host_api_of_version(verified_version) {
        Some(signed) if signed == described.host_api => {
            if !host.majors.contains(&signed.0) {
                return Some(Refusal::UnsupportedContract(signed.0));
            }
        }
        _ => return Some(Refusal::UnreadableVersion),
    }
    match declared_capabilities(package) {
        Err(refusal) => Some(refusal),
        Ok(declared) => grant_excess(&declared, &host.grant).map(Refusal::ExceedsGrant),
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::ui_grant::tests::{grant_named, vectors};

    pub const VERSION: &str = "0.1.0+hostapi.1.1.30741956de20";

    /// A package laid out as NSH 0.11.0 writes one: `NSHP`, format 2, the
    /// header's length, the header, the files, a signature.
    pub fn package(header: &str) -> Vec<u8> {
        let mut bytes = b"NSHP\x02\0\0\0".to_vec();
        bytes.extend_from_slice(&(header.len() as u32).to_le_bytes());
        bytes.extend_from_slice(header.as_bytes());
        bytes.extend_from_slice(&[0; 64]);
        bytes
    }

    fn described() -> PackageInfo {
        PackageInfo::from_json(&json!({
            "nshAppId": NSH_APP_ID,
            "version": VERSION,
            "build": 3,
            "hostApi": { "major": 1, "minor": 1 },
            "nshVersion": "0.11.0",
            "sha256": "A".repeat(64),
            "size": "120",
            "keyId": "k",
        }))
        .unwrap()
    }

    #[test]
    fn reads_the_description_as_connect_writes_it() {
        let info = described();
        assert_eq!(info.sha256, "a".repeat(64));
        assert_eq!((info.build, info.size, info.host_api), (3, 120, (1, 1)));
        assert_eq!(PackageInfo::from_json(&info.to_json()), Some(info));
        // A minor of 0 is left out.
        let zero = PackageInfo::from_json(&json!({
            "nshAppId": NSH_APP_ID, "version": "v", "build": 1,
            "hostApi": { "major": 1 }, "sha256": "b".repeat(64), "size": 1,
        }))
        .unwrap();
        assert_eq!(zero.host_api, (1, 0));
        for broken in [
            json!({ "nshAppId": NSH_APP_ID, "version": "v", "build": 1, "sha256": "b".repeat(64), "size": 1 }),
            json!({ "nshAppId": NSH_APP_ID, "version": "v", "build": 1, "hostApi": { "major": 1 }, "sha256": "short", "size": 1 }),
        ] {
            assert_eq!(PackageInfo::from_json(&broken), None, "{broken}");
        }
    }

    #[test]
    fn starts_only_the_platform_ui_it_was_described_on_a_contract_the_host_serves() {
        let host = |majors| HostTerms {
            majors,
            grant: grant_named(&vectors(), "platformUi"),
        };
        let info = described();
        let check = |id: &str, signed: &str, majors, header: &str| {
            refusal(id, signed, &info, &package(header), &host(majors))
        };
        let fine = r#"{"app":{"id":"dev.hatch.app.platform-ui"},"capabilities":{"picker":true}}"#;
        assert_eq!(check(NSH_APP_ID, VERSION, 1..=1, fine), None);
        assert_eq!(check(NSH_APP_ID, VERSION, 1..=2, fine), None);
        assert_eq!(
            check("dev.hatch.app.notes", VERSION, 1..=1, fine),
            Some(Refusal::NotThePlatformUi("dev.hatch.app.notes".into()))
        );
        assert_eq!(
            check(NSH_APP_ID, "0.1.0+hostapi.1.0.30741956de20", 1..=1, fine),
            Some(Refusal::VersionMismatch)
        );
        assert_eq!(
            check(NSH_APP_ID, VERSION, 2..=2, fine),
            Some(Refusal::UnsupportedContract(1))
        );
        assert_eq!(
            check(
                NSH_APP_ID,
                VERSION,
                1..=1,
                r#"{"capabilities":{"fs":{"read":["/"]}}}"#
            ),
            Some(Refusal::ExceedsGrant("fs.read".into()))
        );
        assert_eq!(
            check(
                NSH_APP_ID,
                VERSION,
                1..=1,
                r#"{"capabilities":{"openUrl":{}}}"#
            ),
            Some(Refusal::ExceedsGrant("openUrl.schemes".into()))
        );
        assert_eq!(
            check(NSH_APP_ID, VERSION, 1..=1, r#"{"app":{}}"#),
            Some(Refusal::UndeclaredCapabilities)
        );
        assert_eq!(
            refusal(NSH_APP_ID, VERSION, &info, b"not a package", &host(1..=1)),
            Some(Refusal::UnreadableHeader)
        );
        // No instance signs a package in format 1.
        let mut first = package(r#"{"capabilities":{}}"#);
        assert!(declared_capabilities(&first).is_ok());
        first[4] = 1;
        assert_eq!(
            declared_capabilities(&first),
            Err(Refusal::UnreadableHeader)
        );
    }

    #[test]
    fn refuses_a_header_that_is_not_plain_json_or_has_a_key_twice() {
        let vectors = vectors();
        let grant = grant_named(&vectors, "platformUi");
        let Some(Json::Array(headers)) = vectors.get("headers") else {
            panic!("headers")
        };
        assert!(!headers.is_empty());
        for vector in headers {
            let Some(Json::String(header)) = vector.get("header") else {
                panic!("header")
            };
            let expected = match (
                vector.get("duplicate"),
                vector.get("unreadable"),
                vector.get("undeclared"),
                vector.get("excess"),
            ) {
                (Some(Json::String(path)), ..) => format!("duplicate {path}"),
                (_, Some(_), ..) => "unreadable".to_owned(),
                (_, _, Some(_), _) => "undeclared".to_owned(),
                (_, _, _, Some(Json::String(path))) => format!("excess {path}"),
                _ => "excess none".to_owned(),
            };
            let outcome = match declared_capabilities(&package(header)) {
                Ok(declared) => format!(
                    "excess {}",
                    grant_excess(&declared, &grant).unwrap_or_else(|| "none".into())
                ),
                Err(Refusal::DuplicateKey(path)) => format!("duplicate {path}"),
                Err(Refusal::UnreadableHeader) => "unreadable".to_owned(),
                Err(Refusal::UndeclaredCapabilities) => "undeclared".to_owned(),
                Err(other) => format!("{other:?}"),
            };
            assert_eq!(outcome, expected, "{header}");
        }
    }

    #[test]
    fn reads_the_host_contract_a_signed_version_names() {
        assert_eq!(host_api_of_version(VERSION), Some((1, 1)));
        assert_eq!(
            host_api_of_version("1.2.0-rc.1+hostapi.2.0.dev"),
            Some((2, 0))
        );
        for other in [
            "1.0.0",
            "0.1.0+hostapi.1.1",
            "0.1.0+hostapi.01.1.30741956de20",
            "0.1.0+hostapi.1.1.30741956DE20",
            "0.1.0+hostapi.1.1.30741956de20.x",
            "v0.1.0+hostapi.1.1.dev",
            "0.1+hostapi.1.1.dev",
            // The same vectors as scripts/identity.ts and the other cores read.
            "0.1.0-+hostapi.1.1.dev",
            "0.1.0-\u{e9}+hostapi.1.1.dev",
            "0.1.0-rc_1+hostapi.1.1.dev",
            "1\u{301}.1.0+hostapi.1.1.dev",
            "\u{660}.1.0+hostapi.1.1.dev",
            "0.1.0+hostapi.\u{661}.1.dev",
            "0.1.0+hostapi.1000000.1.dev",
            "0.1.0+hostapi.1.1.dev\n",
        ] {
            assert_eq!(host_api_of_version(other), None, "{other:?}");
        }
    }
}
