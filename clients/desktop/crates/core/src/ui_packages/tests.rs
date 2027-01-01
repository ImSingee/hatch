//! The cache against an instance that serves, changes, revokes and stops
//! serving its package.

use super::*;
use crate::trust::tests::{Keys, host_profile};
use crate::ui_grant::tests::{grant_named, vectors};
use crate::ui_package::NSH_APP_ID;

pub fn version(build: u64) -> String {
    format!("0.1.{build}+hostapi.1.1.30741956de20")
}

pub fn info_of(bytes: &[u8], build: u64) -> PackageInfo {
    PackageInfo {
        nsh_app_id: NSH_APP_ID.into(),
        version: version(build),
        build,
        host_api: (1, 1),
        nsh_version: "0.12.0".into(),
        sha256: sha2::Sha256::digest(bytes)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect(),
        size: bytes.len() as u64,
        key_id: "release".into(),
    }
}

/// An instance's package source whose answers a test sets.
pub struct FakeSource {
    pub keys: Keys,
    pub served: Mutex<Result<(PackageInfo, Vec<u8>), PackageError>>,
    pub revoked: Mutex<Vec<String>>,
    pub sequence: Mutex<u64>,
    pub downloads: Mutex<usize>,
}

impl FakeSource {
    pub fn new() -> Self {
        Self {
            keys: Keys::new(),
            served: Mutex::new(Err(PackageError::Definite("unimplemented".into()))),
            revoked: Mutex::new(vec![]),
            sequence: Mutex::new(0),
            downloads: Mutex::new(0),
        }
    }

    /// Serves a package of `build` declaring `capabilities`.
    pub fn serve(&self, build: u64, capabilities: Value) -> PackageInfo {
        let bytes = self
            .keys
            .package(NSH_APP_ID, &version(build), build, capabilities);
        let info = info_of(&bytes, build);
        *self.served.lock().unwrap() = Ok((info.clone(), bytes));
        info
    }

    pub fn answer(&self, error: PackageError) {
        *self.served.lock().unwrap() = Err(error);
    }

    pub fn revoke(&self, sha256: &str) {
        self.revoked.lock().unwrap().push(sha256.to_owned());
        *self.sequence.lock().unwrap() += 1;
    }

    pub fn downloads(&self) -> usize {
        *self.downloads.lock().unwrap()
    }
}

impl Source for FakeSource {
    async fn describe(&self) -> Result<PackageInfo, PackageError> {
        self.served.lock().unwrap().clone().map(|(info, _)| info)
    }
    async fn download(&self) -> Result<(PackageInfo, Vec<u8>), PackageError> {
        *self.downloads.lock().unwrap() += 1;
        self.served.lock().unwrap().clone()
    }
    async fn runtime_trust(&self) -> Result<RuntimeTrust, String> {
        let revoked = self.revoked.lock().unwrap().clone();
        let sequence = *self.sequence.lock().unwrap();
        let refs: Vec<&str> = revoked.iter().map(String::as_str).collect();
        Ok(self
            .keys
            .trust((sequence > 0).then(|| self.keys.revoke(sequence, &refs))))
    }
}

pub fn terms() -> HostTerms {
    HostTerms {
        majors: 1..=1,
        grant: grant_named(&vectors(), "platformUi"),
    }
}

pub fn packages(root: &Path) -> PlatformUiPackages {
    PlatformUiPackages::new(
        root.join("platform-ui"),
        root.join("trust"),
        terms(),
        host_profile(),
        "1.0.0",
        &[b"a built-in copy"],
        Duration::from_secs(5),
    )
}

const KEY: &str = "entry-1";

fn block_on<T>(future: impl Future<Output = T>) -> T {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(future)
}

