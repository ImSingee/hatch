//! The one trust store of a saved instance (`docs/platform-ui-host.md`,
//! "Verifying it"): the roots the instance names, the newest revocation
//! list applied from it (`AppService.GetAppRuntimeTrust`) and the builds
//! accepted. The platform UI's packages verify in it, and later the
//! instance's App packages; the id of the platform UI is the same on every
//! instance, so each saved instance has a store of its own.
//!
//! NSH keeps a store's revocation list and accepted builds
//! (`nsh-trust.json`) but not its roots, so the roots of the last material
//! applied are kept beside them (`roots.json`): a cached package verifies
//! before the network answers, against the last revocation list applied.
//! Verifying records nothing; a build is recorded only by [`InstanceTrust::accept`].

use nsh_package::{PublicKey, Revocations, TrustStore};
use serde::Deserialize;
use std::path::{Path, PathBuf};

/// `AppRuntimeTrust` as the instance answers it (Connect JSON).
#[derive(Debug, Clone, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct RuntimeTrust {
    pub initialized: bool,
    pub roots: Vec<TrustRoot>,
    pub revocations: Option<RuntimeRevocations>,
}

#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TrustRoot {
    pub key_id: String,
    pub public_key: String,
}

#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeRevocations {
    /// The list as the root signed it.
    pub signed: String,
}

/// Why a package could not be verified.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Unverified {
    /// No material was applied yet: the store trusts no root.
    NoRoots,
    /// The store refused it: a bad signature, a release key the root did
    /// not certify for its id or one that is revoked, a revoked package, a
    /// runtime or a part this host lacks, an older build than accepted.
    Refused(String),
    /// The store or the package's assets could not be read or written.
    Failed(String),
}

impl std::fmt::Display for Unverified {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Unverified::NoRoots => f.write_str("no trust material applied yet"),
            Unverified::Refused(why) => write!(f, "refused: {why}"),
            Unverified::Failed(why) => write!(f, "{why}"),
        }
    }
}

const STATE_FILE: &str = "nsh-trust.json";
/// NSH's second copy of it, read when the first is damaged or missing.
const BACKUP_FILE: &str = "nsh-trust.json.bak";
const ROOTS_FILE: &str = "roots.json";

/// The instance's material as this run last applied it: what packages
/// verify against from then on, whether or not it could be saved. A list
/// or a dropped root that failed to save still counts until the app quits.
#[derive(Debug, Clone)]
pub struct Applied {
    roots: Vec<PublicKey>,
    revocations: Option<Revocations>,
    /// The list as signed, to tell a newer one.
    signed: Option<String>,
}

impl Applied {
    /// Reads `material`: its roots, each matching its id, and its list.
    pub fn read(material: &RuntimeTrust) -> Result<Self, String> {
        if !material.initialized || material.roots.is_empty() {
            return Err("the instance has not created its signing keys yet".into());
        }
        let mut roots = Vec::new();
        for root in &material.roots {
            let key = PublicKey::from_base64(&root.public_key).map_err(|e| e.to_string())?;
            if key.id() != root.key_id {
                return Err(format!("root key {} does not match its id", root.key_id));
            }
            roots.push(key);
        }
        let revocations = match &material.revocations {
            Some(list) => Some(Revocations::from_json(&list.signed).map_err(|e| e.to_string())?),
            None => None,
        };
        Ok(Self {
            roots,
            revocations,
            signed: material
                .revocations
                .as_ref()
                .map(|list| list.signed.clone()),
        })
    }

    /// Whether packages verify against `self` as against `other`: the same
    /// roots and the same list.
    pub fn same_as(&self, other: &Self) -> bool {
        let keys = |applied: &Self| {
            let mut keys: Vec<String> = applied.roots.iter().map(PublicKey::to_base64).collect();
            keys.sort();
            keys
        };
        self.signed == other.signed && keys(self) == keys(other)
    }

