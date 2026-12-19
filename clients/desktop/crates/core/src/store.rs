//! The instances the user saved and a session for each.
//!
//! The list (origins, users, whether a session ended) is a JSON file in the
//! host's data directory; the session tokens are in the system's credential
//! store ([`Credentials`]: the Keychain on macOS, the Credential Manager on
//! Windows), never on disk beside the list. A token is cached in memory once
//! read, so the store is asked once per run.

use crate::instance::{User, valid_token};
use crate::origin::instance_origin;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

/// Where a token is kept: one secret per instance origin.
pub trait Credentials: Send + Sync {
    fn get(&self, origin: &str) -> Result<Option<String>, String>;
    fn set(&self, origin: &str, token: &str) -> Result<(), String>;
    fn delete(&self, origin: &str) -> Result<(), String>;
}

/// Credentials held in memory: tests, and a profile that must not touch the
/// system's store.
#[derive(Default)]
pub struct MemoryCredentials(Mutex<HashMap<String, String>>);

impl Credentials for MemoryCredentials {
    fn get(&self, origin: &str) -> Result<Option<String>, String> {
        Ok(self.0.lock().unwrap().get(origin).cloned())
    }
    fn set(&self, origin: &str, token: &str) -> Result<(), String> {
        self.0
            .lock()
            .unwrap()
            .insert(origin.to_owned(), token.to_owned());
        Ok(())
    }
    fn delete(&self, origin: &str) -> Result<(), String> {
        self.0.lock().unwrap().remove(origin);
        Ok(())
    }
}

/// One saved instance as the picker lists it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Listed {
    pub origin: String,
    /// The user signed in there, while a session is kept.
    pub user: Option<User>,
    /// The instance refused its last session.
    pub expired: bool,
}

