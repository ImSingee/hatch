//! The instance's copy of the platform UI on this device
//! (`docs/platform-ui-host.md`, "The instance's package"): the package that
//! last passed every check, per saved instance, started at once and checked
//! against the instance in the background.
//!
//! Per saved instance (its storage name, [`crate::store::InstanceStore::storage`]),
//! `<packages>/<storage>/` holds each verified package by its SHA-256
//! (`<sha256>.nshpkg`), their assets, `current.json` (the description of the
//! one a start runs) and `refused.json`; `<trust>/<storage>/` is the
//! instance's trust store ([`InstanceTrust`]). The package an engine runs
//! stays on disk while it runs, so a revocation can be checked against it;
//! a start removes the others.

use crate::instance::{MAX_PACKAGE, PackageError};
use crate::trust::{Applied, InstanceTrust, RuntimeTrust, Unverified, write_whole};
use crate::ui_package::{HostTerms, PackageInfo, refusal};
use serde_json::{Value, json};
use sha2::Digest as _;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;
use tokio::sync::watch;

/// The digests a build of the app remembers refusing, per instance.
const REFUSED_KEPT: usize = 8;

/// Where an instance's package and its trust material come from: the
/// instance, with its session ([`crate::instance::Instances`]).
pub trait Source: Sync {
    /// `GetPlatformUiPackage` with `descriptionOnly`.
    fn describe(&self) -> impl Future<Output = Result<PackageInfo, PackageError>> + Send;
    /// The description and the bytes, whole and matching its size and
    /// SHA-256.
    fn download(&self)
    -> impl Future<Output = Result<(PackageInfo, Vec<u8>), PackageError>> + Send;
    /// `GetAppRuntimeTrust`.
    fn runtime_trust(&self) -> impl Future<Output = Result<RuntimeTrust, String>> + Send;
}

/// The instance's package an engine runs: verified, with the description it
/// came with.
pub struct ChosenPackage {
    pub info: PackageInfo,
    pub loaded: nsh_engine::LoadedPackage,
}

impl std::fmt::Debug for ChosenPackage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ChosenPackage")
            .field("version", &self.info.version)
            .field("sha256", &self.info.sha256)
            .finish()
    }
}

impl PartialEq for ChosenPackage {
    fn eq(&self, other: &Self) -> bool {
        self.info == other.info
    }
}

impl Eq for ChosenPackage {}

/// What a background refresh found.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refreshed {
    /// The cached package is what the instance serves.
    Current,
    /// A newer package passed every check; it runs from the next start.
    Staged,
    /// The instance has no package for hosts: the cache was dropped, and
    /// the next start runs the built-in copy.
    Dropped,
    /// The new trust material refuses the package that runs: stop its
    /// engine.
    Revoked,
}

/// An instance's turn to ask for its trust material.
#[derive(Default)]
struct TrustTurn {
    /// How many times the material was asked for.
    requests: AtomicU64,
    /// The last answer, with the number of its request.
    last: tokio::sync::Mutex<Option<(u64, RuntimeTrust)>>,
}

pub struct PlatformUiPackages {
    packages: PathBuf,
    trust: PathBuf,
    terms: HostTerms,
    profile: nsh_package::HostProfile,
    /// This build of the app (`refused.json`'s `hostBuild`, [`host_build`]):
    /// a package one build refused may pass the next one's checks.
    host_build: String,
    /// How long a refresh waits for the description and the trust material.
    budget: Duration,
    /// One file operation at a time (a choice, a check, a staged package),
    /// and what they share.
    lock: Mutex<Shared>,
    /// Each instance's turn to ask for its trust material and apply it.
    trust_turns: Mutex<HashMap<String, Arc<TrustTurn>>>,
    trust_changed: tokio::sync::Notify,
}

/// What the cache keeps in memory, under its lock.
#[derive(Default)]
struct Shared {
    /// Each instance's material as this run last applied it.
    applied: HashMap<String, Applied>,
    /// Instances whose material [`PlatformUiPackages::apply`] changed since
    /// a refresh last checked the running package against it.
    unchecked: HashSet<String>,
    /// How often an instance's material took something back
    /// ([`Applied::revokes_since`]).
    revocations: HashMap<String, watch::Sender<u64>>,
    /// Instances removed this run: nothing is written for them again.
    removed: HashSet<String>,
    /// The staging file and asset directory of each download being
    /// checked: pruning removes every other one, what a crash left.
    staging: HashSet<PathBuf>,
}

