//! The signed packages of one instance's native Apps, as iOS keeps them
//! (`AppPackages.swift`): verified in the instance's one trust store (the
//! one its platform UI's packages use, [`PlatformUiPackages::trust`])
//! after its trust material was applied, and cached by App and build under
//! `<root>/<App id>/<build>.nshpkg`. Only the live build of an App is kept,
//! and a build too large for this app is remembered there, so opening it
//! again does not download it again.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, Weak};

use super::{AppDescription, AppPackageInfo, OpenFailure, Runtime, is_app_id, nsh_app_id};
use crate::instance::{Instances, MAX_PACKAGE, PackageError};
use crate::trust::{RuntimeTrust, Unverified};
use crate::ui_packages::{PlatformUiPackages, prune_assets};

/// Where an App's package and its description come from.
pub trait AppSource: Send + Sync {
    fn describe(
        &self,
        app_id: &str,
    ) -> impl Future<Output = Result<AppDescription, OpenFailure>> + Send;
    fn runtime_trust(&self) -> impl Future<Output = Result<RuntimeTrust, String>> + Send;
    /// The live package, whole and matching its description's digest.
    fn download(
        &self,
        app_id: &str,
    ) -> impl Future<Output = Result<(AppPackageInfo, Vec<u8>), DownloadFailure>> + Send;
}

/// Why an App's package did not arrive.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DownloadFailure {
    /// Its description says it is larger than [`MAX_PACKAGE`]:
    /// downloading that build again would end the same way.
    TooLarge(Box<AppPackageInfo>),
    Failed(OpenFailure),
}

impl<E: Into<OpenFailure>> From<E> for DownloadFailure {
    fn from(why: E) -> Self {
        Self::Failed(why.into())
    }
}

/// The build of an App whose package was too large, in the App's directory:
/// it is refused again without a download while the limit is the same.
#[derive(serde::Serialize, serde::Deserialize)]
struct TooLarge {
    build: u64,
    limit: usize,
}

const TOO_LARGE: &str = "too-large.json";

impl TooLarge {
    fn record(dir: &Path, build: u64) {
        let record = Self {
            build,
            limit: MAX_PACKAGE,
        };
        let bytes = serde_json::to_vec(&record).expect("a record serializes");
        if let Err(why) = crate::trust::write_whole(&dir.join(TOO_LARGE), &bytes) {
            log::warn!("hatch: a refused package was not recorded: {why}");
        }
    }

    fn refuses(dir: &Path, build: u64) -> bool {
        std::fs::read(dir.join(TOO_LARGE))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Self>(&bytes).ok())
            .is_some_and(|refused| refused.build == build && refused.limit == MAX_PACKAGE)
    }
}

fn too_large() -> OpenFailure {
    PackageError::TooLarge(None).into()
}

/// A package opened in the trust store, and the deployment it came from.
pub struct Opened {
    pub loaded: nsh_engine::LoadedPackage,
    pub app: AppDescription,
    pub in_use: InUse,
    pub running: RunningPackage,
    /// [`AppPackages::revocations`] as the package was about to be verified.
    pub revocations: u64,
}

/// An App's package as a session runs it, to check it again when the
/// instance takes something back ([`AppPackages::revoked`]).
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct RunningPackage {
    app_id: String,
    build: u64,
    /// Its identity in revocation lists. The instance may sign a build again,
    /// which makes it another package.
    sha256: String,
}

impl RunningPackage {
    fn of(app_id: &str, loaded: &nsh_engine::LoadedPackage) -> Self {
        Self {
            app_id: app_id.to_owned(),
            build: loaded.app.build,
            sha256: loaded.receipt.sha256.clone(),
        }
    }
}

/// The assets of a package an engine runs: no later open of the App deletes
/// them while this is held.
#[derive(Clone)]
pub struct InUse {
    _assets: Arc<PathBuf>,
}

pub struct AppPackages {
    root: PathBuf,
    /// The instance's storage name: its trust store's.
    key: String,
    ui: Arc<PlatformUiPackages>,
    /// One load per App at a time: a load prunes the App's directory.
    turns: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    /// The assets engines run with ([`InUse`]).
    running: Mutex<Vec<Weak<PathBuf>>>,
}

