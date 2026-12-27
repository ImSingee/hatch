//! The app's updates, from what the server offers to the files in the app's
//! place: when the user is asked, and what happens only after a yes.

use super::*;
use crate::notices::{Position, Tag};
use crate::updates::{App, MANIFEST, Source, Timing, Updates};
use nsh_updater::{Delta, delta, platform, sha256, sign};
use std::process::Stdio;

/// A pair made for these tests (`nsh keygen`), and the key of another.
const SECRET: &str = "rlgzzmSdGR+Hb79/zUVODaFlhbpSW4dYEB4I33M5wwc=";
const PUBLIC: &str = "ME6x6KIcQcLupF9CVkpDFr78duPipwOEUbCDy5gGBng=";
const OTHER_SECRET: &str = "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA=";

const ARCHIVE: &str = "/v1/updates/desktop/hatch-2.0.0";
const PATCH: &str = "/v1/updates/desktop/hatch-2.0.0.patch";

/// Lays out version `version` of an app as `<dir>/Hatch`.
fn app(dir: &Path, version: &str) -> PathBuf {
    let app = dir.join("Hatch");
    std::fs::create_dir_all(app.join("bin")).unwrap();
    let executable = app.join("bin/hatch.exe");
    std::fs::write(&executable, version).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::Permissions::from_mode(0o755);
        std::fs::set_permissions(&executable, mode).unwrap();
    }
    std::fs::write(
        app.join("notes.txt"),
        "the same in every version ".repeat(200),
    )
    .unwrap();
    app
}

/// Version 1.0.0 installed, and a server that offers 2.0.0.
struct Released {
    server: StubInstance,
    dir: tempfile::TempDir,
    archive: Vec<u8>,
}

fn released() -> Released {
    let released = Released {
        server: StubInstance::start(),
        dir: tempfile::tempdir().unwrap(),
        archive: {
            let new = tempfile::tempdir().unwrap();
            let mut archive = Vec::new();
            delta::tree(&app(new.path(), "2.0.0"), &mut archive).unwrap();
            archive
        },
    };
    app(released.dir.path(), "1.0.0");
    released.offer(SECRET, "2.0.0", Vec::new());
    released.serve(ARCHIVE, released.archive.clone());
    released
}

impl Released {
    fn serve(&self, path: &str, body: Vec<u8>) {
        let answer = Answer::bytes(200, "application/octet-stream", body);
        self.server.route(&format!("GET {path}"), answer);
    }

    fn offer(&self, secret: &str, version: &str, deltas: Vec<Delta>) {
        let (manifest, signature) = self.manifest(secret, version, deltas);
        self.serve(&format!("{MANIFEST}.sig"), signature);
        self.serve(MANIFEST, manifest);
    }

    /// The manifest and its signature.
    fn manifest(&self, secret: &str, version: &str, deltas: Vec<Delta>) -> (Vec<u8>, Vec<u8>) {
        let manifest = json!({
            "id": "test.hatch",
            "version": version,
            "notes": "Faster Desk.",
            "platforms": { platform(): {
                "url": ARCHIVE.rsplit('/').next(),
                "sha256": sha256(&self.archive),
                "size": self.archive.len(),
                "deltas": deltas,
            }},
        });
        let manifest = manifest.to_string().into_bytes();
        let signature = sign(secret, &manifest).unwrap().into_bytes();
        (manifest, signature)
    }

    fn installed(&self) -> String {
        std::fs::read_to_string(self.dir.path().join("Hatch/bin/hatch.exe")).unwrap()
    }

    /// The app started, with what an earlier run kept.
    fn start(&self) -> Fixture {
        let fixture = fixture_unlaunched(|_| {});
        fixture.host.serve_updates(self.updates());
        fixture.host.launch();
        fixture
    }

