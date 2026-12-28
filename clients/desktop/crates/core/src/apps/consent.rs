//! The second gate of a sensitive native capability
//! (`docs/app-native-runtime.md`, "Device consent"): besides the platform's
//! grant, the user of this device consents, per App. The rule is the one of
//! every shell (`clients/phone-core/fixtures/native-consent/gate.json`), and a
//! port of Android's (`NativeConsent.kt`).

use super::catalog::{ALWAYS_SENSITIVE, Params, SENSITIVE_PARAMS};
use crate::trust::write_whole;
use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::sync::watch;

/// Its name in the account's directory, which a sign-out deletes. No App has
/// it: an App id has no dot.
pub const FILE: &str = "native-consent.json";

/// What consent covers for `capability` used with `params`; `None` when it
/// needs none.
pub fn scope(capability: &str, params: &Params) -> Option<Params> {
    if ALWAYS_SENSITIVE.contains(&capability) {
        return Some(params.clone());
    }
    let (_, name) = SENSITIVE_PARAMS.iter().find(|(id, _)| *id == capability)?;
    let values = params.get(*name).filter(|values| !values.is_empty())?;
    Some(Params::from([((*name).to_owned(), values.clone())]))
}

fn covers(allowed: &Params, scope: &Params) -> bool {
    scope.iter().all(|(name, values)| {
        let allowed = allowed.get(name);
        values
            .iter()
            .all(|value| allowed.is_some_and(|allowed| allowed.contains(value)))
    })
}

/// What the user allowed one App.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Consent {
    pub app_id: String,
    pub capability: String,
    /// When they last did, ISO 8601; `None` when the file does not say.
    pub at: Option<String>,
}

/// The consents of an account on this device: `{ "<appId>": {
/// "<capability>": { "params": {…}, "at": "<ISO 8601>" } } }`. While the
/// file cannot be read nothing may be used, but nothing says either that a
/// consent ended.
pub struct Consents {
    path: PathBuf,
    turn: Mutex<Turn>,
}

#[derive(Default)]
struct Turn {
    /// The account's sessions ended: a sign-out may be moving its directory
    /// away, and a file written now would be the next account's.
    ended: bool,
    /// What ended though the file still has it: it goes with the next write.
    owed: Vec<Narrowed>,
    /// What ended, and stays in the file until something else is gone too.
    held: Vec<Held>,
}

struct Held {
    app: String,
    capability: String,
    /// Tries once more to make the other thing go; whether it is gone.
    gone: Box<dyn Fn() -> bool + Send>,
}

/// Of the consent of `app` only what `most` allows is left (`None`: nothing).
#[derive(PartialEq)]
struct Narrowed {
    app: String,
    capability: String,
    most: Option<Params>,
}

impl Narrowed {
    fn apply(&self, document: &mut Document) {
        let Some(of_app) = document.get_mut(&self.app).and_then(Value::as_object_mut) else {
            return;
        };
        let Some(entry) = of_app.get_mut(&self.capability) else {
            return;
        };
        if let (Some(most), Some(mut allowed)) = (&self.most, params(entry)) {
            if !covers(most, &allowed) {
                for (name, values) in &mut allowed {
                    let most = most.get(name);
                    values.retain(|value| most.is_some_and(|most| most.contains(value)));
                }
                entry["params"] = json!(allowed);
            }
        } else {
            of_app.remove(&self.capability);
            if of_app.is_empty() {
                document.remove(&self.app);
            }
        }
    }
}

/// Why the file does not say.
enum Unread {
    Damaged,
    Failed(String),
}

type Document = Map<String, Value>;

impl Consents {
    pub fn new(path: PathBuf) -> Arc<Self> {
        Arc::new(Self {
            path,
            turn: Mutex::default(),
        })
    }

    /// Nothing is written from now on.
    pub fn end(&self) {
        self.turn().ended = true;
    }

