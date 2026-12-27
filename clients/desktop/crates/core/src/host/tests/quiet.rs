//! A Hatch the system started for a shortcut.

use super::app_actions::{ACTIONS, Locked, Shortcuts, WAIT, amount, instance, log, unlaunched};
use super::*;
use crate::apps::app_actions::outcome::Failure;
use crate::host::quiet::Use;

/// Signed in to `stub`, whose platform UI the user had open last; it stays
/// for `stays` after a use.
fn quiet(stub: &StubInstance, stays: Duration) -> Shortcuts {
    let it = unlaunched(&[stub], true, Arc::default());
    it.stays(stays);
    it.f.host.start_quietly();
    it
}

/// [`quiet`], in use from before its time begins.
fn used(stub: &StubInstance, stays: Duration) -> (Shortcuts, Use<FakeShell>) {
    let it = unlaunched(&[stub], true, Arc::default());
    it.stays(stays);
    let used = it.f.host.begin_use().unwrap();
    it.f.host.start_quietly();
    (it, used)
}

impl Shortcuts {
    fn stays(&self, stays: Duration) {
        self.f.host.state().uses.stays = Some(stays);
    }

    fn unused(&self) -> usize {
        self.f.shell.0.lock().unwrap().unused
    }

    fn starts_seen(&self) -> usize {
        self.f.shell.0.lock().unwrap().starts.len()
    }
}

#[test]
fn an_action_is_all_a_quiet_hatch_does() {
    let stub = instance();
    let it = quiet(&stub, Duration::from_secs(60));
    let used = it.f.host.begin_use();
    let ran = it.starts(&log(&stub), amount(1.0), None);
    let (session, asked) = it.asked();
    let id = &asked["requestId"];
    it.answers(&session, json!({ "requestId": id, "ok": true }));
    ran.recv_timeout(WAIT).unwrap().unwrap();
    drop(used);
    // No platform UI, and nothing that only one asks for.
    assert_eq!(it.starts_seen(), 0);
    let asked = stub.requests();
    let asks = |what: &str| asked.iter().any(|it| it.contains(what));
    assert!(!asks("GET /api/events") && !asks("ServerService/GetPlatformUiPackage"));
    assert_eq!(it.f.shell.0.lock().unwrap().uses, [true, false]);
}

#[test]
fn a_quiet_hatch_ends_a_while_after_its_last_use() {
    let stub = instance();
    let short = Duration::from_millis(50);
    let (it, one) = used(&stub, short);
    let host = &it.f.host;
    // Longer than it stays: a run, and a question to the user, take a while.
    let other = host.begin_use();
    std::thread::sleep(4 * short);
    drop(one);
    std::thread::sleep(4 * short);
    assert!(it.unused() == 0 && !host.may_end());
    // From the last use on, not from the one before.
    it.stays(Duration::from_secs(20));
    host.state().uses.age(Duration::from_secs(20));
    drop(other);
    assert!(it.unused() == 0 && !host.may_end(), "not at once");
    it.stays(short);
    drop(host.begin_use());
    it.f.wait_until("the end", |_| it.unused() > 0);
    // One that began just before the UI thread got to it goes first.
    let late = host.begin_use().expect("it runs still");
    assert!(!host.may_end());
    let heard = it.unused();
    drop(late);
    it.f.wait_until("the end again", |_| it.unused() > heard);
    assert!(host.may_end());
    assert!(host.begin_use().is_none(), "nothing begins any more");
    assert!(!host.may_end(), "once");
}

/// Nobody may ask for anything, as when the user cancels.
#[test]
fn a_quiet_hatch_that_is_never_used_ends_too() {
    let stub = instance();
    let it = quiet(&stub, Duration::from_millis(100));
    it.f.wait_until("the end", |_| it.unused() > 0);
    assert!(it.f.host.may_end());
}