/// A live session the host keeps for an instance.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Session {
    pub origin: String,
    pub token: String,
    pub user: User,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Entry {
    origin: String,
    #[serde(default)]
    user: Option<User>,
    #[serde(default)]
    expired: bool,
    /// Whether a token is in the credential store for it.
    #[serde(default)]
    signed_in: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct Saved {
    #[serde(default)]
    instances: Vec<Entry>,
    #[serde(default)]
    current: Option<String>,
}

const FILE_VERSION: u32 = 1;

#[derive(Serialize, Deserialize)]
struct File {
    version: u32,
    #[serde(flatten)]
    saved: Saved,
}

/// Reads a saved list leniently: an entry it cannot read is left out, so one
/// bad entry does not hide the others; an unknown version reads as empty.
fn read(text: &str) -> Saved {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(text) else {
        return Saved::default();
    };
    if value.get("version").and_then(serde_json::Value::as_u64) != Some(FILE_VERSION as u64) {
        return Saved::default();
    }
    let mut saved = Saved::default();
    for item in value
        .get("instances")
        .and_then(serde_json::Value::as_array)
        .into_iter()
        .flatten()
    {
        let Ok(entry) = serde_json::from_value::<Entry>(item.clone()) else {
            continue;
        };
        let Some(origin) = instance_origin(&entry.origin) else {
            continue;
        };
        if saved.instances.iter().any(|known| known.origin == origin) {
            continue;
        }
        saved.instances.push(Entry { origin, ..entry });
    }
    saved.current = value
        .get("current")
        .and_then(serde_json::Value::as_str)
        .and_then(instance_origin)
        .filter(|current| saved.instances.iter().any(|entry| &entry.origin == current));
    saved
}

/// The saved instances and their sessions.
pub struct InstanceStore {
    path: Option<PathBuf>,
    saved: Saved,
    credentials: Arc<dyn Credentials>,
    /// Tokens read from or written to the credential store this run.
    tokens: HashMap<String, String>,
}

impl InstanceStore {
    /// Loads the list at `path` (`None`: keep it in memory only).
    pub fn load(path: Option<PathBuf>, credentials: Arc<dyn Credentials>) -> Self {
        let saved = path
            .as_deref()
            .and_then(|path| std::fs::read_to_string(path).ok())
            .map(|text| read(&text))
            .unwrap_or_default();
        Self {
            path,
            saved,
            credentials,
            tokens: HashMap::new(),
        }
    }

    fn persist(&self) {
        let Some(path) = &self.path else { return };
        let file = File {
            version: FILE_VERSION,
            saved: self.saved.clone(),
        };
        let text = serde_json::to_vec_pretty(&file).expect("the list serializes");
        if let Err(error) = write_private(path, &text) {
            log::warn!("hatch: the saved instances were not written: {error}");
        }
    }

    fn find(&self, origin: &str) -> Option<&Entry> {
        self.saved
            .instances
            .iter()
            .find(|entry| entry.origin == origin)
    }

    fn find_mut(&mut self, origin: &str) -> Option<&mut Entry> {
        self.saved
            .instances
            .iter_mut()
            .find(|entry| entry.origin == origin)
    }

    /// The token kept for `origin`, read from the credential store once.
    fn token(&mut self, origin: &str) -> Option<String> {
        if let Some(token) = self.tokens.get(origin) {
            return Some(token.clone());
        }
        if !self.find(origin)?.signed_in {
            return None;
        }
        match self.credentials.get(origin) {
            Ok(Some(token)) if valid_token(&token) => {
                self.tokens.insert(origin.to_owned(), token.clone());
                Some(token)
            }
            Ok(_) => None,
            Err(error) => {
                log::warn!("hatch: the session for {origin} could not be read: {error}");
                None
            }
        }
    }

    pub fn contains(&self, origin: &str) -> bool {
        self.find(origin).is_some()
    }

    /// The instance the host ran last.
    pub fn current(&self) -> Option<&str> {
        self.saved.current.as_deref()
    }

    /// Most recently used first.
    pub fn list(&self) -> Vec<Listed> {
        self.saved
            .instances
            .iter()
            .map(|entry| Listed {
                origin: entry.origin.clone(),
                user: if entry.signed_in {
                    entry.user.clone()
                } else {
                    None
                },
                expired: entry.expired,
            })
            .collect()
    }

    pub fn listed(&self, origin: &str) -> Option<Listed> {
        self.list().into_iter().find(|entry| entry.origin == origin)
    }

    /// Saves a new instance, at the top of the list.
    pub fn add(&mut self, origin: &str) -> Listed {
        if self.find(origin).is_none() {
            self.saved.instances.insert(
                0,
                Entry {
                    origin: origin.to_owned(),
                    user: None,
                    expired: false,
                    signed_in: false,
                },
            );
            self.persist();
        }
        self.listed(origin).expect("just saved")
    }

    /// Forgets an instance and its session; whether it was saved. The token
    /// it held is returned so the caller can revoke it first.
    pub fn remove(&mut self, origin: &str) -> bool {
        let Some(index) = self
            .saved
            .instances
            .iter()
            .position(|entry| entry.origin == origin)
        else {
            return false;
        };
        let entry = self.saved.instances.remove(index);
        if entry.signed_in {
            self.drop_token(origin);
        }
        if self.saved.current.as_deref() == Some(origin) {
            self.saved.current = None;
        }
        self.persist();
        true
    }

    /// The session kept for `origin`, while it has not ended.
    pub fn session(&mut self, origin: &str) -> Option<Session> {
        let entry = self.find(origin)?;
        if entry.expired || !entry.signed_in {
            return None;
        }
        let user = entry.user.clone()?;
        let token = self.token(origin)?;
        Some(Session {
            origin: origin.to_owned(),
            token,
            user,
        })
    }

    /// The token kept for `origin`, ended or not: what a removal revokes.
    pub fn any_token(&mut self, origin: &str) -> Option<String> {
        self.token(origin)
    }

    /// Keeps a new session for a saved instance. Returns the token it held
    /// before (to revoke), or an error when the credential store refused it.
    pub fn set_session(
        &mut self,
        origin: &str,
        token: &str,
        user: User,
    ) -> Result<Option<String>, String> {
        if self.find(origin).is_none() {
            return Err("the instance is not saved".into());
        }
        let previous = self.token(origin).filter(|previous| previous != token);
        self.credentials.set(origin, token)?;
        self.tokens.insert(origin.to_owned(), token.to_owned());
        let entry = self.find_mut(origin).expect("checked above");
        entry.user = Some(user);
        entry.expired = false;
        entry.signed_in = true;
        self.persist();
        Ok(previous)
    }

    /// The instance refused `token`: forget it and mark the session ended.
    /// Whether it was the session kept (an older token changes nothing).
    pub fn expire(&mut self, origin: &str, token: &str) -> bool {
        if self.token(origin).as_deref() != Some(token) {
            return false;
        }
        self.drop_token(origin);
        if let Some(entry) = self.find_mut(origin) {
            entry.expired = true;
            entry.signed_in = false;
        }
        self.persist();
        true
    }

    /// Forgets the session after a sign-out; the instance stays saved.
    pub fn forget(&mut self, origin: &str) {
        self.drop_token(origin);
        if let Some(entry) = self.find_mut(origin) {
            entry.user = None;
            entry.expired = false;
            entry.signed_in = false;
        }
        self.persist();
    }

    /// Makes `origin` the current instance, at the top of the list.
    pub fn use_instance(&mut self, origin: &str) {
        let Some(index) = self
            .saved
            .instances
            .iter()
            .position(|entry| entry.origin == origin)
        else {
            return;
        };
        let entry = self.saved.instances.remove(index);
        self.saved.instances.insert(0, entry);
        self.saved.current = Some(origin.to_owned());
        self.persist();
    }

    fn drop_token(&mut self, origin: &str) {
        self.tokens.remove(origin);
        if let Err(error) = self.credentials.delete(origin) {
            log::warn!("hatch: the session for {origin} could not be deleted: {error}");
        }
    }
}

/// Writes `bytes` to `path` through a temporary file in the same directory,
/// readable by the user alone.
pub fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let dir = path.parent().unwrap_or_else(|| Path::new("."));
    std::fs::create_dir_all(dir)?;
    let mut temporary = tempfile::NamedTempFile::new_in(dir)?;
    std::io::Write::write_all(&mut temporary, bytes)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        temporary
            .as_file()
            .set_permissions(std::fs::Permissions::from_mode(0o600))?;
    }
    temporary.as_file().sync_all()?;
    temporary.persist(path).map_err(|error| error.error)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn user(id: &str) -> User {
        User {
            id: id.into(),
            name: "Ada".into(),
            email: None,
        }
    }

    fn store(dir: &Path, credentials: Arc<dyn Credentials>) -> InstanceStore {
        InstanceStore::load(Some(dir.join("instances.json")), credentials)
    }

    #[test]
    fn keeps_tokens_out_of_the_saved_list() {
        let dir = tempfile::tempdir().unwrap();
        let credentials = Arc::new(MemoryCredentials::default());
        let mut saved = store(dir.path(), credentials.clone());
        saved.add("https://a.example.com");
        saved
            .set_session("https://a.example.com", "secret-token", user("u1"))
            .unwrap();
        saved.use_instance("https://a.example.com");
        let text = std::fs::read_to_string(dir.path().join("instances.json")).unwrap();
        assert!(!text.contains("secret-token"));
        assert_eq!(
            credentials.get("https://a.example.com").unwrap().as_deref(),
            Some("secret-token")
        );

        let mut again = store(dir.path(), credentials);
        assert_eq!(again.current(), Some("https://a.example.com"));
        let session = again.session("https://a.example.com").unwrap();
        assert_eq!(session.token, "secret-token");
        assert_eq!(session.user.id, "u1");
    }

    #[test]
    fn lists_most_recent_first_and_once_per_origin() {
        let mut saved = InstanceStore::load(None, Arc::new(MemoryCredentials::default()));
        saved.add("https://a.example.com");
        saved.add("https://b.example.com");
        saved.add("https://a.example.com");
        let origins: Vec<_> = saved.list().into_iter().map(|e| e.origin).collect();
        assert_eq!(origins, ["https://b.example.com", "https://a.example.com"]);
        saved.use_instance("https://a.example.com");
        let origins: Vec<_> = saved.list().into_iter().map(|e| e.origin).collect();
        assert_eq!(origins, ["https://a.example.com", "https://b.example.com"]);
    }

    #[test]
    fn an_expired_session_is_marked_and_its_token_dropped() {
        let credentials = Arc::new(MemoryCredentials::default());
        let mut saved = InstanceStore::load(None, credentials.clone());
        saved.add("https://a.example.com");
        saved
            .set_session("https://a.example.com", "t1", user("u1"))
            .unwrap();
        // An older token refused changes nothing.
        assert!(!saved.expire("https://a.example.com", "t0"));
        assert!(saved.session("https://a.example.com").is_some());
        assert!(saved.expire("https://a.example.com", "t1"));
        assert_eq!(saved.session("https://a.example.com"), None);
        let listed = saved.listed("https://a.example.com").unwrap();
        assert!(listed.expired);
        assert_eq!(listed.user, None);
        assert_eq!(credentials.get("https://a.example.com").unwrap(), None);
    }

    #[test]
    fn a_new_session_replaces_and_returns_the_old_token() {
        let mut saved = InstanceStore::load(None, Arc::new(MemoryCredentials::default()));
        saved.add("https://a.example.com");
        assert_eq!(
            saved
                .set_session("https://a.example.com", "t1", user("u1"))
                .unwrap(),
            None
        );
        assert_eq!(
            saved
                .set_session("https://a.example.com", "t2", user("u1"))
                .unwrap()
                .as_deref(),
            Some("t1")
        );
        assert!(
            saved
                .set_session("https://unknown.example.com", "t", user("u"))
                .is_err()
        );
    }

    #[test]
    fn removing_forgets_the_session_and_the_current_instance() {
        let credentials = Arc::new(MemoryCredentials::default());
        let mut saved = InstanceStore::load(None, credentials.clone());
        saved.add("https://a.example.com");
        saved
            .set_session("https://a.example.com", "t1", user("u1"))
            .unwrap();
        saved.use_instance("https://a.example.com");
        assert!(saved.remove("https://a.example.com"));
        assert!(!saved.remove("https://a.example.com"));
        assert_eq!(saved.current(), None);
        assert_eq!(credentials.get("https://a.example.com").unwrap(), None);
    }

    #[test]
    fn a_damaged_list_keeps_what_it_can_read() {
        let saved = read(
            r#"{"version":1,"current":"https://b.example.com","instances":[
                {"origin":"https://a.example.com"},
                {"origin":"not an origin"},
                {"origin":42},
                {"origin":"https://A.example.com/"},
                {"origin":"https://b.example.com","expired":true}
            ]}"#,
        );
        let origins: Vec<_> = saved.instances.iter().map(|e| e.origin.as_str()).collect();
        assert_eq!(origins, ["https://a.example.com", "https://b.example.com"]);
        assert_eq!(saved.current.as_deref(), Some("https://b.example.com"));
        assert!(read("{").instances.is_empty());
        assert!(
            read(r#"{"version":2,"instances":[{"origin":"https://a.example.com"}]}"#)
                .instances
                .is_empty()
        );
    }
}