fn unavailable(why: impl std::fmt::Display) -> OpenFailure {
    OpenFailure::new(OpenFailure::PACKAGE_UNAVAILABLE, why.to_string())
}

impl AppPackages {
    pub fn new(root: impl Into<PathBuf>, key: &str, ui: Arc<PlatformUiPackages>) -> Self {
        Self {
            root: root.into(),
            key: key.to_owned(),
            ui,
            turns: Mutex::new(HashMap::new()),
            running: Mutex::new(Vec::new()),
        }
    }

    /// `package`, verified from `file`, is about to run: it stays with
    /// those that run, and the App's others go.
    fn use_only(&self, dir: &Path, file: &Path, package: &nsh_engine::LoadedPackage) -> InUse {
        let assets = Arc::new(package.assets.clone());
        let running: Vec<Arc<PathBuf>> = {
            let mut running = self.running.lock().unwrap_or_else(|e| e.into_inner());
            running.retain(|assets| assets.strong_count() > 0);
            running.push(Arc::downgrade(&assets));
            running.iter().filter_map(Weak::upgrade).collect()
        };
        prune(dir, file, &running);
        InUse { _assets: assets }
    }

    fn turn(&self, app_id: &str) -> Arc<tokio::sync::Mutex<()>> {
        self.turns
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .entry(app_id.to_owned())
            .or_default()
            .clone()
    }

    /// The live package of App `app_id` (described by `GetApp` as `app`),
    /// opened in the trust store, and the description of the deployment it
    /// came from. The id is the one the caller asked for: a description of
    /// another App, an id that is not a plain one or a package signed for
    /// another NSH app id never opens.
    pub async fn open(
        &self,
        app_id: &str,
        app: &AppDescription,
        source: &impl AppSource,
    ) -> Result<Opened, OpenFailure> {
        // The id names a directory of the cache: it is checked before any
        // path is made of it.
        if !is_app_id(app_id) || app.app_id != app_id {
            return Err(OpenFailure::new(
                OpenFailure::NOT_FOUND,
                "The instance described another App.",
            ));
        }
        // A newer revocation list applies before any package opens. Before
        // the App's turn, so that a Desk opening many of an App's widgets
        // at once shares the answer rather than asking for each in turn.
        self.ui
            .update_trust(&self.key, source.runtime_trust())
            .await
            .map_err(unavailable)?;
        let turn = self.turn(app_id);
        let _turn = turn.lock().await;
        let revocations = *self.revocations().borrow();
        let dir = self.root.join(app_id);
        if app
            .package_build
            .is_some_and(|build| TooLarge::refuses(&dir, build))
        {
            return Err(too_large());
        }
        let expected = nsh_app_id(app_id);
        // A cached package the store refuses now (its key was revoked, a
        // newer build was accepted, the file was damaged) is replaced by
        // the live one, once.
        if let Some(build) = app.package_build {
            let cached = dir.join(format!("{build}.nshpkg"));
            if let Ok(bytes) = std::fs::read(&cached) {
                match self.verify(&dir, &bytes, &expected) {
                    Ok(loaded) => {
                        // The first time it was verified may have failed
                        // for now, with other builds still beside it.
                        let in_use = self.use_only(&dir, &cached, &loaded);
                        return Ok(Opened {
                            running: RunningPackage::of(app_id, &loaded),
                            loaded,
                            app: app.clone(),
                            in_use,
                            revocations,
                        });
                    }
                    Err(why) => {
                        log::info!(
                            "hatch: the cached package of {app_id} is downloaded again: {why}"
                        );
                        let _ = std::fs::remove_file(&cached);
                    }
                }
            }
        }
        let (info, bytes) = match source.download(app_id).await {
            Ok((info, bytes)) => (info, Some(bytes)),
            Err(DownloadFailure::TooLarge(info)) => (*info, None),
            Err(DownloadFailure::Failed(why)) => return Err(why),
        };
        if info.app_id != app_id || info.nsh_app_id != expected {
            return Err(OpenFailure::refused(&format!(
                "the instance sent the package of {}",
                info.nsh_app_id
            )));
        }
        // Only now: another App's build says nothing about this one's.
        let Some(bytes) = bytes else {
            TooLarge::record(&dir, info.build);
            return Err(too_large());
        };
        // The package is the live one: describe that deployment.
        let live = if app.deployment_id.as_deref() == Some(info.deployment_id.as_str()) {
            app.clone()
        } else {
            let live = source.describe(app_id).await?;
            if live.app_id != app_id
                || live.deployment_id.as_deref() != Some(info.deployment_id.as_str())
            {
                return Err(unavailable("The App changed while it opened. Try again."));
            }
            // Archived, or without a native frontend, since the first.
            if live.runtime()? != Runtime::Native {
                return Err(unavailable("The App changed while it opened. Try again."));
            }
            live
        };
        let file = self.keep(&dir, info.build, &bytes).map_err(unavailable)?;
        // What the store reads is the kept file, never the bytes in hand.
        let kept = std::fs::read(&file).map_err(unavailable)?;
        match self.verify(&dir, &kept, &expected) {
            Ok(loaded) => {
                let in_use = self.use_only(&dir, &file, &loaded);
                Ok(Opened {
                    running: RunningPackage::of(app_id, &loaded),
                    loaded,
                    app: live,
                    in_use,
                    revocations,
                })
            }
            Err(Unverified::Refused(why)) => {
                let _ = std::fs::remove_file(&file);
                Err(OpenFailure::refused(&why))
            }
            Err(why) => Err(unavailable(why)),
        }
    }