impl Shared {
    /// Packages verify against `applied` from now on: what they verified
    /// against before.
    fn hold(&mut self, key: &str, applied: &Applied) -> Option<Applied> {
        let before = self.applied.insert(key.to_owned(), applied.clone());
        if let Some(before) = &before
            && applied.revokes_since(before)
        {
            self.revocations(key).send_modify(|count| *count += 1);
        }
        before
    }

    fn revocations(&mut self, key: &str) -> &watch::Sender<u64> {
        self.revocations.entry(key.to_owned()).or_default()
    }
}

/// Takes a download's staging paths off [`Shared::staging`] when it ends.
struct Staging<'a> {
    packages: &'a PlatformUiPackages,
    paths: [PathBuf; 2],
}

impl Drop for Staging<'_> {
    fn drop(&mut self) {
        let mut shared = self.packages.lock();
        for path in &self.paths {
            shared.staging.remove(path);
        }
    }
}

fn is_digest(text: &str) -> bool {
    text.len() == 64
        && text
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

/// What names one build of the app (`refused.json`'s `hostBuild`): its
/// version and a digest of `parts`, what the build checks packages
/// against (its built-in copy and that copy's grant). The version alone
/// stays the same across builds.
fn host_build(version: &str, parts: &[&[u8]]) -> String {
    let mut digest = sha2::Sha256::new();
    for part in parts {
        digest.update((part.len() as u64).to_be_bytes());
        digest.update(part);
    }
    let hex: String = digest
        .finalize()
        .iter()
        .take(8)
        .map(|b| format!("{b:02x}"))
        .collect();
    format!("{version}+{hex}")
}

/// A storage name as [`crate::store::InstanceStore`] makes them: never a
/// path of its own.
fn is_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 64
        && key
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}

