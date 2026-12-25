//! Where the host keeps what it keeps, per profile.
//!
//! A profile (`HATCH_DESKTOP_PROFILE`) is a second, separate copy of
//! everything: the instance list, the platform UI's storage and the
//! credentials' service name. Development and acceptance runs use one, so
//! they never touch the saved instances and sessions of the copy people
//! use. A profile is named under [`PROFILE_ID`], never under [`BUNDLE_ID`]
//! itself: the development build of the Tauri app this host
//! replaced uses `app.hatch.desktop.dev`.

use std::path::{Path, PathBuf};

/// The id the host's data and credentials are named after.
pub const BUNDLE_ID: &str = "app.hatch.desktop";

/// What a profile's id starts with: `app.hatch.desktop.next.<profile>`,
/// which `scripts/bundle-macos.sh --profile` also gives the app bundle.
pub const PROFILE_ID: &str = "app.hatch.desktop.next";

#[derive(Debug, Clone)]
pub struct Paths {
    root: PathBuf,
    /// Where the Tauri app of the same id kept its settings, if the system
    /// says: the app starts without.
    before: Option<PathBuf>,
    profile: Option<String>,
}

/// A profile name: 1 to 32 of `a-z`, `0-9` and `-`.
pub fn valid_profile(name: &str) -> bool {
    (1..=32).contains(&name.len())
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// The profile a development run takes when nothing names one.
pub const DEVELOPMENT_PROFILE: &str = "dev";

/// The profile this copy runs: the one its app bundle's id names
/// (`app.hatch.desktop.next.<profile>`, `scripts/bundle-macos.sh
/// --profile`), else `HATCH_DESKTOP_PROFILE`, else [`DEVELOPMENT_PROFILE`]
/// for a `development` run (`cargo run`: [`crate::platform::development_run`]),
/// so only the released app uses the released data and credentials. The
/// bundle wins so a development app keeps its own data and credentials
/// however it is started; a variable that names another profile is refused
/// rather than ignored.
pub fn profile_for(
    bundle_id: Option<&str>,
    variable: Result<String, std::env::VarError>,
    development: bool,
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
        (None, None) if development => Ok(Some(DEVELOPMENT_PROFILE.to_owned())),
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
        let id = id(profile.as_deref());
        Ok(Self {
            root: data_home()?.join(&id),
            before: settings_home().map(|home| home.join(&id)),
            profile,
        })
    }

    /// Everything under `root`, for a run that keeps nothing (smoke) and
    /// for tests.
    pub fn at(root: PathBuf) -> Self {
        Self {
            before: Some(root.clone()),
            root,
            profile: None,
        }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// The id the system knows this copy by, and the name it shows.
    #[cfg(windows)]
    pub fn app_id(&self) -> (String, String) {
        let name = match &self.profile {
            Some(profile) => format!("Hatch ({profile})"),
            None => "Hatch".into(),
        };
        (id(self.profile.as_deref()), name)
    }

    /// Whether this is the released app's own copy.
    #[cfg(windows)]
    pub fn is_released(&self) -> bool {
        self.profile.is_none()
    }

    /// Whether an app with `bundle_id` runs this copy when no variable names
    /// one.
    #[cfg(any(windows, test))]
    pub fn is_default_of(&self, bundle_id: Option<&str>, development: bool) -> bool {
        let default = profile_for(bundle_id, Err(std::env::VarError::NotPresent), development);
        default.is_ok_and(|profile| profile == self.profile)
    }

    /// The service name the credentials are kept under.
    pub fn credentials_service(&self) -> String {
        format!("{}.credentials", id(self.profile.as_deref()))
    }

    /// Holds this copy for the calling process until the returned file is
    /// dropped (an advisory lock on `host.lock`); `None` when another
    /// process holds it.
    pub fn lock(&self) -> Result<Option<std::fs::File>, String> {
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
            Ok(()) => Ok(Some(file)),
            Err(std::fs::TryLockError::WouldBlock) => Ok(None),
            Err(std::fs::TryLockError::Error(e)) => {
                Err(format!("{} could not be locked: {e}", path.display()))
            }
        }
    }

    /// The instance list (no secrets).
    pub fn instances_file(&self) -> PathBuf {
        self.root.join("instances.json")
    }

    /// The Tauri app's settings, which name the instance it showed. Only
    /// ever read ([`hatch_desktop_core::store::InstanceStore::adopt`]).
    pub fn tauri_settings_file(&self) -> Option<PathBuf> {
        Some(self.before.as_ref()?.join("settings.json"))
    }

    /// Where the window was; macOS keeps that itself.
    #[cfg(windows)]
    pub fn window_file(&self) -> PathBuf {
        self.root.join("window.json")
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

    /// The instances' copies of the platform UI, one directory per saved
    /// instance's storage name
    /// ([`hatch_desktop_core::ui_packages::PlatformUiPackages`]).
    pub fn packages_root(&self) -> PathBuf {
        self.root.join("platform-ui")
    }

    /// The instances' trust stores, one directory per saved instance's
    /// storage name ([`hatch_desktop_core::trust::InstanceTrust`]).
    pub fn trust_root(&self) -> PathBuf {
        self.root.join("trust")
    }

    /// What Apps save, one directory per saved instance's storage name
    /// ([`hatch_desktop_core::apps::data`]).
    pub fn app_data_root(&self) -> PathBuf {
        self.root.join("apps").join("data")
    }
    /// The instances' App packages, one directory per storage name.
    pub fn app_packages_root(&self) -> PathBuf {
        self.root.join("apps").join("packages")
    }
    /// Downloads under way, before they move to the user's folder.
    pub fn downloads_root(&self) -> PathBuf {
        self.root.join("downloads")
    }
    /// What the app's updates keep, and their downloads
    /// ([`hatch_desktop_core::updates`]).
    pub fn updates_root(&self) -> PathBuf {
        self.root.join("updates")
    }
    /// WebView2's own files, for the web Apps of a run.
    #[cfg(windows)]
    pub fn web_data_root(&self) -> PathBuf {
        self.root.join("webview2")
    }

    /// The central server's last announcements: the app's own, which signing
    /// out and removing an instance leave alone.
    pub fn announcements_file(&self) -> PathBuf {
        self.root.join("announcements.json")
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

    /// Deletes the instance storage, packages and trust stores `saved` does
    /// not name, given every saved instance's: what a removal could not
    /// delete, or a crash left. Also what builds before entry ids kept.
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
        for root in [
            self.instances_storage(),
            self.packages_root(),
            self.trust_root(),
            self.app_data_root(),
            self.app_packages_root(),
        ] {
            hatch_desktop_core::ui_packages::sweep(&root, &keep);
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

/// The Tauri app's settings are beside its data on macOS, and in the
/// roaming directory on Windows.
#[cfg(not(windows))]
fn settings_home() -> Option<PathBuf> {
    data_home().ok()
}

#[cfg(windows)]
fn settings_home() -> Option<PathBuf> {
    std::env::var_os("APPDATA").map(PathBuf::from)
}

#[cfg(not(any(target_os = "macos", windows)))]
fn data_home() -> Result<PathBuf, String> {
    Err("the desktop host runs on macOS and Windows".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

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
        // So do its packages and trust store.
        for root in [paths.packages_root(), paths.trust_root()] {
            std::fs::create_dir_all(root.join(&kept)).unwrap();
            std::fs::create_dir_all(root.join(&removed)).unwrap();
        }
        paths.sweep([kept.as_str()]);
        assert!(!paths.ui_storage(Some(&removed)).exists());
        assert!(!paths.root().join("ui").join("removed").exists());
        assert!(paths.ui_storage(Some(&kept)).join("data").exists());
        assert!(paths.ui_storage(None).exists());
        for root in [paths.packages_root(), paths.trust_root()] {
            assert!(root.join(&kept).exists());
            assert!(!root.join(&removed).exists());
        }
    }

    #[test]
    fn one_process_holds_a_copy_at_a_time() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path().join("copy"));
        let held = paths.lock().unwrap().expect("free");
        assert!(paths.lock().unwrap().is_none(), "a second holder");
        drop(held);
        // A process another test started meanwhile has the file open too
        // until it runs its program.
        let limit = Instant::now() + Duration::from_secs(5);
        while paths.lock().unwrap().is_none() {
            assert!(Instant::now() < limit, "free once the first lets go");
            std::thread::sleep(Duration::from_millis(10));
        }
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
        assert_eq!(profile_for(id, unset(), false), Ok(Some("acc".into())));
        assert_eq!(
            profile_for(id, Ok("acc".into()), false),
            Ok(Some("acc".into()))
        );
        assert_eq!(
            profile_for(id, Ok(String::new()), false),
            Ok(Some("acc".into()))
        );
        assert!(profile_for(id, Ok("other".into()), false).is_err());
        assert!(profile_for(Some("app.hatch.desktop.next.Bad"), unset(), false).is_err());
        // The released app and an unbundled binary follow the variable.
        for id in [Some("app.hatch.desktop"), None] {
            assert_eq!(profile_for(id, unset(), false), Ok(None));
            assert_eq!(profile_for(id, Ok("x".into()), false), Ok(Some("x".into())));
        }
        // A variable that is not Unicode is refused, not read as unset.
        #[cfg(unix)]
        {
            use std::os::unix::ffi::OsStringExt;
            let bad = std::ffi::OsString::from_vec(vec![0xff]);
            assert!(profile_for(None, Err(std::env::VarError::NotUnicode(bad)), true).is_err());
        }
        // A development run keeps off the released data unless told a
        // profile; a bundled profile still wins.
        assert_eq!(profile_for(None, unset(), true), Ok(Some("dev".into())));
        assert_eq!(
            profile_for(None, Ok("x".into()), true),
            Ok(Some("x".into()))
        );
        assert_eq!(
            profile_for(Some("app.hatch.desktop.next.acc"), unset(), true),
            Ok(Some("acc".into()))
        );
        // Not a profile id: the prefix must end at a dot.
        assert_eq!(
            profile_for(Some("app.hatch.desktop.nextdoor"), unset(), false),
            Ok(None)
        );
        // What the system starts, without the variable, for a press on a
        // notification: the copy that sent it, or none.
        let released = Paths::for_profile(None).unwrap();
        let acc = Paths::for_profile(Some("acc".into())).unwrap();
        let dev = Paths::for_profile(Some("dev".into())).unwrap();
        assert!(released.is_default_of(Some(BUNDLE_ID), false));
        assert!(!acc.is_default_of(Some(BUNDLE_ID), false));
        assert!(acc.is_default_of(Some("app.hatch.desktop.next.acc"), false));
        assert!(dev.is_default_of(None, true));
        assert!(!acc.is_default_of(None, true));
    }
}