    fn turn(&self) -> MutexGuard<'_, Turn> {
        lock(&self.turn)
    }

    fn read(&self) -> Result<Document, Unread> {
        match std::fs::read(&self.path) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| Unread::Damaged),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Document::new()),
            Err(e) => Err(Unread::Failed(e.to_string())),
        }
    }

    fn known(&self) -> Result<Document, String> {
        self.read().map_err(|why| match why {
            Unread::Damaged => "the consents are damaged".to_owned(),
            Unread::Failed(why) => why,
        })
    }

    /// Writes `document`, from which what is owed is gone.
    fn write(&self, turn: &mut Turn, document: Document) -> Result<(), String> {
        if turn.ended {
            return Err("the account's sessions ended".into());
        }
        write_whole(&self.path, Value::from(document).to_string().as_bytes())?;
        turn.owed.clear();
        Ok(())
    }

    /// Whether the user allowed App `app` all of `scope`.
    pub fn allows(&self, app: &str, capability: &str, scope: &Params) -> bool {
        let turn = self.turn();
        if turn.holds(app, capability) {
            return false;
        }
        let Ok(mut document) = self.read() else {
            return false;
        };
        turn.owed
            .iter()
            .for_each(|ended| ended.apply(&mut document));
        let params = document
            .get(app)
            .and_then(|of| of.get(capability))
            .and_then(params);
        params.is_some_and(|allowed| covers(&allowed, scope))
    }

    /// The user allows `app` also what `scope` says. A damaged file starts
    /// anew.
    pub fn record(&self, app: &str, capability: &str, scope: &Params) -> Result<(), String> {
        self.record_if(app, capability, scope, || true)
    }

    /// [`Self::record`], if `stands` still holds: what ends a consent finds
    /// this one, or is seen by `stands`.
    fn record_if(
        &self,
        app: &str,
        capability: &str,
        scope: &Params,
        stands: impl FnOnce() -> bool,
    ) -> Result<(), String> {
        let mut turn = self.turn();
        if !stands() {
            return Err("what the user was asked for ended".into());
        }
        turn.let_go();
        if turn.holds(app, capability) {
            return Err("what they took back before is not all gone".into());
        }
        let mut document = match self.read() {
            Ok(document) => document,
            Err(Unread::Damaged) => Document::new(),
            Err(Unread::Failed(why)) => return Err(why),
        };
        turn.owed
            .iter()
            .for_each(|ended| ended.apply(&mut document));
        let mut of_app = match document.remove(app) {
            Some(Value::Object(of_app)) => of_app,
            _ => Map::new(),
        };
        let mut allowed = of_app.get(capability).and_then(params).unwrap_or_default();
        for (name, values) in scope {
            let all = allowed.entry(name.clone()).or_default();
            all.extend(values.iter().cloned());
            all.sort();
            all.dedup();
        }
        let entry = json!({ "params": allowed, "at": iso(SystemTime::now()) });
        of_app.insert(capability.to_owned(), entry);
        document.insert(app.to_owned(), of_app.into());
        self.write(&mut turn, document)
    }

    /// Leaves of the consent of `app` only what `most` allows (`None`:
    /// nothing). After an error it is over too, but the file still has it.
    pub fn narrow(&self, app: &str, capability: &str, most: Option<&Params>) -> Result<(), String> {
        let mut turn = self.turn();
        turn.owe(app, capability, most);
        turn.let_go();
        let kept = self.known()?;
        let mut document = kept.clone();
        turn.owed
            .iter()
            .for_each(|ended| ended.apply(&mut document));
        if document == kept {
            turn.owed.clear();
            return Ok(());
        }
        self.write(&mut turn, document)
    }

    /// The consent of `app` is over, though it stays in the list, where the
    /// user can take it back again, until `gone` says that what has to go
    /// with it did. Every later write asks.
    pub fn suspend(&self, app: &str, capability: &str, gone: impl Fn() -> bool + Send + 'static) {
        let mut turn = self.turn();
        if !turn.holds(app, capability) {
            turn.held.push(Held {
                app: app.to_owned(),
                capability: capability.to_owned(),
                gone: Box::new(gone),
            });
        }
    }

    /// Every consent the file has, by App and capability; an error when it
    /// does not say, which is not none.
    pub fn list(&self) -> Result<Vec<Consent>, String> {
        let _turn = self.turn();
        let document = self.known()?;
        let of_app = |(app, of): (&String, &Value)| {
            let entries = of.as_object().into_iter().flatten();
            entries
                .filter(|(_, entry)| params(entry).is_some())
                .map(|(capability, entry)| Consent {
                    app_id: app.clone(),
                    capability: capability.clone(),
                    at: entry.get("at").and_then(Value::as_str).map(str::to_owned),
                })
                .collect::<Vec<_>>()
        };
        Ok(document.iter().flat_map(of_app).collect())
    }
}