    /// [`PlatformUiPackages::revocations`] of this instance.
    pub fn revocations(&self) -> tokio::sync::watch::Receiver<u64> {
        self.ui.revocations(&self.key)
    }

    /// Whether the trust store, as it stands on this device, refuses the
    /// package a session runs. The builds accepted since do not count. One
    /// that cannot be checked counts as revoked, as the platform UI's does:
    /// its file went with a newer build or was replaced by one signed again,
    /// or the store failed. Reads and verifies the file at once.
    pub fn revoked(&self, running: &RunningPackage) -> bool {
        let RunningPackage {
            app_id,
            build,
            sha256,
        } = running;
        let file = self.root.join(app_id).join(format!("{build}.nshpkg"));
        let checked = match (std::fs::read(file), self.ui.trust(&self.key)) {
            (Ok(bytes), Some(trust)) => trust.takes_still(&bytes).map_err(|why| why.to_string()),
            (Err(why), _) => Err(why.to_string()),
            (_, None) => Err("the instance was removed".into()),
        };
        match checked {
            Ok(package) if package.sha256 == *sha256 => return false,
            Ok(_) => log::info!("hatch: build {build} of {app_id} was signed again"),
            Err(why) => log::info!("hatch: build {build} of {app_id} may not run: {why}"),
        }
        true
    }

    /// Writes the package of `build` beside the App's others.
    fn keep(&self, dir: &Path, build: u64, bytes: &[u8]) -> Result<PathBuf, String> {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        let named = dir.join(format!("{build}.nshpkg"));
        crate::trust::write_whole(&named, bytes)?;
        Ok(named)
    }

    /// Verifies `bytes` as App `expected`'s package and records its build.
    fn verify(
        &self,
        dir: &Path,
        bytes: &[u8],
        expected: &str,
    ) -> Result<nsh_engine::LoadedPackage, Unverified> {
        // Verified outside the cache's lock (a package may be large); only
        // the build's record is written under it.
        let trust = self
            .ui
            .trust(&self.key)
            .ok_or_else(|| Unverified::Failed("the instance was removed".into()))?;
        let loaded = trust.verify(bytes, &dir.join("assets"), self.ui.profile(), true)?;
        // A package signed for another App (or the platform UI) would run
        // with this App's scope.
        if loaded.app.id != expected {
            return Err(Unverified::Refused(format!(
                "package signed for `{}`, not `{expected}`",
                loaded.app.id
            )));
        }
        self.ui
            .accept(&self.key, &loaded)
            .map_err(Unverified::Failed)?;
        Ok(loaded)
    }
}