#[test]
fn a_package_that_passes_runs_from_the_next_start_until_it_is_revoked() {
    let root = tempfile::tempdir().unwrap();
    let packages = packages(root.path());
    let source = FakeSource::new();
    let served = source.serve(3, json!({}));

    // Nothing cached: the built-in copy, and the package for the next start.
    assert!(packages.choose(KEY).is_none());
    assert_eq!(
        block_on(packages.refresh(KEY, &source, None)),
        Ok(Refreshed::Staged)
    );
    let chosen = packages.choose(KEY).expect("the staged package starts");
    assert_eq!(chosen.info, served);
    assert_eq!(chosen.loaded.app.build, 3);
    // Checked again, it is what the instance serves: no download.
    assert_eq!(
        block_on(packages.refresh(KEY, &source, Some(&chosen.info))),
        Ok(Refreshed::Current)
    );
    assert_eq!(source.downloads(), 1);

    // The instance revokes it: the engine that runs it stops, and no start
    // runs it again, nor downloads it while the instance serves it.
    source.revoke(&served.sha256);
    assert_eq!(
        block_on(packages.refresh(KEY, &source, Some(&chosen.info))),
        Ok(Refreshed::Revoked)
    );
    assert!(packages.choose(KEY).is_none());
    assert_eq!(
        block_on(packages.refresh(KEY, &source, None)),
        Ok(Refreshed::Current)
    );
    assert_eq!(source.downloads(), 1);

    // The package it re-signs runs from the next start.
    let resigned = source.serve(4, json!({}));
    assert_eq!(
        block_on(packages.refresh(KEY, &source, None)),
        Ok(Refreshed::Staged)
    );
    assert_eq!(packages.choose(KEY).map(|c| c.info.clone()), Some(resigned));
}

#[test]
fn a_definite_answer_drops_the_cache_and_a_transient_one_keeps_it() {
    let root = tempfile::tempdir().unwrap();
    let packages = packages(root.path());
    let source = FakeSource::new();
    source.serve(1, json!({}));
    block_on(packages.refresh(KEY, &source, None)).unwrap();
    let chosen = packages.choose(KEY).unwrap();

    for transient in ["PLATFORM_UI_CHANGED", "the instance did not answer"] {
        source.answer(PackageError::Transient(transient.into()));
        assert!(block_on(packages.refresh(KEY, &source, Some(&chosen.info))).is_err());
        assert!(packages.choose(KEY).is_some(), "{transient}");
    }
    source.answer(PackageError::Definite("PLATFORM_UI_UNAVAILABLE".into()));
    // The running engine keeps running; the next start runs the built-in copy.
    assert_eq!(
        block_on(packages.refresh(KEY, &source, Some(&chosen.info))),
        Ok(Refreshed::Dropped)
    );
    assert!(packages.choose(KEY).is_none());
    assert_eq!(
        block_on(packages.refresh(KEY, &source, None)),
        Ok(Refreshed::Dropped)
    );
}

#[test]
fn a_package_that_fails_a_check_is_neither_cached_nor_downloaded_again() {
    let root = tempfile::tempdir().unwrap();
    let packages = packages(root.path());
    let source = FakeSource::new();
    let first = source.serve(1, json!({}));
    block_on(packages.refresh(KEY, &source, None)).unwrap();

    // It declares more than the host grants: refused, and the cached one
    // stays.
    source.serve(2, json!({ "fs": { "read": ["/"] } }));
    assert_eq!(
        block_on(packages.refresh(KEY, &source, None)),
        Ok(Refreshed::Current)
    );
    assert_eq!(packages.choose(KEY).map(|c| c.info.clone()), Some(first));
    block_on(packages.refresh(KEY, &source, None)).unwrap();
    assert_eq!(source.downloads(), 2);

    // Another build of the app, though of the same version, checks it
    // afresh.
    drop(packages);
    let next = PlatformUiPackages::new(
        root.path().join("platform-ui"),
        root.path().join("trust"),
        terms(),
        host_profile(),
        "1.0.0",
        &[b"another built-in copy"],
        Duration::from_secs(5),
    );
    block_on(next.refresh(KEY, &source, None)).unwrap();
    assert_eq!(source.downloads(), 3);
}

