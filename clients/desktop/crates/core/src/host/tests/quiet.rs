//! A Hatch the system started for a shortcut.

use super::app_actions::{ACTIONS, Locked, Shortcuts, WAIT, amount, instance, log, unlaunched};
use super::*;
use crate::apps::app_actions::outcome::Failure;

/// Signed in to `stub`, whose platform UI the user had open last; it stays
/// for `stays` after a use.
fn quiet(stub: &StubInstance, stays: Duration) -> Shortcuts {
    let it = unlaunched(&[stub], true, Arc::default());
    it.f.host.state().uses.stays = Some(stays);
    it.f.host.start_quietly();
    it
}

impl Shortcuts {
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
    let it = quiet(&stub, Duration::from_millis(300));
    let host = &it.f.host;
    // Longer than it stays: a run, and a question to the user, take a while.
    let used = [host.begin_use(), host.begin_use()];
    std::thread::sleep(Duration::from_millis(500));
    let [one, other] = used;
    drop(one);
    std::thread::sleep(Duration::from_millis(400));
    assert!(it.unused() == 0 && !host.may_end());
    drop(other);
    assert!(!host.may_end(), "not at once");
    it.f.wait_until("the end", |_| it.unused() > 0);
    // One that began just before the UI thread got to it goes first.
    let late = host.begin_use().expect("it runs still");
    assert!(!host.may_end());
    drop(late);
    let heard = it.unused();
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
    let it = quiet(&stub, Duration::from_millis(100));
    let used = it.f.host.begin_use();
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