/// Leaves package `file` as the App's only one in `dir`, and the assets that
/// are `running` (its own among them), once the package passed: one the
/// store refuses costs no build cached before it. The App and its widgets
/// open apart, so an engine may still run another build.
fn prune(dir: &Path, file: &Path, running: &[Arc<PathBuf>]) {
    let entries = std::fs::read_dir(dir).into_iter().flatten().flatten();
    for old in entries.map(|entry| entry.path()) {
        if old != file && old.is_file() {
            let _ = std::fs::remove_file(old);
        }
    }
    let running: Vec<&Path> = running.iter().map(|assets| assets.as_path()).collect();
    prune_assets(&dir.join("assets"), &running);
}

/// [`AppSource`] for an instance, with its session.
pub struct InstanceAppSource<'a> {
    pub instances: &'a Instances,
    pub origin: &'a str,
    pub token: &'a str,
}

impl AppSource for InstanceAppSource<'_> {
    async fn describe(&self, app_id: &str) -> Result<AppDescription, OpenFailure> {
        describe(self.instances, self.origin, self.token, app_id).await
    }
    async fn runtime_trust(&self) -> Result<RuntimeTrust, String> {
        self.instances.runtime_trust(self.origin, self.token).await
    }
    async fn download(&self, app_id: &str) -> Result<(AppPackageInfo, Vec<u8>), DownloadFailure> {
        self.instances
            .app_package(self.origin, self.token, app_id)
            .await
    }
}

