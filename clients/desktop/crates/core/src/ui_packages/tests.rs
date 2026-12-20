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
        nsh_version: "0.10.1".into(),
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

    // Another version of the app checks it afresh.
    let next = PlatformUiPackages {
        host_version: "1.0.1".into(),
        ..packages
    };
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
