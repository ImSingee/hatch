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
//!
//! Each entry has an id of its own, new each time the instance is saved,
//! that names its storage on this device: an instance removed and added
//! again starts with none of the old entry's data or sessions. A token the
//! list stops naming is listed as unused in that same write, until the
//! credential store deletes it (tried again at each start).
//!
//! An origin has two credentials ([`credential`]), and its entry names the
//! one that holds its session. A session that replaces a live one goes in
//! the other, and the list switching to it commits the change: until then
//! the session before stays whole, whenever the host stops.
//!
//! A session that a sign-out ended stays in its credential, listed as
//! `unrevoked` and used by nothing, until the instance was asked to revoke
//! it: a launch asks for a sign-out that stopped before that
//! ([`InstanceStore::unrevoked`]).

use crate::instance::{User, valid_token};
use crate::origin::instance_origin;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, Weak};

/// Where tokens are kept: one secret per name ([`credential`]).
pub trait Credentials: Send + Sync {
    fn get(&self, name: &str) -> Result<Option<String>, String>;
    fn set(&self, name: &str, token: &str) -> Result<(), String>;
    fn delete(&self, name: &str) -> Result<(), String>;
}

/// The name of an origin's credential in `slot` (0 or 1): the origin, then
/// the origin and `|1`. No origin has a `|`, and the Windows store's record
/// suffix (`#1`) cannot make one name of another.
pub fn credential(origin: &str, slot: u8) -> String {
    match slot {
        0 => origin.to_owned(),
        _ => format!("{origin}|1"),
    }
}

/// A [`credential`] name read back, in its canonical spelling.
fn read_credential(name: &str) -> Option<String> {
    match name.strip_suffix("|1") {
        Some(origin) => instance_origin(origin).map(|origin| credential(&origin, 1)),
        None => instance_origin(name),
    }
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
    /// Names this entry's storage ([`InstanceStore::storage`]).
    #[serde(default)]
    id: String,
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
    /// Which of the origin's credentials holds it ([`credential`]).
    #[serde(default)]
    slot: u8,
    /// Names the storage of this entry's Apps instead of `id`, once a
    /// sign-out left something in the one before
    /// ([`InstanceStore::renew_app_storage`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    apps: Option<String>,
}

/// A session that a sign-out ended on this device, before the instance was
/// asked to revoke it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Unrevoked {
    /// The credential that still holds it ([`credential`]).
    credential: String,
    /// Its fingerprint: the credential may hold another one since.
    token_hash: String,
}

impl Unrevoked {
    pub fn origin(&self) -> &str {
        self.credential
            .strip_suffix("|1")
            .unwrap_or(&self.credential)
    }
}

impl Entry {
    /// The credential that holds this entry's session.
    fn credential(&self) -> String {
        credential(&self.origin, self.slot)
    }

    /// The name of its Apps' storage.
    fn apps(&self) -> &str {
        self.apps.as_deref().unwrap_or(&self.id)
    }
}