    fn updates(&self) -> Updates {
        let root = self.dir.path().join("Hatch");
        let origin = self.server.origin();
        let source = Source {
            server: &origin,
            public_key: PUBLIC,
            id: "test.hatch",
            version: "1.0.0",
        };
        let mut updates = Updates::new(
            source,
            App {
                executable: root.join("bin/hatch.exe"),
                root,
                replaceable: |app| {
                    let alone = !app.root.join("holiday.jpg").exists();
                    alone.then_some(()).ok_or("A photo is there.".into())
                },
            },
            self.dir.path().join("kept"),
        )
        .unwrap()
        .unwrap();
        updates.timing = Timing {
            first: Duration::ZERO,
            every: Duration::from_secs(3600),
            tick: Duration::from_secs(3600),
        };
        updates
    }

    /// An update that a run which ended without installing it unpacked.
    fn left_by_an_ended_run(&self) -> PathBuf {
        let mut ended = std::process::Command::new(std::env::current_exe().unwrap());
        let mut ended = ended.arg("--list").stdout(Stdio::null()).spawn().unwrap();
        ended.wait().unwrap();
        let left = format!(".nsh-updater-staged-{}.1-Hatch", ended.id());
        let left = self.dir.path().join(left);
        std::fs::create_dir(&left).unwrap();
        left
    }

    /// What the app may do in the folder it is in, for tests of an app that
    /// may not do everything.
    #[cfg(unix)]
    fn allow(&self, mode: u32) {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::Permissions::from_mode(mode);
        std::fs::set_permissions(self.dir.path(), mode).unwrap();
    }

    fn fetched(&self, path: &str) -> bool {
        self.server.requests().contains(&format!("GET {path}"))
    }
}

impl Fixture {
    /// Waits for the `nth` dialog.
    fn dialog(&self, nth: usize) -> Question {
        self.wait_until("a dialog", |f| f.asked().len() >= nth);
        self.asked()[nth - 1].clone()
    }

    fn item(&self) -> String {
        self.host.update_item().unwrap().title
    }

    /// Waits until nothing about an update is under way.
    fn idle(&self) {
        self.wait_until("the end", |f| f.item() == "Check for Updates\u{2026}");
    }
}

#[test]
fn an_update_installs_after_a_yes_and_restarts_after_another() {
    let released = released();
    let fixture = released.start();
    let offer = fixture.dialog(1);
    assert_eq!(offer.title, "Hatch 2.0.0 is available");
    assert!(offer.message.contains("You have 1.0.0"), "{offer:?}");
    assert!(offer.message.ends_with("Faster Desk."), "{offer:?}");
    // The user did not ask for it, and may be typing.
    assert!(offer.sudden);
    assert!(!released.fetched(ARCHIVE), "downloaded without a yes");
    fixture.answer(true);

    let ready = fixture.dialog(2);
    assert_eq!(ready.title, "Hatch 2.0.0 is ready");
    assert!(ready.sudden);
    assert_eq!(released.installed(), "1.0.0", "replaced while it runs");
    assert!(!fixture.shell.0.lock().unwrap().quit);
    let link = format!("hatch://agent/c1?instance={B}");
    fixture.host.open_link(&link);
    fixture.answer(true);
    fixture.wait_until("the app to quit", |f| f.shell.0.lock().unwrap().quit);
    assert_eq!(fixture.asked().len(), 2, "a dialog holds up the restart");
    let ending = fixture.host.finish_update();
    assert!(ending.restart, "it starts again");
    let program = released.dir.path().join("Hatch/bin/hatch.exe");
    assert_eq!(ending.updated, Some(program));
    assert_eq!(released.installed(), "2.0.0");
    // The archive is gone, and nothing is left beside the app.
    let mut left: Vec<_> = std::fs::read_dir(released.dir.path())
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .filter(|name| name != "kept")
        .collect();
    left.sort();
    assert_eq!(left, ["Hatch"]);
}

#[test]
fn an_update_the_user_does_not_restart_for_installs_as_they_quit() {
    let released = released();
    let fixture = released.start();
    fixture.dialog(1);
    fixture.answer(true);
    fixture.dialog(2);
    fixture.answer(false);
    assert_eq!(fixture.item(), "Restart to Update to Hatch 2.0.0\u{2026}");
    // The menu asks once more, when that answer was heard.
    fixture.wait_until("the menu's question", |f| {
        f.host.update_pressed();
        f.asked().len() == 3
    });
    assert!(!fixture.dialog(3).sudden);
    assert!(!fixture.shell.0.lock().unwrap().quit);
    assert!(!fixture.host.finish_update().restart, "it starts again");
    assert_eq!(released.installed(), "2.0.0");
}

