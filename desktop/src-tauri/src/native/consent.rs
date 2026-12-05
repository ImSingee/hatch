//! The second gate of a sensitive native capability: besides the platform's
//! grant, the device's user consents, per App, on this device. The shell
//! asks before the App first uses the sensitive part (its prompt names the
//! App), keeps the answer on the device, and its settings can revoke it.
//!
//! No capability this shell offers is sensitive yet, so nothing asks the
//! gate; the store and the gate are ready for the first one.
#![cfg_attr(not(test), allow(dead_code))]

use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use super::capabilities::{self, Params};

/// What consent covers for `capability` granted with `params`: `None` when
/// it needs none; for a capability sensitive as a whole, all its params
/// (possibly none); for one sensitive through a param (`media` capturing),
/// that param alone.
pub fn scope(capability: &str, params: &Params) -> Option<Params> {
    if !capabilities::is_sensitive(capability, params) {
        return None;
    }
    match capabilities::sensitive_param(capability) {
        Some(param) => Some(Params::from([(
            param.to_owned(),
            params.get(param).cloned().unwrap_or_default(),
        )])),
        None => Some(params.clone()),
    }
}

/// Whether `consented` names every value `scope` does.
fn covers(consented: &Params, scope: &Params) -> bool {
    scope.iter().all(|(name, values)| {
        values
            .iter()
            .all(|value| consented.get(name).is_some_and(|c| c.contains(value)))
    })
}

/// One App's consent to one capability, for the shell's settings.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConsentEntry {
    pub app_id: String,
    pub capability: String,
    pub params: Params,
    /// When it was last given, ISO 8601 in UTC.
    pub at: String,
}

#[derive(Debug, Clone, Serialize)]
struct Stored {
    params: Params,
    at: String,
}

/// App id, then capability.
type Document = BTreeMap<String, BTreeMap<String, Stored>>;

/// Consents, in one JSON file of the signed-in account's directory (per
/// instance and account), so signing out deletes them and another account
/// is asked again; consent belongs to the device user of that account:
/// `{ "<appId>": { "<capability>": { "params": {...}, "at":
/// "<ISO 8601>" } } }`. A file that does not parse reads as no consent.
pub struct NativeConsentStore {
    file: PathBuf,
    /// Read-modify-write takes turns.
    lock: Mutex<()>,
    now: Box<dyn Fn() -> SystemTime + Send + Sync>,
}

impl NativeConsentStore {
    pub const FILE_NAME: &'static str = "native-consent.json";

    pub fn new(directory: &Path) -> Self {
        Self::with_clock(directory, SystemTime::now)
    }

    pub fn with_clock(
        directory: &Path,
        now: impl Fn() -> SystemTime + Send + Sync + 'static,
    ) -> Self {
        Self {
            file: directory.join(Self::FILE_NAME),
            lock: Mutex::new(()),
            now: Box::new(now),
        }
    }

    fn read(&self) -> Document {
        let Ok(text) = std::fs::read(&self.file) else {
            return Document::new();
        };
        let Ok(Value::Object(apps)) = serde_json::from_slice::<Value>(&text) else {
            return Document::new();
        };
        let mut document = Document::new();
        for (app_id, capabilities) in apps {
            let Value::Object(capabilities) = capabilities else {
                continue;
            };
            let entries: BTreeMap<String, Stored> = capabilities
                .into_iter()
                .filter_map(|(capability, entry)| {
                    entry.as_object()?;
                    // A record whose params are not a map of string lists
                    // is no consent, never an empty scope.
                    let params = read_params(entry.get("params"))?;
                    Some((
                        capability,
                        Stored {
                            params,
                            at: entry
                                .get("at")
                                .and_then(Value::as_str)
                                .unwrap_or_default()
                                .to_owned(),
                        },
                    ))
                })
                .collect();
            if !entries.is_empty() {
                document.insert(app_id, entries);
            }
        }
        document
    }

    /// Writes a temporary file beside the store, then renames it over the
    /// store: a reader sees the old file or the new one, never part of one.
    fn write(&self, document: &Document) -> std::io::Result<()> {
        static SEQUENCE: AtomicU64 = AtomicU64::new(0);
        let directory = self
            .file
            .parent()
            .expect("the store's file is in a directory");
        std::fs::create_dir_all(directory)?;
        let temporary = directory.join(format!(
            ".{}.{}-{}.tmp",
            Self::FILE_NAME,
            std::process::id(),
            SEQUENCE.fetch_add(1, Ordering::Relaxed)
        ));
        let bytes = serde_json::to_vec(document).map_err(std::io::Error::other)?;
        let written = std::fs::write(&temporary, bytes)
            .and_then(|()| std::fs::rename(&temporary, &self.file));
        if written.is_err() {
            let _ = std::fs::remove_file(&temporary);
        }
        written
    }