/// What the list keeps to know a token by: its SHA-256, in hex.
fn fingerprint(token: &str) -> String {
    Sha256::digest(token.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// A random entry id: 32 hex digits.
fn new_id() -> String {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).expect("the system has randomness");
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn is_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// A session [`InstanceStore::forget`] ended, to put back with
/// [`InstanceStore::restore`] when ending it did not hold.
pub struct Forgotten {
    origin: String,
    /// The entry it was ended for, and which ending it was.
    entry: Option<String>,
    ending: u64,
    session: Option<Session>,
    /// The language that went with it.
    language: Option<String>,
    /// Whether the list or the credential store took it.
    pub held: bool,
    /// The session, while its credential waits for the instance to be asked:
    /// for [`InstanceStore::finish_revoke`] once it was.
    pub unrevoked: Option<Unrevoked>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct Saved {
    #[serde(default)]
    instances: Vec<Entry>,
    #[serde(default)]
    current: Option<String>,
    /// Credentials ([`credential`]) the list does not name, still to be
    /// deleted from the credential store.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    unused: Vec<String>,
    /// Sessions signed out of whose instance was not asked to revoke them yet.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    unrevoked: Vec<Unrevoked>,
    /// The language the user picked last, while anyone is signed in
    /// ([`Self::settle`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    language: Option<String>,
    /// Written from a list read with entries left out: the storage of
    /// those may still be in use, so no later start reads it as whole.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    incomplete: bool,
}

impl Saved {
    /// One account's language does not outlast it: it goes once no instance
    /// is signed in to.
    fn settle(&mut self) {
        if !self.instances.iter().any(|entry| entry.signed_in) {
            self.language = None;
        }
    }

    fn unused(&mut self, name: &str) {
        if !self.unused.iter().any(|unused| unused == name) {
            self.unused.push(name.to_owned());
        }
    }
}

const FILE_VERSION: u32 = 1;

#[derive(Serialize, Deserialize)]
struct File {
    version: u32,
    #[serde(flatten)]
    saved: Saved,
}

/// A list as read from its file.
struct Read {
    saved: Saved,
    /// Every entry was read: the list names all the storage in use.
    whole: bool,
    /// An entry was given an id it did not have.
    renamed: bool,
}

/// `tag` if it is one the host keeps: a language tag's length, or less.
fn language(tag: &str) -> Option<String> {
    (1..=35).contains(&tag.len()).then(|| tag.to_owned())
}

/// Reads a saved list leniently: an entry it cannot read is left out, so one
/// bad entry does not hide the others; an unknown version reads as empty.
fn read(text: &str) -> Read {
    let unreadable = Read {
        saved: Saved::default(),
        whole: false,
        renamed: false,
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(text) else {
        return unreadable;
    };
    if value.get("version").and_then(serde_json::Value::as_u64) != Some(FILE_VERSION as u64) {
        return unreadable;
    }
    let Some(items) = value.get("instances").and_then(serde_json::Value::as_array) else {
        return unreadable;
    };
    let mut saved = Saved::default();
    let mut whole = value.get("incomplete") != Some(&serde_json::Value::Bool(true));
    let mut renamed = false;
    for item in items {
        let Ok(entry) = serde_json::from_value::<Entry>(item.clone()) else {
            whole = false;
            continue;
        };
        let Some(origin) = instance_origin(&entry.origin).filter(|_| entry.slot <= 1) else {
            whole = false;
            continue;
        };
        if saved.instances.iter().any(|known| known.origin == origin) {
            // Its storage is another than the one kept, and still in use.
            whole = false;
            continue;
        }
        let id = if is_id(&entry.id) && !saved.instances.iter().any(|known| known.id == entry.id) {
            entry.id.clone()
        } else {
            renamed = true;
            new_id()
        };
        // Never back to the storage under `id`, which it does not use.
        let apps = entry.apps.as_ref().map(|apps| {
            if is_id(apps) {
                return apps.clone();
            }
            renamed = true;
            new_id()
        });
        saved.instances.push(Entry {
            id,
            origin,
            apps,
            ..entry
        });
    }
    saved.unused = value
        .get("unused")
        .and_then(serde_json::Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(serde_json::Value::as_str)
        .filter_map(read_credential)
        .collect();
    saved.unrevoked = value
        .get("unrevoked")
        .and_then(serde_json::Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|item| serde_json::from_value::<Unrevoked>(item.clone()).ok())
        .filter_map(|item| {
            Some(Unrevoked {
                credential: read_credential(&item.credential)?,
                ..item
            })
        })
        .collect();
    saved.current = value
        .get("current")
        .and_then(serde_json::Value::as_str)
        .and_then(instance_origin)
        .filter(|current| saved.instances.iter().any(|entry| &entry.origin == current));
    saved.language = value
        .get("language")
        .and_then(serde_json::Value::as_str)
        .and_then(language);
    saved.settle();
    Read {
        saved,
        whole,
        renamed,
    }
}

/// The saved instances and their sessions.
pub struct InstanceStore {
    path: Option<PathBuf>,
    saved: Saved,
    credentials: Arc<dyn Credentials>,
    /// Tokens read from or written to the credential store this run.
    tokens: HashMap<String, String>,
    /// The reads under way, by the credential's name.
    reads: Mutex<HashMap<String, Weak<Got>>>,
    /// The list in memory differs from the file: a write failed.
    dirty: bool,
    /// Whether the list was read whole ([`Self::whole`]).
    whole: bool,
    /// There was no list: the first start with this data.
    new: bool,
    /// The last ending [`Self::forget`] made, and the one each entry had.
    endings: u64,
    ended: HashMap<String, u64>,
}

/// The credential store's part of a start ([`InstanceStore::startup`]),
/// done without the store: the credential store may wait on the user (the
/// Keychain's "allow access" prompt).
pub struct Startup {
    credentials: Arc<dyn Credentials>,
    unused: Vec<String>,
    /// The current instance's session to read.
    read: Option<SessionRead>,
}

/// What [`Startup::run`] found, for [`InstanceStore::finish_startup`].
pub struct Started {
    deleted: Vec<String>,
    read: Option<SessionReadDone>,
}

/// A session to read from the credential store without the store held
/// ([`InstanceStore::session_read`]): the read may wait on the user.
pub struct SessionRead {
    credentials: Arc<dyn Credentials>,
    origin: String,
    name: String,
    got: Arc<Got>,
}

/// What the credential store said, once it did: for every read of that
/// credential begun meanwhile, so that the user is asked once.
type Got = Mutex<Option<Answered>>;
type Answered = Result<Option<String>, String>;

/// What a [`SessionRead`] found, for [`InstanceStore::keep_session_read`].
pub struct SessionReadDone {
    origin: String,
    name: String,
    got: Result<Option<String>, String>,
}

impl SessionReadDone {
    /// Whether the credential store gave no answer: a session may be there.
    pub fn is_refused(&self) -> bool {
        self.got.is_err()
    }
}

impl SessionRead {
    pub fn run(self) -> SessionReadDone {
        self.run_unless(Option::is_some)
    }

    /// [`Self::run`], as the user opens the app: a refusal to a shortcut may
    /// only mean that the credential store was not to ask then.
    fn run_for_start(self) -> SessionReadDone {
        self.run_unless(|got| matches!(got, Some(Ok(_))))
    }

    fn run_unless(self, known: fn(&Option<Answered>) -> bool) -> SessionReadDone {
        let mut got = self.got.lock().unwrap();
        if !known(&got) {
            *got = None;
        }
        let read = || self.credentials.get(&self.name);
        let got = got.get_or_insert_with(read).clone();
        SessionReadDone {
            origin: self.origin,
            name: self.name,
            got,
        }
    }
}

/// The read of a session still to be revoked ([`InstanceStore::unrevoked`]).
pub struct UnrevokedRead {
    credentials: Arc<dyn Credentials>,
    unrevoked: Unrevoked,
}

impl UnrevokedRead {
    /// Its token; `None` when it cannot be read, or another is there.
    pub fn run(self) -> Option<String> {
        let name = &self.unrevoked.credential;
        match self.credentials.get(name) {
            Ok(token) => {
                token.filter(|t| valid_token(t) && fingerprint(t) == self.unrevoked.token_hash)
            }
            Err(error) => {
                log::warn!("hatch: the session in {name} could not be read: {error}");
                None
            }
        }
    }
}

impl Startup {
    pub fn run(self) -> Started {
        let deleted = self
            .unused
            .into_iter()
            .filter(|name| match self.credentials.delete(name) {
                Ok(()) => true,
                Err(error) => {
                    log::warn!("hatch: the credential {name} could not be deleted: {error}");
                    false
                }
            })
            .collect();
        let read = self.read.map(SessionRead::run_for_start);
        Started { deleted, read }
    }
}

impl InstanceStore {
    /// [`Self::open`], then the start's work in the credential store at
    /// once ([`Self::startup`]).
    pub fn load(path: Option<PathBuf>, credentials: Arc<dyn Credentials>) -> Self {
        let mut store = Self::open(path, credentials);
        let started = store.startup().run();
        store.finish_startup(started);
        store
    }

    /// Reads the list at `path` (`None`: keep it in memory only), without
    /// the credential store.
    pub fn open(path: Option<PathBuf>, credentials: Arc<dyn Credentials>) -> Self {
        let none = || Read {
            saved: Saved::default(),
            whole: true,
            renamed: false,
        };
        let mut new = false;
        let read = match path.as_deref().map(std::fs::read_to_string) {
            None => none(),
            Some(Ok(text)) => read(&text),
            Some(Err(error)) if error.kind() == std::io::ErrorKind::NotFound => {
                new = true;
                none()
            }
            Some(Err(error)) => {
                log::warn!("hatch: the saved instances could not be read: {error}");
                Read {
                    whole: false,
                    ..none()
                }
            }
        };
        let mut store = Self {
            path,
            saved: read.saved,
            credentials,
            tokens: HashMap::new(),
            dirty: false,
            whole: read.whole,
            new,
            endings: 0,
            ended: HashMap::new(),
            reads: Mutex::default(),
        };
        if !read.whole {
            // Nothing is written at this start (each write would drop the
            // entries left out); the next change to the list says so.
            store.saved.incomplete = true;
            return store;
        }
        if read.renamed {
            // Kept, so each start names an entry's storage the same.
            let _ = store.commit_anyway(store.saved.clone());
        }
        store
    }

    /// What a start asks of the credential store: deleting the credentials
    /// the list lists as unused (only from a list read whole: one with
    /// entries left out may name them), and reading the current instance's
    /// session. [`Startup::run`] does it without the store, and
    /// [`Self::finish_startup`] takes the answers.
    pub fn startup(&self) -> Startup {
        let unused = if self.whole {
            self.saved
                .unused
                .iter()
                .filter(|name| !self.named(name))
                .cloned()
                .collect()
        } else {
            Vec::new()
        };
        let read = self
            .saved
            .current
            .as_deref()
            .and_then(|origin| self.session_read(origin));
        Startup {
            credentials: self.credentials.clone(),
            unused,
            read,
        }
    }

    /// Takes what [`Startup::run`] found: a credential deleted, or one the
    /// list names again, stops being listed as unused, and a session read for
    /// an entry that still names it is kept, as [`Self::token`] keeps one.
    pub fn finish_startup(&mut self, started: Started) {
        // Done with: deleted and named by no session, or named again.
        let done =
            |store: &Self, name: &String| store.named(name) || started.deleted.contains(name);
        if self.saved.unused.iter().any(|unused| done(self, unused)) {
            let mut saved = self.saved.clone();
            saved.unused.retain(|unused| !done(self, unused));
            let _ = self.commit_anyway(saved);
        }
        if let Some(read) = started.read {
            self.keep_session_read(read);
        }
    }

    /// Deletes every credential the list lists as unused, which may wait on
    /// the credential store; whether none is left. A list with entries left
    /// out deletes none ([`Self::startup`]) and cannot say.
    pub fn delete_all_unused(&mut self) -> bool {
        let deleted = Startup {
            read: None,
            ..self.startup()
        }
        .run();
        self.finish_startup(deleted);
        self.whole && self.saved.unused.is_empty()
    }

    /// The read `origin`'s session needs from the credential store, if
    /// this run has not read it yet: run it without the store held, then
    /// [`Self::keep_session_read`]. One that is under way answers this one
    /// too.
    pub fn session_read(&self, origin: &str) -> Option<SessionRead> {
        let entry = self
            .find(origin)
            .filter(|entry| entry.signed_in && !self.tokens.contains_key(&entry.origin))?;
        let name = entry.credential();
        let mut reads = self.reads.lock().unwrap();
        let under_way = reads.get(&name).and_then(Weak::upgrade);
        let got = under_way.unwrap_or_default();
        reads.insert(name.clone(), Arc::downgrade(&got));
        Some(SessionRead {
            credentials: self.credentials.clone(),
            origin: entry.origin.clone(),
            name,
            got,
        })
    }

    /// Keeps what a [`SessionRead`] found if the entry still names that
    /// credential and nothing was kept meanwhile.
    pub fn keep_session_read(&mut self, done: SessionReadDone) {
        if self
            .find(&done.origin)
            .is_some_and(|entry| entry.signed_in && entry.credential() == done.name)
            && !self.tokens.contains_key(&done.origin)
        {
            self.keep_read(&done.origin, done.got);
        }
    }

    /// Whether the list names `name` as a session's credential.
    fn named(&self, name: &str) -> bool {
        self.saved
            .instances
            .iter()
            .any(|entry| entry.signed_in && entry.credential() == name)
    }

    /// Whether `name` holds a session still to be revoked.
    fn unrevoked_in(&self, name: &str) -> bool {
        self.saved.unrevoked.iter().any(|u| u.credential == name)
    }

    /// Whether the list was read whole, or there was none: only then does
    /// it name all the storage in use ([`Self::storage`]). A list that
    /// could not be read, or had an entry left out, names some of it.
    pub fn whole(&self) -> bool {
        self.whole
    }

    /// The name of a saved instance's storage on this device: its entry's
    /// id, new each time the instance is saved.
    pub fn storage(&self, origin: &str) -> Option<String> {
        self.find(origin).map(|entry| entry.id.clone())
    }

    /// The name of the storage a saved instance's Apps have on this device:
    /// [`Self::storage`], until a sign-out could not clear it.
    pub fn app_storage(&self, origin: &str) -> Option<String> {
        self.find(origin).map(|entry| entry.apps().to_owned())
    }

    /// Gives `origin`'s Apps new, empty storage: what a sign-out could not
    /// move aside is met by no later sign-in, and a launch deletes it
    /// ([`Self::left_app_storages`]; one renewed before, as named by no
    /// entry). The instance's other storage stays: its trust store knows
    /// what was revoked.
    pub fn renew_app_storage(&mut self, origin: &str) {
        let saved = self.changed(origin, |entry| entry.apps = Some(new_id()));
        let _ = self.commit_anyway(saved);
    }

    /// The storage of Apps under an entry's own name, where the entry uses
    /// another by now.
    pub fn left_app_storages(&self) -> Vec<String> {
        let renewed = self.saved.instances.iter().filter(|e| e.apps.is_some());
        renewed.map(|e| e.id.clone()).collect()
    }

    /// Every saved instance's [`Self::storage`] and [`Self::app_storage`].
    pub fn storages(&self) -> Vec<String> {
        let entries = self.saved.instances.iter();
        entries
            .flat_map(|e| std::iter::once(e.id.clone()).chain(e.apps.clone()))
            .collect()
    }

    /// The origin and [`Self::app_storage`] of every saved instance that is signed out,
    /// not signed in and not expired: what its Apps saved went with the
    /// sign-out (a session that expired keeps it for the next sign-in).
    pub fn signed_out_storages(&self) -> Vec<(String, String)> {
        self.saved
            .instances
            .iter()
            .filter(|e| !e.signed_in && !e.expired)
            .map(|e| (e.origin.clone(), e.apps().to_owned()))
            .collect()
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
    fn commit(&mut self, mut saved: Saved) -> Result<(), String> {
        saved.settle();
        self.write(&saved)?;
        self.saved = saved;
        self.dirty = false;
        Ok(())
    }

    /// Makes `saved` the list, then writes it; a failed write is tried
    /// again with the next change, or [`Self::flush`].
    fn commit_anyway(&mut self, mut saved: Saved) -> Result<(), String> {
        saved.settle();
        self.saved = saved;
        let written = self.write(&self.saved);
        self.dirty = written.is_err();
        if let Err(error) = &written {
            log::warn!("hatch: {error}");
        }
        written
    }

    /// The language the user picked last, `None` for the device's.
    pub fn language(&self) -> Option<&str> {
        self.saved.language.as_deref()
    }

    /// Keeps `picked` as the user's language, for as long as anyone is signed
    /// in to an instance.
    pub fn set_language(&mut self, picked: Option<&str>) {
        let picked = picked.and_then(language);
        if picked != self.saved.language {
            let mut saved = self.saved.clone();
            saved.language = picked;
            let _ = self.commit_anyway(saved);
        }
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
        let got = self.credentials.get(&entry.credential());
        self.keep_read(origin, got)
    }

    /// Keeps a token read for `origin`'s entry if it is the one the entry
    /// names.
    fn keep_read(&mut self, origin: &str, got: Result<Option<String>, String>) -> Option<String> {
        let named = self.find(origin)?.token_hash.clone()?;
        match got {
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

    /// The id of the user of `origin`'s session, read or not, or of the one
    /// that ended: until they sign out.
    pub fn account(&self, origin: &str) -> Option<&str> {
        Some(self.find(origin)?.user.as_ref()?.id.as_str())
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
                    id: new_id(),
                    origin: origin.to_owned(),
                    user: None,
                    expired: false,
                    signed_in: false,
                    token_hash: None,
                    slot: 0,
                    apps: None,
                },
            );
            self.commit(saved)?;
        }
        Ok(self.listed(origin).expect("just saved"))
    }

    /// Before the first list is written, saves the instance the Tauri app
    /// showed, signed out: `settings` is the file that app keeps. It is only
    /// read, and never again once there is a list, so an
    /// instance removed here stays removed. The session is not taken over:
    /// macOS would ask the user for the other app's Keychain item.
    pub fn adopt(&mut self, settings: &Path) {
        if !std::mem::take(&mut self.new) {
            return;
        }
        let origin = std::fs::read(settings)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
            .and_then(|settings| instance_origin(settings["instance"].as_str()?));
        if let Some(origin) = origin
            && let Err(error) = self.add(&origin)
        {
            log::warn!("hatch: the instance used before is not listed: {error}");
        }
    }

    /// Forgets an instance and its session; whether it was saved. Gone
    /// from the list first, its token listed as unused, then deleted.
    pub fn remove(&mut self, origin: &str) -> Result<bool, String> {
        if self.find(origin).is_none() {
            return Ok(false);
        }
        let held = self.find(origin).map(Entry::credential);
        let held = held.filter(|held| !self.unrevoked_in(held));
        let mut saved = self.saved.clone();
        saved.instances.retain(|entry| entry.origin != origin);
        if saved.current.as_deref() == Some(origin) {
            saved.current = None;
        }
        if let Some(held) = &held {
            saved.unused(held);
        }
        self.commit(saved)?;
        self.tokens.remove(origin);
        if let Some(held) = held {
            self.delete_unused(&held);
        }
        Ok(true)
    }

    /// Whether `origin` has a live session already read this run: what
    /// [`Self::session`] answers without asking the credential store.
    pub fn has_read_session(&self, origin: &str) -> bool {
        self.tokens.contains_key(origin)
            && self
                .find(origin)
                .is_some_and(|entry| entry.signed_in && !entry.expired && entry.user.is_some())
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
        let Some(entry) = self.find(origin).cloned() else {
            return Err("the instance is not saved".into());
        };
        let before = self.token(origin);
        // A live session stays in its credential until the list names the
        // new one, in the other: replacing it changes nothing until then. So
        // does one its instance is still to be asked to revoke.
        let slot = if entry.signed_in || self.unrevoked_in(&entry.credential()) {
            1 - entry.slot
        } else {
            entry.slot
        };
        let name = credential(origin, slot);
        // The credential is listed as unused first: a token the credential
        // store takes and the list then does not (refused, or the host
        // stopped between the two) is deleted at the next start.
        if !self.saved.unused.iter().any(|unused| unused == &name) {
            let mut pending = self.saved.clone();
            pending.unused(&name);
            self.commit(pending)?;
        }
        // The credential first: until the list names it, the token is used
        // by nothing.
        self.credentials.set(&name, token)?;
        let mut saved = self.changed(origin, |entry| {
            entry.user = Some(user);
            entry.expired = false;
            entry.signed_in = true;
            entry.token_hash = Some(fingerprint(token));
            entry.slot = slot;
        });
        saved.unused.retain(|unused| unused != &name);
        saved.unrevoked.retain(|u| u.credential != name);
        let replaced = (entry.signed_in && entry.slot != slot).then(|| entry.credential());
        if let Some(replaced) = &replaced {
            saved.unused(replaced);
        }
        if current {
            make_current(&mut saved, origin);
        }
        if let Err(failure) = self.commit(saved) {
            // The list still names the session before, whole, and lists the
            // new token's credential as unused.
            if let Err(error) = self.credentials.delete(&name) {
                log::warn!("hatch: the credential {name} could not be deleted: {error}");
            }
            return Err(failure);
        }
        self.tokens.insert(origin.to_owned(), token.to_owned());
        if let Some(id) = self.storage(origin) {
            self.ended.remove(&id);
        }
        if let Some(replaced) = replaced {
            self.delete_unused(&replaced);
        }
        Ok(before.filter(|before| before != token))
    }

    /// Ends `origin`'s session at once, marked by `mark`; whether the list
    /// or the credential store took it. The credential is deleted.
    fn retire(&mut self, origin: &str, mark: impl FnOnce(&mut Entry)) -> bool {
        self.tokens.remove(origin);
        let Some(held) = self.find(origin).map(Entry::credential) else {
            return false;
        };
        let mut saved = self.changed(origin, |entry| {
            entry.signed_in = false;
            entry.token_hash = None;
            mark(entry);
        });
        saved.unused(&held);
        let listed = self.commit_anyway(saved).is_ok();
        let deleted = self.delete_unused(&held);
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

    /// Forgets the session at a sign-out; the instance stays saved. Its
    /// credential stays until [`Self::finish_revoke`], so that a launch can
    /// revoke it if the host stops before that. It goes at once where the
    /// list does not take the sign-out: a launch would find it signed in.
    pub fn forget(&mut self, origin: &str) -> Forgotten {
        let session = self.session(origin);
        let language = self.saved.language.clone();
        let signed_out = |entry: &mut Entry| {
            entry.user = None;
            entry.expired = false;
        };
        let unrevoked = session.as_ref().and_then(|session| {
            Some(Unrevoked {
                credential: self.find(origin)?.credential(),
                token_hash: fingerprint(&session.token),
            })
        });
        let listed = unrevoked.as_ref().is_some_and(|unrevoked| {
            let mut saved = self.changed(origin, |entry| {
                entry.signed_in = false;
                entry.token_hash = None;
                signed_out(entry);
            });
            saved.unrevoked.push(unrevoked.clone());
            self.commit(saved).is_ok()
        });
        let held = listed || self.retire(origin, signed_out);
        self.tokens.remove(origin);
        self.endings += 1;
        let entry = self.find(origin).map(|entry| entry.id.clone());
        if let Some(entry) = &entry {
            self.ended.insert(entry.clone(), self.endings);
        }
        Forgotten {
            origin: origin.to_owned(),
            entry,
            ending: self.endings,
            session,
            language,
            held,
            unrevoked: unrevoked.filter(|_| listed),
        }
    }

    /// The sessions whose instance is still to be asked to revoke them,
    /// each with the read its token needs from the credential store: run it
    /// without the store held (it may wait on the user), then ask the
    /// instance, then [`Self::finish_revoke`]. None from a list not read
    /// whole: an entry left out may name the credential.
    pub fn unrevoked(&self) -> Vec<(Unrevoked, UnrevokedRead)> {
        let listed = self.saved.unrevoked.iter().filter(|_| self.whole);
        listed
            .map(|unrevoked| {
                let read = UnrevokedRead {
                    credentials: self.credentials.clone(),
                    unrevoked: unrevoked.clone(),
                };
                (unrevoked.clone(), read)
            })
            .collect()
    }

    /// The instance was asked to revoke the session, whatever it answered:
    /// deletes its credential, unless a session since is in there.
    pub fn finish_revoke(&mut self, unrevoked: &Unrevoked) {
        if !self.saved.unrevoked.contains(unrevoked) {
            return;
        }
        let mut saved = self.saved.clone();
        saved.unrevoked.retain(|u| u != unrevoked);
        saved.unused(&unrevoked.credential);
        let _ = self.commit_anyway(saved);
        self.delete_unused(&unrevoked.credential);
    }

    /// Puts back a session [`Self::forget`] ended that did not hold: the
    /// list and the credential store still have it. Only into the entry it
    /// was ended for, and only while that ending is the last change to its
    /// session: nothing changes once it was signed in to again, or
    /// removed (an entry saved since is another).
    pub fn restore(&mut self, forgotten: Forgotten) {
        let (Some(session), Some(id)) = (forgotten.session, forgotten.entry) else {
            return;
        };
        let origin = forgotten.origin;
        if self.ended.get(&id) != Some(&forgotten.ending)
            || self
                .find(&origin)
                .is_none_or(|entry| entry.id != id || entry.signed_in)
        {
            return;
        }
        self.ended.remove(&id);
        let mut saved = self.changed(&origin, |entry| {
            entry.user = Some(session.user);
            entry.signed_in = true;
            entry.token_hash = Some(fingerprint(&session.token));
        });
        saved.language = saved.language.or(forgotten.language);
        if let Some(entry) = saved.instances.iter().find(|entry| entry.origin == origin) {
            let held = entry.credential();
            saved.unused.retain(|unused| unused != &held);
        }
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

    /// Deletes a credential the list lists as unused, and stops listing
    /// it; whether it is deleted. One the list names again is not deleted.
    fn delete_unused(&mut self, name: &str) -> bool {
        let named = self.named(name);
        let deleted = !named
            && match self.credentials.delete(name) {
                Ok(()) => true,
                Err(error) => {
                    log::warn!("hatch: the credential {name} could not be deleted: {error}");
                    false
                }
            };
        if (named || deleted) && self.saved.unused.iter().any(|u| u == name) {
            let mut saved = self.saved.clone();
            saved.unused.retain(|unused| unused != name);
            let _ = self.commit_anyway(saved);
        }
        deleted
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
pub(crate) mod tests {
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

    /// Makes every write of the list in `dir` fail while it lives: on Unix
    /// the directory is read-only; on Windows the list is held open with no
    /// sharing, so it cannot be replaced.
    pub(crate) struct ListLock {
        #[cfg(unix)]
        dir: PathBuf,
        #[cfg(windows)]
        _list: std::fs::File,
    }

    impl ListLock {
        pub(crate) fn new(dir: &Path) -> Self {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o500)).unwrap();
                Self {
                    dir: dir.to_owned(),
                }
            }
            #[cfg(windows)]
            {
                use std::os::windows::fs::OpenOptionsExt;
                let list = std::fs::OpenOptions::new()
                    .read(true)
                    .share_mode(0)
                    .open(dir.join("instances.json"))
                    .unwrap();
                Self { _list: list }
            }
        }
    }

    impl Drop for ListLock {
        fn drop(&mut self) {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(&self.dir, std::fs::Permissions::from_mode(0o700));
            }
        }
    }

    #[test]
    fn a_change_the_list_cannot_take_changes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let credentials = Arc::new(MemoryCredentials::default());
        let mut saved = store(dir.path(), credentials.clone());
        saved.add("https://a.example.com").unwrap();
        saved
            .set_session("https://a.example.com", "t1", user("u1"))
            .unwrap();
        saved.add("https://c.example.com").unwrap();
        let lock = ListLock::new(dir.path());
        let added = saved.add("https://b.example.com");
        let removed = saved.remove("https://a.example.com");
        let signed = saved.sign_in("https://a.example.com", "t2", user("u2"));
        let chosen = saved.use_instance("https://a.example.com");
        drop(lock);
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
    #[test]
    fn an_ended_session_stays_ended_if_the_list_took_it() {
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
        let lock = ListLock::new(dir.path());
        let forgotten = saved.forget("https://b.example.com");
        assert!(!forgotten.held);
        assert_eq!(saved.session("https://b.example.com"), None);
        saved.restore(forgotten);
        drop(lock);
        assert_eq!(saved.session("https://b.example.com").unwrap().token, "t1");
    }

    /// Credentials whose delete fails while `locked` is set.
    #[derive(Default)]
    struct Lockable {
        inner: MemoryCredentials,
        locked: std::sync::atomic::AtomicBool,
    }

    impl Credentials for Lockable {
        fn get(&self, origin: &str) -> Result<Option<String>, String> {
            self.inner.get(origin)
        }
        fn set(&self, origin: &str, token: &str) -> Result<(), String> {
            self.inner.set(origin, token)
        }
        fn delete(&self, origin: &str) -> Result<(), String> {
            if self.locked.load(std::sync::atomic::Ordering::SeqCst) {
                return Err("locked".into());
            }
            self.inner.delete(origin)
        }
    }

    impl Lockable {
        fn lock(&self, locked: bool) {
            self.locked
                .store(locked, std::sync::atomic::Ordering::SeqCst);
        }
    }

    #[test]
    fn a_session_is_put_back_only_into_the_entry_it_was_ended_for() {
        let dir = tempfile::tempdir().unwrap();
        let credentials = Arc::new(Lockable::default());
        credentials.lock(true);
        let mut saved = store(dir.path(), credentials.clone());
        let (a, b) = ("https://a.example.com", "https://b.example.com");
        let unheld = |saved: &mut InstanceStore, origin: &str| {
            let lock = ListLock::new(dir.path());
            let forgotten = saved.forget(origin);
            drop(lock);
            assert!(!forgotten.held);
            forgotten
        };
        // Removed and saved again while its sign-out was under way: the
        // new entry is another, and gets nothing of the old one's.
        saved.add(a).unwrap();
        saved.set_session(a, "t1", user("u1")).unwrap();
        let forgotten = unheld(&mut saved, a);
        assert!(saved.remove(a).unwrap());
        saved.add(a).unwrap();
        saved.restore(forgotten);
        assert_eq!(saved.session(a), None);
        assert_eq!(saved.listed(a).unwrap().user, None);
        // Signed in to and out of again since: that later ending stands.
        saved.add(b).unwrap();
        saved.set_session(b, "t1", user("u1")).unwrap();
        let forgotten = unheld(&mut saved, b);
        saved.set_session(b, "t2", user("u2")).unwrap();
        assert!(saved.forget(b).held);
        saved.restore(forgotten);
        assert_eq!(saved.session(b), None);
        assert_eq!(store(dir.path(), credentials).session(b), None);
    }

    #[test]
    fn a_credential_that_was_not_deleted_is_deleted_at_the_next_start() {
        let dir = tempfile::tempdir().unwrap();
        let credentials = Arc::new(Lockable::default());
        let mut saved = store(dir.path(), credentials.clone());
        let (a, b) = ("https://a.example.com", "https://b.example.com");
        for origin in [a, b] {
            saved.add(origin).unwrap();
            saved.set_session(origin, "t1", user("u1")).unwrap();
        }
        credentials.lock(true);
        assert!(saved.remove(a).unwrap());
        assert!(saved.forget(b).held);
        assert_eq!(credentials.get(a).unwrap().as_deref(), Some("t1"));
        // b is signed in to again before the next start: its credential is
        // named again, and kept.
        saved.set_session(b, "t2", user("u2")).unwrap();
        credentials.lock(false);
        let mut next = store(dir.path(), credentials.clone());
        assert_eq!(credentials.get(a).unwrap(), None);
        assert_eq!(next.session(b).unwrap().token, "t2");
        let text = std::fs::read_to_string(dir.path().join("instances.json")).unwrap();
        assert!(!text.contains("unused"), "{text}");
    }

    /// A sign-out stopped before its instance was asked to revoke the
    /// session, and the user signed in again since: both sessions are whole,
    /// and asking for the first takes nothing from the second.
    #[test]
    fn a_session_to_revoke_stays_beside_the_next_sign_in() {
        let dir = tempfile::tempdir().unwrap();
        let credentials = Arc::new(MemoryCredentials::default());
        let mut saved = store(dir.path(), credentials.clone());
        let a = "https://a.example.com";
        saved.add(a).unwrap();
        saved.sign_in(a, "t1", user("u1")).unwrap();
        assert!(saved.forget(a).held);
        // The host stops here; no launch reaches the instance either.
        let mut saved = store(dir.path(), credentials.clone());
        assert_eq!(saved.session(a), None);
        saved.sign_in(a, "t2", user("u2")).unwrap();
        let mut saved = store(dir.path(), credentials.clone());
        let mut left = saved.unrevoked();
        assert_eq!(left.len(), 1);
        let (unrevoked, read) = left.pop().unwrap();
        assert_eq!(unrevoked.origin(), a);
        assert_eq!(read.run().as_deref(), Some("t1"));
        saved.finish_revoke(&unrevoked);
        assert!(saved.unrevoked().is_empty());
        assert_eq!(saved.session(a).unwrap().token, "t2");
        assert_eq!(credentials.0.lock().unwrap().len(), 1);
        assert_eq!(
            store(dir.path(), credentials).session(a).unwrap().token,
            "t2"
        );
    }

    #[test]
    fn a_new_session_the_list_never_names_is_deleted_at_the_next_start() {
        /// Keeps the list as it is on disk when the token goes in: what a
        /// host stopped right then would start from.
        struct Stopping {
            inner: MemoryCredentials,
            list: PathBuf,
            stopped: PathBuf,
        }
        impl Credentials for Stopping {
            fn get(&self, origin: &str) -> Result<Option<String>, String> {
                self.inner.get(origin)
            }
            fn set(&self, origin: &str, token: &str) -> Result<(), String> {
                std::fs::copy(&self.list, &self.stopped).unwrap();
                self.inner.set(origin, token)
            }
            fn delete(&self, origin: &str) -> Result<(), String> {
                self.inner.delete(origin)
            }
        }
        let dir = tempfile::tempdir().unwrap();
        let credentials = Arc::new(Stopping {
            inner: MemoryCredentials::default(),
            list: dir.path().join("instances.json"),
            stopped: dir.path().join("stopped.json"),
        });
        let mut saved = store(dir.path(), credentials.clone());
        saved.add("https://a.example.com").unwrap();
        saved
            .sign_in("https://a.example.com", "t1", user("u1"))
            .unwrap();
        // Signed in, the list names the token and no longer lists it unused.
        let text = std::fs::read_to_string(dir.path().join("instances.json")).unwrap();
        assert!(!text.contains("unused"), "{text}");
        assert_eq!(
            store(dir.path(), credentials.clone())
                .session("https://a.example.com")
                .unwrap()
                .token,
            "t1"
        );
        // Stopped as the token went in, the next start deletes it.
        let mut restarted =
            InstanceStore::load(Some(dir.path().join("stopped.json")), credentials.clone());
        assert!(restarted.session("https://a.example.com").is_none());
        assert_eq!(credentials.get("https://a.example.com").unwrap(), None);
    }

    /// A session that replaces a live one takes effect with the list: a host
    /// stopped before that keeps the session before, whole, and a replace
    /// that holds leaves only the new token.
    #[test]
    fn replacing_a_session_keeps_the_one_before_until_the_list_names_the_new() {
        /// Keeps the list and the credentials as they are when a token has
        /// gone in: what a host stopped right then would start from.
        struct Stopping {
            inner: MemoryCredentials,
            list: PathBuf,
            stopped: PathBuf,
            held: Mutex<HashMap<String, String>>,
        }
        impl Credentials for Stopping {
            fn get(&self, name: &str) -> Result<Option<String>, String> {
                self.inner.get(name)
            }
            fn set(&self, name: &str, token: &str) -> Result<(), String> {
                std::fs::copy(&self.list, &self.stopped).unwrap();
                self.inner.set(name, token)?;
                *self.held.lock().unwrap() = self.inner.0.lock().unwrap().clone();
                Ok(())
            }
            fn delete(&self, name: &str) -> Result<(), String> {
                self.inner.delete(name)
            }
        }
        let tokens = |held: &HashMap<String, String>| {
            let mut tokens: Vec<_> = held.values().cloned().collect();
            tokens.sort();
            tokens
        };
        let a = "https://a.example.com";
        let dir = tempfile::tempdir().unwrap();
        let credentials = Arc::new(Stopping {
            inner: MemoryCredentials::default(),
            list: dir.path().join("instances.json"),
            stopped: dir.path().join("stopped.json"),
            held: Mutex::default(),
        });
        let mut saved = store(dir.path(), credentials.clone());
        saved.add(a).unwrap();
        saved.sign_in(a, "t1", user("u1")).unwrap();
        assert_eq!(
            saved.sign_in(a, "t2", user("u2")).unwrap().as_deref(),
            Some("t1")
        );
        assert_eq!(tokens(&credentials.inner.0.lock().unwrap()), ["t2"]);
        let session = store(dir.path(), credentials.clone()).session(a).unwrap();
        assert_eq!(
            (session.token.as_str(), session.user.id.as_str()),
            ("t2", "u2")
        );

        // Stopped as t3 went in: the next start keeps t2 and deletes t3.
        saved.sign_in(a, "t3", user("u3")).unwrap();
        let stopped = Arc::new(MemoryCredentials(Mutex::new(
            credentials.held.lock().unwrap().clone(),
        )));
        assert_eq!(tokens(&stopped.0.lock().unwrap()), ["t2", "t3"]);
        let mut restarted =
            InstanceStore::load(Some(dir.path().join("stopped.json")), stopped.clone());
        let session = restarted.session(a).unwrap();
        assert_eq!(
            (session.token.as_str(), session.user.id.as_str()),
            ("t2", "u2")
        );
        assert_eq!(tokens(&stopped.0.lock().unwrap()), ["t2"]);
    }

    #[test]
    fn only_a_list_read_whole_names_all_storage() {
        let dir = tempfile::tempdir().unwrap();
        let credentials: Arc<dyn Credentials> = Arc::new(MemoryCredentials::default());
        let at = |name: &str| InstanceStore::load(Some(dir.path().join(name)), credentials.clone());
        // None yet: nothing is in use.
        assert!(at("none.json").whole());
        // One that cannot be read, or is not understood: some storage may
        // be in use that it does not name.
        std::fs::create_dir(dir.path().join("dir.json")).unwrap();
        assert!(!at("dir.json").whole());
        std::fs::write(dir.path().join("newer.json"), r#"{"version":2}"#).unwrap();
        assert!(!at("newer.json").whole());
        std::fs::write(dir.path().join("torn.json"), r#"{"version":1}"#).unwrap();
        assert!(!at("torn.json").whole());
        // Entries saved before ids get one, kept for the next start.
        std::fs::write(
            dir.path().join("old.json"),
            r#"{"version":1,"instances":[{"origin":"https://a.example.com"}]}"#,
        )
        .unwrap();
        let old = at("old.json");
        assert!(old.whole());
        let storage = old.storage("https://a.example.com").unwrap();
        assert!(is_id(&storage));
        assert_eq!(
            at("old.json").storage("https://a.example.com"),
            Some(storage)
        );
        // Two entries for one origin: the one dropped had storage too.
        std::fs::write(
            dir.path().join("twice.json"),
            r#"{"version":1,"instances":[{"origin":"https://a.example.com"},{"origin":"https://a.example.com/"}]}"#,
        )
        .unwrap();
        assert!(!at("twice.json").whole());
        // ... but a list with an entry left out is not written over.
        let damaged =
            r#"{"version":1,"instances":[{"origin":"https://a.example.com"},{"origin":42}]}"#;
        std::fs::write(dir.path().join("damaged.json"), damaged).unwrap();
        assert!(!at("damaged.json").whole());
        assert_eq!(
            std::fs::read_to_string(dir.path().join("damaged.json")).unwrap(),
            damaged
        );
        // Nor is it at a start that would delete an unused credential ...
        let unused =
            r#"{"version":1,"instances":[{"origin":42}],"unused":["https://b.example.com"]}"#;
        std::fs::write(dir.path().join("unused.json"), unused).unwrap();
        credentials.set("https://b.example.com", "t").unwrap();
        assert!(!at("unused.json").whole());
        assert_eq!(
            std::fs::read_to_string(dir.path().join("unused.json")).unwrap(),
            unused
        );
        assert_eq!(
            credentials.get("https://b.example.com").unwrap().as_deref(),
            Some("t")
        );
        // ... and once a change writes it, it is still not read whole.
        let mut changed = at("unused.json");
        changed.add("https://c.example.com").unwrap();
        assert!(!at("unused.json").whole());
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
        // Saved again, it holds nothing of the removed entry's session.
        saved.add("https://a.example.com").unwrap();
        assert_eq!(saved.any_token("https://a.example.com"), None);
        assert!(!saved.expire("https://a.example.com", "t1"));
        assert!(!saved.listed("https://a.example.com").unwrap().expired);
    }

    #[test]
    fn the_tauri_apps_instance_is_offered_once_and_signed_out() {
        let dir = tempfile::tempdir().unwrap();
        let (list, settings) = (
            dir.path().join("instances.json"),
            dir.path().join("settings.json"),
        );
        let start = || {
            let credentials = Arc::new(MemoryCredentials::default());
            let mut store = InstanceStore::load(Some(list.clone()), credentials);
            store.adopt(&settings);
            store
        };
        // None, one that cannot be read, and an address this app refuses.
        for unusable in [
            None,
            Some("{"),
            Some(r#"{"instance":"http://a.example.com"}"#),
        ] {
            if let Some(text) = unusable {
                std::fs::write(&settings, text).unwrap();
            }
            assert!(start().list().is_empty(), "{unusable:?}");
        }
        let text = r##"{"instance":"https://a.example.com","accent":"#3F51C7"}"##;
        std::fs::write(&settings, text).unwrap();
        let mut store = start();
        let offered = [Listed {
            origin: "https://a.example.com".into(),
            user: None,
            expired: false,
        }];
        assert_eq!(store.list(), offered);
        // Nothing opens by itself, and the old app's file is as it was.
        assert_eq!(store.current(), None);
        assert_eq!(std::fs::read_to_string(&settings).unwrap(), text);
        assert_eq!(start().list(), offered);
        store.remove("https://a.example.com").unwrap();
        assert!(start().list().is_empty(), "removed, it stays removed");
    }

    /// The user's language outlasts a run, and goes with the last session:
    /// one account's choice is not the next one's.
    #[test]
    fn the_language_is_kept_while_anyone_is_signed_in() {
        let dir = tempfile::tempdir().unwrap();
        let credentials: Arc<MemoryCredentials> = Arc::default();
        let (a, b) = ("https://a.example.com", "https://b.example.com");
        let again = || store(dir.path(), credentials.clone());
        let mut list = again();
        list.add(a).unwrap();
        list.set_language(Some("zh-CN"));
        assert_eq!(list.language(), None, "no one is signed in");
        list.set_session(a, "t1", user("u1")).unwrap();
        list.add(b).unwrap();
        list.set_session(b, "t2", user("u2")).unwrap();
        list.set_language(Some("zh-CN"));
        let mut list = again();
        assert_eq!(list.language(), Some("zh-CN"));
        list.forget(a);
        assert_eq!(list.language(), Some("zh-CN"));
        // Put back, the last session has its language again.
        let forgotten = list.forget(b);
        assert_eq!(list.language(), None);
        assert_eq!(again().language(), None);
        list.restore(forgotten);
        assert_eq!(list.language(), Some("zh-CN"));
        assert_eq!(again().language(), Some("zh-CN"));
        list.remove(b).unwrap();
        assert_eq!(again().language(), None);
        // One a list names with no session, or that is no tag, is none.
        for (signed_in, tag) in [("false", "zh-CN".into()), ("true", "z".repeat(36))] {
            let read = read(&format!(
                r#"{{"version":1,"language":"{tag}","instances":[{{"origin":"{a}","signedIn":{signed_in}}}]}}"#
            ));
            assert_eq!(read.saved.language, None);
        }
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
        // Not whole: the storage of an entry left out is still in use.
        assert!(!saved.whole);
        let saved = saved.saved;
        let origins: Vec<_> = saved.instances.iter().map(|e| e.origin.as_str()).collect();
        assert_eq!(origins, ["https://a.example.com", "https://b.example.com"]);
        assert_eq!(saved.current.as_deref(), Some("https://b.example.com"));
        let unreadable = read("{");
        assert!(unreadable.saved.instances.is_empty() && !unreadable.whole);
        let newer = read(r#"{"version":2,"instances":[{"origin":"https://a.example.com"}]}"#);
        assert!(newer.saved.instances.is_empty() && !newer.whole);
    }
}
