//! The Apps' actions in Shortcuts and Siri (`docs/app-actions.md`): the
//! system has only Swift declare them (`macos/intents/Intents.swift`), and
//! that asks here, in JSON, for all it shows and does. A build without the
//! Swift part ([`offer`] is not called) offers none, and starts as ever.

use super::macos::{bundle_id, stop};
use super::{macos_fullscreen, macos_login};
use crate::platform;
use crate::shell::{DesktopHost, DesktopShell};
use dispatch2::{DispatchQueue, DispatchTime};
use hatch_desktop_core::apps::app_actions::choices::Item;
use hatch_desktop_core::apps::app_actions::outcome::{Failure, Named};
use hatch_desktop_core::apps::app_actions::{ActionRef, AppRef, Fields, Locale};
use hatch_desktop_core::host::app_actions::{Ran, Unmet};
use hatch_desktop_core::host::quiet::Use;
use hatch_desktop_core::menu_bar::LoginItem;
use hatch_desktop_core::tongue::Tongue;
use nsh_platform_macos::objc2::MainThreadMarker;
use nsh_platform_macos::objc2::rc::autoreleasepool;
use nsh_platform_macos::objc2_app_kit::NSApplicationActivationPolicy;
use nsh_platform_macos::objc2_foundation::{
    NSComparisonResult, NSDate, NSDateFormatter, NSLocale, NSOperatingSystemVersion, NSProcessInfo,
    NSString, ns_string,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::cmp::Ordering;
use std::collections::HashMap;
use std::ffi::c_void;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::atomic::{AtomicBool, Ordering as Memory};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, OnceLock, PoisonError, Weak};
use std::time::{Duration, Instant};
use tokio::runtime::Handle;

/// How long what is asked before the host is up waits for it.
const START: Duration = Duration::from_secs(10);
/// How long a start that failed stays to say so.
const FAREWELL: Duration = Duration::from_secs(5);
/// The changes of so long are one for Siri.
const CHANGES: Duration = Duration::from_secs(1);

/// Has the Swift part tell the system that the Apps' actions changed.
static CHANGED: OnceLock<fn()> = OnceLock::new();
static BRIDGE: Bridge = Bridge::new();

/// This build has the Swift part, which `changed` tells of a change. Before
/// the app starts.
pub fn offer(changed: fn()) {
    let _ = CHANGED.set(changed);
}

/// Whether Shortcuts lists the actions: they need macOS 14
/// (`@IntentParameterDependency`).
fn offers() -> bool {
    let from = NSOperatingSystemVersion {
        majorVersion: 14,
        minorVersion: 0,
        patchVersion: 0,
    };
    CHANGED.get().is_some() && NSProcessInfo::processInfo().isOperatingSystemAtLeastVersion(from)
}

/// Whether the system started this process for a shortcut. It then lets it
/// show nothing by itself, which it does to no app the user opens. On the
/// main thread, before the app is given a policy.
pub fn started_for_one() -> bool {
    if !offers() || bundle_id().is_none() {
        return false;
    }
    let mtm = MainThreadMarker::new().expect("on the main thread");
    let policy = macos_fullscreen::application(mtm).activationPolicy();
    policy == NSApplicationActivationPolicy::Prohibited && !opens_at_login()
}

/// Where Hatch opens at login, a start nobody sees may be that one, which is
/// to stay: whether the system tells the two apart is not known.
fn opens_at_login() -> bool {
    let bundle = platform::installation().map(|app| app.root);
    let item = bundle.and_then(|it| macos_login::login_item(&it));
    item.is_some_and(|it| it.get() == Ok(LoginItem::On))
}

/// Offers the Apps' actions of `host`, and answers what waits for it.
pub fn serve(host: &Arc<DesktopHost>, runtime: Handle) {
    if offers() {
        host.serve_app_actions(Arc::new(Names));
        BRIDGE.set(Hatch::Runs(Arc::downgrade(host), runtime));
    }
}

/// Hatch, started for a shortcut, cannot run: whoever asked is told, and
/// opening it says why. On the main thread; returns once they had the time to
/// ask.
pub(super) fn farewell() {
    BRIDGE.set(Hatch::Failed);
    let mtm = MainThreadMarker::new().expect("on the main thread");
    let app = macos_fullscreen::application(mtm);
    app.setActivationPolicy(NSApplicationActivationPolicy::Prohibited);
    later(FAREWELL, stop);
    // The system hands an app what it asks only while this runs.
    app.run();
}

/// Siri may name other Apps and actions from now on. Any thread.
pub fn changed() {
    static DUE: AtomicBool = AtomicBool::new(false);
    let Some(changed) = CHANGED.get() else { return };
    if !DUE.swap(true, Memory::SeqCst) {
        later(CHANGES, || {
            DUE.store(false, Memory::SeqCst);
            changed();
        });
    }
}

