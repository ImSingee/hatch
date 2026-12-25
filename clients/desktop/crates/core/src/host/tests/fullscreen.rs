//! An App alone in the window, full screen.

use super::apps::{FakeRunner, launch_with};
use super::*;
use crate::notices::{Position, Tag};
use crate::trust::tests::Keys;

const WATER: &str = "water";

/// Signed in to an instance whose App `water` holds the grant, with a UI of
/// contract 1.`minor`.
struct Water {
    f: Fixture,
    runner: Arc<FakeRunner>,
    stub: StubInstance,
    _dir: tempfile::TempDir,
}

fn water(minor: u32) -> Water {
    let stub = StubInstance::start();
    Keys::new().serve_app(&stub, WATER, 4);
    stub.route(
        "POST /api/rpc/hatch.platform.v1.AppService/GetApp",
        Answer::json(
            200,
            json!({ "resource": { "view": {
                "id": WATER, "slug": WATER, "name": "Water", "currentDeploymentId": "d4",
                "frontend": {
                    "runtime": "native", "packageBuild": 4,
                    "nativeGrants": [{ "capability": "fullscreen" }],
                },
            } } }),
        ),
    );
    let mut saved = InstanceStore::load(None, Arc::new(MemoryCredentials::default()));
    signed_in(&stub.origin(), "t1")(&mut saved);
    let dir = tempfile::tempdir().unwrap();
    let (f, runner) = launch_with(None, saved, dir.path(), |_| {});
    let hello = json!({ "contract": { "major": 1, "minor": minor } });
    f.call(f.engine(), HELLO, hello).unwrap();
    Water {
        f,
        runner,
        stub,
        _dir: dir,
    }
}

impl Water {
    /// Opens the App: its session.
    fn open(&self) -> String {
        let request = json!({ "appId": WATER, "surface": "app", "route": "" });
        let opened = self.f.call(self.f.engine(), APPS_OPEN, request).unwrap();
        opened["sessionId"].as_str().unwrap().to_owned()
    }

    fn ask(&self, session: &str, name: &str, data: Value) -> Value {
        let bridge = self.runner.bridges.lock().unwrap()[session].clone();
        let (tx, rx) = mpsc::channel();
        bridge.call(
            name,
            &data,
            Box::new(move |answer| tx.send(answer).unwrap()),
        );
        rx.recv_timeout(Duration::from_secs(20)).unwrap()
    }

    fn left(&self) -> Vec<String> {
        std::mem::take(&mut *self.runner.left.lock().unwrap())
    }
}

/// One that does not would mark what comes meanwhile as read.
#[test]
fn it_is_offered_over_a_ui_that_hears_it_is_covered() {
    for (minor, offered) in [(18, json!([])), (19, json!(["fullscreen"]))] {
        let it = water(minor);
        let supports = it.ask(&it.open(), "hatch.native.supports", json!({}));
        assert_eq!(supports["offered"], offered, "1.{minor}");
    }
}

#[test]
fn the_ui_hears_when_it_is_covered() {
    let it = water(19);
    let engine = it.f.engine();
    it.f.host.apps_covered(true);
    it.f.host.apps_covered(false);
    let covered = |covered: bool| (engine, json!({ "covered": covered }));
    assert_eq!(it.f.shell.sent(COVERED), [covered(true), covered(false)]);
}

#[test]
fn what_the_user_opens_in_hatch_shows() {
    let it = water(19);
    let session = it.open();
    assert!(it.left().is_empty());
    it.f.host.open_link("hatch://agent/c1");
    assert_eq!(it.left(), ["Any"]);
    assert_eq!(it.f.shell.sent(LINK_OPEN).len(), 1);
    it.f.host.notice_pressed(&Tag {
        origin: it.stub.origin(),
        position: Position {
            at: "2026-12-25T10:00:00Z".into(),
            id: "n1".into(),
        },
        url: None,
    });
    assert_eq!(it.left(), ["Any"]);
    assert_eq!(it.f.shell.sent(LINK_OPEN).len(), 2);
    for (command, leaves) in [
        (MenuCommand::Back, vec!["Any"]),
        (MenuCommand::ToggleSidebar, vec!["Any"]),
        (MenuCommand::Settings, vec!["Any"]),
        (MenuCommand::OpenInBrowser, vec![]),
        (MenuCommand::OpenOnWeb, vec![]),
    ] {
        it.f.host.menu(command);
        assert_eq!(it.left(), leaves, "{command:?}");
    }
    // An App that opens another gives way to it.
    it.ask(&session, "hatch.nav.open", json!({ "slug": "plants" }));
    assert_eq!(it.left(), [format!("If({session:?})")]);
    assert_eq!(it.f.shell.sent(APPS_NAVIGATE).len(), 1);
}
