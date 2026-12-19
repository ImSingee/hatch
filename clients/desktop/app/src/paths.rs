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
use sha2::{Digest, Sha256};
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

/// `origin` as one directory name: the SHA-256 of the origin, in hex. Two
/// origins never share it, and it is 64 characters whatever the origin's
/// length, with nothing a file system rewrites (Windows drops a trailing
/// dot, so `https://a.example.` and `https://a.example` would meet).
pub fn origin_key(origin: &str) -> String {
    Sha256::digest(origin.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// The profile this copy runs: the one its app bundle's id names
/// (`app.hatch.desktop.next.<profile>`, `scripts/bundle-macos.sh
/// --profile`), else `HATCH_DESKTOP_PROFILE` (`cargo run`, or the released
/// bundle). The bundle wins so a development app keeps its own data and
/// credentials however it is started; a variable that names another
/// profile is refused rather than ignored.
pub fn profile_for(
    bundle_id: Option<&str>,
    variable: Result<String, std::env::VarError>,
) -> Result<Option<String>, String> {
    let variable = match variable {
        Ok(name) => Some(name).filter(|name| !name.is_empty()),
        Err(std::env::VarError::NotPresent) => None,
        // Not a name a profile can have: never the released copy instead.
        Err(std::env::VarError::NotUnicode(_)) => {
            return Err("HATCH_DESKTOP_PROFILE is not valid Unicode".into());
        }
    };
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

    /// Holds this copy for the calling process until the returned file is
    /// dropped (an advisory lock on `host.lock`); an error when another
    /// process holds it.
    pub fn lock(&self) -> Result<std::fs::File, String> {
        std::fs::create_dir_all(&self.root)
            .map_err(|e| format!("{} could not be created: {e}", self.root.display()))?;
        let path = self.root.join("host.lock");
        let file = std::fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(&path)
            .map_err(|e| format!("{} could not be opened: {e}", path.display()))?;
        match file.try_lock() {
            Ok(()) => Ok(file),
            Err(std::fs::TryLockError::WouldBlock) => Err(
                "Hatch is already running with this data; use that window, or quit it first".into(),
            ),
            Err(std::fs::TryLockError::Error(e)) => {
                Err(format!("{} could not be locked: {e}", path.display()))
            }
        }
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
        self.instances_storage().join(origin_key(origin))
    }

    fn instances_storage(&self) -> PathBuf {
        self.root.join("ui").join("instances")
    }

    /// Where storage of removed instances waits to be deleted.
    fn removed_storage(&self) -> PathBuf {
        self.root.join("ui").join("removed")
    }

    /// Takes `origin`'s storage away: moved aside in one step, so the
    /// origin, added again, starts with none; then deleted, and what is
    /// left of it is deleted at the next start ([`Self::sweep`]). An error
    /// when it could not be moved.
    pub fn discard_origin_storage(&self, origin: &str) -> Result<(), String> {
        let storage = self.origin_storage(origin);
        let removed = self.removed_storage();
        std::fs::create_dir_all(&removed)
            .map_err(|e| format!("{} could not be created: {e}", removed.display()))?;
        let aside = removed.join(format!(
            "{}-{}",
            origin_key(origin),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| d.as_nanos())
        ));
        match std::fs::rename(&storage, &aside) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(format!("{} could not be moved: {e}", storage.display())),
        }
        if let Err(e) = std::fs::remove_dir_all(&aside) {
            log::warn!(
                "hatch: {} is deleted at the next start: {e}",
                aside.display()
            );
        }
        Ok(())
    }

    /// Deletes the storage of instances no longer saved: what a removal
    /// left behind, and a directory no saved origin names.
    pub fn sweep<'a>(&self, saved: impl IntoIterator<Item = &'a str>) {
        let keep: std::collections::HashSet<String> = saved.into_iter().map(origin_key).collect();
        let doomed = |dir: PathBuf, keep: &dyn Fn(&str) -> bool| {
            let Ok(entries) = std::fs::read_dir(&dir) else {
                return;
            };
            for entry in entries.flatten() {
                let name = entry.file_name();
                if keep(&name.to_string_lossy()) {
                    continue;
                }
                if let Err(e) = std::fs::remove_dir_all(entry.path()) {
                    log::warn!("hatch: {} was not deleted: {e}", entry.path().display());
                }
            }
        };
        doomed(self.removed_storage(), &|_| false);
        doomed(self.instances_storage(), &|name| keep.contains(name));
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
        let long = format!("https://{}", vec!["a".repeat(62); 4].join("."));
        let origins = [
            "https://a-b.example",
            "https://a_b.example",
            "https://a.example:8443",
            "https://a.example_3a8443",
            "https://a.example",
            "https://a.example.",
            "http://localhost:3000",
            "http://[::1]:3000",
            long.as_str(),
        ];
        let keys: std::collections::HashSet<_> = origins.iter().map(|o| origin_key(o)).collect();
        assert_eq!(keys.len(), origins.len());
        for key in &keys {
            // A name every file system keeps as it is, within its limit.
            assert_eq!(key.len(), 64, "{key}");
            assert!(key.bytes().all(|b| b.is_ascii_hexdigit()), "{key}");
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
    fn a_removed_origin_starts_again_with_no_storage() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path().to_owned());
        let (kept, removed) = ("https://kept.example", "https://gone.example");
        for origin in [kept, removed] {
            let storage = paths.origin_storage(origin);
            std::fs::create_dir_all(&storage).unwrap();
            std::fs::write(storage.join("data"), origin).unwrap();
        }
        paths.discard_origin_storage(removed).unwrap();
        assert!(!paths.origin_storage(removed).exists());
        assert!(paths.origin_storage(kept).join("data").exists());
        // Nothing there: nothing to do.
        paths.discard_origin_storage(removed).unwrap();

        // What a removal or a crash left behind goes at the next start.
        std::fs::create_dir_all(paths.removed_storage().join("left")).unwrap();
        std::fs::create_dir_all(paths.origin_storage(removed)).unwrap();
        paths.sweep([kept]);
        assert!(!paths.origin_storage(removed).exists());
        assert_eq!(
            std::fs::read_dir(paths.removed_storage()).unwrap().count(),
            0
        );
        assert!(paths.origin_storage(kept).join("data").exists());
    }

    #[test]
    fn one_process_holds_a_copy_at_a_time() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path().join("copy"));
        let held = paths.lock().unwrap();
        assert!(paths.lock().is_err(), "a second holder");
        drop(held);
        assert!(paths.lock().is_ok(), "free once the first lets go");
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

    fn unset() -> Result<String, std::env::VarError> {
        Err(std::env::VarError::NotPresent)
    }

    #[test]
    fn a_development_app_runs_the_profile_its_bundle_names() {
        let id = Some("app.hatch.desktop.next.acc");
        assert_eq!(profile_for(id, unset()), Ok(Some("acc".into())));
        assert_eq!(profile_for(id, Ok("acc".into())), Ok(Some("acc".into())));
        assert_eq!(profile_for(id, Ok(String::new())), Ok(Some("acc".into())));
        assert!(profile_for(id, Ok("other".into())).is_err());
        assert!(profile_for(Some("app.hatch.desktop.next.Bad"), unset()).is_err());
        // The released app and an unbundled binary follow the variable.
        for id in [Some("app.hatch.desktop"), None] {
            assert_eq!(profile_for(id, unset()), Ok(None));
            assert_eq!(profile_for(id, Ok("x".into())), Ok(Some("x".into())));
        }
        // A variable that is not Unicode is refused, not read as unset.
        #[cfg(unix)]
        {
            use std::os::unix::ffi::OsStringExt;
            let bad = std::ffi::OsString::from_vec(vec![0xff]);
            assert!(profile_for(None, Err(std::env::VarError::NotUnicode(bad))).is_err());
        }
        // Not a profile id: the prefix must end at a dot.
        assert_eq!(
            profile_for(Some("app.hatch.desktop.nextdoor"), unset()),
            Ok(None)
        );
    }
}