/// A cached file damaged on disk says nothing about the instance's
/// package: the built-in copy starts, and the package is downloaded again
/// instead of being refused.
#[test]
fn a_damaged_cache_is_downloaded_again_not_refused() {
    let root = tempfile::tempdir().unwrap();
    let packages = packages(root.path());
    let source = FakeSource::new();
    let served = source.serve(1, json!({}));
    block_on(packages.refresh(KEY, &source, None)).unwrap();
    let file = root
        .path()
        .join("platform-ui")
        .join(KEY)
        .join(format!("{}.nshpkg", served.sha256));
    let mut bytes = std::fs::read(&file).unwrap();
    let middle = bytes.len() / 2;
    bytes[middle] ^= 0xff;
    std::fs::write(&file, bytes).unwrap();

    assert!(packages.choose(KEY).is_none());
    assert_eq!(
        block_on(packages.refresh(KEY, &source, None)),
        Ok(Refreshed::Staged)
    );
    assert_eq!(source.downloads(), 2);
    assert_eq!(packages.choose(KEY).map(|c| c.info.clone()), Some(served));
}

#[test]
fn a_newer_build_staged_meanwhile_does_not_stop_the_one_that_runs() {
    let root = tempfile::tempdir().unwrap();
    let packages = packages(root.path());
    let source = FakeSource::new();
    source.serve(1, json!({}));
    block_on(packages.refresh(KEY, &source, None)).unwrap();
    let running = packages.choose(KEY).unwrap();

    source.serve(2, json!({}));
    assert_eq!(
        block_on(packages.refresh(KEY, &source, Some(&running.info))),
        Ok(Refreshed::Staged)
    );
    assert_eq!(
        block_on(packages.refresh(KEY, &source, Some(&running.info))),
        Ok(Refreshed::Current)
    );
    // The next start runs the newer build, and removes the older file.
    assert_eq!(packages.choose(KEY).unwrap().loaded.app.build, 2);
    let files: Vec<_> = std::fs::read_dir(packages.directory(KEY))
        .unwrap()
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().ends_with(".nshpkg"))
        .collect();
    assert_eq!(files.len(), 1);

    // An instance that goes back to the older build is refused it.
    source.serve(1, json!({}));
    block_on(packages.refresh(KEY, &source, None)).unwrap();
    assert_eq!(packages.choose(KEY).unwrap().loaded.app.build, 2);
}

#[test]
fn removing_an_instance_forgets_its_packages_and_trust() {
    let root = tempfile::tempdir().unwrap();
    let packages = packages(root.path());
    let source = FakeSource::new();
    source.serve(1, json!({}));
    block_on(packages.refresh(KEY, &source, None)).unwrap();
    assert!(packages.choose(KEY).is_some());
    block_on(packages.refresh("entry-2", &source, None)).unwrap();

    packages.remove(KEY);
    assert!(!root.path().join("platform-ui").join(KEY).exists());
    assert!(!root.path().join("trust").join(KEY).exists());
    assert!(packages.choose(KEY).is_none());
    // Another entry's stays.
    assert!(packages.choose("entry-2").is_some());
}

fn staged_and_running(root: &Path) -> (PlatformUiPackages, FakeSource, Arc<ChosenPackage>) {
    let packages = packages(root);
    let source = FakeSource::new();
    source.serve(1, json!({}));
    assert_eq!(
        block_on(packages.refresh(KEY, &source, None)),
        Ok(Refreshed::Staged)
    );
    let running = packages.choose(KEY).unwrap();
    (packages, source, running)
}

/// A package that runs and can no longer be checked (its file gone or
/// damaged) is stopped, as a revoked one is: a revocation must never pass
/// unseen because the file it is checked against is missing.
#[test]
fn a_running_package_that_cannot_be_checked_counts_as_revoked() {
    for damage in ["gone", "flipped"] {
        let root = tempfile::tempdir().unwrap();
        let (packages, source, running) = staged_and_running(root.path());
        let file = packages.file(KEY, &running.info.sha256);
        if damage == "gone" {
            std::fs::remove_file(&file).unwrap();
        } else {
            let mut bytes = std::fs::read(&file).unwrap();
            let middle = bytes.len() / 2;
            bytes[middle] ^= 0xff;
            std::fs::write(&file, bytes).unwrap();
        }
        source.revoke(&running.info.sha256);
        assert_eq!(
            block_on(packages.refresh(KEY, &source, Some(&running.info))),
            Ok(Refreshed::Revoked),
            "{damage}"
        );
        assert!(packages.choose(KEY).is_none(), "{damage}");
    }
}