fn later(after: Duration, then: impl FnOnce() + Send + 'static) {
    let time = DispatchTime::try_from(after).expect("a few seconds");
    let _ = DispatchQueue::main().after(time, then);
}

// ---- What the Swift part asks ----

/// Takes the context it was given and the answer, for as long as the call.
pub type Answer = extern "C" fn(*mut c_void, *const u8, usize);

/// Answers `request` once, on any thread.
pub fn ask(request: &[u8], context: *mut c_void, answer: Answer) {
    let reply = Reply {
        context,
        answer,
        given: false,
    };
    // A panic must not reach Swift; the reply, dropped, still answers.
    let asked = catch_unwind(AssertUnwindSafe(|| BRIDGE.ask(request, reply)));
    if asked.is_err() {
        log::error!("hatch: a question of Shortcuts' was not understood");
    }
}

struct Reply {
    context: *mut c_void,
    answer: Answer,
    given: bool,
}

// SAFETY: the context is a pointer the Swift part takes back on any thread.
unsafe impl Send for Reply {}

impl Reply {
    fn give(mut self, answer: &Value) {
        self.send(answer);
    }

    fn send(&mut self, answer: &Value) {
        self.given = true;
        let answer = answer.to_string();
        (self.answer)(self.context, answer.as_ptr(), answer.len());
    }
}

/// Whoever waits is told also where nothing else did.
impl Drop for Reply {
    fn drop(&mut self) {
        if !self.given {
            self.send(&not_there());
        }
    }
}

/// `Hatch.Request` there.
#[derive(Deserialize)]
#[serde(tag = "ask", rename_all = "camelCase")]
enum Request {
    /// A run begins: Hatch does not end by itself until [`Self::End`], also
    /// not while the user is asked something.
    Begin,
    End {
        r#use: u64,
    },
    /// What to pick from before the user searches.
    Suggested {
        of: Kind,
    },
    Matching {
        of: Kind,
        text: String,
    },
    /// What a saved shortcut names.
    Of {
        of: Kind,
        ids: Vec<String>,
    },
    /// The values of the action's choice.
    Options {
        id: String,
    },
    Run {
        id: String,
        #[serde(default)]
        fields: Fields,
        user: Option<String>,
    },
    Open {
        id: String,
    },
}