impl PlatformUiPackages {
    pub fn new(
        packages: impl Into<PathBuf>,
        trust: impl Into<PathBuf>,
        terms: HostTerms,
        profile: nsh_package::HostProfile,
        host_version: &str,
        host_parts: &[&[u8]],
        budget: Duration,
    ) -> Self {
        Self {
            packages: packages.into(),
            trust: trust.into(),
            terms,
            profile,
            host_build: host_build(host_version, host_parts),
            budget,
            lock: Mutex::new(Shared::default()),
            trust_turns: Mutex::new(HashMap::new()),
            trust_changed: tokio::sync::Notify::new(),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Shared> {
        self.lock.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn directory(&self, key: &str) -> PathBuf {
        // A name that is not one never reaches outside the cache.
        self.packages
            .join(if is_key(key) { key } else { "invalid" })
    }

    fn file(&self, key: &str, sha256: &str) -> PathBuf {
        self.directory(key).join(format!("{sha256}.nshpkg"))
    }

    fn assets(&self, key: &str) -> PathBuf {
        self.directory(key).join("assets")
    }

    fn current_file(&self, key: &str) -> PathBuf {
        self.directory(key).join("current.json")
    }

    fn refused_file(&self, key: &str) -> PathBuf {
        self.directory(key).join("refused.json")
    }

    fn trust_in(&self, shared: &Shared, key: &str) -> InstanceTrust {
        InstanceTrust::with_applied(
            self.trust.join(if is_key(key) { key } else { "invalid" }),
            shared.applied.get(key).cloned(),
        )
    }

    /// The instance's trust store, shared with its Apps, with the material
    /// this run applied, to verify an App's package
    /// with outside the lock (as [`Self::stage`] does); `None` once the
    /// instance is removed.
    pub fn trust(&self, key: &str) -> Option<InstanceTrust> {
        let shared = self.lock();
        (!shared.removed.contains(key)).then(|| self.trust_in(&shared, key))
    }

    /// Records the build of an App's package [`Self::trust`]'s store
    /// verified, one write at a time with this cache's: refused once the
    /// instance is removed, so nothing is written for it again.
    pub fn accept(&self, key: &str, loaded: &nsh_engine::LoadedPackage) -> Result<(), String> {
        let shared = self.lock();
        if shared.removed.contains(key) {
            return Err("the instance was removed".into());
        }
        self.trust_in(&shared, key).accept(loaded)
    }

    /// Asks for the instance's trust material (`fetch`) and hands it to
    /// `apply`, one caller at a time. Roots carry no sequence: of two
    /// requests under way at once, the older answer could come last and
    /// trust a dropped root again. A caller that waited takes an answer
    /// asked for since it came instead of asking again.
    async fn in_turn<T>(
        &self,
        key: &str,
        fetch: impl Future<Output = Result<RuntimeTrust, String>>,
        apply: impl FnOnce(&RuntimeTrust) -> Result<T, String>,
    ) -> Result<T, String> {
        let turn = self
            .trust_turns
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .entry(key.to_owned())
            .or_default()
            .clone();
        let earlier = turn.requests.load(Ordering::SeqCst);
        let mut last = turn.last.lock().await;
        if let Some((request, material)) = &*last
            && *request > earlier
        {
            return apply(material);
        }
        let request = turn.requests.fetch_add(1, Ordering::SeqCst) + 1;
        let (_, material) = last.insert((request, fetch.await?));
        apply(material)
    }

    /// Asks for the instance's trust material (`fetch`) in its turn and
    /// applies it ([`Self::apply`]).
    pub async fn update_trust(
        &self,
        key: &str,
        fetch: impl Future<Output = Result<RuntimeTrust, String>>,
    ) -> Result<(), String> {
        self.in_turn(key, fetch, |material| self.apply(key, material))
            .await
    }

    /// Applies the instance's trust material as a refresh does: it holds
    /// for the rest of the run even when it cannot be saved. Material that
    /// differs from what this run applied before (a newer list, a dropped
    /// root) wakes [`Self::trust_changed`]'s waiter, so the running package
    /// is checked against it.
    fn apply(&self, key: &str, material: &RuntimeTrust) -> Result<(), String> {
        let mut shared = self.lock();
        if shared.removed.contains(key) {
            return Err("the instance was removed".into());
        }
        let applied = Applied::read(material)?;
        let before = shared.hold(key, &applied);
        if before.is_none_or(|before| !before.same_as(&applied)) {
            shared.unchecked.insert(key.to_owned());
            // A permit: a check under way when it changed runs once more.
            self.trust_changed.notify_one();
        }
        self.trust_in(&shared, key).save(&applied)
    }

    /// Wakes once after [`Self::apply`] changed an instance's material.
    pub fn trust_changed(&self) -> &tokio::sync::Notify {
        &self.trust_changed
    }

    /// How often the instance's material took something back this run, a
    /// newer list or a dropped root: a package that runs may be refused now.
    /// It is counted once packages verify against that material.
    pub fn revocations(&self, key: &str) -> watch::Receiver<u64> {
        self.lock().revocations(key).subscribe()
    }

    /// What this host offers a package (its runtime and parts).
    pub fn profile(&self) -> &nsh_package::HostProfile {
        &self.profile
    }

    // ---- the cache ----

    /// The description of the cached package, if its file is there.
    pub fn cached(&self, key: &str) -> Option<PackageInfo> {
        let text = std::fs::read(self.current_file(key)).ok()?;
        let info = PackageInfo::from_json(&serde_json::from_slice(&text).ok()?)?;
        (is_digest(&info.sha256) && self.file(key, &info.sha256).is_file()).then_some(info)
    }

    /// Drops the cached package: the next start runs the built-in copy. A
    /// package an engine runs keeps its file until the next start.
    pub fn drop_cached(&self, key: &str) {
        let _ = std::fs::remove_file(self.current_file(key));
    }

    /// The package of `sha256` did not start, or failed a check: it is
    /// dropped, and not downloaded again while the instance serves it and
    /// this version of the app runs.
    pub fn refuse(&self, key: &str, sha256: &str) {
        let shared = self.lock();
        if !shared.removed.contains(key) {
            self.refuse_locked(key, sha256);
        }
    }

    fn refuse_locked(&self, key: &str, sha256: &str) {
        if self.cached(key).is_some_and(|info| info.sha256 == sha256) {
            self.drop_cached(key);
        }
        let mut digests = self.refused(key);
        if digests.iter().any(|d| d == sha256) {
            return;
        }
        digests.push(sha256.to_owned());
        let keep = digests.len().saturating_sub(REFUSED_KEPT);
        let record = json!({ "hostBuild": self.host_build, "digests": digests[keep..] });
        if let Err(e) = write_whole(&self.refused_file(key), record.to_string().as_bytes()) {
            log::warn!("hatch: a refused platform UI package was not recorded: {e}");
        }
    }

    /// The digests this build of the app refused for the instance.
    fn refused(&self, key: &str) -> Vec<String> {
        let Ok(text) = std::fs::read(self.refused_file(key)) else {
            return vec![];
        };
        let Ok(record) = serde_json::from_slice::<Value>(&text) else {
            return vec![];
        };
        if record.get("hostBuild").and_then(Value::as_str) != Some(&self.host_build) {
            return vec![];
        }
        record
            .get("digests")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(str::to_owned)
            .collect()
    }

    /// Forgets everything kept for the instance: its packages and its
    /// trust store.
    pub fn remove(&self, key: &str) {
        let mut shared = self.lock();
        shared.removed.insert(key.to_owned());
        shared.applied.remove(key);
        for dir in [self.directory(key), self.trust.join(key)] {
            if is_key(key)
                && let Err(e) = std::fs::remove_dir_all(&dir)
                && e.kind() != std::io::ErrorKind::NotFound
            {
                log::warn!("hatch: {} is deleted at the next start: {e}", dir.display());
            }
        }
    }

    /// Removes every package file but the cached package's, and what
    /// downloads a crash ended left.
    fn prune(&self, shared: &Shared, key: &str) {
        let keep = self.cached(key).map(|info| info.sha256);
        if let Ok(entries) = std::fs::read_dir(self.directory(key)) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().into_owned();
                if let Some(sha) = name.strip_suffix(".nshpkg")
                    && Some(sha) != keep.as_deref()
                {
                    let _ = std::fs::remove_file(entry.path());
                } else if name.starts_with("staging-") && !shared.staging.contains(&entry.path()) {
                    let _ = if entry.path().is_dir() {
                        std::fs::remove_dir_all(entry.path())
                    } else {
                        std::fs::remove_file(entry.path())
                    };
                }
            }
        }
    }

    // ---- checking ----

    /// Opens `bytes` in `trust` and makes checks 3 to 5, writing its
    /// assets under `assets`.
    fn open(
        &self,
        trust: &InstanceTrust,
        assets: &Path,
        info: &PackageInfo,
        bytes: &[u8],
        accepted_builds: bool,
    ) -> Result<nsh_engine::LoadedPackage, Unverified> {
        let loaded = trust.verify(bytes, assets, &self.profile, accepted_builds)?;
        match refusal(
            &loaded.app.id,
            &loaded.app.version,
            info,
            bytes,
            &self.terms,
        ) {
            None => Ok(loaded),
            Some(refused) => Err(Unverified::Refused(refused.to_string())),
        }
    }

    /// The bytes of the package of `info` as they were accepted. A file
    /// that is no longer them (damaged on disk) is no verdict on the
    /// instance's package: it is deleted, the package is no longer the
    /// cached one, and the next refresh downloads it again.
    fn read(&self, key: &str, info: &PackageInfo) -> Option<Vec<u8>> {
        let file = self.file(key, &info.sha256);
        let bytes = std::fs::read(&file).ok()?;
        let digest: String = sha2::Sha256::digest(&bytes)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        if bytes.len() as u64 == info.size && digest == info.sha256 {
            return Some(bytes);
        }
        log::warn!(
            "hatch: the cached platform UI {} is damaged; it is downloaded again",
            info.version
        );
        if self
            .cached(key)
            .is_some_and(|cached| cached.sha256 == info.sha256)
        {
            self.drop_cached(key);
        }
        let _ = std::fs::remove_file(file);
        None
    }

    /// Whether the package `running` stops: refused against the material
    /// applied, or it cannot be checked (its file is gone or damaged, the
    /// store failed), which counts as revoked. One that cannot be checked
    /// is dropped from the cache.
    fn stops(&self, shared: &Shared, key: &str, running: &PackageInfo) -> bool {
        let verdict = self.check(shared, key, running, false);
        if verdict.is_none()
            && self
                .cached(key)
                .is_some_and(|cached| cached.sha256 == running.sha256)
        {
            self.drop_cached(key);
        }
        verdict != Some(true)
    }

    /// Whether the store and checks 3 to 5 still take the package of
    /// `info`; `None` when its file is gone or damaged, or the store could
    /// not be asked.
    fn check(
        &self,
        shared: &Shared,
        key: &str,
        info: &PackageInfo,
        accepted_builds: bool,
    ) -> Option<bool> {
        let bytes = self.read(key, info)?;
        let trust = self.trust_in(shared, key);
        match self.open(&trust, &self.assets(key), info, &bytes, accepted_builds) {
            Ok(_) => Some(true),
            Err(Unverified::Refused(why)) => {
                log::warn!(
                    "hatch: the platform UI package {} is refused: {why}",
                    info.version
                );
                Some(false)
            }
            Err(_) => None,
        }
    }

    // ---- starting ----

    /// What an engine for the instance starts with, without the network:
    /// the cached package if it still passes every check against the last
    /// trust material applied, else `None`, the built-in copy. A cached
    /// package that fails is dropped; one that cannot be checked yet (no
    /// material applied) is kept.
    pub fn choose(&self, key: &str) -> Option<Arc<ChosenPackage>> {
        let shared = self.lock();
        if shared.removed.contains(key) {
            return None;
        }
        self.prune(&shared, key);
        let Some(info) = self.cached(key) else {
            prune_assets(&self.assets(key), &[]);
            return None;
        };
        let bytes = self.read(key, &info)?;
        let trust = self.trust_in(&shared, key);
        match self.open(&trust, &self.assets(key), &info, &bytes, true) {
            Ok(loaded) => {
                prune_assets(&self.assets(key), &[&loaded.assets]);
                Some(Arc::new(ChosenPackage { info, loaded }))
            }
            Err(Unverified::Refused(why)) => {
                log::warn!(
                    "hatch: the cached platform UI {} is refused: {why}",
                    info.version
                );
                self.refuse_locked(key, &info.sha256);
                None
            }
            Err(why) => {
                log::info!("hatch: the cached platform UI waits for trust material: {why}");
                None
            }
        }
    }

    // ---- refreshing ----

    async fn within<T>(
        &self,
        what: &str,
        future: impl Future<Output = Result<T, PackageError>>,
    ) -> Result<T, PackageError> {
        match tokio::time::timeout(self.budget, future).await {
            Ok(answer) => answer,
            Err(_) => Err(PackageError::Transient(format!("{what} took too long"))),
        }
    }

    /// Checks the instance in the background: applies its trust material,
    /// checks the package that runs (`running`, `None` for the built-in
    /// copy) and the cached one against it, and downloads and checks a
    /// package the instance serves that differs from the cached one.
    ///
    /// A revocation of the running package is reported at once, before any
    /// download: the caller stops that engine, and the engine that replaces
    /// it fetches the package the instance re-signed, if any, for its next
    /// start.
    ///
    /// An error when the instance did not answer within the budget, or with
    /// an error that asking again may cure, a failed download included,
    /// unless the trust material it did give revokes the package that runs:
    /// the caller asks again later. A failed download changes nothing; a
    /// package that fails a check is not downloaded again while the
    /// instance serves it.
    pub async fn refresh(
        &self,
        key: &str,
        source: &impl Source,
        running: Option<&PackageInfo>,
    ) -> Result<Refreshed, String> {
        // Material an App's open applied since the last check holds before
        // the instance answers anything: a revocation it brought stops the
        // package that runs, offline too.
        {
            let mut shared = self.lock();
            if shared.unchecked.remove(key)
                && !shared.removed.contains(key)
                && let Some(running) = running
                && self.stops(&shared, key, running)
            {
                return Ok(Refreshed::Revoked);
            }
        }
        // The description first: the instance creates its signing keys on
        // the first package request.
        let mut described = None;
        // A description that fails does not keep the trust material from
        // being applied: the package that runs is checked for revocations
        // first, and the failure reported after.
        let mut describe_failure = None;
        match self.within("the description", source.describe()).await {
            Ok(info) => described = Some(info),
            Err(PackageError::Definite(why)) => {
                log::info!("hatch: the instance serves no platform UI package ({why})");
                // The engine that runs keeps running; the next start runs
                // the built-in copy. A package that runs is still checked
                // against the trust material below.
                {
                    let shared = self.lock();
                    if shared.removed.contains(key) {
                        return Err("the instance was removed".into());
                    }
                    self.drop_cached(key);
                }
                if running.is_none() {
                    return Ok(Refreshed::Dropped);
                }
            }
            Err(why @ (PackageError::Transient(_) | PackageError::TooLarge(_))) => {
                describe_failure = Some(why.to_string())
            }
        }
        // The budget is for the instance's answer, not for the wait for an
        // App's open that asks for the same material first.
        let fetch = async {
            let answer = async {
                let material = source.runtime_trust().await;
                material.map_err(PackageError::Transient)
            };
            let material = self.within("the trust material", answer).await;
            material.map_err(|e| e.to_string())
        };
        let apply = |material: &RuntimeTrust| {
            let mut shared = self.lock();
            if shared.removed.contains(key) {
                return Err("the instance was removed".into());
            }
            // What the instance says holds from now on, even when it cannot
            // be saved: packages are checked against it in memory. Material
            // it cannot read changes nothing, but the package that runs is
            // still checked against what was applied before.
            let saved = Applied::read(material).and_then(|applied| {
                shared.hold(key, &applied);
                self.trust_in(&shared, key).save(&applied)
            });
            shared.unchecked.remove(key);
            // Revocations, checked without the builds accepted since: a
            // newer build accepted after this one started does not stop it.
            // A package that runs and cannot be checked (its file is gone
            // or damaged, the store failed) counts as revoked.
            let revoked = running.is_some_and(|running| self.stops(&shared, key, running));
            let mut cached_refused = false;
            if let Some(cached) = self.cached(key) {
                let passes = if Some(&cached.sha256) == running.map(|r| &r.sha256) {
                    !revoked
                } else {
                    self.check(&shared, key, &cached, true) != Some(false)
                };
                if !passes {
                    self.refuse_locked(key, &cached.sha256);
                    cached_refused = true;
                }
            }
            Ok((saved, revoked, cached_refused))
        };
        let (saved, revoked, cached_refused) = self.in_turn(key, fetch, apply).await?;
        // A revoked package must not keep the session while a replacement
        // downloads.
        if revoked {
            return Ok(Refreshed::Revoked);
        }
        if let Err(why) = saved {
            return Err(format!("the trust material was not saved: {why}"));
        }
        if let Some(why) = describe_failure {
            return Err(why);
        }
        let Some(mut described) = described else {
            return Ok(Refreshed::Dropped);
        };
        if cached_refused {
            // The instance may serve the package re-signed since.
            if let Ok(again) = self.within("the description", source.describe()).await {
                described = again;
            }
        }
        let current = self.cached(key).map(|info| info.sha256);
        if Some(&described.sha256) == current.as_ref()
            || self.refused(key).contains(&described.sha256)
        {
            return Ok(Refreshed::Current);
        }
        // Too large to download: refused like a package that failed a
        // check, so it is not asked for again while the instance serves it.
        if described.size > MAX_PACKAGE as u64 {
            log::warn!(
                "hatch: the platform UI package {} is {} bytes, more than this app takes",
                described.version,
                described.size
            );
            self.refuse(key, &described.sha256);
            return Ok(Refreshed::Current);
        }
        self.stage(key, source, &described.sha256).await
    }

    /// Downloads the instance's package into a staging file, checks it
    /// without recording anything and without the cache's lock (a large
    /// package takes a while, and a start waits for that lock), and only
    /// then accepts its build in the store and makes it the cached package.
    /// `Staged`, `Current` when the package was refused (the cached one
    /// stays), `Dropped` when the instance serves none; an error when
    /// asking again may succeed (the download or a write failed).
    async fn stage(
        &self,
        key: &str,
        source: &impl Source,
        described: &str,
    ) -> Result<Refreshed, String> {
        let removed = || "the instance was removed".to_owned();
        let (info, bytes) = match source.download().await {
            Ok(downloaded) => downloaded,
            Err(PackageError::Definite(_)) => {
                let shared = self.lock();
                if shared.removed.contains(key) {
                    return Err(removed());
                }
                self.drop_cached(key);
                return Ok(Refreshed::Dropped);
            }
            // Larger than described: refused like one described too large,
            // so every nudge does not download it again.
            Err(PackageError::TooLarge(streamed)) => {
                let shared = self.lock();
                if shared.removed.contains(key) {
                    return Err(removed());
                }
                let sha256 = streamed.as_deref().unwrap_or(described);
                log::warn!("hatch: the platform UI package {sha256} is more than this app takes");
                if is_digest(sha256) {
                    self.refuse_locked(key, sha256);
                }
                return Ok(Refreshed::Current);
            }
            Err(PackageError::Transient(why)) => return Err(why),
        };
        if !is_digest(&info.sha256) {
            return Ok(Refreshed::Current);
        }
        // Made and recorded under the lock, so that pruning, which removes
        // what a crash left, never takes them; named so that it never
        // takes them for packages. The assets go with the check: a start
        // writes them again.
        let (trust, staging, assets, _staging) = {
            let mut shared = self.lock();
            if shared.removed.contains(key) {
                return Err(removed());
            }
            let dir = self.directory(key);
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            let staging = tempfile::Builder::new()
                .prefix("staging-")
                .suffix(".part")
                .tempfile_in(&dir)
                .map_err(|e| e.to_string())?;
            let assets = tempfile::Builder::new()
                .prefix("staging-")
                .tempdir_in(&dir)
                .map_err(|e| e.to_string())?;
            let paths = [staging.path().to_owned(), assets.path().to_owned()];
            shared.staging.extend(paths.iter().cloned());
            let trust = self.trust_in(&shared, key);
            (
                trust,
                staging,
                assets,
                Staging {
                    packages: self,
                    paths,
                },
            )
        };
        std::fs::write(staging.path(), &bytes).map_err(|e| e.to_string())?;
        // What the store reads is the staged file, never the bytes in hand.
        let staged = std::fs::read(staging.path()).map_err(|e| e.to_string())?;
        let checked = self.open(&trust, assets.path(), &info, &staged, true);
        let shared = self.lock();
        if shared.removed.contains(key) {
            return Err(removed());
        }
        let loaded = match checked {
            Ok(loaded) => loaded,
            Err(Unverified::Refused(why)) => {
                log::warn!(
                    "hatch: the platform UI package {} is refused: {why}",
                    info.version
                );
                self.refuse_locked(key, &info.sha256);
                return Ok(Refreshed::Current);
            }
            Err(why) => return Err(why.to_string()),
        };
        staging
            .persist(self.file(key, &info.sha256))
            .map_err(|e| e.to_string())?;
        // Records the build: older ones are refused from now on.
        self.trust_in(&shared, key).accept(&loaded)?;
        write_whole(
            &self.current_file(key),
            info.to_json().to_string().as_bytes(),
        )?;
        log::info!(
            "hatch: the platform UI {} runs from the next start",
            info.version
        );
        Ok(Refreshed::Staged)
    }
}

/// Removes every package's assets under `root` but those `kept`. NSH names
/// the directories (`<root>/<app id>/<package identity>/`), and a package's
/// identity is not its file's SHA-256 when the file is compressed: what a
/// verified package says ([`nsh_engine::LoadedPackage::assets`]) counts.
pub(crate) fn prune_assets(root: &Path, kept: &[&Path]) {
    let entries = |dir: &Path| std::fs::read_dir(dir).into_iter().flatten().flatten();
    for app in entries(root) {
        for package in entries(&app.path()).map(|entry| entry.path()) {
            if !kept.iter().any(|assets| assets.starts_with(&package)) {
                let _ = std::fs::remove_dir_all(package);
            }
        }
    }
}

/// [`Source`] for an instance, with its session.
pub struct InstanceSource<'a> {
    pub instances: &'a crate::instance::Instances,
    pub origin: &'a str,
    pub token: &'a str,
}

impl Source for InstanceSource<'_> {
    async fn describe(&self) -> Result<PackageInfo, PackageError> {
        self.instances
            .platform_ui_description(self.origin, self.token)
            .await
    }
    async fn download(&self) -> Result<(PackageInfo, Vec<u8>), PackageError> {
        self.instances
            .platform_ui_package(self.origin, self.token)
            .await
    }
    async fn runtime_trust(&self) -> Result<RuntimeTrust, String> {
        self.instances.runtime_trust(self.origin, self.token).await
    }
}

/// A directory under `root` for each name in `keep`, and none other: what
/// removals left, or a crash.
pub fn sweep(root: &Path, keep: &std::collections::HashSet<&str>) {
    let Ok(entries) = std::fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        if !keep.contains(entry.file_name().to_string_lossy().as_ref())
            && let Err(e) = std::fs::remove_dir_all(entry.path())
            && e.kind() != std::io::ErrorKind::NotFound
        {
            log::warn!("hatch: {} was not deleted: {e}", entry.path().display());
        }
    }
}

#[cfg(test)]
pub(crate) mod tests;