/// A running package whose file is gone or damaged stops though nothing
/// revoked it, and is not refused for it: the engine that replaces it
/// downloads it again.
#[test]
fn a_running_package_that_cannot_be_checked_is_downloaded_again() {
    for damage in ["gone", "flipped"] {
        let root = tempfile::tempdir().unwrap();
        let (packages, source, running) = staged_and_running(root.path());
        let file = packages.file(KEY, &running.info.sha256);
        if damage == "gone" {
            std::fs::remove_file(&file).unwrap();
        } else {
            let mut bytes = std::fs::read(&file).unwrap();
            let middle = bytes.len() / 2;
            bytes[middle] ^= 0xff;
            std::fs::write(&file, bytes).unwrap();
        }
        assert_eq!(
            block_on(packages.refresh(KEY, &source, Some(&running.info))),
            Ok(Refreshed::Revoked),
            "{damage}"
        );
        assert_eq!(
            block_on(packages.refresh(KEY, &source, None)),
            Ok(Refreshed::Staged),
            "{damage}"
        );
        assert_eq!(source.downloads(), 2, "{damage}");
        assert_eq!(
            packages.choose(KEY).map(|c| c.info.clone()),
            Some(running.info.clone()),
            "{damage}"
        );
    }
}

/// Trust material the instance gives that cannot be read still has the
/// package that runs checked against what was applied before.
#[test]
fn unreadable_material_still_checks_the_running_package() {
    let root = tempfile::tempdir().unwrap();
    let (packages, source, running) = staged_and_running(root.path());
    std::fs::remove_file(packages.file(KEY, &running.info.sha256)).unwrap();
    let broken = Rotated {
        inner: &source,
        trust: RuntimeTrust::default(),
    };
    assert_eq!(
        block_on(packages.refresh(KEY, &broken, Some(&running.info))),
        Ok(Refreshed::Revoked)
    );
}

/// A revocation the store could not save still stops the package that
/// runs, and no start runs it while the app runs.
#[test]
fn a_revocation_that_was_not_saved_still_stops_the_running_package() {
    let root = tempfile::tempdir().unwrap();
    let (packages, source, running) = staged_and_running(root.path());
    // NSH saves `nsh-trust.json.tmp`, then renames it: a directory there
    // fails the save while the store still opens.
    std::fs::create_dir_all(
        root.path()
            .join("trust")
            .join(KEY)
            .join("nsh-trust.json.tmp/x"),
    )
    .unwrap();
    source.revoke(&running.info.sha256);
    assert_eq!(
        block_on(packages.refresh(KEY, &source, Some(&running.info))),
        Ok(Refreshed::Revoked)
    );
    assert!(packages.choose(KEY).is_none());
    // Nothing that runs: the failure to save is reported, to ask again.
    assert!(block_on(packages.refresh(KEY, &source, None)).is_err());
}

/// Keeps the instance's saved roots readable while saving them fails: on
/// Unix the directory is read-only; on Windows the file is held open with
/// read sharing only, so it cannot be replaced.
struct RootsLock {
    #[cfg(unix)]
    dir: PathBuf,
    #[cfg(windows)]
    _roots: std::fs::File,
}

impl RootsLock {
    fn new(dir: &Path) -> Self {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o555)).unwrap();
            Self {
                dir: dir.to_owned(),
            }
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            let roots = std::fs::OpenOptions::new()
                .read(true)
                .share_mode(1) // FILE_SHARE_READ
                .open(dir.join("roots.json"))
                .unwrap();
            Self { _roots: roots }
        }
    }
}

impl Drop for RootsLock {
    fn drop(&mut self) {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&self.dir, std::fs::Permissions::from_mode(0o755));
        }
    }
}

/// A root the instance dropped stays dropped while the app runs, though
/// the roots could not be saved and the old ones still read.
#[test]
fn a_dropped_root_stays_dropped_when_the_roots_cannot_be_saved() {
    let root = tempfile::tempdir().unwrap();
    let (packages, source, running) = staged_and_running(root.path());
    let lock = RootsLock::new(&root.path().join("trust").join(KEY));
    let rotated = Rotated {
        inner: &source,
        trust: Keys::new().trust(None),
    };
    let got = block_on(packages.refresh(KEY, &rotated, Some(&running.info)));
    let next = packages.choose(KEY);
    drop(lock);
    assert_eq!(got, Ok(Refreshed::Revoked));
    assert!(next.is_none());
}