#[test]
fn an_update_put_off_comes_back_only_when_asked_for() {
    let released = released();
    let fixture = released.start();
    fixture.dialog(1);
    fixture.answer(false);
    fixture.idle();
    drop(fixture);

    let again = released.start();
    let checks = || {
        let manifest = format!("GET {MANIFEST}");
        let requests = released.server.requests();
        requests.into_iter().filter(|r| *r == manifest).count()
    };
    again.wait_until("the check", |_| checks() == 2);
    again.idle();
    assert!(again.asked().is_empty(), "offered again at once");
    // A newer one is another matter, and so is the same one a day later.
    let updates = released.updates();
    let now = now_ms();
    assert!(!updates.is_due("2.0.0", now));
    assert!(updates.is_due("2.0.1", now));
    assert!(updates.is_due("2.0.0", now + 24 * 60 * 60 * 1000));

    again.host.update_pressed();
    assert!(!again.dialog(1).sudden);
    assert!(!released.fetched(ARCHIVE));
    // Once wanted, it is offered again by itself if this run ends before it
    // is there.
    again.answer(true);
    again.dialog(2);
    assert!(released.updates().is_due("2.0.0", now_ms()));
}

#[test]
fn an_offer_waits_for_the_window_an_app_in_full_screen_and_other_dialogs() {
    let released = released();
    let fixture = fixture_unlaunched(two_instances);
    fixture.host.serve_updates(released.updates());
    fixture.host.window_shown(false);
    fixture.host.launch();
    fixture.hello();
    let offered = "Update to Hatch 2.0.0\u{2026}";
    fixture.wait_until("the offer", |f| f.item() == offered);
    fixture
        .host
        .open_link(&format!("hatch://agent/c1?instance={B}"));
    fixture.host.window_shown(true);
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(fixture.asked().len(), 1);
    assert_eq!(fixture.asked()[0].title, "Open on b.example.com?");
    fixture.host.apps_covered(true);
    fixture.answer(false);
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(fixture.asked().len(), 1);
    fixture.host.apps_covered(false);
    assert_eq!(fixture.dialog(2).title, "Hatch 2.0.0 is available");
}

#[test]
fn what_is_not_signed_or_not_whole_does_not_install() {
    let released = released();
    released.offer(OTHER_SECRET, "2.0.0", Vec::new());
    let fixture = released.start();
    fixture.wait_until("the check", |_| {
        released.fetched(&format!("{MANIFEST}.sig"))
    });
    fixture.idle();
    assert!(fixture.asked().is_empty(), "told without being asked");
    fixture.host.update_pressed();
    let told = fixture.dialog(1);
    assert_eq!(told.title, "Could not check for updates");
    assert!(!told.message.contains("publicKey"), "{told:?}");
    fixture.answer(true);
    fixture.idle();

    released.offer(SECRET, "2.0.0", Vec::new());
    let mut altered = released.archive.clone();
    *altered.last_mut().unwrap() ^= 1;
    released.serve(ARCHIVE, altered);
    fixture.host.update_pressed();
    fixture.dialog(2);
    fixture.answer(true);
    let told = fixture.dialog(3);
    assert_eq!(told.title, "Could not update Hatch");
    assert!(!told.message.contains("SHA"), "a digest: {told:?}");
    fixture.answer(true);
    fixture.idle();

    // The version that runs is no update of itself.
    released.offer(SECRET, "1.0.0", Vec::new());
    fixture.host.update_pressed();
    assert_eq!(fixture.dialog(4).title, "Hatch is up to date");
    assert_eq!(fixture.host.finish_update().updated, None);
    assert_eq!(released.installed(), "1.0.0");
}

