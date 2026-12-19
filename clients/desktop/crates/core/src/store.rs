//! The instances the user saved and a session for each.
//!
//! The list (origins, users, whether a session ended) is a JSON file in the
//! host's data directory; the session tokens are in the system's credential
//! store ([`Credentials`]: the Keychain on macOS, the Credential Manager on
//! Windows), never on disk beside the list. A token is cached in memory once
//! read, so the store is asked once per run.
//!
//! The list names each session by a fingerprint of its token (SHA-256), and
//! a token is used only beside the entry that names it: a list written
//! before a later sign-in, or by another copy of the host, never pairs one
//! user with another's token. A change is written to the list before it
//! takes effect, so a write that fails changes nothing; ending a session
//! takes effect at once, and holds if either the list or the credential
//! store took it.

use crate::instance::{User, valid_token};
use crate::origin::instance_origin;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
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
    /// The fingerprint of that token ([`fingerprint`]).
    #[serde(default)]
    token_hash: Option<String>,
}

/// What the list keeps to know a token by: its SHA-256, in hex.
fn fingerprint(token: &str) -> String {
    Sha256::digest(token.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// A session [`InstanceStore::forget`] ended, to put back with
/// [`InstanceStore::restore`] when ending it did not hold.
pub struct Forgotten {
    origin: String,
    session: Option<Session>,
    /// Whether the list or the credential store took it.
    pub held: bool,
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
    /// The list in memory differs from the file: a write failed.
    dirty: bool,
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
            dirty: false,
        }
    }

    fn write(&self, saved: &Saved) -> Result<(), String> {
        let Some(path) = &self.path else {
            return Ok(());
        };
        let file = File {
            version: FILE_VERSION,
            saved: saved.clone(),
        };
        let text = serde_json::to_vec_pretty(&file).expect("the list serializes");
        write_private(path, &text)
            .map_err(|error| format!("the saved instances were not written: {error}"))
    }

    /// Writes `saved`, then makes it the list; a failed write changes
    /// nothing.
    fn commit(&mut self, saved: Saved) -> Result<(), String> {
        self.write(&saved)?;
        self.saved = saved;
        self.dirty = false;
        Ok(())
    }

    /// Makes `saved` the list, then writes it; a failed write is tried
    /// again with the next change, or [`Self::flush`].
    fn commit_anyway(&mut self, saved: Saved) -> Result<(), String> {
        self.saved = saved;
        let written = self.write(&self.saved);
        self.dirty = written.is_err();
        if let Err(error) = &written {
            log::warn!("hatch: {error}");
        }
        written
    }

    /// Writes the list again if a write failed.
    pub fn flush(&mut self) {
        if self.dirty {
            let _ = self.commit_anyway(self.saved.clone());
        }
    }

    /// The list with `origin`'s entry changed by `change`.
    fn changed(&self, origin: &str, change: impl FnOnce(&mut Entry)) -> Saved {
        let mut saved = self.saved.clone();
        if let Some(entry) = saved.instances.iter_mut().find(|e| e.origin == origin) {
            change(entry);
        }
        saved
    }

    fn find(&self, origin: &str) -> Option<&Entry> {
        self.saved
            .instances
            .iter()
            .find(|entry| entry.origin == origin)
    }

    /// The token kept for `origin`, read from the credential store once: the
    /// one its entry names, never another.
    fn token(&mut self, origin: &str) -> Option<String> {
        if let Some(token) = self.tokens.get(origin) {
            return Some(token.clone());
        }
        let entry = self.find(origin)?;
        if !entry.signed_in {
            return None;
        }
        let named = entry.token_hash.clone()?;
        match self.credentials.get(origin) {
            Ok(Some(token)) if valid_token(&token) && fingerprint(&token) == named => {
                self.tokens.insert(origin.to_owned(), token.clone());
                Some(token)
            }
            Ok(Some(_)) => {
                log::warn!("hatch: the session kept for {origin} is not the one its entry names");
                None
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
    pub fn add(&mut self, origin: &str) -> Result<Listed, String> {
        if self.find(origin).is_none() {
            let mut saved = self.saved.clone();
            saved.instances.insert(
                0,
                Entry {
                    origin: origin.to_owned(),
                    user: None,
                    expired: false,
                    signed_in: false,
                    token_hash: None,
                },
            );
            self.commit(saved)?;
        }
        Ok(self.listed(origin).expect("just saved"))
    }

    /// Forgets an instance and its session; whether it was saved. Gone
    /// from the list first: its token, left in the credential store if
    /// that refuses, is then named by no entry.
    pub fn remove(&mut self, origin: &str) -> Result<bool, String> {
        if self.find(origin).is_none() {
            return Ok(false);
        }
        let mut saved = self.saved.clone();
        saved.instances.retain(|entry| entry.origin != origin);
        if saved.current.as_deref() == Some(origin) {
            saved.current = None;
        }
        self.commit(saved)?;
        let _ = self.drop_token(origin);
        Ok(true)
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
    /// before (to revoke), or an error when the credential store or the
    /// list refused it: then the session before it stays as it was.
    pub fn set_session(
        &mut self,
        origin: &str,
        token: &str,
        user: User,
    ) -> Result<Option<String>, String> {
        self.keep_session(origin, token, user, false)
    }

    /// [`Self::set_session`], making the instance the current one in the
    /// same write: a sign-in.
    pub fn sign_in(
        &mut self,
        origin: &str,
        token: &str,
        user: User,
    ) -> Result<Option<String>, String> {
        self.keep_session(origin, token, user, true)
    }

    fn keep_session(
        &mut self,
        origin: &str,
        token: &str,
        user: User,
        current: bool,
    ) -> Result<Option<String>, String> {
        if self.find(origin).is_none() {
            return Err("the instance is not saved".into());
        }
        let before = self.token(origin);
        // The credential first: until the list names it, the token is used
        // by nothing.
        self.credentials.set(origin, token)?;
        let mut saved = self.changed(origin, |entry| {
            entry.user = Some(user);
            entry.expired = false;
            entry.signed_in = true;
            entry.token_hash = Some(fingerprint(token));
        });
        if current {
            make_current(&mut saved, origin);
        }
        if let Err(failure) = self.commit(saved) {
            // The list still names the token before: put it back.
            let undone = match &before {
                Some(before) => self.credentials.set(origin, before),
                None => self.credentials.delete(origin),
            };
            if let Err(error) = undone {
                log::warn!("hatch: the session for {origin} could not be put back: {error}");
            }
            return Err(failure);
        }
        self.tokens.insert(origin.to_owned(), token.to_owned());
        Ok(before.filter(|before| before != token))
    }

    /// Ends `origin`'s session at once, marked by `mark`; whether the list
    /// or the credential store took it.
    fn retire(&mut self, origin: &str, mark: impl FnOnce(&mut Entry)) -> bool {
        self.tokens.remove(origin);
        let saved = self.changed(origin, |entry| {
            entry.signed_in = false;
            entry.token_hash = None;
            mark(entry);
        });
        let listed = self.commit_anyway(saved).is_ok();
        let deleted = self.drop_token(origin).is_ok();
        listed || deleted
    }

    /// The instance refused `token`: forget it and mark the session ended.
    /// Whether it was the session kept (an older token changes nothing).
    /// A token the instance refuses is of no use kept, so ending it here
    /// is not reported further.
    pub fn expire(&mut self, origin: &str, token: &str) -> bool {
        if self.token(origin).as_deref() != Some(token) {
            return false;
        }
        self.retire(origin, |entry| entry.expired = true);
        true
    }

    /// Forgets the session after a sign-out; the instance stays saved.
    pub fn forget(&mut self, origin: &str) -> Forgotten {
        let session = self.session(origin);
        let held = self.retire(origin, |entry| {
            entry.user = None;
            entry.expired = false;
        });
        Forgotten {
            origin: origin.to_owned(),
            session,
            held,
        }
    }

    /// Puts back a session [`Self::forget`] ended that did not hold: the
    /// list and the credential store still have it. Nothing changes if the
    /// instance was signed in to again, or removed, since.
    pub fn restore(&mut self, forgotten: Forgotten) {
        let Some(session) = forgotten.session else {
            return;
        };
        let origin = forgotten.origin;
        if self.find(&origin).is_none_or(|entry| entry.signed_in) {
            return;
        }
        let saved = self.changed(&origin, |entry| {
            entry.user = Some(session.user);
            entry.signed_in = true;
            entry.token_hash = Some(fingerprint(&session.token));
        });
        let _ = self.commit_anyway(saved);
        self.tokens.insert(origin, session.token);
    }

    /// Makes `origin` the current instance, at the top of the list; an
    /// error, and nothing changed, when the list cannot be written.
    pub fn use_instance(&mut self, origin: &str) -> Result<(), String> {
        let mut saved = self.saved.clone();
        if make_current(&mut saved, origin) {
            self.commit(saved)?;
        }
        Ok(())
    }

    fn drop_token(&mut self, origin: &str) -> Result<(), String> {
        self.tokens.remove(origin);
        self.credentials.delete(origin).inspect_err(|error| {
            log::warn!("hatch: the session for {origin} could not be deleted: {error}");
        })
    }
}

/// Moves `origin` to the top of `saved` and makes it current; whether it
/// is saved there.
fn make_current(saved: &mut Saved, origin: &str) -> bool {
    let Some(index) = saved
        .instances
        .iter()
        .position(|entry| entry.origin == origin)
    else {
        return false;
    };
    let entry = saved.instances.remove(index);
    saved.instances.insert(0, entry);
    saved.current = Some(origin.to_owned());
    true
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
        saved.add("https://a.example.com").unwrap();
        saved
            .set_session("https://a.example.com", "secret-token", user("u1"))
            .unwrap();
        saved.use_instance("https://a.example.com").unwrap();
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

    /// A list that names another session than the credential store holds
    /// (an older list, or another copy's) pairs no user with that token.
    #[test]
    fn a_token_is_used_only_beside_the_entry_that_names_it() {
        let dir = tempfile::tempdir().unwrap();
        let credentials = Arc::new(MemoryCredentials::default());
        let mut saved = store(dir.path(), credentials.clone());
        saved.add("https://a.example.com").unwrap();
        saved
            .set_session("https://a.example.com", "t1", user("u1"))
            .unwrap();
        // Another copy signs in as someone else, and its list is not kept.
        credentials.set("https://a.example.com", "t2").unwrap();
        let mut again = store(dir.path(), credentials.clone());
        assert_eq!(again.session("https://a.example.com"), None);
        // The token the list names is used again.
        credentials.set("https://a.example.com", "t1").unwrap();
        let mut again = store(dir.path(), credentials);
        assert_eq!(
            again.session("https://a.example.com").unwrap().user.id,
            "u1"
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_change_the_list_cannot_take_changes_nothing() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let credentials = Arc::new(MemoryCredentials::default());
        let mut saved = store(dir.path(), credentials.clone());
        saved.add("https://a.example.com").unwrap();
        saved
            .set_session("https://a.example.com", "t1", user("u1"))
            .unwrap();
        saved.add("https://c.example.com").unwrap();
        let lock = |mode| {
            std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(mode)).unwrap()
        };
        lock(0o500);
        let added = saved.add("https://b.example.com");
        let removed = saved.remove("https://a.example.com");
        let signed = saved.sign_in("https://a.example.com", "t2", user("u2"));
        let chosen = saved.use_instance("https://a.example.com");
        lock(0o700);
        assert!(added.is_err() && removed.is_err() && signed.is_err() && chosen.is_err());
        let origins = |saved: &InstanceStore| {
            saved
                .list()
                .iter()
                .map(|listed| listed.origin.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(
            origins(&saved),
            ["https://c.example.com", "https://a.example.com"]
        );
        // This run and the next keep the session before.
        let session = saved.session("https://a.example.com").unwrap();
        assert_eq!(
            (session.token.as_str(), session.user.id.as_str()),
            ("t1", "u1")
        );
        let mut again = store(dir.path(), credentials);
        assert_eq!(
            origins(&again),
            ["https://c.example.com", "https://a.example.com"]
        );
        let session = again.session("https://a.example.com").unwrap();
        assert_eq!(
            (session.token.as_str(), session.user.id.as_str()),
            ("t1", "u1")
        );
    }

    /// Ending a session holds when either the list or the credential store
    /// takes it.
    #[cfg(unix)]
    #[test]
    fn an_ended_session_stays_ended_if_the_list_took_it() {
        use std::os::unix::fs::PermissionsExt;
        struct Locked(MemoryCredentials);
        impl Credentials for Locked {
            fn get(&self, origin: &str) -> Result<Option<String>, String> {
                self.0.get(origin)
            }
            fn set(&self, origin: &str, token: &str) -> Result<(), String> {
                self.0.set(origin, token)
            }
            fn delete(&self, _: &str) -> Result<(), String> {
                Err("locked".into())
            }
        }
        let dir = tempfile::tempdir().unwrap();
        let credentials = Arc::new(Locked(MemoryCredentials::default()));
        let mut saved = store(dir.path(), credentials.clone());
        saved.add("https://a.example.com").unwrap();
        saved.add("https://b.example.com").unwrap();
        for origin in ["https://a.example.com", "https://b.example.com"] {
            saved.set_session(origin, "t1", user("u1")).unwrap();
        }
        // The list takes it: held, though the credential stays.
        assert!(saved.forget("https://a.example.com").held);
        assert_eq!(
            store(dir.path(), credentials.clone()).session("https://a.example.com"),
            None
        );
        // Neither takes it: not held, and putting it back restores it.
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o500)).unwrap();
        let forgotten = saved.forget("https://b.example.com");
        assert!(!forgotten.held);
        assert_eq!(saved.session("https://b.example.com"), None);
        saved.restore(forgotten);
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(saved.session("https://b.example.com").unwrap().token, "t1");
    }

    #[test]
    fn lists_most_recent_first_and_once_per_origin() {
        let mut saved = InstanceStore::load(None, Arc::new(MemoryCredentials::default()));
        saved.add("https://a.example.com").unwrap();
        saved.add("https://b.example.com").unwrap();
        saved.add("https://a.example.com").unwrap();
        let origins: Vec<_> = saved.list().into_iter().map(|e| e.origin).collect();
        assert_eq!(origins, ["https://b.example.com", "https://a.example.com"]);
        saved.use_instance("https://a.example.com").unwrap();
        let origins: Vec<_> = saved.list().into_iter().map(|e| e.origin).collect();
        assert_eq!(origins, ["https://a.example.com", "https://b.example.com"]);
    }

    #[test]
    fn an_expired_session_is_marked_and_its_token_dropped() {
        let credentials = Arc::new(MemoryCredentials::default());
        let mut saved = InstanceStore::load(None, credentials.clone());
        saved.add("https://a.example.com").unwrap();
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
        saved.add("https://a.example.com").unwrap();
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
        saved.add("https://a.example.com").unwrap();
        saved
            .set_session("https://a.example.com", "t1", user("u1"))
            .unwrap();
        saved.use_instance("https://a.example.com").unwrap();
        assert!(saved.remove("https://a.example.com").unwrap());
        assert!(!saved.remove("https://a.example.com").unwrap());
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