    fn change(&self, edit: impl FnOnce(&mut Document)) -> std::io::Result<()> {
        let _turn = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut document = self.read();
        edit(&mut document);
        self.write(&document)
    }

    /// Whether the App's consent to `capability` covers every value of
    /// `scope`. An App never asked has not consented, even to an empty
    /// scope.
    pub fn is_consented(&self, app_id: &str, capability: &str, scope: &Params) -> bool {
        let _turn = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        self.read()
            .get(app_id)
            .and_then(|capabilities| capabilities.get(capability))
            .is_some_and(|stored| covers(&stored.params, scope))
    }

    /// Adds `scope` to what the App's consent to `capability` covers.
    pub fn record(&self, app_id: &str, capability: &str, scope: &Params) -> std::io::Result<()> {
        let at = iso_utc((self.now)());
        self.change(|document| {
            let capabilities = document.entry(app_id.to_owned()).or_default();
            let mut params = capabilities
                .remove(capability)
                .map(|stored| stored.params)
                .unwrap_or_default();
            for (name, values) in scope {
                let merged = params.entry(name.clone()).or_default();
                merged.extend(values.iter().cloned());
                merged.sort();
                merged.dedup();
            }
            capabilities.insert(capability.to_owned(), Stored { params, at });
        })
    }

    pub fn revoke(&self, app_id: &str, capability: &str) -> std::io::Result<()> {
        self.change(|document| {
            if let Some(capabilities) = document.get_mut(app_id) {
                capabilities.remove(capability);
                if capabilities.is_empty() {
                    document.remove(app_id);
                }
            }
        })
    }

    pub fn revoke_app(&self, app_id: &str) -> std::io::Result<()> {
        self.change(|document| {
            document.remove(app_id);
        })
    }

    /// Every consent, by App then capability.
    pub fn entries(&self) -> Vec<ConsentEntry> {
        let _turn = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        self.read()
            .into_iter()
            .flat_map(|(app_id, capabilities)| {
                capabilities
                    .into_iter()
                    .map(move |(capability, stored)| ConsentEntry {
                        app_id: app_id.clone(),
                        capability,
                        params: stored.params,
                        at: stored.at,
                    })
            })
            .collect()
    }
}

/// Params as stored; values that are not lists of strings are dropped.
/// A stored scope: a map of string lists, or None for anything else.
fn read_params(value: Option<&Value>) -> Option<Params> {
    let Some(Value::Object(map)) = value else {
        return None;
    };
    map.iter()
        .map(|(name, values)| {
            let values = values
                .as_array()?
                .iter()
                .map(|v| v.as_str().map(str::to_owned))
                .collect::<Option<Vec<_>>>()?;
            Some((name.clone(), values))
        })
        .collect()
}

/// `time` as `YYYY-MM-DDTHH:MM:SSZ`.
fn iso_utc(time: SystemTime) -> String {
    let seconds = match time.duration_since(UNIX_EPOCH) {
        Ok(since) => since.as_secs() as i64,
        Err(before) => -(before.duration().as_secs() as i64),
    };
    let days = seconds.div_euclid(86_400);
    let of_day = seconds.rem_euclid(86_400);
    // Civil date from days since 1970-01-01 (proleptic Gregorian).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let day_of_era = z.rem_euclid(146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted_month + 2) / 5 + 1;
    let month = if shifted_month < 10 {
        shifted_month + 3
    } else {
        shifted_month - 9
    };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        of_day / 3_600,
        of_day % 3_600 / 60,
        of_day % 60
    )
}

/// Asks the device's user; the shell's prompt names the App.
pub trait NativeConsentPrompt: Send + Sync {
    fn ask(
        &self,
        app_name: &str,
        capability: &str,
        scope: &Params,
    ) -> impl Future<Output = bool> + Send;
}

/// Decides whether an App may use a capability's sensitive part now: yes
/// when it has none or the user consented before; otherwise the user is
/// asked, and only a yes is kept (a no asks again next time).
pub struct NativeConsentGate<P> {
    store: Arc<NativeConsentStore>,
    prompt: P,
}

impl<P: NativeConsentPrompt> NativeConsentGate<P> {
    pub fn new(store: Arc<NativeConsentStore>, prompt: P) -> Self {
        Self { store, prompt }
    }