impl Turn {
    fn holds(&self, app: &str, capability: &str) -> bool {
        let mut held = self.held.iter();
        held.any(|held| held.app == app && held.capability == capability)
    }

    /// What nothing holds any longer goes with the next write.
    fn let_go(&mut self) {
        for held in std::mem::take(&mut self.held) {
            if (held.gone)() {
                self.owe(&held.app, &held.capability, None);
            } else {
                self.held.push(held);
            }
        }
    }

    fn owe(&mut self, app: &str, capability: &str, most: Option<&Params>) {
        let narrowed = Narrowed {
            app: app.to_owned(),
            capability: capability.to_owned(),
            most: most.cloned(),
        };
        if !self.owed.contains(&narrowed) {
            self.owed.push(narrowed);
        }
    }
}

/// An entry's params; one whose params are no lists of texts is no consent,
/// never an empty one.
fn params(entry: &Value) -> Option<Params> {
    serde_json::from_value(entry.get("params")?.clone()).ok()
}

/// `2026-12-26T19:06:00Z`.
fn iso(at: SystemTime) -> String {
    let seconds = at
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
        .cast_signed();
    let (days, time) = (seconds.div_euclid(86_400), seconds.rem_euclid(86_400));
    // Days since 1970 to a date, in years that begin in March
    // (Howard Hinnant, "chrono-Compatible Low-Level Date Algorithms").
    let days = days + 719_468;
    let era = days.div_euclid(146_097);
    let day = days.rem_euclid(146_097);
    let year = (day - day / 1460 + day / 36_524 - day / 146_096) / 365;
    let day = day - (365 * year + year / 4 - year / 100);
    let from_march = (5 * day + 2) / 153;
    let date = day - (153 * from_march + 2) / 5 + 1;
    let month = if from_march < 10 {
        from_march + 3
    } else {
        from_march - 9
    };
    let year = year + era * 400 + i64::from(month <= 2);
    let (hour, minute, second) = (time / 3600, time / 60 % 60, time % 60);
    format!("{year:04}-{month:02}-{date:02}T{hour:02}:{minute:02}:{second:02}Z")
}

/// What came of asking the user.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Answer {
    Yes,
    No,
    /// They were not asked, or the question went away before they answered.
    Unanswered,
}

/// Called with the user's answer, on any thread.
pub type Answered = Box<dyn FnOnce(Answer) + Send>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Decision {
    Allowed,
    Refused,
    /// The user would have to be asked, and cannot be now.
    NotInFront,
}

type Question = (String, Params);

/// Decides for one run of an App. Only a yes is kept; after a no this run
/// is refused without a question. One question at a time, and calls made
/// meanwhile for the same share what comes of it.
pub struct Gate {
    app: String,
    consents: Arc<Consents>,
    refused: Mutex<HashSet<Question>>,
    underway: Mutex<HashMap<Question, watch::Receiver<Option<Decision>>>>,
    asking: tokio::sync::Mutex<()>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

impl Gate {
    pub fn new(app: &str, consents: Arc<Consents>) -> Self {
        Self {
            app: app.to_owned(),
            consents,
            refused: Mutex::default(),
            underway: Mutex::default(),
            asking: tokio::sync::Mutex::default(),
        }
    }

