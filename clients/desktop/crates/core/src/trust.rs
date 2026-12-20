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
const ROOTS_FILE: &str = "roots.json";

/// An instance's trust store, kept in a directory of its own. Callers keep
/// to one operation at a time.
#[derive(Debug, Clone)]
pub struct InstanceTrust {
    dir: PathBuf,
}

impl InstanceTrust {
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Self { dir: dir.into() }
    }

    fn roots_file(&self) -> PathBuf {
        self.dir.join(ROOTS_FILE)
    }

    /// The roots of the last material applied.
    fn saved_roots(&self) -> Vec<PublicKey> {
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
        !self.saved_roots().is_empty()
    }

    /// Brings the store up to the instance's material: its roots, and its
    /// revocation list when it is newer than the one applied.
    pub fn apply(&self, material: &RuntimeTrust) -> Result<(), String> {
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
        let mut store = TrustStore::open(&self.dir).map_err(|e| e.to_string())?;
        for root in &roots {
            store.add_root(*root);
        }
        if let Some(revocations) = &material.revocations {
            let list = Revocations::from_json(&revocations.signed).map_err(|e| e.to_string())?;
            match store.update_revocations(list) {
                Ok(_) | Err(nsh_package::Error::StaleRevocations { .. }) => {}
                Err(error) => return Err(error.to_string()),
            }
        }
        let keys: Vec<String> = roots.iter().map(PublicKey::to_base64).collect();
        write_whole(
            &self.roots_file(),
            &serde_json::to_vec(&keys).expect("JSON"),
        )
    }

    /// The store with its saved roots. Without `accepted_builds` it is a
    /// copy that keeps the revocations but not the builds accepted, so a
    /// package that runs is not refused because a newer build was accepted
    /// after it started; the copy is thrown away with `_copy`.
    fn store(
        &self,
        accepted_builds: bool,
    ) -> Result<(TrustStore, Option<tempfile::TempDir>), Unverified> {
        let roots = self.saved_roots();
        if roots.is_empty() {
            return Err(Unverified::NoRoots);
        }
        let failed = |e: &dyn std::fmt::Display| Unverified::Failed(e.to_string());
        let (mut store, copy) = if accepted_builds {
            (TrustStore::open(&self.dir).map_err(|e| failed(&e))?, None)
        } else {
            let copy = tempfile::tempdir().map_err(|e| failed(&e))?;
            if let Ok(saved) = std::fs::read(self.dir.join(STATE_FILE)) {
                let mut state: serde_json::Value =
                    serde_json::from_slice(&saved).map_err(|e| failed(&e))?;
                if let Some(object) = state.as_object_mut() {
                    object.insert("builds".into(), serde_json::json!({}));
                }
                std::fs::write(copy.path().join(STATE_FILE), state.to_string())
                    .map_err(|e| failed(&e))?;
            }
            (
                TrustStore::open(copy.path()).map_err(|e| failed(&e))?,
                Some(copy),
            )
        };
        for root in roots {
            store.add_root(root);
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

    /// Records the build of a package [`InstanceTrust::verify`] passed:
    /// older builds of it are refused from now on.
    pub fn accept(&self, package: &nsh_engine::LoadedPackage) -> Result<(), String> {
        let (mut store, _) = self.store(true).map_err(|e| e.to_string())?;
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
}