#[test]
fn a_patch_saves_the_archive_only_where_it_fits() {
    let released = released();
    let mut base = Vec::new();
    let hash = delta::base(&released.dir.path().join("Hatch"), &mut base).unwrap();
    let mut patch = Vec::new();
    delta::make(&base, &released.archive, &mut patch).unwrap();
    let made = |base: &str| {
        let made = json!({
            "from": "1.0.0",
            "base": base,
            "url": PATCH.rsplit('/').next(),
            "sha256": sha256(&patch),
            "size": patch.len(),
            "result": sha256(&released.archive),
        });
        vec![serde_json::from_value(made).unwrap()]
    };
    released.serve(PATCH, patch.clone());

    // Files the user changed are not the ones it patches.
    for (base, whole) in [(hash.as_str(), false), ("00", true)] {
        released.offer(SECRET, "2.0.0", made(base));
        let fixture = released.start();
        fixture.dialog(1);
        fixture.answer(true);
        assert_eq!(fixture.dialog(2).title, "Hatch 2.0.0 is ready");
        assert!(released.fetched(PATCH));
        assert_eq!(released.fetched(ARCHIVE), whole);
        fixture.host.finish_update();
        assert_eq!(released.installed(), "2.0.0");
        app(released.dir.path(), "1.0.0");
    }
}

#[test]
fn an_update_that_did_not_take_the_apps_place_is_told_at_the_next_start() {
    let released = released();
    let fixture = released.start();
    fixture.dialog(1);
    fixture.answer(true);
    fixture.dialog(2);
    fixture.answer(false);
    // The app was moved away meanwhile.
    let (here, there) = (
        released.dir.path().join("Hatch"),
        released.dir.path().join("Moved"),
    );
    std::fs::rename(&here, &there).unwrap();
    fixture.host.finish_update();
    std::fs::rename(&there, &here).unwrap();
    assert_eq!(released.installed(), "1.0.0");
    drop(fixture);

    // The app quits before the user saw it, having put off another version.
    released.start().dialog(1);
    released.updates().put_off("3.0.0", now_ms());
    let next = released.start();
    assert_eq!(next.dialog(1).title, "Could not update Hatch");
    next.answer(true);
    assert_eq!(next.dialog(2).title, "Hatch 2.0.0 is available");
}

/// On Windows the files beside the program go with the app.
#[test]
fn a_file_put_in_the_apps_folder_while_it_runs_stays() {
    let released = released();
    let fixture = released.start();
    fixture.dialog(1);
    fixture.answer(true);
    fixture.dialog(2);
    fixture.answer(false);
    let photo = released.dir.path().join("Hatch/holiday.jpg");
    std::fs::write(&photo, "a photo").unwrap();
    assert_eq!(fixture.host.finish_update().updated, None);
    assert_eq!(std::fs::read(&photo).unwrap(), b"a photo");
    assert_eq!(released.installed(), "1.0.0");
    drop(fixture);

    let next = released.start();
    let told = next.dialog(1);
    assert_eq!(told.title, "Could not update Hatch");
    assert!(told.message.starts_with("A photo is there."), "{told:?}");
    next.answer(true);
    // Nor is it fetched while the photo is there.
    assert_eq!(next.dialog(2).title, "Hatch 2.0.0 is available");
    next.answer(true);
    assert_eq!(next.dialog(3).message, "A photo is there.");
    std::fs::remove_file(&photo).unwrap();
    next.answer(true);
    next.idle();
    next.host.update_pressed();
    next.dialog(4);
    next.answer(true);
    assert_eq!(next.dialog(5).title, "Hatch 2.0.0 is ready");
}

#[test]
fn an_app_built_without_a_server_has_no_updates() {
    let without = |server, public_key| {
        let source = Source {
            server,
            public_key,
            id: "test.hatch",
            version: "1.0.0",
        };
        let app = App {
            root: "Hatch".into(),
            executable: "Hatch/hatch.exe".into(),
            replaceable: |_| Ok(()),
        };
        Updates::new(source, app, "kept".into())
    };
    assert!(without("", "").unwrap().is_none());
    // Never without signatures, nor from an address anyone on the network
    // answers for.
    assert!(without("https://updates.example.com", "").is_err());
    assert!(without("http://updates.example.com", PUBLIC).is_err());
    let fixture = fixture();
    assert_eq!(fixture.host.update_item(), None);
}

