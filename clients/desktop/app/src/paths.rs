//! Where the host keeps what it keeps, per profile.
//!
//! A profile (`HATCH_DESKTOP_PROFILE`) is a second, separate copy of
//! everything: the instance list, the platform UI's storage and the
//! credentials' service name. Development and acceptance runs use one, so
//! they never touch the saved instances and sessions of the copy people
//! use. A profile is named under [`PROFILE_ID`], never under [`BUNDLE_ID`]
//! itself: the Tauri app's development build already uses
//! `app.hatch.desktop.dev`.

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

    /// The platform UI's storage for an engine: one directory per saved
    /// instance, named by its entry ([`EngineStart::storage`]), and one
    /// for the picker, so an instance's UI never reads what another's (or
    /// an earlier entry's for the same origin) wrote.
    ///
    /// [`EngineStart::storage`]: hatch_desktop_core::host::EngineStart::storage
    pub fn ui_storage(&self, storage: Option<&str>) -> PathBuf {
        match storage {
            None => self.root.join("ui").join("picker"),
            Some(storage) => self.instances_storage().join(storage),
        }
    }

    fn instances_storage(&self) -> PathBuf {
        self.root.join("ui").join("instances")
    }

    /// Deletes a removed instance's storage; what stays is deleted at the
    /// next start ([`Self::sweep`]).
    pub fn forget_storage(&self, storage: &str) {
        let path = self.ui_storage(Some(storage));
        match std::fs::remove_dir_all(&path) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => log::warn!(
                "hatch: {} is deleted at the next start: {e}",
                path.display()
            ),
        }
    }

    /// Deletes the instance storage `saved` does not name, given every
    /// saved instance's: what a removal could not delete, or a crash left.
    /// Also what builds before entry ids kept.
    pub fn sweep<'a>(&self, saved: impl IntoIterator<Item = &'a str>) {
        let keep: std::collections::HashSet<&str> = saved.into_iter().collect();
        let delete = |path: PathBuf| {
            if let Err(e) = std::fs::remove_dir_all(&path)
                && e.kind() != std::io::ErrorKind::NotFound
            {
                log::warn!("hatch: {} was not deleted: {e}", path.display());
            }
        };
        delete(self.root.join("ui").join("removed"));
        let Ok(entries) = std::fs::read_dir(self.instances_storage()) else {
            return;
        };
        for entry in entries.flatten() {
            if !keep.contains(entry.file_name().to_string_lossy().as_ref()) {
                delete(entry.path());
            }
        }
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
    fn storage_no_saved_instance_names_is_deleted() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path().to_owned());
        let (kept, removed) = ("0".repeat(32), "1".repeat(32));
        for storage in [&kept, &removed] {
            let path = paths.ui_storage(Some(storage));
            std::fs::create_dir_all(&path).unwrap();
            std::fs::write(path.join("data"), storage).unwrap();
        }
        assert_ne!(paths.ui_storage(None), paths.ui_storage(Some(&kept)));
        paths.forget_storage(&removed);
        assert!(!paths.ui_storage(Some(&removed)).exists());
        assert!(paths.ui_storage(Some(&kept)).join("data").exists());
        // Nothing there: nothing to do.
        paths.forget_storage(&removed);

        // What a removal or a crash left behind goes at the next start,
        // and the picker's own storage stays.
        std::fs::create_dir_all(paths.ui_storage(Some(&removed))).unwrap();
        std::fs::create_dir_all(paths.root().join("ui").join("removed").join("old")).unwrap();
        std::fs::create_dir_all(paths.ui_storage(None)).unwrap();
        paths.sweep([kept.as_str()]);
        assert!(!paths.ui_storage(Some(&removed)).exists());
        assert!(!paths.root().join("ui").join("removed").exists());
        assert!(paths.ui_storage(Some(&kept)).join("data").exists());
        assert!(paths.ui_storage(None).exists());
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