    /// Whether `self` may refuse a package that `before` took: it has a
    /// newer list, or lacks a root.
    pub fn revokes_since(&self, before: &Self) -> bool {
        let sequence = |applied: &Self| {
            let contents = applied.revocations.as_ref()?.contents().ok()?;
            Some(contents.0)
        };
        sequence(self) > sequence(before)
            || before.roots.iter().any(|root| !self.roots.contains(root))
    }
}

/// An instance's trust store, kept in a directory of its own, with the
/// material this run applied to it. Callers keep to one write at a time.
#[derive(Debug, Clone)]
pub struct InstanceTrust {
    dir: PathBuf,
    applied: Option<Applied>,
}

impl InstanceTrust {
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Self {
            dir: dir.into(),
            applied: None,
        }
    }

    /// The store, verifying against `applied` rather than what was saved.
    pub fn with_applied(dir: impl Into<PathBuf>, applied: Option<Applied>) -> Self {
        Self {
            dir: dir.into(),
            applied,
        }
    }

    fn roots_file(&self) -> PathBuf {
        self.dir.join(ROOTS_FILE)
    }

    /// The roots packages verify against: those applied this run, else
    /// those of the last material saved.
    fn roots(&self) -> Vec<PublicKey> {
        if let Some(applied) = &self.applied {
            return applied.roots.clone();
        }
        let Ok(text) = std::fs::read_to_string(self.roots_file()) else {
            return vec![];
        };
        let keys: Vec<String> = serde_json::from_str(&text).unwrap_or_default();
        keys.iter()
            .filter_map(|key| PublicKey::from_base64(key).ok())
            .collect()
    }

    /// Whether material was applied: a package can be verified.
    pub fn has_roots(&self) -> bool {
        !self.roots().is_empty()
    }

    /// Brings the saved store up to the instance's material: its roots,
    /// and its revocation list when it is newer than the one saved.
    pub fn apply(&self, material: &RuntimeTrust) -> Result<(), String> {
        self.save(&Applied::read(material)?)
    }

    /// Saves `applied`: the list when newer, then the roots.
    pub fn save(&self, applied: &Applied) -> Result<(), String> {
        let mut store = self.open_saved()?;
        for root in &applied.roots {
            store.add_root(*root);
        }
        if let Some(list) = &applied.revocations {
            match store.update_revocations(list.clone()) {
                Ok(_) | Err(nsh_package::Error::StaleRevocations { .. }) => {}
                Err(error) => return Err(error.to_string()),
            }
        }
        let keys: Vec<String> = applied.roots.iter().map(PublicKey::to_base64).collect();
        write_whole(
            &self.roots_file(),
            &serde_json::to_vec(&keys).expect("JSON"),
        )
    }

    /// The saved store. One whose state cannot be read as a store (the file
    /// and NSH's second copy both damaged) starts again empty, which the phone hosts do not do:
    /// the instance's material is applied to it again, and the builds it
    /// had accepted are forgotten, so a rollback is refused again only from
    /// the next build accepted. A file that cannot be read at all fails.
    fn open_saved(&self) -> Result<TrustStore, String> {
        match TrustStore::open(&self.dir) {
            Ok(store) => Ok(store),
            Err(error) => {
                let state = self.dir.join(STATE_FILE);
                std::fs::read(&state).map_err(|_| error.to_string())?;
                log::warn!(
                    "hatch: the trust store {} is unreadable ({error}); it starts again",
                    self.dir.display()
                );
                std::fs::remove_file(&state).map_err(|e| e.to_string())?;
                match std::fs::remove_file(self.dir.join(BACKUP_FILE)) {
                    Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                        return Err(e.to_string());
                    }
                    _ => {}
                }
                TrustStore::open(&self.dir).map_err(|e| e.to_string())
            }
        }
    }

    /// A copy of the store to verify in, which no check writes to: its
    /// roots ([`Self::roots`]), the saved revocations and the list applied
    /// this run, and the builds accepted unless `accepted_builds` is false
    /// (so a package that runs is not refused because a newer build was
    /// accepted after it started). The copy goes with the directory.
    fn store(&self, accepted_builds: bool) -> Result<(TrustStore, tempfile::TempDir), Unverified> {
        let roots = self.roots();
        if roots.is_empty() {
            return Err(Unverified::NoRoots);
        }
        let failed = |e: &dyn std::fmt::Display| Unverified::Failed(e.to_string());
        let copy = tempfile::tempdir().map_err(|e| failed(&e))?;
        // Both copies NSH keeps, so that it picks here the one it picks for
        // the saved store.
        for name in [STATE_FILE, BACKUP_FILE] {
            let saved = match std::fs::read(self.dir.join(name)) {
                Ok(saved) => saved,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                // What it holds is unknown: nothing verifies.
                Err(e) => return Err(failed(&e)),
            };
            let saved = match serde_json::from_slice::<serde_json::Value>(&saved) {
                Ok(mut state) => {
                    if !accepted_builds && let Some(object) = state.as_object_mut() {
                        object.insert("builds".into(), serde_json::json!({}));
                    }
                    state.to_string().into_bytes()
                }
                // Damaged: NSH passes it over for the other copy.
                Err(_) => saved,
            };
            std::fs::write(copy.path().join(name), saved).map_err(|e| failed(&e))?;
        }
        // With both damaged, what the store revokes is unknown: nothing
        // verifies until the instance's material is applied again, which
        // starts the store again (`open_saved`).
        let mut store = TrustStore::open(copy.path()).map_err(|e| failed(&e))?;
        for root in roots {
            store.add_root(root);
        }
        if let Some(list) = self.applied.as_ref().and_then(|a| a.revocations.clone()) {
            // Older than the saved one: the saved one stays.
            let _ = store.update_revocations(list);
        }
        Ok((store, copy))
    }

    /// Verifies `bytes` for a host that offers `host` and writes its assets
    /// under `assets_root`, recording nothing ([`nsh_engine::verify_package`]).
    pub fn verify(
        &self,
        bytes: &[u8],
        assets_root: &Path,
        host: &nsh_package::HostProfile,
        accepted_builds: bool,
    ) -> Result<nsh_engine::LoadedPackage, Unverified> {
        let (store, _copy) = self.store(accepted_builds)?;
        nsh_engine::verify_package(&store, bytes, assets_root, host).map_err(|why| {
            // Whether the package is at fault (its signature, its build, what
            // it needs of the host, what NSH reads of it), or the host could
            // not write its assets: asking again cures only the latter.
            let refused = match store.verify(bytes, nsh_engine::BYTECODE_VERSION) {
                Err(_) => true,
                Ok(verified) => {
                    host.check(&verified.requirements).is_err()
                        || nsh_engine::Bundle::from_package(&verified).is_err()
                }
            };
            if refused {
                Unverified::Refused(why)
            } else {
                Unverified::Failed(why)
            }
        })
    }

    /// The package in `bytes` if the store takes it still, whatever builds
    /// it accepted since: for one that runs. Nothing is written.
    pub fn takes_still(&self, bytes: &[u8]) -> Result<nsh_package::VerifiedPackage, Unverified> {
        let (store, _copy) = self.store(false)?;
        store
            .verify(bytes, nsh_engine::BYTECODE_VERSION)
            .map_err(|why| Unverified::Refused(why.to_string()))
    }

    /// Records the build of a package [`InstanceTrust::verify`] passed:
    /// older builds of it are refused from now on.
    pub fn accept(&self, package: &nsh_engine::LoadedPackage) -> Result<(), String> {
        let mut store = self.open_saved()?;
        for root in self.roots() {
            store.add_root(root);
        }
        if let Some(list) = self.applied.as_ref().and_then(|a| a.revocations.clone()) {
            let _ = store.update_revocations(list);
        }
        nsh_engine::accept_package(&mut store, package)
    }

    /// Forgets the store and everything kept with it.
    pub fn remove(&self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// Writes `bytes` to `path` whole: to a file beside it, then renamed.
pub(crate) fn write_whole(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let dir = path.parent().ok_or("no directory")?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let mut file = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    std::io::Write::write_all(&mut file, bytes).map_err(|e| e.to_string())?;
    file.persist(path).map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use nsh_package::{App, Certificate, Contents, SecretKey, certify, revoke};

    /// An instance's keys, as the platform makes them.
    pub struct Keys {
        pub root: SecretKey,
        pub release: SecretKey,
        pub certificate: Certificate,
    }

    impl Keys {
        pub fn new() -> Keys {
            let root = SecretKey::generate().unwrap();
            let release = SecretKey::generate().unwrap();
            let certificate = certify(
                &root,
                &release.public(),
                &["dev.hatch.app.*".to_owned()],
                0,
                u64::MAX / 2,
            );
            Keys {
                root,
                release,
                certificate,
            }
        }

        pub fn trust(&self, revocations: Option<Revocations>) -> RuntimeTrust {
            let root = self.root.public();
            RuntimeTrust {
                initialized: true,
                roots: vec![TrustRoot {
                    key_id: root.id(),
                    public_key: root.to_base64(),
                }],
                revocations: revocations.map(|list| RuntimeRevocations {
                    signed: list.to_json(),
                }),
            }
        }

        /// A package of `id` at `build`, as `nsh publish` lays one out and
        /// the instance signs it.
        pub fn package(
            &self,
            id: &str,
            version: &str,
            build: u64,
            capabilities: serde_json::Value,
        ) -> Vec<u8> {
            nsh_package::build(
                &Contents::new(
                    App {
                        id: id.into(),
                        name: "Hatch".into(),
                        version: version.into(),
                        build,
                    },
                    "globalThis.started = true;",
                )
                .capabilities(capabilities)
                .asset("icons/leaf.txt", b"leaf".to_vec()),
                &self.release,
                &self.certificate,
            )
            .unwrap()
        }

        /// Has `stub` serve native App `id`, live as its build `build`.
        pub fn serve_app(&self, stub: &crate::test_server::StubInstance, id: &str, build: u64) {
            use crate::instance::connect_envelope;
            use crate::test_server::Reply;
            use base64::Engine as _;
            use serde_json::json;
            use sha2::Digest as _;
            let nsh_id = crate::apps::nsh_app_id(id);
            let package = self.package(&nsh_id, "1", build, json!({}));
            let sha256: String = sha2::Sha256::digest(&package)
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect();
            let rpc = |method: &str| format!("POST /api/rpc/hatch.platform.v1.AppService/{method}");
            let app = json!({ "resource": { "view": {
                "id": id, "slug": id, "name": id, "currentDeploymentId": format!("d{build}"),
                "frontend": { "runtime": "native", "packageBuild": build },
            } } });
            stub.route(&rpc("GetApp"), Reply::json(200, app));
            let root = &self.trust(None).roots[0];
            let trust = json!({ "trust": { "initialized": true, "roots": [
                { "keyId": root.key_id, "publicKey": root.public_key },
            ] } });
            stub.route(&rpc("GetAppRuntimeTrust"), Reply::json(200, trust));
            let mut stream = connect_envelope(&json!({ "package": {
                "appId": id, "deploymentId": format!("d{build}"), "build": build,
                "nshAppId": nsh_id, "sha256": sha256, "size": package.len(),
            } }));
            let chunk = base64::engine::general_purpose::STANDARD.encode(&package);
            stream.extend(connect_envelope(&json!({ "chunk": chunk })));
            stub.route(
                &rpc("GetAppPackage"),
                Reply::bytes(200, "application/connect+json", stream),
            );
        }

        /// A revocation list of `sequence` naming `packages` (SHA-256s).
        pub fn revoke(&self, sequence: u64, packages: &[&str]) -> Revocations {
            revoke(
                &self.root,
                sequence,
                &[],
                &packages.iter().map(|p| (*p).to_owned()).collect::<Vec<_>>(),
            )
        }
    }

    pub fn host_profile() -> nsh_package::HostProfile {
        nsh_package::HostProfile::new(nsh_package::RUNTIME_VERSION)
    }

    const ID: &str = "dev.hatch.app.platform-ui";

    #[test]
    fn verifies_only_against_material_applied_and_records_builds_on_accept() {
        let keys = Keys::new();
        let dir = tempfile::tempdir().unwrap();
        let trust = InstanceTrust::new(dir.path().join("trust"));
        let assets = dir.path().join("assets");
        let three = keys.package(ID, "1", 3, serde_json::json!({}));
        assert_eq!(
            trust.verify(&three, &assets, &host_profile(), true).err(),
            Some(Unverified::NoRoots)
        );
        trust.apply(&keys.trust(None)).unwrap();
        let loaded = trust
            .verify(&three, &assets, &host_profile(), true)
            .unwrap();
        assert_eq!(loaded.app.build, 3);
        assert_eq!(
            std::fs::read(loaded.assets.join("icons/leaf.txt")).unwrap(),
            b"leaf"
        );
        // Verifying recorded nothing: an older build still verifies.
        let two = keys.package(ID, "1", 2, serde_json::json!({}));
        assert!(trust.verify(&two, &assets, &host_profile(), true).is_ok());
        trust.accept(&loaded).unwrap();
        // The roots and the build persist: a new value reads them.
        let again = InstanceTrust::new(dir.path().join("trust"));
        assert!(matches!(
            again.verify(&two, &assets, &host_profile(), true),
            Err(Unverified::Refused(_))
        ));
        // A store copy without the builds still takes it.
        assert!(again.verify(&two, &assets, &host_profile(), false).is_ok());
        // Another root's package is refused.
        let other = Keys::new().package(ID, "1", 4, serde_json::json!({}));
        assert!(matches!(
            again.verify(&other, &assets, &host_profile(), true),
            Err(Unverified::Refused(_))
        ));
    }

    #[test]
    fn a_revocation_list_refuses_the_package_it_names_with_or_without_builds() {
        let keys = Keys::new();
        let dir = tempfile::tempdir().unwrap();
        let trust = InstanceTrust::new(dir.path().join("trust"));
        let assets = dir.path().join("assets");
        let bytes = keys.package(ID, "1", 1, serde_json::json!({}));
        trust.apply(&keys.trust(None)).unwrap();
        let loaded = trust
            .verify(&bytes, &assets, &host_profile(), true)
            .unwrap();
        let digest = loaded.receipt.sha256.clone();
        trust
            .apply(&keys.trust(Some(keys.revoke(1, &[&digest]))))
            .unwrap();
        for builds in [true, false] {
            assert!(matches!(
                trust.verify(&bytes, &assets, &host_profile(), builds),
                Err(Unverified::Refused(_))
            ));
        }
        // An older list does not undo it.
        trust
            .apply(&keys.trust(Some(keys.revoke(0, &[]))))
            .unwrap_or(());
        assert!(
            trust
                .verify(&bytes, &assets, &host_profile(), true)
                .is_err()
        );
    }

    /// After the platform rotates its release key and revokes the old one,
    /// the same build signed with the new key runs and the old copy does not.
    #[test]
    fn packages_of_a_revoked_key_are_refused_and_re_signed_ones_taken() {
        let keys = Keys::new();
        let dir = tempfile::tempdir().unwrap();
        let trust = InstanceTrust::new(dir.path().join("trust"));
        let assets = dir.path().join("assets");
        let old = keys.package(ID, "1", 4, serde_json::json!({}));
        trust.apply(&keys.trust(None)).unwrap();
        let verify = |bytes: &[u8]| trust.verify(bytes, &assets, &host_profile(), true);
        trust.accept(&verify(&old).unwrap()).unwrap();

        let old_key = keys.release.public().id();
        let release = SecretKey::generate().unwrap();
        let apps = ["dev.hatch.app.*".to_owned()];
        let certificate = certify(&keys.root, &release.public(), &apps, 0, u64::MAX / 2);
        let rotated = Keys {
            root: keys.root,
            release,
            certificate,
        };
        let list = revoke(&rotated.root, 2, &[old_key], &[]);
        trust.apply(&rotated.trust(Some(list))).unwrap();
        assert!(matches!(verify(&old), Err(Unverified::Refused(_))));
        let signed_again = rotated.package(ID, "1", 4, serde_json::json!({}));
        assert_eq!(verify(&signed_again).unwrap().app.build, 4);
    }

    #[test]
    fn a_revocation_list_signed_elsewhere_is_not_applied() {
        let keys = Keys::new();
        let dir = tempfile::tempdir().unwrap();
        let trust = InstanceTrust::new(dir.path());
        let forged = revoke(&Keys::new().root, 5, &[], &[]);
        assert!(trust.apply(&keys.trust(Some(forged))).is_err());
        assert!(!trust.has_roots());
    }

    /// Whatever part changed: what the App runs, what the package says of
    /// itself (no file's hash covers that) or the signature.
    #[test]
    fn a_package_changed_after_signing_is_refused() {
        let keys = Keys::new();
        let dir = tempfile::tempdir().unwrap();
        let trust = InstanceTrust::new(dir.path().join("trust"));
        trust.apply(&keys.trust(None)).unwrap();
        let signed = keys.package(ID, "1", 1, serde_json::json!({}));
        let assets = dir.path().join("assets");
        let verify = |bytes: &[u8]| trust.verify(bytes, &assets, &host_profile(), true);
        assert!(verify(&signed).is_ok());
        let at = |part: &[u8]| signed.windows(part.len()).position(|w| w == part).unwrap();
        for (part, byte) in [
            ("source", at(b"globalThis.started")),
            ("name", at(b"\"Hatch\"") + 1),
            ("signature", signed.len() - 1),
        ] {
            let mut changed = signed.clone();
            changed[byte] ^= 1;
            let refused = matches!(verify(&changed), Err(Unverified::Refused(_)));
            assert!(refused, "a changed {part}");
        }
    }

    /// A package NSH 0.7.0 built and signed (`fixtures/README.md`): a
    /// deployment made before an NSH upgrade needs no new build. Its
    /// bytecode is for an older engine, so its source runs.
    #[test]
    fn a_package_an_earlier_nsh_built_still_runs() {
        let dir = tempfile::tempdir().unwrap();
        let trust = InstanceTrust::new(dir.path().join("trust"));
        let root = TrustRoot {
            key_id: "2996295b6e41bf73".into(),
            public_key: include_str!("fixtures/nsh-0.7.0-root.pub").trim().into(),
        };
        let material = RuntimeTrust {
            initialized: true,
            roots: vec![root],
            revocations: None,
        };
        trust.apply(&material).unwrap();
        let package = include_bytes!("fixtures/nsh-0.7.0.nshpkg");
        let assets = dir.path().join("assets");
        let loaded = trust
            .verify(package, &assets, &host_profile(), true)
            .unwrap();
        assert_eq!(loaded.app.id, crate::apps::nsh_app_id("legacy"));
        assert_eq!(loaded.app.build, 1);
        assert!(matches!(
            &loaded.bundle.code,
            nsh_engine::BundleCode::Source(source) if source.contains("nsh:rt")
        ));
        trust.accept(&loaded).unwrap();
    }
}