struct Rotated<'a> {
    inner: &'a FakeSource,
    trust: RuntimeTrust,
}

impl Source for Rotated<'_> {
    async fn describe(&self) -> Result<PackageInfo, PackageError> {
        self.inner.describe().await
    }
    async fn download(&self) -> Result<(PackageInfo, Vec<u8>), PackageError> {
        self.inner.download().await
    }
    async fn runtime_trust(&self) -> Result<RuntimeTrust, String> {
        Ok(self.trust.clone())
    }
}

/// A source whose description and download answer differently.
struct Split<'a> {
    inner: &'a FakeSource,
    described: PackageInfo,
    download: Result<(PackageInfo, Vec<u8>), PackageError>,
}

impl Source for Split<'_> {
    async fn describe(&self) -> Result<PackageInfo, PackageError> {
        Ok(self.described.clone())
    }
    async fn download(&self) -> Result<(PackageInfo, Vec<u8>), PackageError> {
        *self.inner.downloads.lock().unwrap() += 1;
        self.download.clone()
    }
    async fn runtime_trust(&self) -> Result<RuntimeTrust, String> {
        self.inner.runtime_trust().await
    }
}

/// A package larger than the host takes is never downloaded: refused
/// like one that failed a check, while the cached package stays.
#[test]
fn a_package_too_large_is_never_downloaded() {
    let root = tempfile::tempdir().unwrap();
    let (packages, source, running) = staged_and_running(root.path());
    let mut info = source.serve(2, json!({}));
    info.size = MAX_PACKAGE as u64 + 1;
    info.sha256 = "c".repeat(64);
    let split = Split {
        inner: &source,
        described: info,
        download: Err(PackageError::Transient("the answer is too large".into())),
    };
    for _ in 0..3 {
        assert_eq!(
            block_on(packages.refresh(KEY, &split, Some(&running.info))),
            Ok(Refreshed::Current)
        );
    }
    assert_eq!(source.downloads(), 1);
    assert_eq!(
        packages.choose(KEY).map(|c| c.info.clone()),
        Some(running.info.clone())
    );
}

#[test]
fn a_definite_download_error_drops_the_cache() {
    let root = tempfile::tempdir().unwrap();
    let packages = packages(root.path());
    let source = FakeSource::new();
    let info = source.serve(1, json!({}));
    let split = Split {
        inner: &source,
        described: info,
        download: Err(PackageError::Definite("PLATFORM_UI_UNAVAILABLE".into())),
    };
    assert_eq!(
        block_on(packages.refresh(KEY, &split, None)),
        Ok(Refreshed::Dropped)
    );
}

/// Damages those of the trust store's files.
fn damage(root: &Path, files: &[&str]) {
    for file in files {
        let file = root.join("trust").join(KEY).join(file);
        assert!(file.is_file());
        std::fs::write(file, b"{ not json").unwrap();
    }
}

/// NSH keeps its state twice: with one copy damaged or gone, the store knows
/// what it accepted, and the instance's package starts.
#[test]
fn a_trust_store_with_one_good_copy_goes_on() {
    for gone in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let (packages, source, running) = staged_and_running(root.path());
        damage(root.path(), &["nsh-trust.json"]);
        if gone {
            let state = root.path().join("trust").join(KEY).join("nsh-trust.json");
            std::fs::remove_file(state).unwrap();
        }
        assert_eq!(
            packages.choose(KEY).map(|c| c.info.clone()),
            Some(running.info.clone())
        );
        source.serve(2, json!({}));
        assert_eq!(
            block_on(packages.refresh(KEY, &source, Some(&running.info))),
            Ok(Refreshed::Staged)
        );
        assert_eq!(packages.choose(KEY).unwrap().loaded.app.build, 2);
    }
}