#[test]
fn a_check_without_an_answer_is_tried_again_soon() {
    let released = released();
    released.offer(OTHER_SECRET, "2.0.0", Vec::new());
    let mut updates = released.updates();
    updates.timing.tick = Duration::from_millis(50);
    let fixture = fixture_unlaunched(|_| {});
    fixture.host.serve_updates(updates);
    // The user's check is under way as the app's own comes, and fails.
    fixture.host.update_pressed();
    fixture.host.launch();
    assert_eq!(fixture.dialog(1).title, "Could not check for updates");
    released.offer(SECRET, "2.0.0", Vec::new());
    fixture.answer(true);
    assert_eq!(fixture.dialog(2).title, "Hatch 2.0.0 is available");
}

#[test]
fn what_an_earlier_run_left_goes_before_an_update_can_come() {
    let released = released();
    let left = released.dir.path().join("kept/files");
    std::fs::create_dir_all(&left).unwrap();
    std::fs::write(left.join("archive"), "part of it").unwrap();
    let fixture = fixture_unlaunched(|_| {});
    fixture.host.serve_updates(released.updates());
    assert!(!left.exists());
}

/// macOS asks the user before the app reads some folders it may be in
/// (Downloads, the desktop), so a launch reads it only for a reason.
#[test]
fn a_launch_looks_beside_the_app_only_after_an_update_was_unpacked_there() {
    let released = released();
    let left = released.left_by_an_ended_run();
    let fixture = released.start();
    fixture.dialog(1);
    assert!(left.exists(), "looked without a reason");
    fixture.answer(true);
    assert_eq!(fixture.dialog(2).title, "Hatch 2.0.0 is ready");

    // The run above ended here, say.
    let next = released.start();
    next.wait_until("the clean-up", |_| !left.exists());

    // An update that took the app's place leaves nothing to look for, but
    // on Windows the old executable.
    next.dialog(1);
    next.answer(true);
    next.dialog(2);
    let unpacked = released.dir.path().join("kept/unpacked");
    assert!(unpacked.exists());
    assert!(next.host.finish_update().updated.is_some());
    assert_eq!(unpacked.exists(), cfg!(windows));
}

/// The user told macOS that the app may not read the folder it is in.
#[cfg(unix)]
#[test]
fn a_clean_up_that_may_not_look_says_nothing_and_is_tried_again() {
    let released = released();
    let left = released.left_by_an_ended_run();
    let unpacked = released.dir.path().join("kept/unpacked");
    std::fs::create_dir(unpacked.parent().unwrap()).unwrap();
    std::fs::write(&unpacked, "").unwrap();
    released.allow(0o300);
    let fixture = released.start();
    assert_eq!(fixture.dialog(1).title, "Hatch 2.0.0 is available");
    std::thread::sleep(Duration::from_millis(200));
    released.allow(0o700);
    assert!(left.exists() && unpacked.exists());
    assert_eq!(fixture.asked().len(), 1);

    let _next = released.start();
    fixture.wait_until("the clean-up", |_| !unpacked.exists());
    assert!(!left.exists());
}

#[test]
fn a_link_that_comes_during_the_updates_dialog_is_asked_about_after_it() {
    let released = released();
    let fixture = fixture_unlaunched(two_instances);
    fixture.host.serve_updates(released.updates());
    fixture.host.launch();
    fixture.hello();
    assert_eq!(fixture.dialog(1).title, "Hatch 2.0.0 is available");
    let engine = fixture.engine();
    let link = |page: &str| {
        let link = format!("hatch://agent/{page}?instance={B}");
        fixture.host.open_link(&link);
    };
    link("c1");
    link("c2");
    assert_eq!(fixture.asked().len(), 1);
    fixture.answer(false);
    assert_eq!(fixture.dialog(2).title, "Open on b.example.com?");
    fixture.answer(true);
    fixture.wait_until("the switch", |f| f.engine() != engine);
    fixture.hello();
    // The latest one, and only it.
    assert_eq!(fixture.links(), [(fixture.engine(), "/agent/c2".into())]);
    assert_eq!(fixture.asked().len(), 2);
}