    /// Whether the App may use `capability` with `params` now; `ask` asks the
    /// user, where it must. Their yes counts while `stands` holds: the App
    /// may still have what they were asked for.
    pub async fn decide(
        &self,
        capability: &str,
        params: &Params,
        ask: impl AsyncFnOnce() -> Answer,
        stands: impl FnOnce() -> bool,
    ) -> Decision {
        let Some(scope) = scope(capability, params) else {
            return Decision::Allowed;
        };
        let question = (capability.to_owned(), scope);
        let (decided, shared) = watch::channel(None);
        let other = {
            let mut underway = lock(&self.underway);
            let other = underway.get(&question).cloned();
            if other.is_none() {
                underway.insert(question.clone(), shared);
            }
            other
        };
        if let Some(mut other) = other {
            let decision = other.wait_for(Option::is_some).await;
            return decision.map_or(Decision::NotInFront, |decision| {
                decision.unwrap_or(Decision::NotInFront)
            });
        }
        let decision = {
            let _asking = self.asking.lock().await;
            self.ask(&question, ask, stands).await
        };
        // First: a call from here on is not one that waited.
        lock(&self.underway).remove(&question);
        let _ = decided.send(Some(decision));
        decision
    }

    async fn ask(
        &self,
        question: &Question,
        ask: impl AsyncFnOnce() -> Answer,
        stands: impl FnOnce() -> bool,
    ) -> Decision {
        let (capability, scope) = question;
        if self.consents.allows(&self.app, capability, scope) {
            return Decision::Allowed;
        }
        if lock(&self.refused).contains(question) {
            return Decision::Refused;
        }
        match ask().await {
            Answer::Yes => match (self.consents).record_if(&self.app, capability, scope, stands) {
                Ok(()) => Decision::Allowed,
                Err(why) => {
                    log::warn!("hatch: could not keep a consent: {why}");
                    Decision::NotInFront
                }
            },
            Answer::No => {
                lock(&self.refused).insert(question.clone());
                Decision::Refused
            }
            Answer::Unanswered => Decision::NotInFront,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;
    use std::time::Duration;

    const CASES: &str =
        include_str!("../../../../../../clients/phone-core/fixtures/native-consent/gate.json");

    #[derive(Deserialize)]
    struct Cases {
        cases: Vec<Case>,
    }

    #[derive(Deserialize)]
    struct Case {
        name: String,
        capability: Option<String>,
        steps: Vec<Step>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Step {
        method: Option<String>,
        window: Option<bool>,
        #[serde(default)]
        params: Params,
        asks: Option<String>,
        expected: Option<String>,
        #[serde(default)]
        new_run: bool,
        #[serde(default)]
        withdraw: bool,
    }

    #[tokio::test]
    async fn it_asks_as_every_shell_does() {
        let cases: Cases = serde_json::from_str(CASES).unwrap();
        for case in cases.cases {
            let name = &case.name;
            let dir = tempfile::tempdir().unwrap();
            let consents = Consents::new(dir.path().join(FILE));
            let capability = case.capability.as_deref().unwrap_or("alarm");
            let mut gate = Gate::new("app1", consents.clone());
            for (index, step) in case.steps.iter().enumerate() {
                if step.new_run {
                    gate = Gate::new("app1", consents.clone());
                    continue;
                }
                if step.withdraw {
                    consents.narrow("app1", capability, None).unwrap();
                    continue;
                }
                // A method that needs no consent comes to no gate.
                if step.method.is_some() {
                    continue;
                }
                let mut asked = false;
                let ask = async || {
                    if step.window == Some(false) {
                        return Answer::Unanswered;
                    }
                    asked = true;
                    match step.asks.as_deref() {
                        Some("yes") => Answer::Yes,
                        Some("no") => Answer::No,
                        _ => Answer::Unanswered,
                    }
                };
                let decision = match gate.decide(capability, &step.params, ask, || true).await {
                    Decision::Allowed => "allowed",
                    Decision::Refused => "refused",
                    Decision::NotInFront => "notInFront",
                };
                assert_eq!(Some(decision), step.expected.as_deref(), "{name}: {index}");
                assert_eq!(asked, step.asks.is_some(), "{name}: {index}");
            }
        }
    }

    fn alarm() -> Params {
        Params::new()
    }

    #[tokio::test]
    async fn calls_made_while_the_user_is_asked_share_the_answer() {
        let dir = tempfile::tempdir().unwrap();
        let gate = Gate::new("app1", Consents::new(dir.path().join(FILE)));
        let params = alarm();
        let first = gate.decide(
            "alarm",
            &params,
            async || {
                tokio::time::sleep(Duration::from_millis(50)).await;
                Answer::Unanswered
            },
            || true,
        );
        let second = gate.decide("alarm", &params, async || panic!("asked twice"), || true);
        let decided = tokio::join!(first, second);
        assert_eq!(decided, (Decision::NotInFront, Decision::NotInFront));

        // What they were asked for ended as they said yes.
        let late = gate.decide("alarm", &params, async || Answer::Yes, || false);
        assert_eq!(late.await, Decision::NotInFront);
        assert!(!gate.consents.allows("app1", "alarm", &params));
    }

    #[test]
    fn a_file_that_does_not_say_allows_nothing_and_ends_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE);
        let consents = Consents::new(path.clone());
        std::fs::write(&path, "{").unwrap();
        assert!(!consents.allows("app1", "alarm", &alarm()));
        assert!(consents.list().is_err());
        assert!(consents.narrow("app1", "alarm", None).is_err());
        // The user is asked again, and the file starts anew.
        consents.record("app1", "alarm", &alarm()).unwrap();
        assert!(consents.allows("app1", "alarm", &alarm()));
        // Params that are no lists are no consent to everything.
        std::fs::write(&path, r#"{"app1":{"alarm":{"params":7}}}"#).unwrap();
        assert!(!consents.allows("app1", "alarm", &alarm()));
    }

    /// What could not be written is over all the same, and written with what
    /// comes next.
    #[cfg(unix)]
    #[test]
    fn a_consent_that_ended_stays_so_though_the_disk_refuses() {
        use std::os::unix::fs::PermissionsExt as _;
        let dir = tempfile::tempdir().unwrap();
        let may_write = |mode| {
            let mode = std::fs::Permissions::from_mode(mode);
            std::fs::set_permissions(dir.path(), mode).unwrap();
        };
        let open = Params::from([("access".into(), vec!["open".into()])]);
        let consents = Consents::new(dir.path().join(FILE));
        for app in ["app1", "app2"] {
            consents.record(app, "device-http", &open).unwrap();
        }
        may_write(0o500);
        let link = Params::new();
        assert!(consents.narrow("app1", "device-http", Some(&link)).is_err());
        assert!(consents.narrow("app2", "device-http", None).is_err());
        may_write(0o700);
        // The grant is back.
        consents.narrow("app1", "device-http", Some(&open)).unwrap();
        for consents in [&consents, &Consents::new(dir.path().join(FILE))] {
            assert!(!consents.allows("app1", "device-http", &open));
            assert!(consents.allows("app1", "device-http", &link));
            assert!(!consents.allows("app2", "device-http", &link));
        }
    }

    #[test]
    fn nothing_is_written_once_the_account_signs_out() {
        let dir = tempfile::tempdir().unwrap();
        let consents = Consents::new(dir.path().join(FILE));
        consents.end();
        assert!(consents.record("app1", "alarm", &alarm()).is_err());
        assert!(!dir.path().join(FILE).exists());
    }

    #[test]
    fn it_says_when_as_a_date_of_the_calendar() {
        for (seconds, said) in [
            (0, "1970-01-01T00:00:00Z"),
            (951_782_399, "2000-02-28T23:59:59Z"),
            (951_782_400, "2000-02-29T00:00:00Z"),
            (1_798_287_960, "2026-12-26T12:26:00Z"),
            (4_107_542_400, "2100-03-01T00:00:00Z"),
        ] {
            assert_eq!(iso(UNIX_EPOCH + Duration::from_secs(seconds)), said);
        }
    }
}