/// `AppService.GetApp`, read as [`AppDescription`].
pub async fn describe(
    instances: &Instances,
    origin: &str,
    token: &str,
    app_id: &str,
) -> Result<AppDescription, OpenFailure> {
    let answer = instances
        .unary(
            origin,
            token,
            "AppService/GetApp",
            &serde_json::json!({ "id": app_id }),
        )
        .await
        .map_err(OpenFailure::describing)?;
    AppDescription::read(&answer)
        .ok_or_else(|| OpenFailure::new(OpenFailure::PACKAGE_UNAVAILABLE, "GetApp named no App."))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::instance::PackageError;
    use crate::trust::tests::{Keys, host_profile};
    use crate::ui_grant::Grant;
    use crate::ui_package::{HostTerms, PackageInfo};
    use serde_json::json;
    use sha2::Digest as _;

    const APP: &str = "app1";

    struct Fake {
        keys: Keys,
        package: Mutex<(Vec<u8>, u64)>,
        downloads: Mutex<u32>,
        deployment: String,
        archived: bool,
        /// The package is larger than this app takes: the App it is of.
        too_large: Mutex<Option<&'static str>>,
        /// How often the trust material was asked for.
        trusted: Mutex<u32>,
    }

    impl AppSource for Fake {
        async fn describe(&self, _: &str) -> Result<AppDescription, OpenFailure> {
            Ok(AppDescription {
                archived: self.archived,
                ..description(Some(&self.deployment), None)
            })
        }
        async fn runtime_trust(&self) -> Result<RuntimeTrust, String> {
            *self.trusted.lock().unwrap() += 1;
            tokio::task::yield_now().await;
            Ok(self.keys.trust(None))
        }
        async fn download(
            &self,
            app_id: &str,
        ) -> Result<(AppPackageInfo, Vec<u8>), DownloadFailure> {
            *self.downloads.lock().unwrap() += 1;
            let (bytes, build) = self.package.lock().unwrap().clone();
            let too_large = *self.too_large.lock().unwrap();
            let app_id = too_large.unwrap_or(app_id);
            let info = AppPackageInfo {
                app_id: app_id.into(),
                deployment_id: self.deployment.clone(),
                build,
                nsh_app_id: nsh_app_id(app_id),
                sha256: sha2::Sha256::digest(&bytes)
                    .iter()
                    .map(|b| format!("{b:02x}"))
                    .collect(),
                size: bytes.len() as u64,
            };
            match too_large {
                Some(_) => Err(DownloadFailure::TooLarge(Box::new(info))),
                None => Ok((info, bytes)),
            }
        }
    }

    fn description(deployment: Option<&str>, build: Option<u64>) -> AppDescription {
        AppDescription {
            app_id: APP.into(),
            runtime: Some("native".into()),
            deployment_id: deployment.map(str::to_owned),
            package_build: build,
            ..AppDescription::default()
        }
    }

    fn cache(dir: &Path) -> AppPackages {
        let ui = PlatformUiPackages::new(
            dir.join("platform-ui"),
            dir.join("trust"),
            HostTerms {
                majors: 1..=1,
                grant: Grant::from_json(b"{}").unwrap(),
            },
            host_profile(),
            "1.0.0",
            &[b"a built-in copy"],
            std::time::Duration::from_secs(5),
        );
        AppPackages::new(dir.join("apps"), "inst", Arc::new(ui))
    }

    fn block<F: Future>(future: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap()
            .block_on(future)
    }

    #[test]
    fn a_package_opens_only_as_its_own_app_and_is_kept_by_build() {
        let dir = tempfile::tempdir().unwrap();
        let packages = cache(dir.path());
        let keys = Keys::new();
        let package = (keys.package(&nsh_app_id(APP), "1", 4, json!({})), 4);
        let fake = Fake {
            keys,
            package: Mutex::new(package),
            downloads: Mutex::new(0),
            deployment: "d1".into(),
            archived: false,
            too_large: Mutex::new(None),
            trusted: Mutex::new(0),
        };
        let opened = block(packages.open(APP, &description(Some("d1"), Some(4)), &fake)).unwrap();
        assert_eq!(opened.loaded.app.build, 4);
        assert!(dir.path().join("apps/app1/4.nshpkg").exists());
        // Opening again reads the cached build.
        block(packages.open(APP, &description(Some("d1"), Some(4)), &fake)).unwrap();
        assert_eq!(*fake.downloads.lock().unwrap(), 1);
        // A damaged cached file is downloaded again, not refused.
        std::fs::write(dir.path().join("apps/app1/4.nshpkg"), b"broken").unwrap();
        block(packages.open(APP, &description(Some("d1"), Some(4)), &fake)).unwrap();
        assert_eq!(*fake.downloads.lock().unwrap(), 2);
        // A package signed for another App never opens as this one.
        *fake.package.lock().unwrap() =
            (fake.keys.package(&nsh_app_id("app2"), "1", 5, json!({})), 5);
        let refused = block(packages.open(APP, &description(Some("d1"), Some(5)), &fake))
            .err()
            .unwrap();
        assert_eq!(refused.code, OpenFailure::UNTRUSTED_PACKAGE);
        // It costs no build cached before it.
        assert!(dir.path().join("apps/app1/4.nshpkg").exists());
        assert!(!dir.path().join("apps/app1/5.nshpkg").exists());
        // Nor does an older build than one accepted.
        *fake.package.lock().unwrap() = (fake.keys.package(&nsh_app_id(APP), "1", 3, json!({})), 3);
        let older = block(packages.open(APP, &description(Some("d1"), Some(3)), &fake))
            .err()
            .unwrap();
        assert_eq!(older.code, OpenFailure::INCOMPATIBLE_PACKAGE);
        // A description of another App opens nothing.
        let other = AppDescription {
            app_id: "app2".into(),
            ..description(Some("d1"), Some(4))
        };
        assert_eq!(
            block(packages.open(APP, &other, &fake)).err().unwrap().code,
            OpenFailure::NOT_FOUND
        );
    }

    /// An instance whose keys an App's open and a refresh of the platform
    /// UI both ask for: the open's answer, from before the instance
    /// replaced its root, is on its way until `released`.
    struct Slow {
        old: Keys,
        new: Keys,
        asked: tokio::sync::Notify,
        released: tokio::sync::Notify,
    }

    impl AppSource for Slow {
        async fn describe(&self, _: &str) -> Result<AppDescription, OpenFailure> {
            Err(unavailable("no answer"))
        }
        async fn runtime_trust(&self) -> Result<RuntimeTrust, String> {
            self.asked.notify_one();
            self.released.notified().await;
            Ok(self.old.trust(None))
        }
        async fn download(&self, _: &str) -> Result<(AppPackageInfo, Vec<u8>), DownloadFailure> {
            Err(DownloadFailure::Failed(unavailable("no answer")))
        }
    }

    impl crate::ui_packages::Source for Slow {
        async fn describe(&self) -> Result<PackageInfo, PackageError> {
            Err(PackageError::Transient("no answer".into()))
        }
        async fn download(&self) -> Result<(PackageInfo, Vec<u8>), PackageError> {
            Err(PackageError::Transient("no answer".into()))
        }
        async fn runtime_trust(&self) -> Result<RuntimeTrust, String> {
            Ok(self.new.trust(None))
        }
    }

    /// Roots carry no sequence, so an answer from before the instance
    /// replaced one, applied after a newer answer, would trust the old root
    /// again.
    #[test]
    fn trust_asked_for_first_is_never_applied_over_a_newer_answer() {
        let dir = tempfile::tempdir().unwrap();
        let packages = cache(dir.path());
        let slow = Slow {
            old: Keys::new(),
            new: Keys::new(),
            asked: tokio::sync::Notify::new(),
            released: tokio::sync::Notify::new(),
        };
        let app = description(Some("d1"), Some(4));
        tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap()
            .block_on(async {
                let refresh = async {
                    slow.asked.notified().await;
                    let mut refresh = std::pin::pin!(packages.ui.refresh("inst", &slow, None));
                    // As far as it gets while the older answer is out.
                    let wait = std::time::Duration::from_millis(50);
                    let done = tokio::time::timeout(wait, &mut refresh).await.is_ok();
                    slow.released.notify_one();
                    if !done {
                        let _ = refresh.await;
                    }
                };
                let _ = tokio::join!(packages.open(APP, &app, &slow), refresh);
            });
        let trust = packages.ui.trust("inst").unwrap();
        let opens = |keys: &Keys| {
            let package = keys.package(&nsh_app_id(APP), "1", 4, json!({}));
            trust
                .verify(&package, &dir.path().join("assets"), &host_profile(), true)
                .is_ok()
        };
        assert!(opens(&slow.new));
        assert!(!opens(&slow.old));
    }

    /// Callers that wait for a request under way share the next answer: many
    /// opens at once cost two requests. One that fails is asked for again.
    #[test]
    fn callers_that_waited_share_an_answer_asked_for_since_they_came() {
        let dir = tempfile::tempdir().unwrap();
        let packages = cache(dir.path());
        let material = Keys::new().trust(None);
        let requests = std::cell::Cell::new(0);
        let ask = |fails: bool| {
            let (requests, material) = (&requests, &material);
            packages.ui.update_trust("inst", async move {
                requests.set(requests.get() + 1);
                tokio::task::yield_now().await;
                if fails {
                    return Err("no answer".into());
                }
                Ok(material.clone())
            })
        };
        tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap()
            .block_on(async {
                let asked = tokio::join!(ask(false), ask(false), ask(false), ask(false));
                assert_eq!(asked, (Ok(()), Ok(()), Ok(()), Ok(())));
                assert_eq!(requests.replace(0), 2);
                ask(false).await.unwrap();
                assert_eq!(
                    requests.replace(0),
                    1,
                    "an answer from before is not enough"
                );
                let asked = tokio::join!(ask(true), ask(true), ask(false), ask(false));
                assert_eq!((asked.2, asked.3), (Ok(()), Ok(())));
                assert!(asked.0.is_err() && asked.1.is_err());
                assert_eq!(requests.get(), 3);
            });
    }

    /// A build too large for this app is refused again without a download;
    /// a newer one is tried, and once it passed only it is kept.
    #[test]
    fn a_package_too_large_is_downloaded_once_and_one_that_passed_prunes_the_rest() {
        let dir = tempfile::tempdir().unwrap();
        let packages = cache(dir.path());
        let keys = Keys::new();
        let package = |build| (keys.package(&nsh_app_id(APP), "1", build, json!({})), build);
        let (first, last) = (package(4), package(6));
        let fake = Fake {
            keys,
            package: Mutex::new(first),
            downloads: Mutex::new(0),
            deployment: "d1".into(),
            archived: false,
            too_large: Mutex::new(None),
            trusted: Mutex::new(0),
        };
        let open = |build| block(packages.open(APP, &description(Some("d1"), Some(build)), &fake));
        let old = open(4).unwrap().loaded.assets;
        fake.package.lock().unwrap().1 = 5;
        // Another App's description refuses nothing of this one.
        *fake.too_large.lock().unwrap() = Some("app2");
        assert!(open(5).is_err());
        assert!(!dir.path().join("apps/app1").join(TOO_LARGE).exists());
        *fake.too_large.lock().unwrap() = Some(APP);
        for _ in 0..2 {
            assert_eq!(
                open(5).err().unwrap().code,
                OpenFailure::INCOMPATIBLE_PACKAGE
            );
            assert_eq!(*fake.downloads.lock().unwrap(), 3);
        }
        // The build before it still opens, and nothing it needs was lost.
        assert!(old.exists());
        // One left from a check that failed for now goes with it.
        let stale = dir.path().join("apps/app1/3.nshpkg");
        std::fs::write(&stale, b"old").unwrap();
        open(4).unwrap();
        assert_eq!(*fake.downloads.lock().unwrap(), 3);
        assert!(!stale.exists());

        *fake.package.lock().unwrap() = last;
        *fake.too_large.lock().unwrap() = None;
        let new = open(6).unwrap().loaded.assets;
        assert!(new.exists() && !old.exists());
        let mut kept: Vec<_> = std::fs::read_dir(dir.path().join("apps/app1"))
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        kept.sort();
        assert_eq!(kept, ["6.nshpkg", "assets"]);
    }

    /// A Desk opens many widgets of one App at once, and beside the App:
    /// they share the trust material asked for since they came, and a build
    /// an engine still runs keeps its assets as a newer one opens.
    #[test]
    fn opens_at_once_share_the_trust_request_and_a_running_build_keeps_its_assets() {
        let dir = tempfile::tempdir().unwrap();
        let packages = cache(dir.path());
        let keys = Keys::new();
        let package = |build| (keys.package(&nsh_app_id(APP), "1", build, json!({})), build);
        let (first, second) = (package(4), package(5));
        let fake = Fake {
            keys,
            package: Mutex::new(first),
            downloads: Mutex::new(0),
            deployment: "d1".into(),
            archived: false,
            too_large: Mutex::new(None),
            trusted: Mutex::new(0),
        };
        let four = description(Some("d1"), Some(4));
        let open = || packages.open(APP, &four, &fake);
        let (one, two, three, _) = block(async { tokio::join!(open(), open(), open(), open()) });
        assert_eq!(*fake.trusted.lock().unwrap(), 2);
        assert_eq!(*fake.downloads.lock().unwrap(), 1);
        drop((two, three));

        let running = one.unwrap();
        *fake.package.lock().unwrap() = second;
        let five = description(Some("d1"), Some(5));
        let open = || block(packages.open(APP, &five, &fake)).unwrap();
        let newer = open();
        assert!(running.loaded.assets.exists() && newer.loaded.assets.exists());
        let old = running.loaded.assets.clone();
        drop(running);
        open();
        assert!(!old.exists() && newer.loaded.assets.exists());
    }

    /// An App redeployed and archived while its package downloads does not
    /// open: the description that counts is the package's deployment's.
    #[test]
    fn an_app_archived_while_it_opens_is_not_deployed() {
        let dir = tempfile::tempdir().unwrap();
        let packages = cache(dir.path());
        let keys = Keys::new();
        let package = (keys.package(&nsh_app_id(APP), "1", 4, json!({})), 4);
        let mut fake = Fake {
            keys,
            package: Mutex::new(package),
            downloads: Mutex::new(0),
            deployment: "d2".into(),
            archived: true,
            too_large: Mutex::new(None),
            trusted: Mutex::new(0),
        };
        let open = |fake: &Fake| {
            block(packages.open(APP, &description(Some("d1"), Some(3)), fake))
                .map(|opened| opened.app.deployment_id)
                .map_err(|why| why.code)
        };
        assert_eq!(open(&fake), Err(OpenFailure::NOT_DEPLOYED));
        fake.archived = false;
        assert_eq!(open(&fake), Ok(Some("d2".into())));
    }

    /// Answers of the instance that say nothing about the App never read
    /// as one that is gone, and a package the host will not take is
    /// incompatible, not an outage.
    #[test]
    fn what_the_instance_answers_maps_to_the_contracts_codes() {
        use crate::instance::{MAX_PACKAGE, connect_envelope};
        use crate::test_server::{Reply, StubInstance};
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let stub = StubInstance::start();
        let instances = Instances::new("HatchDesktopTest/0");
        let origin = stub.origin();
        let source = InstanceAppSource {
            instances: &instances,
            origin: &origin,
            token: "sample-token",
        };
        let get_app = "POST /api/rpc/hatch.platform.v1.AppService/GetApp";
        let app = br#"{"resource":{"view":{"id":"app1"}}}"#.to_vec();
        let whole = Reply::bytes(200, "application/json", app);
        // An App with much in its description opens like any other.
        let long =
            json!({ "resource": { "view": { "id": "app1" } }, "notes": "n".repeat(4 << 20) });
        for (reply, expected) in [
            (whole.clone(), None),
            (Reply::json(200, long), None),
            (whole.cut_short(), Some(OpenFailure::PACKAGE_UNAVAILABLE)),
            (
                Reply::bytes(200, "application/json", b"<html>".to_vec()),
                Some(OpenFailure::PACKAGE_UNAVAILABLE),
            ),
            // An App is gone only when the instance says so.
            (
                Reply::json(404, json!({ "code": "not_found" })),
                Some(OpenFailure::NOT_FOUND),
            ),
            (
                Reply::bytes(404, "text/html", b"<html>".to_vec()),
                Some(OpenFailure::PACKAGE_UNAVAILABLE),
            ),
            (
                Reply::json(200, json!({})),
                Some(OpenFailure::PACKAGE_UNAVAILABLE),
            ),
        ] {
            stub.route(get_app, reply);
            assert_eq!(
                runtime
                    .block_on(source.describe(APP))
                    .err()
                    .map(|why| why.code),
                expected
            );
        }
        let described = connect_envelope(&json!({ "package": {
            "appId": APP,
            "deploymentId": "d1",
            "build": 4,
            "nshAppId": nsh_app_id(APP),
            "sha256": "0".repeat(64),
            "size": MAX_PACKAGE + 1,
        }}));
        // Refused by its description: the bytes, still coming, are not
        // waited for.
        stub.route(
            "POST /api/rpc/hatch.platform.v1.AppService/GetAppPackage",
            Reply::bytes(200, "application/connect+json", described).endless(),
        );
        let Err(DownloadFailure::TooLarge(info)) = runtime.block_on(source.download(APP)) else {
            panic!("a package its description says is too large");
        };
        assert_eq!((info.app_id.as_str(), info.build), (APP, 4));
        // A refused session is told from any other failure.
        for (status, refused) in [(401, true), (503, false)] {
            stub.route(
                "POST /api/rpc/hatch.platform.v1.AppService/GetAppPackage",
                Reply::json(status, json!({})),
            );
            let Err(DownloadFailure::Failed(why)) = runtime.block_on(source.download(APP)) else {
                panic!("a failure to ask again");
            };
            assert_eq!(why.code, OpenFailure::PACKAGE_UNAVAILABLE);
            assert_eq!(why.session_refused, refused);
        }
        // What is no whole answer is none of the instance's.
        let frame = |flags: u8, body: &[u8]| {
            let mut bytes = vec![flags, 0, 0, 0, body.len() as u8];
            bytes.extend_from_slice(body);
            Reply::bytes(200, "application/connect+json", bytes)
        };
        let said = br#"{"error":{"code":"internal"}}"#;
        for (what, reply, unreachable) in [
            ("unreadable", frame(0, &[0xff]), true),
            ("cut short", frame(0, b"{}").cut_short(), true),
            ("no package", frame(0, b"{}"), true),
            ("its own error", frame(2, said), false),
        ] {
            stub.route(
                "POST /api/rpc/hatch.platform.v1.AppService/GetAppPackage",
                reply,
            );
            let Err(DownloadFailure::Failed(why)) = runtime.block_on(source.download(APP)) else {
                panic!("{what} is a failure");
            };
            assert_eq!(why.unreachable, unreachable, "{what}");
        }
    }
}