/// A store whose state is damaged in both copies starts again rather than
/// keeping the instance's package off for good.
#[test]
fn a_damaged_trust_store_starts_again() {
    let root = tempfile::tempdir().unwrap();
    let (packages, source, _) = staged_and_running(root.path());
    damage(root.path(), &["nsh-trust.json", "nsh-trust.json.bak"]);
    // Until the material is applied again, nothing verifies: the built-in
    // copy starts.
    assert!(packages.choose(KEY).is_none());
    source.serve(2, json!({}));
    assert_eq!(
        block_on(packages.refresh(KEY, &source, None)),
        Ok(Refreshed::Staged)
    );
    assert_eq!(packages.choose(KEY).unwrap().loaded.app.build, 2);
}

/// Once the instance is removed, a refresh under way writes nothing back.
#[test]
fn a_removed_instance_gets_nothing_written_again() {
    let root = tempfile::tempdir().unwrap();
    let packages = packages(root.path());
    let source = FakeSource::new();
    source.serve(1, json!({}));
    packages.remove(KEY);
    assert!(block_on(packages.refresh(KEY, &source, None)).is_err());
    assert!(!root.path().join("platform-ui").join(KEY).exists());
    assert!(!root.path().join("trust").join(KEY).exists());
    assert!(packages.choose(KEY).is_none());
}

/// A running package that cannot be checked because the store cannot be
/// read (its file intact) is stopped and its cache dropped, not refused:
/// once the store is good again, the same package is downloaded again.
#[test]
fn a_running_package_the_store_cannot_check_is_dropped_not_refused() {
    let root = tempfile::tempdir().unwrap();
    let (packages, source, running) = staged_and_running(root.path());
    damage(root.path(), &["nsh-trust.json", "nsh-trust.json.bak"]);
    let broken = Rotated {
        inner: &source,
        trust: RuntimeTrust::default(),
    };
    assert_eq!(
        block_on(packages.refresh(KEY, &broken, Some(&running.info))),
        Ok(Refreshed::Revoked)
    );
    assert!(!packages.refused(KEY).contains(&running.info.sha256));
    assert_eq!(
        block_on(packages.refresh(KEY, &source, None)),
        Ok(Refreshed::Staged)
    );
}

/// A store whose state cannot be read at all (not merely missing) checks
/// nothing: what it revokes is unknown.
#[test]
fn a_store_that_cannot_be_read_checks_nothing() {
    let root = tempfile::tempdir().unwrap();
    let (packages, _, _) = staged_and_running(root.path());
    let state = root.path().join("trust").join(KEY).join("nsh-trust.json");
    std::fs::remove_file(&state).unwrap();
    std::fs::create_dir(&state).unwrap();
    assert!(packages.choose(KEY).is_none());
}

/// NSH names a package's assets by its identity, which a compressed file's
/// SHA-256 is not: a start keeps the cached package's assets as they are,
/// and removes those of the package it replaced.
#[test]
fn a_start_keeps_the_assets_of_a_compressed_package() {
    let root = tempfile::tempdir().unwrap();
    let (packages, source, replaced) = staged_and_running(root.path());
    let bytes = source.keys.package(NSH_APP_ID, &version(2), 2, json!({}));
    let bytes = nsh_package::compress(&bytes).unwrap();
    let info = info_of(&bytes, 2);
    assert_ne!(nsh_package::identity(&bytes).unwrap(), info.sha256);
    *source.served.lock().unwrap() = Ok((info.clone(), bytes));
    assert_eq!(
        block_on(packages.refresh(KEY, &source, Some(&replaced.info))),
        Ok(Refreshed::Staged)
    );

    let assets = packages.choose(KEY).unwrap().loaded.assets.clone();
    assert!(assets.join("icons/leaf.txt").is_file());
    assert!(!replaced.loaded.assets.exists());
    // Written again, the directory would not have it.
    let kept = assets.join("kept");
    std::fs::write(&kept, b"").unwrap();
    assert_eq!(packages.choose(KEY).map(|c| c.info.clone()), Some(info));
    assert!(kept.exists());

    // With no cached package, no assets stay.
    packages.drop_cached(KEY);
    assert!(packages.choose(KEY).is_none());
    assert!(!assets.exists());
}