    pub async fn allow(
        &self,
        app_id: &str,
        app_name: &str,
        capability: &str,
        params: &Params,
    ) -> bool {
        let Some(scope) = scope(capability, params) else {
            return true;
        };
        if self.store.is_consented(app_id, capability, &scope) {
            return true;
        }
        if !self.prompt.ask(app_name, capability, &scope).await {
            return false;
        }
        if let Err(error) = self.store.record(app_id, capability, &scope) {
            log::warn!("could not keep the consent of {app_id} to {capability}: {error}");
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn params(pairs: &[(&str, &[&str])]) -> Params {
        pairs
            .iter()
            .map(|(name, values)| {
                (
                    (*name).to_owned(),
                    values.iter().map(|v| (*v).to_owned()).collect(),
                )
            })
            .collect()
    }

    /// 2026-12-02T10:30:05Z.
    fn clock() -> SystemTime {
        UNIX_EPOCH + Duration::from_secs(1_796_207_405)
    }

    fn store(directory: &Path) -> NativeConsentStore {
        NativeConsentStore::with_clock(directory, clock)
    }

    #[test]
    fn scope_is_the_sensitive_part() {
        assert_eq!(scope("widget", &Params::new()), None);
        assert_eq!(scope("media", &params(&[("capture", &[])])), None);
        assert_eq!(scope("media", &Params::new()), None);
        assert_eq!(
            scope(
                "media",
                &params(&[("capture", &["camera"]), ("formats", &["video"])])
            ),
            Some(params(&[("capture", &["camera"])]))
        );
        assert_eq!(
            scope("health", &params(&[("types", &["steps", "sleep"])])),
            Some(params(&[("types", &["steps", "sleep"])]))
        );
        assert_eq!(scope("alarm", &Params::new()), Some(Params::new()));
        assert_eq!(scope("device-http", &Params::new()), Some(Params::new()));
    }

    #[test]
    fn the_store_covers_what_was_recorded() {
        let dir = tempfile::tempdir().unwrap();
        let store = store(dir.path());
        let steps = params(&[("types", &["steps"])]);
        // Never asked: not even an empty scope is consented.
        assert!(!store.is_consented("app-a", "alarm", &Params::new()));
        assert!(!store.is_consented("app-a", "health", &steps));

        store.record("app-a", "health", &steps).unwrap();
        store
            .record(
                "app-a",
                "health",
                &params(&[("types", &["sleep", "steps"])]),
            )
            .unwrap();
        store.record("app-a", "alarm", &Params::new()).unwrap();
        assert!(store.is_consented("app-a", "health", &steps));
        assert!(store.is_consented(
            "app-a",
            "health",
            &params(&[("types", &["sleep", "steps"])])
        ));
        assert!(!store.is_consented(
            "app-a",
            "health",
            &params(&[("types", &["steps", "weight"])])
        ));
        assert!(store.is_consented("app-a", "alarm", &Params::new()));
        // Per App.
        assert!(!store.is_consented("app-b", "health", &steps));

        // Kept across stores of the same directory, merged and sorted.
        let again = NativeConsentStore::new(dir.path());
        assert_eq!(
            again.entries(),
            [
                ConsentEntry {
                    app_id: "app-a".into(),
                    capability: "alarm".into(),
                    params: Params::new(),
                    at: "2026-12-02T10:30:05Z".into(),
                },
                ConsentEntry {
                    app_id: "app-a".into(),
                    capability: "health".into(),
                    params: params(&[("types", &["sleep", "steps"])]),
                    at: "2026-12-02T10:30:05Z".into(),
                },
            ]
        );
        let written: Value = serde_json::from_slice(
            &std::fs::read(dir.path().join(NativeConsentStore::FILE_NAME)).unwrap(),
        )
        .unwrap();
        assert_eq!(
            written["app-a"]["health"],
            serde_json::json!({ "params": { "types": ["sleep", "steps"] }, "at": "2026-12-02T10:30:05Z" })
        );
        // Nothing but the store is left in the directory.
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn revoking_removes_consent() {
        let dir = tempfile::tempdir().unwrap();
        let store = store(dir.path());
        store.record("app-a", "alarm", &Params::new()).unwrap();
        store
            .record("app-a", "device-http", &Params::new())
            .unwrap();
        store.record("app-b", "alarm", &Params::new()).unwrap();
        store.revoke("app-a", "alarm").unwrap();
        assert!(!store.is_consented("app-a", "alarm", &Params::new()));
        assert!(store.is_consented("app-a", "device-http", &Params::new()));
        store.revoke_app("app-a").unwrap();
        assert!(!store.is_consented("app-a", "device-http", &Params::new()));
        assert!(store.is_consented("app-b", "alarm", &Params::new()));
        store.revoke("app-b", "alarm").unwrap();
        assert!(store.entries().is_empty());
        // Revoking what is not there is no error.
        store.revoke("app-c", "alarm").unwrap();
        store.revoke_app("app-c").unwrap();
    }

    #[test]
    fn a_corrupt_file_reads_as_no_consent() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(NativeConsentStore::FILE_NAME);
        let store = store(dir.path());
        for corrupt in [
            "{ not json",
            "[]",
            "\"x\"",
            r#"{ "app-a": [] }"#,
            r#"{ "app-a": { "alarm": 3 } }"#,
            r#"{ "app-a": { "alarm": {} } }"#,
            r#"{ "app-a": { "alarm": { "params": 3 } } }"#,
            r#"{ "app-a": { "alarm": { "params": { "types": "steps" } } } }"#,
            r#"{ "app-a": { "alarm": { "params": { "types": [1] } } } }"#,
        ] {
            std::fs::write(&file, corrupt).unwrap();
            assert!(
                !store.is_consented("app-a", "alarm", &Params::new()),
                "{corrupt}"
            );
            assert!(store.entries().is_empty(), "{corrupt}");
        }
        // Recording replaces it.
        store.record("app-a", "alarm", &Params::new()).unwrap();
        assert!(store.is_consented("app-a", "alarm", &Params::new()));
    }

    /// Answers with `answer` and counts the questions.
    struct Prompt {
        answer: bool,
        asked: Mutex<Vec<(String, String, Params)>>,
    }

    impl Prompt {
        fn new(answer: bool) -> Self {
            Self {
                answer,
                asked: Mutex::new(Vec::new()),
            }
        }
    }

    impl NativeConsentPrompt for &Prompt {
        async fn ask(&self, app_name: &str, capability: &str, scope: &Params) -> bool {
            self.asked.lock().unwrap().push((
                app_name.to_owned(),
                capability.to_owned(),
                scope.clone(),
            ));
            self.answer
        }
    }

    fn allow(
        gate: &NativeConsentGate<&Prompt>,
        app_id: &str,
        capability: &str,
        params: &Params,
    ) -> bool {
        tauri::async_runtime::block_on(gate.allow(app_id, "Field Notes", capability, params))
    }

    #[test]
    fn the_gate_asks_once_and_keeps_a_yes() {
        let dir = tempfile::tempdir().unwrap();
        let store = Arc::new(store(dir.path()));
        let prompt = Prompt::new(true);
        let gate = NativeConsentGate::new(store.clone(), &prompt);
        let capture = params(&[("capture", &["camera"]), ("formats", &["video"])]);
        // Not sensitive: never asked.
        assert!(allow(&gate, "app-a", "widget", &Params::new()));
        assert!(allow(
            &gate,
            "app-a",
            "media",
            &params(&[("formats", &["video"])])
        ));
        assert!(prompt.asked.lock().unwrap().is_empty());
        // Sensitive: asked with the App's name and the sensitive scope, once.
        assert!(allow(&gate, "app-a", "media", &capture));
        assert!(allow(&gate, "app-a", "media", &capture));
        assert_eq!(
            *prompt.asked.lock().unwrap(),
            [(
                "Field Notes".to_owned(),
                "media".to_owned(),
                params(&[("capture", &["camera"])])
            )]
        );
        assert!(store.is_consented("app-a", "media", &params(&[("capture", &["camera"])])));
        // A wider scope asks again.
        assert!(allow(
            &gate,
            "app-a",
            "media",
            &params(&[("capture", &["camera", "microphone"])])
        ));
        assert_eq!(prompt.asked.lock().unwrap().len(), 2);
    }

    #[test]
    fn the_gate_does_not_keep_a_no() {
        let dir = tempfile::tempdir().unwrap();
        let store = Arc::new(store(dir.path()));
        let prompt = Prompt::new(false);
        let gate = NativeConsentGate::new(store.clone(), &prompt);
        assert!(!allow(&gate, "app-a", "alarm", &Params::new()));
        assert!(!allow(&gate, "app-a", "alarm", &Params::new()));
        assert_eq!(prompt.asked.lock().unwrap().len(), 2);
        assert!(store.entries().is_empty());
    }
}