/// The user opens Hatch while a shortcut runs an action.
#[test]
fn a_quiet_hatch_that_appears_is_hatch() {
    let stub = instance();
    let (it, used) = used(&stub, Duration::from_millis(100));
    let ran = it.starts(&log(&stub), amount(1.0), None);
    let (session, asked) = it.asked();
    it.f.host.appear();
    it.f.host.launch();
    let role = Role::SignedIn {
        origin: stub.origin(),
    };
    assert_eq!(it.f.shell.last_start().role, role);
    let id = &asked["requestId"];
    it.answers(&session, json!({ "requestId": id, "ok": true }));
    ran.recv_timeout(WAIT).unwrap().unwrap();
    drop(used);
    std::thread::sleep(Duration::from_millis(300));
    assert!(it.unused() == 0 && !it.f.host.may_end());
}

/// "Open Hatch once, then try again": the Keychain asks nothing before.
#[test]
fn opening_hatch_once_is_enough() {
    let stub = instance();
    let store = Arc::new(Locked::default());
    store.lock(true);
    let it = unlaunched(&[&stub], true, store.clone());
    it.f.host.start_quietly();
    let run = || it.starts(&log(&stub), amount(1.0), None);
    let refused = run().recv_timeout(WAIT).unwrap().err().unwrap();
    assert_eq!(refused.failure, Failure::Locked);
    store.lock(false);
    it.f.host.appear();
    it.f.host.launch();
    let role = Role::SignedIn {
        origin: stub.origin(),
    };
    assert_eq!(it.f.shell.last_start().role, role);
    let ran = run();
    let (session, asked) = it.asked();
    let id = &asked["requestId"];
    it.answers(&session, json!({ "requestId": id, "ok": true }));
    ran.recv_timeout(WAIT).unwrap().unwrap();
}

/// The user opens Hatch just as a run is refused the session: that is no
/// answer to Hatch, for which the Keychain may ask.
#[test]
fn a_refusal_to_a_quiet_hatch_is_none_to_the_opened_one() {
    let stub = instance();
    let store = Arc::new(Locked::default());
    store.lock(true);
    let it = unlaunched(&[&stub], true, store.clone());
    it.f.host.start_quietly();
    store.asks(true);
    let before = store.asked();
    it.starts(&log(&stub), amount(1.0), None);
    it.f.wait_until("the read", |_| store.asked() > before);
    store.lock(false);
    let host = it.f.host.clone();
    let opens = std::thread::spawn(move || {
        host.appear();
        host.launch();
    });
    // Long enough for the start to wait for that read.
    std::thread::sleep(Duration::from_millis(200));
    store.asks(false);
    opens.join().unwrap();
    let role = Role::SignedIn {
        origin: stub.origin(),
    };
    assert_eq!(it.f.shell.last_start().role, role);
}

/// Open App shows Hatch, where the Keychain may ask: it waits for that, and
/// never says "Open Hatch once".
#[test]
fn open_app_brings_a_quiet_hatch_out_first() {
    let stub = instance();
    let store = Arc::new(Locked::default());
    store.lock(true);
    let it = unlaunched(&[&stub], true, store.clone());
    it.f.host.start_quietly();
    let opened = it.opens(&stub);
    it.f.wait_until("Hatch", |f| f.shell.0.lock().unwrap().came_forward);
    // The window is up a while later, on the UI thread.
    let early = opened.recv_timeout(Duration::from_millis(200));
    assert!(early.is_err(), "{early:?}");
    store.lock(false);
    it.f.host.appear();
    it.f.host.launch();
    assert_eq!(opened.recv_timeout(WAIT).unwrap(), Ok(()));
}

/// Hatch as the user starts it stays, whatever shortcuts do with it.
#[test]
fn a_hatch_the_user_started_does_not_end() {
    let stub = instance();
    let it = unlaunched(&[&stub], false, Arc::default());
    it.f.host.state().uses.stays = Some(Duration::ZERO);
    it.f.host.launch();
    drop(it.f.host.begin_use());
    it.renew();
    assert_eq!(stub.queries(ACTIONS).len(), 1);
    std::thread::sleep(Duration::from_millis(200));
    assert!(it.unused() == 0 && !it.f.host.may_end());
}