#[test]
fn a_notice_pressed_during_the_updates_dialog_opens_after_it() {
    let press = |url: Option<String>| {
        let released = released();
        let fixture = fixture_unlaunched(two_instances);
        fixture.host.serve_updates(released.updates());
        fixture.host.launch();
        fixture.hello();
        assert_eq!(fixture.dialog(1).title, "Hatch 2.0.0 is available");
        let engine = fixture.engine();
        assert!(fixture.host.notice_pressed(&Tag {
            origin: B.into(),
            position: Position {
                at: "2026-12-22T00:00:00.000Z".into(),
                id: "n1".into(),
            },
            url,
        }));
        std::thread::sleep(Duration::from_millis(100));
        assert_eq!(fixture.engine(), engine, "switched under the dialog");
        fixture.answer(false);
        (fixture, engine)
    };
    // The user pressed that instance's notice: nothing more to ask.
    let (fixture, engine) = press(None);
    fixture.wait_until("the switch", |f| f.engine() != engine);
    fixture.hello();
    let opened = [(fixture.engine(), "/notifications/log/n1".into())];
    assert_eq!(fixture.links(), opened);
    assert_eq!(fixture.asked().len(), 1);
    // An instance its sender chose is asked about, as without the dialog.
    let (fixture, _) = press(Some(format!("hatch://agent/c1?instance={B}")));
    assert_eq!(fixture.dialog(2).title, "Open on b.example.com?");
}

#[cfg(unix)]
#[test]
fn an_app_that_cannot_be_replaced_says_where_to_move_it() {
    let released = released();
    let updates = released.updates();
    std::fs::create_dir(released.dir.path().join("kept")).unwrap();
    released.allow(0o555);
    let fixture = fixture_unlaunched(|_| {});
    fixture.host.serve_updates(updates);
    fixture.host.launch();
    // Only then: to find out, it writes where macOS may ask the user first.
    let offer = fixture.dialog(1);
    assert_eq!(offer.accept.as_deref(), Some("Download and Install"));
    fixture.answer(true);
    let told = fixture.dialog(2);
    released.allow(0o755);
    assert_eq!(told.title, "Could not update Hatch");
    assert!(told.message.contains("Applications folder"), "{told:?}");
    assert_eq!(told.accept, None, "nothing to agree to");
    fixture.answer(true);
    fixture.idle();
    assert!(!released.fetched(ARCHIVE));
    assert_eq!(released.installed(), "1.0.0");
}

/// Not before the user opens it: nobody would see the question.
#[test]
fn a_quiet_hatch_looks_for_no_update() {
    let released = released();
    let fixture = fixture_unlaunched(|_| {});
    fixture.host.serve_updates(released.updates());
    fixture.host.start_quietly();
    drop(fixture.host.begin_use());
    std::thread::sleep(Duration::from_millis(300));
    assert!(released.server.requests().is_empty());
    let ending = fixture.host.finish_update();
    assert!(!ending.restart && ending.updated.is_none());
    fixture.host.appear();
    fixture.host.launch();
    fixture.hello();
    assert_eq!(fixture.dialog(1).title, "Hatch 2.0.0 is available");
}

#[test]
fn a_redirected_manifest_is_refused() {
    let released = released();
    // To a good one, so only the redirect speaks against it.
    let elsewhere = released.manifest(SECRET, "2.0.0", Vec::new()).0;
    released.serve("/elsewhere", elsewhere);
    let redirect = Answer::redirect(&format!("{}/elsewhere", released.server.origin()));
    let manifest = format!("GET {MANIFEST}");
    released.server.route(&manifest, redirect);
    let fixture = released.start();
    fixture.wait_until("the check", |_| released.fetched(MANIFEST));
    fixture.idle();
    fixture.host.update_pressed();
    assert_eq!(fixture.dialog(1).title, "Could not check for updates");
    assert!(!released.fetched("/elsewhere"));
}