/// A start prunes what a crash left of a download, and never the files of
/// a download being checked.
#[test]
fn pruning_removes_staging_leftovers_but_not_a_download_in_progress() {
    let root = tempfile::tempdir().unwrap();
    let (packages, _, _) = staged_and_running(root.path());
    let dir = packages.directory(KEY);
    let left_file = dir.join("staging-left.part");
    let left_dir = dir.join("staging-left");
    std::fs::write(&left_file, b"cut").unwrap();
    std::fs::create_dir_all(left_dir.join("x")).unwrap();
    let busy_file = dir.join("staging-busy.part");
    let busy_dir = dir.join("staging-busy");
    std::fs::write(&busy_file, b"arriving").unwrap();
    std::fs::create_dir_all(&busy_dir).unwrap();
    {
        let mut shared = packages.lock();
        shared.staging.insert(busy_file.clone());
        shared.staging.insert(busy_dir.clone());
    }
    assert!(packages.choose(KEY).is_some());
    assert!(!left_file.exists() && !left_dir.exists());
    assert!(busy_file.exists() && busy_dir.exists());
}

/// A download larger than the host takes though its description was not
/// is refused, by the digest its stream described or, when it did not get
/// that far, the one asked for, and not downloaded again on every nudge.
#[test]
fn a_download_that_turns_out_too_large_is_refused() {
    for streamed in [None, Some("d".repeat(64))] {
        let root = tempfile::tempdir().unwrap();
        let (packages, source, running) = staged_and_running(root.path());
        let mut info = source.serve(2, json!({}));
        info.sha256 = "d".repeat(64);
        let split = Split {
            inner: &source,
            described: info,
            download: Err(PackageError::TooLarge(streamed.clone())),
        };
        let downloads = source.downloads();
        for _ in 0..3 {
            assert_eq!(
                block_on(packages.refresh(KEY, &split, Some(&running.info))),
                Ok(Refreshed::Current)
            );
        }
        assert_eq!(source.downloads(), downloads + 1, "{streamed:?}");
        assert_eq!(packages.refused(KEY), vec!["d".repeat(64)], "{streamed:?}");
    }
}

/// Trust material an App's open applies wakes the running package's check
/// when it changed (a newer revocation list), and not when it is the same.
#[test]
fn new_trust_material_wakes_the_running_check_and_the_same_does_not() {
    let root = tempfile::tempdir().unwrap();
    let packages = packages(root.path());
    let keys = Keys::new();
    let woken = |packages: &PlatformUiPackages| {
        block_on(async {
            tokio::time::timeout(
                Duration::from_millis(50),
                packages.trust_changed().notified(),
            )
            .await
            .is_ok()
        })
    };
    packages.apply(KEY, &keys.trust(None)).unwrap();
    assert!(woken(&packages));
    packages.apply(KEY, &keys.trust(None)).unwrap();
    assert!(!woken(&packages));
    packages
        .apply(KEY, &keys.trust(Some(keys.revoke(1, &["00"]))))
        .unwrap();
    assert!(woken(&packages));
}

/// A source that answers nothing: the instance is out of reach.
struct Offline;

impl Source for Offline {
    async fn describe(&self) -> Result<PackageInfo, PackageError> {
        Err(PackageError::Transient("offline".into()))
    }
    async fn download(&self) -> Result<(PackageInfo, Vec<u8>), PackageError> {
        Err(PackageError::Transient("offline".into()))
    }
    async fn runtime_trust(&self) -> Result<RuntimeTrust, String> {
        Err("offline".into())
    }
}

/// A revocation an App's open applied stops the running package even when
/// the instance answers nothing after it; without new material, a check
/// that reaches nothing changes nothing.
#[test]
fn a_revocation_an_app_brought_stops_the_running_package_offline() {
    let root = tempfile::tempdir().unwrap();
    let (packages, source, running) = staged_and_running(root.path());
    let check = || block_on(packages.refresh(KEY, &Offline, Some(&running.info)));
    assert!(check().is_err());
    source.revoke(&running.info.sha256);
    let material = block_on(source.runtime_trust()).unwrap();
    packages.apply(KEY, &material).unwrap();
    assert_eq!(check(), Ok(Refreshed::Revoked));
    assert!(packages.choose(KEY).is_none());
}
