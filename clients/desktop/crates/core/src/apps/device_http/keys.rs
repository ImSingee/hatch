//! The key of each App's server and the port it had, kept with what the
//! account's Apps saved on this device: a sign-out deletes them.

use super::check::new_key;
use crate::trust::write_whole;
use serde_json::{Map, Value, json};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};

/// Its name in the account's directory. No App has it: an App id has no dot.
pub const FILE: &str = "device-http.json";

pub struct Keys {
    path: PathBuf,
    /// Once read.
    kept: Mutex<Option<Kept>>,
    /// The account's sessions ended: a sign-out may be moving its directory
    /// away, and a file written now would be the next account's.
    ended: AtomicBool,
}

#[derive(Default)]
struct Kept {
    /// `{ "<appId>": { "key": "…", "port": 8421 } }`
    apps: Map<String, Value>,
    /// The file still has a key that is forgotten.
    owes: bool,
}

impl Keys {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            kept: Mutex::default(),
            ended: AtomicBool::default(),
        }
    }

    pub fn end(&self) {
        // Also waits for a write under way.
        let _kept = self.read();
        self.ended.store(true, Ordering::SeqCst);
    }

    fn read(&self) -> MutexGuard<'_, Option<Kept>> {
        let mut kept = self.kept.lock().unwrap_or_else(|e| e.into_inner());
        kept.get_or_insert_with(|| {
            // One that cannot be read only costs the links given away.
            let read = std::fs::read(&self.path).ok();
            let apps = read.and_then(|bytes| serde_json::from_slice(&bytes).ok());
            Kept {
                apps: apps.unwrap_or_default(),
                owes: false,
            }
        });
        kept
    }

    /// Changes the entry of `app` (`Null`: none), on disk before in memory:
    /// a key that was not kept is never given away.
    fn change(&self, app: &str, change: impl FnOnce(&mut Value)) -> Result<(), String> {
        let mut kept = self.read();
        if self.ended.load(Ordering::SeqCst) {
            return Err("the account's sessions ended".into());
        }
        let kept = kept.get_or_insert_default();
        let mut next = kept.apps.clone();
        let mut entry = next.remove(app).unwrap_or_default();
        change(&mut entry);
        if !entry.is_null() {
            next.insert(app.to_owned(), entry);
        }
        if kept.owes || kept.apps != next {
            // The file is the user's alone, as every temporary file is.
            write_whole(&self.path, Value::from(next.clone()).to_string().as_bytes())?;
            *kept = Kept {
                apps: next,
                owes: false,
            };
        }
        Ok(())
    }

    fn entry(&self, app: &str, name: &str) -> Option<Value> {
        let kept = self.read();
        kept.as_ref()?.apps.get(app)?.get(name).cloned()
    }

    /// The key of `app`, if it has one.
    pub fn known(&self, app: &str) -> Option<String> {
        self.entry(app, "key")?.as_str().map(str::to_owned)
    }

    /// The key of `app`, made on its first use.
    pub fn key(&self, app: &str) -> Result<String, String> {
        match self.known(app) {
            Some(key) => Ok(key),
            None => self.renew(app),
        }
    }

    /// Another key for `app`.
    pub fn renew(&self, app: &str) -> Result<String, String> {
        let key = new_key();
        self.change(app, |entry| {
            let port = entry.get("port").cloned();
            *entry = json!({ "key": key, "port": port });
        })?;
        Ok(key)
    }

    /// The port `app` had last.
    pub fn port(&self, app: &str) -> Option<u16> {
        u16::try_from(self.entry(app, "port")?.as_u64()?).ok()
    }

    /// The next server of `app` has this port, if it can.
    pub fn keep_port(&self, app: &str, port: u16) {
        let kept = self.change(app, |entry| {
            if let Some(entry) = entry.as_object_mut() {
                entry.insert("port".into(), port.into());
            }
        });
        if let Err(why) = kept {
            log::warn!("hatch: could not keep the port of an App's server: {why}");
        }
    }

    /// `app` has no key from now on. After an error the file still has it,
    /// until the next write.
    pub fn forget(&self, app: &str) -> Result<(), String> {
        if let Some(kept) = self.read().as_mut() {
            kept.owes |= kept.apps.remove(app).is_some();
        }
        self.change(app, |entry| *entry = Value::Null)
    }
}

#[cfg(test)]
impl Keys {
    pub fn set(&self, kept: Value) {
        *self.read() = Some(Kept {
            apps: kept.as_object().unwrap().clone(),
            owes: false,
        });
    }
}