impl Request {
    /// For the log, which nothing of the user's goes into.
    fn kind(&self) -> &'static str {
        match self {
            Self::Begin => "the begin of a run",
            Self::End { .. } => "the end of a run",
            Self::Suggested { .. } => "what to pick from",
            Self::Matching { .. } => "a search",
            Self::Of { .. } => "what a shortcut names",
            Self::Options { .. } => "the options of a choice",
            Self::Run { .. } => "a run",
            Self::Open { .. } => "an App to open",
        }
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Kind {
    Apps,
    Actions,
}

/// Not running, or about to end. What helps is the same.
fn not_there() -> Value {
    failed(&Failure::Locked)
}

/// `failure` of no App known here.
fn failed(failure: &Failure) -> Value {
    let named = Named {
        app: None,
        host: "Hatch",
    };
    let tongue = Tongue::of_device(&platform::languages());
    json!({ "failed": failure.words(tongue, named) })
}

#[derive(Clone)]
enum Hatch {
    Starts,
    Runs(Weak<DesktopHost>, Handle),
    Failed,
}

struct Bridge {
    state: Mutex<State>,
    came: Condvar,
}

struct State {
    hatch: Hatch,
    /// The runs under way, by the number the Swift part knows each by.
    uses: Option<HashMap<u64, Use<DesktopShell>>>,
    last: u64,
}

impl Bridge {
    const fn new() -> Self {
        Self {
            state: Mutex::new(State {
                hatch: Hatch::Starts,
                uses: None,
                last: 0,
            }),
            came: Condvar::new(),
        }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn set(&self, hatch: Hatch) {
        self.state().hatch = hatch;
        self.came.notify_all();
    }

    fn ask(&'static self, request: &[u8], reply: Reply) {
        let request: Request = match serde_json::from_slice(request) {
            Ok(request) => request,
            Err(why) => {
                log::error!("hatch: a question of Shortcuts' was not understood: {why}");
                return;
            }
        };
        let hatch = self.state().hatch.clone();
        match hatch {
            Hatch::Starts => {
                // The thread is the system's, and not to be held up.
                let waits = move || {
                    let started = |state: &mut State| matches!(state.hatch, Hatch::Starts);
                    let waited = self.came.wait_timeout_while(self.state(), START, started);
                    let hatch = waited
                        .unwrap_or_else(PoisonError::into_inner)
                        .0
                        .hatch
                        .clone();
                    self.pass(hatch, request, reply);
                };
                let _ = std::thread::Builder::new().spawn(waits);
            }
            hatch => self.pass(hatch, request, reply),
        }
    }

    fn pass(&'static self, hatch: Hatch, request: Request, reply: Reply) {
        if let Hatch::Runs(host, runtime) = hatch
            && let Some(host) = host.upgrade()
        {
            runtime.spawn(async move {
                let (what, begun) = (request.kind(), Instant::now());
                let answer = self.answer(&host, request).await;
                // Not held longer than the question: with the answer, whoever
                // asked goes on.
                drop(host);
                let took = begun.elapsed().as_millis();
                log::debug!("hatch: Shortcuts asked for {what}, answered in {took} ms");
                reply.give(&answer);
            });
        }
    }

    async fn answer(&self, host: &Arc<DesktopHost>, request: Request) -> Value {
        if let Request::End { r#use } = request {
            let ended = self.state().uses.as_mut().and_then(|it| it.remove(&r#use));
            // Not under the lock: it may have the host end.
            drop(ended);
            return json!({});
        }
        let Some(used) = host.begin_use() else {
            return not_there();
        };
        match request {
            Request::Begin => {
                let mut state = self.state();
                state.last += 1;
                let id = state.last;
                state.uses.get_or_insert_default().insert(id, used);
                json!({ "use": id })
            }
            Request::End { .. } => unreachable!("answered above"),
            Request::Suggested { of } => {
                host.renew_shortcuts().await;
                items(host, of, None)
            }
            Request::Matching { of, text } => items(host, of, Some(&text)),
            Request::Of { of, ids } => match of {
                Kind::Apps => {
                    let ids: Vec<_> = ids.iter().filter_map(|it| AppRef::parse(it)).collect();
                    listed(host, host.shortcut_apps_of(&ids), |it| it)
                }
                Kind::Actions => {
                    let ids: Vec<_> = ids.iter().filter_map(|it| ActionRef::parse(it)).collect();
                    listed(host, host.shortcut_actions_of(&ids), |it| &it.app)
                }
            },
            Request::Options { id } => {
                let options = ActionRef::parse(&id).map(|id| host.shortcut_options(&id));
                json!({ "options": options.unwrap_or_default() })
            }
            Request::Run { id, fields, user } => {
                let Some(id) = ActionRef::parse(&id) else {
                    return failed(&Failure::Gone);
                };
                match host.run_shortcut(&id, &fields, user.as_deref()).await {
                    Ok(Ran::Done { dialog, value }) => {
                        json!({ "done": { "dialog": dialog, "value": value } })
                    }
                    Ok(Ran::Asks { user, inputs }) => {
                        let inputs = inputs.iter().map(|it| {
                            json!({ "type": it.kind, "question": it.question(), "options": it.options })
                        });
                        json!({ "asks": { "user": user, "inputs": inputs.collect::<Vec<_>>() } })
                    }
                    Err(Unmet { words, .. }) => json!({ "failed": words }),
                }
            }
            Request::Open { id } => {
                let Some(id) = AppRef::parse(&id) else {
                    return failed(&Failure::NoApp);
                };
                match host.open_shortcut(&id).await {
                    Ok(()) => json!({}),
                    Err(Unmet { words, .. }) => json!({ "failed": words }),
                }
            }
        }
    }
}

fn items(host: &DesktopHost, of: Kind, text: Option<&str>) -> Value {
    match of {
        Kind::Apps => listed(host, host.shortcut_apps(text), |it| it),
        Kind::Actions => listed(host, host.shortcut_actions(text), |it| &it.app),
    }
}

/// `items` with the icon of the App each is `of`.
fn listed<Id: ToString>(
    host: &DesktopHost,
    items: Vec<Item<Id>>,
    of: impl Fn(&Id) -> &AppRef,
) -> Value {
    let items = items.iter().map(|it| {
        json!({
            "id": it.id.to_string(),
            "title": it.title,
            "subtitle": it.subtitle,
            "icon": host.shortcut_icon(of(&it.id)),
        })
    });
    json!({ "items": items.collect::<Vec<_>>() })
}

// ---- Names, as the system compares them ----

struct Names;

impl Locale for Names {
    fn order(&self, a: &str, b: &str) -> Ordering {
        autoreleasepool(|_| {
            let (a, b) = (NSString::from_str(a), NSString::from_str(b));
            // As the Finder does.
            order(a.localizedStandardCompare(&b))
        })
    }

    fn finds(&self, text: &str, word: &str) -> bool {
        autoreleasepool(|_| {
            let text = NSString::from_str(text);
            text.localizedStandardContainsString(&NSString::from_str(word))
        })
    }

    fn same(&self, a: &str, b: &str) -> bool {
        autoreleasepool(|_| {
            let (a, b) = (NSString::from_str(a), NSString::from_str(b));
            a.compare(&b) == NSComparisonResult::Same
        })
    }

    fn now(&self) -> String {
        autoreleasepool(|_| {
            let format = NSDateFormatter::new();
            // Of a calendar and of digits that are not the user's.
            let plain = NSLocale::localeWithLocaleIdentifier(ns_string!("en_US_POSIX"));
            format.setLocale(Some(&plain));
            format.setDateFormat(Some(ns_string!("yyyy-MM-dd'T'HH:mm:ssXXX")));
            format.stringFromDate(&NSDate::now()).to_string()
        })
    }
}

fn order(result: NSComparisonResult) -> Ordering {
    match result {
        NSComparisonResult::Ascending => Ordering::Less,
        NSComparisonResult::Descending => Ordering::Greater,
        _ => Ordering::Equal,
    }
}

#[cfg(test)]
mod tests {
    use super::super::macos_fullscreen::tests::host;
    use super::*;
    use std::sync::mpsc::{Receiver, Sender, channel};

    #[test]
    fn names_compare_as_the_user_reads_them() {
        assert_eq!(Names.order("App 9", "App 10"), Ordering::Less);
        assert_eq!(Names.order("b", "A"), Ordering::Greater);
        assert!(Names.finds("Caf\u{e9} \u{ff21}", "cafe"));
        assert!(Names.finds("Caf\u{e9} \u{ff21}", "a"));
        assert!(!Names.finds("Garden", "water"));
        assert!(Names.same("Caf\u{e9}", "Cafe\u{301}"));
        assert!(!Names.same("Cafe", "cafe") && !Names.same("Cafe", "Caf\u{e9}"));
        let now = Names.now();
        let (date, rest) = now.split_at(11);
        assert!(date.starts_with("20") && date.ends_with('T'), "{now}");
        assert!(rest.ends_with('Z') || rest[8..].contains([':']), "{now}");
    }

    extern "C" fn said(context: *mut c_void, answer: *const u8, count: usize) {
        // SAFETY: what `asks` gave, once.
        let (tx, answer) = unsafe {
            let tx = Box::from_raw(context.cast::<Sender<Value>>());
            (tx, std::slice::from_raw_parts(answer, count))
        };
        tx.send(serde_json::from_slice(answer).unwrap()).unwrap();
    }

    fn asks(bridge: &'static Bridge, request: &str) -> Receiver<Value> {
        let (tx, rx) = channel();
        let reply = Reply {
            context: Box::into_raw(Box::new(tx)).cast(),
            answer: said,
            given: false,
        };
        bridge.ask(request.as_bytes(), reply);
        rx
    }

    #[test]
    fn every_question_is_answered_once() {
        let bridge: &'static Bridge = Box::leak(Box::new(Bridge::new()));
        let answer = |rx: Receiver<Value>| {
            let answer = rx.recv_timeout(Duration::from_secs(20)).unwrap();
            // The sender went with the answer.
            assert!(rx.recv().is_err());
            answer
        };
        assert_eq!(answer(asks(bridge, "nonsense")), not_there());
        // Before the host is up: it waits.
        let early = asks(bridge, r#"{"ask":"begin"}"#);
        std::thread::sleep(Duration::from_millis(100));
        assert!(early.try_recv().is_err());
        let dir = tempfile::tempdir().unwrap();
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let host = host(dir.path(), &runtime);
        host.serve_app_actions(Arc::new(Names));
        bridge.set(Hatch::Runs(Arc::downgrade(&host), runtime.handle().clone()));
        assert_eq!(answer(early), json!({ "use": 1 }));
        let held = || bridge.state().uses.as_ref().map(HashMap::len);
        assert_eq!(held(), Some(1));

        let suggested = r#"{"ask":"suggested","of":"actions"}"#;
        assert_eq!(answer(asks(bridge, suggested)), json!({ "items": [] }));
        // A saved one is shown whatever became of it, and says why it does
        // not run.
        let id = "https://home.example.test#water#log";
        let saved = json!({ "ask": "of", "of": "actions", "ids": [id, "?"] });
        let saved = answer(asks(bridge, &saved.to_string()));
        let shown = json!({
            "id": id, "title": "log", "subtitle": "home.example.test", "icon": null,
        });
        assert_eq!(saved, json!({ "items": [shown] }));
        let run = json!({ "ask": "run", "id": id, "fields": { "number": 2 } });
        let ran = answer(asks(bridge, &run.to_string()));
        assert!(
            ran["failed"]
                .as_str()
                .unwrap()
                .contains("home.example.test")
        );
        assert_eq!(held(), Some(1));
        assert_eq!(answer(asks(bridge, r#"{"ask":"end","use":1}"#)), json!({}));
        assert_eq!(held(), Some(0));

        drop(host);
        assert_eq!(answer(asks(bridge, suggested)), not_there());
        bridge.set(Hatch::Failed);
        assert_eq!(answer(asks(bridge, suggested)), not_there());
    }
}
