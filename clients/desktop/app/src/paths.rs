//! Where the host keeps what it keeps, per profile.
//!
//! A profile (`HATCH_DESKTOP_PROFILE`) is a second, separate copy of
//! everything: the instance list, the platform UI's storage and the
//! credentials' service name. Development and acceptance runs use one, so
//! they never touch the saved instances and sessions of the copy people
//! use. A profile is named under [`PROFILE_ID`], never under [`BUNDLE_ID`]
//! itself: the Tauri app's development build already uses
//! `app.hatch.desktop.dev`.

use hatch_desktop_core::host::Role;
use std::path::{Path, PathBuf};

/// The id the host's data and credentials are named after.
pub const BUNDLE_ID: &str = "app.hatch.desktop";

/// What a profile's id starts with: `app.hatch.desktop.next.<profile>`,
/// which `scripts/bundle-macos.sh --profile` also gives the app bundle.
pub const PROFILE_ID: &str = "app.hatch.desktop.next";

#[derive(Debug, Clone)]
pub struct Paths {
    root: PathBuf,
    profile: Option<String>,
}

/// A profile name: 1 to 32 of `a-z`, `0-9` and `-`.
pub fn valid_profile(name: &str) -> bool {
    (1..=32).contains(&name.len())
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// `origin` as one directory name: `a-z`, `0-9`, `.` and `-` kept, every
/// other byte written `_` and two hex digits, so two origins never share a
/// name.
pub fn origin_key(origin: &str) -> String {
    let mut key = String::with_capacity(origin.len() + 8);
    for byte in origin.bytes() {
        match byte {
            b'a'..=b'z' | b'0'..=b'9' | b'.' | b'-' => key.push(byte as char),
            _ => key.push_str(&format!("_{byte:02x}")),
        }
    }
    key
}

/// The profile this copy runs: the one its app bundle's id names
/// (`app.hatch.desktop.next.<profile>`, `scripts/bundle-macos.sh
/// --profile`), else `HATCH_DESKTOP_PROFILE` (`cargo run`, or the released
/// bundle). The bundle wins so a development app keeps its own data and
/// credentials however it is started; a variable that names another
/// profile is refused rather than ignored.
pub fn profile_for(
    bundle_id: Option<&str>,
    variable: Option<String>,
) -> Result<Option<String>, String> {
    let variable = variable.filter(|name| !name.is_empty());
    let bundled = bundle_id
        .and_then(|id| id.strip_prefix(PROFILE_ID))
        .and_then(|rest| rest.strip_prefix('.'));
    match (bundled, variable) {
        (Some(bundled), _) if !valid_profile(bundled) => Err(format!(
            "the app's bundle id names the profile {bundled:?}, which is not 1 to 32 of a-z, 0-9 and -"
        )),
        (Some(bundled), Some(variable)) if variable != bundled => Err(format!(
            "HATCH_DESKTOP_PROFILE {variable:?} differs from the profile {bundled:?} the app's bundle id names"
        )),
        (Some(bundled), _) => Ok(Some(bundled.to_owned())),
        (None, variable) => Ok(variable),
    }
}

/// The id a profile's data and credentials are named after.
fn id(profile: Option<&str>) -> String {
    match profile {
        Some(profile) => format!("{PROFILE_ID}.{profile}"),
        None => BUNDLE_ID.to_owned(),
    }
}

impl Paths {
    /// The data directory of the system's convention, for `profile`.
    pub fn for_profile(profile: Option<String>) -> Result<Self, String> {
        if let Some(name) = &profile
            && !valid_profile(name)
        {
            return Err(format!(
                "HATCH_DESKTOP_PROFILE {name:?} is not 1 to 32 of a-z, 0-9 and -"
            ));
        }
        let root = data_home()?.join(id(profile.as_deref()));
        Ok(Self { root, profile })
    }

    /// Everything under `root`, for a run that keeps nothing (smoke) and
    /// for tests.
    pub fn at(root: PathBuf) -> Self {
        Self {
            root,
            profile: None,
        }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// The service name the credentials are kept under.
    pub fn credentials_service(&self) -> String {
        format!("{}.credentials", id(self.profile.as_deref()))
    }

    /// The instance list (no secrets).
    pub fn instances_file(&self) -> PathBuf {
        self.root.join("instances.json")
    }

    /// The platform UI's storage for an engine of `role`: one directory per
    /// instance origin, and one for the picker, so an instance's UI never
    /// reads what another's wrote.
    pub fn ui_storage(&self, role: &Role) -> PathBuf {
        match role {
            Role::Picker => self.root.join("ui").join("picker"),
            Role::SignedIn { origin } => self.origin_storage(origin),
        }
    }

    /// The platform UI's storage for `origin`.
    pub fn origin_storage(&self, origin: &str) -> PathBuf {
        self.root
            .join("ui")
            .join("instances")
            .join(origin_key(origin))
    }
}

#[cfg(target_os = "macos")]
fn data_home() -> Result<PathBuf, String> {
    let home = std::env::var_os("HOME").ok_or("HOME is not set")?;
    Ok(PathBuf::from(home)
        .join("Library")
        .join("Application Support"))
}

#[cfg(windows)]
fn data_home() -> Result<PathBuf, String> {
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .ok_or_else(|| "LOCALAPPDATA is not set".to_owned())
}

#[cfg(not(any(target_os = "macos", windows)))]
fn data_home() -> Result<PathBuf, String> {
    Err("the desktop host runs on macOS and Windows".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn origins_never_share_a_storage_directory() {
        let origins = [
            "https://a-b.example",
            "https://a_b.example",
            "https://a.example:8443",
            "https://a.example_3a8443",
            "http://localhost:3000",
            "http://[::1]:3000",
        ];
        let keys: std::collections::HashSet<_> = origins.iter().map(|o| origin_key(o)).collect();
        assert_eq!(keys.len(), origins.len());
        for key in &keys {
            assert!(
                key.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)),
                "{key}"
            );
        }
        let paths = Paths::at(PathBuf::from("/data"));
        assert_ne!(
            paths.ui_storage(&Role::Picker),
            paths.ui_storage(&Role::SignedIn {
                origin: "https://picker".into()
            })
        );
    }

    #[test]
    fn a_profile_is_a_separate_copy() {
        assert!(Paths::for_profile(Some("../x".into())).is_err());
        assert!(Paths::for_profile(Some(String::new())).is_err());
        assert!(Paths::for_profile(Some("UPPER".into())).is_err());
        let main = Paths::for_profile(None).unwrap();
        let profile = Paths::for_profile(Some("acceptance-1".into())).unwrap();
        assert_ne!(main.root(), profile.root());
        assert!(main.root().ends_with("app.hatch.desktop"));
        assert!(
            profile
                .root()
                .ends_with("app.hatch.desktop.next.acceptance-1")
        );
        assert_eq!(main.credentials_service(), "app.hatch.desktop.credentials");
        assert_eq!(
            profile.credentials_service(),
            "app.hatch.desktop.next.acceptance-1.credentials"
        );
        // The Tauri app's development build keeps its data in
        // `app.hatch.desktop.dev`; the `dev` profile must not.
        let dev = Paths::for_profile(Some("dev".into())).unwrap();
        assert!(!dev.root().ends_with("app.hatch.desktop.dev"));
    }

    #[test]
    fn a_development_app_runs_the_profile_its_bundle_names() {
        let id = Some("app.hatch.desktop.next.acc");
        assert_eq!(profile_for(id, None), Ok(Some("acc".into())));
        assert_eq!(profile_for(id, Some("acc".into())), Ok(Some("acc".into())));
        assert_eq!(profile_for(id, Some(String::new())), Ok(Some("acc".into())));
        assert!(profile_for(id, Some("other".into())).is_err());
        assert!(profile_for(Some("app.hatch.desktop.next.Bad"), None).is_err());
        // The released app and an unbundled binary follow the variable.
        for id in [Some("app.hatch.desktop"), None] {
            assert_eq!(profile_for(id, None), Ok(None));
            assert_eq!(profile_for(id, Some("x".into())), Ok(Some("x".into())));
        }
        // Not a profile id: the prefix must end at a dot.
        assert_eq!(
            profile_for(Some("app.hatch.desktop.nextdoor"), None),
            Ok(None)
        );
    }
}
