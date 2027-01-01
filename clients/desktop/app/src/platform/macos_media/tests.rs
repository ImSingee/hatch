//! The player on a real `AVPlayer`, muted, against a server that wants the
//! session's token. How requests go on is tested in the core's loader.

pub use super::controls::tests::one_picture_is_read_at_a_time;

use super::super::macos_main_thread::run;
use super::*;
use hatch_desktop_core::media::center::{Controls, Grant, Host, Parts, Player as _, Shown};
use hatch_desktop_core::media::playback::Move;
use media_server::{Answer, MediaServer, Request, silence};
use nsh_platform_macos::objc2::MainThreadOnly;
use nsh_platform_macos::objc2_app_kit::{NSBackingStoreType, NSWindow, NSWindowStyleMask};
use nsh_platform_macos::objc2_foundation::{NSDate, NSPoint, NSRect, NSRunLoop, NSSize};
use serde_json::json;
use std::ffi::c_void;
use std::mem::replace;
use std::sync::Mutex;
use std::time::Instant;

#[path = "../../../../crates/core/src/media/test_server.rs"]
mod media_server;

#[test]
fn plays_a_queue() {
    if has_output() {
        run("a queue plays");
    }
}

#[test]
fn fails_a_file_that_does_not_come() {
    if has_output() {
        run("a file that does not come fails");
    }
}

#[test]
fn keeps_the_display_on_for_a_video() {
    if has_output() {
        run("the display stays on for a video");
    }
}

#[test]
fn quits_without_a_wait_for_a_worker() {
    run("a worker waits for nothing");
}

/// Nothing plays on a Mac with no sound output, as one that builds in CI.
fn has_output() -> bool {
    #[link(name = "CoreAudio", kind = "framework")]
    unsafe extern "C" {
        fn AudioObjectGetPropertyData(
            object: u32,
            address: *const [u32; 3],
            qualifier_size: u32,
            qualifier: *const c_void,
            size: *mut u32,
            data: *mut c_void,
        ) -> i32;
    }
    // The system's default output, for every scope, on the main element.
    let address = [*b"dOut", *b"glob", [0; 4]].map(u32::from_be_bytes);
    let (mut device, mut size) = (0_u32, 4);
    // SAFETY: the system object (1), an address of three numbers, and a place
    // for the one the property is.
    let status = unsafe {
        let device = (&raw mut device).cast();
        AudioObjectGetPropertyData(1, &address, 0, std::ptr::null(), &mut size, device)
    };
    let has = status == 0 && device != 0;
    if !has {
        eprintln!("this Mac has no sound output, so nothing plays");
    }
    has
}

/// Grants everything, and keeps what the App hears.
#[derive(Default)]
struct Told(Mutex<Vec<Value>>);

impl Host for Told {
    fn is_current(&self, _: &str, _: &str) -> bool {
        true
    }
    fn grant(&self, _: &Owner, _: &str, answer: Box<dyn FnOnce(Grant) + Send>) {
        answer(Grant::Held);
    }
    fn refused(&self, _: &str, _: &str) {}
    fn tell(&self, _: &Owner, state: &Value, _: bool) {
        self.0.lock().unwrap().push(state.clone());
    }
}

struct NoControls;
impl Controls for NoControls {
    fn show(&mut self, _: Option<&Shown>) {}
}

struct Playing {
    server: MediaServer,
    player: Player,
    owner: Owner,
    _data: tempfile::TempDir,
    _runtime: tokio::runtime::Runtime,
}

/// `file`, to requests with the token only.
fn guarded(request: &Request, answer: impl FnOnce() -> Answer) -> Answer {
    if request.header("authorization") == Some("Bearer secret") {
        answer()
    } else {
        Answer::status(401)
    }
}

impl Playing {
    fn new(mtm: MainThreadMarker) -> Self {
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let (clients, handle) = (Clients::new("Hatch"), runtime.handle().clone());
        let tell = |id, report| {
            OnMain.run(Box::new(move |center| center.reported(id, report)));
        };
        let waits = Waits {
            retry: Duration::from_millis(50),
            ..Waits::default()
        };
        let tell = Box::new(tell);
        let player = Player::waiting(mtm, clients.clone(), handle.clone(), waits, tell);
        // SAFETY: on the main thread.
        unsafe { player.0.player.borrow().setMuted(true) };
        CENTER.set(Some(MediaCenter::new(Parts {
            device: Box::new(player.clone()),
            controls: Box::new(NoControls),
            host: Arc::new(Told::default()),
            player: Arc::new(OnMain),
            clients,
            runtime: handle,
        })));
        let server = MediaServer::start(|_| Answer::status(404));
        let data = tempfile::tempdir().unwrap();
        let owner = Owner {
            origin: server.origin(),
            directory: data.path().to_owned(),
            app_id: "podcasts".into(),
        };
        Self {
            server,
            player,
            owner,
            _data: data,
            _runtime: runtime,
        }
    }

    fn center<T>(&self, run: impl FnOnce(&mut MediaCenter, &Owner) -> T) -> T {
        CENTER.with_borrow_mut(|center| run(center.as_mut().unwrap(), &self.owner))
    }

    /// Plays files of the App's webhook at twice their speed.
    fn play(&self, paths: &[&str], seconds: f64) {
        let item = |path: &&str| json!({ "id": path, "path": path, "title": path });
        let items: Vec<Value> = paths.iter().map(item).collect();
        let args = json!({ "items": items, "start": { "seconds": seconds }, "rate": 2 });
        self.center(|center, owner| center.play(owner, "secret", &args))
            .unwrap();
    }

    fn order(&self, wanted: Move) {
        self.center(|center, owner| center.order(owner, wanted));
    }

    fn state(&self) -> Value {
        self.center(|center, owner| center.status(owner)["playback"].take())
    }

    fn seconds(&self) -> f64 {
        self.state()["seconds"].as_f64().unwrap()
    }

    /// Turns the main thread until the queue is `status` and `also`.
    #[track_caller]
    fn wait_for(&self, status: &str, also: impl Fn(&Value) -> bool) {
        let began = Instant::now();
        loop {
            let state = self.state();
            if state["status"] == status && also(&state) {
                return;
            }
            let waited = began.elapsed() < Duration::from_secs(20);
            assert!(waited, "still {state}, not {status}");
            settle(0.01);
        }
    }

    fn ranges(&self) -> Vec<usize> {
        self.server.requests().iter().map(Request::from).collect()
    }
}

fn settle(seconds: f64) {
    NSRunLoop::currentRunLoop().runUntilDate(&NSDate::dateWithTimeIntervalSinceNow(seconds));
}

fn past(seconds: f64) -> impl Fn(&Value) -> bool {
    move |state| state["seconds"].as_f64().unwrap() > seconds
}

pub fn a_queue_plays(mtm: MainThreadMarker) {
    let playing = Playing::new(mtm);
    let short = silence(1.5);
    playing
        .server
        .answer(move |request| guarded(request, || Answer::ranged(&short, request)));
    playing.play(&["/a.wav", "/b.wav"], 0.0);
    playing.wait_for("playing", |state| state["itemId"] == "/a.wav");
    playing.wait_for("playing", |state| state["itemId"] == "/b.wav");
    PLAYER.set(Some(playing.player.clone()));
    assert!(plays(), "a quiet Hatch stays for it");
    let hook = "/api/app/podcasts/hook/";
    let requests = playing.server.requests();
    assert!(
        requests
            .iter()
            .all(|request| request.path.starts_with(hook))
    );
    playing.wait_for("ended", |state| {
        (state["duration"].as_f64().unwrap() - 1.5).abs() < 0.1
    });
    assert!(!plays());

    // 600 s take two minutes to load: it plays meanwhile, and a seek asks for
    // that place only. A busy machine does not get to its end.
    let long = silence(600.0);
    playing
        .server
        .answer(move |request| Answer::ranged(&long, request).pace(80_000));
    playing.play(&["/a.wav"], 40.0);
    playing.wait_for("playing", past(40.0));
    playing.order(Move::Seek(80.0));
    playing.wait_for("playing", past(80.0));
    let ranges = playing.ranges();
    assert!(ranges.iter().any(|from| *from >= 79 * 16000), "{ranges:?}");

    playing.order(Move::Pause);
    // A busy machine stops some seconds later, and then stands still.
    let mut places = std::iter::from_fn(|| {
        settle(0.2);
        Some(playing.seconds())
    });
    let mut last = f64::NAN;
    let stands = places
        .by_ref()
        .take(100)
        .any(|now| now == replace(&mut last, now));
    assert!(stands, "still plays at {last}");
    // SAFETY: on the main thread.
    let rate = || unsafe { playing.player.0.player.borrow().rate() };
    playing.order(Move::SetRate(0.5));
    assert_eq!(rate(), 0.0, "a rate does not end a pause");
    playing.order(Move::Resume);
    playing.wait_for("playing", |_| true);
    assert_eq!(rate(), 0.5);

    // An `AVPlayer` that broke is of no use: another goes on where it was.
    let broken = playing.player.0.player.borrow().clone();
    playing.player.0.replace_player();
    playing.wait_for("failed", |state| {
        state["error"] == "failed" && past(80.0)(state)
    });
    assert_ne!(*playing.player.0.player.borrow(), broken);
    // SAFETY: on the main thread.
    unsafe { playing.player.0.player.borrow().setMuted(true) };
    playing.order(Move::Resume);
    playing.wait_for("playing", past(80.0));

    // On a busy machine it may stand still for a moment after an order to go
    // on.
    // SAFETY: on the main thread.
    unsafe { playing.player.0.player.borrow().pause() };
    settle(0.2);
    // SAFETY: on the main thread.
    unsafe { playing.player.0.player.borrow().setRate(0.5) };
    settle(1.2);
    playing.wait_for("playing", |_| true);

    // The system may pause it.
    // SAFETY: on the main thread.
    unsafe { playing.player.0.player.borrow().pause() };
    playing.wait_for("paused", |_| true);

    // And it may go on by itself.
    // SAFETY: on the main thread.
    unsafe { playing.player.0.player.borrow().setRate(0.5) };
    playing.wait_for("playing", |_| true);
}

pub fn the_display_stays_on_for_a_video(mtm: MainThreadMarker) {
    super::super::macos_apps::tests::UNCOVERED.set(true);
    let playing = Playing::new(mtm);
    let long = silence(100.0);
    playing
        .server
        .answer(move |request| Answer::ranged(&long, request));
    let play = |kind: &str| {
        let item = json!({ "id": "1", "path": "/a.wav", "title": "A", "kind": kind });
        let args = json!({ "items": [item] });
        playing
            .center(|center, owner| center.play(owner, "secret", &args))
            .unwrap();
        playing.wait_for("playing", past(0.0));
    };
    // What the check of every second sees.
    let stays_on = || {
        look();
        playing.player.0.display.borrow().is_some()
    };
    let frame = NSRect::new(NSPoint::ZERO, NSSize::new(200.0, 100.0));
    // SAFETY: a window that is let go of here only.
    let window = unsafe {
        let window = NSWindow::initWithContentRect_styleMask_backing_defer(
            NSWindow::alloc(mtm),
            frame,
            NSWindowStyleMask::Titled,
            NSBackingStoreType::Buffered,
            false,
        );
        window.setReleasedWhenClosed(false);
        window
    };
    window.setLevel(isize::MIN / 2);
    window.orderFront(None);
    let picture = |owner: Owner| {
        let picture = playing.player.picture(owner);
        picture.view().setFrame(frame);
        window.contentView().unwrap().addSubview(&picture.view());
        picture
    };
    PLAYER.set(Some(playing.player.clone()));

    play("video");
    assert!(!stays_on(), "no picture of it");
    let others = picture(Owner {
        app_id: "other".into(),
        ..playing.owner.clone()
    });
    assert!(!stays_on(), "another App's");
    let its = picture(playing.owner.clone());
    assert!(stays_on());
    playing.order(Move::Pause);
    assert!(!stays_on(), "paused");
    // At once, before `AVPlayer` said that it is paused.
    playing.order(Move::Resume);
    playing.wait_for("playing", |_| true);
    assert!(stays_on());
    window.orderOut(None);
    assert!(!stays_on(), "its window is closed");
    window.orderFront(None);
    assert!(stays_on());
    its.view().setHidden(true);
    assert!(!stays_on(), "hidden");
    its.view().setHidden(false);
    its.view().setFrameOrigin(NSPoint::new(0.0, 500.0));
    assert!(!stays_on(), "scrolled out of sight");
    its.view().setFrameOrigin(NSPoint::ZERO);
    assert!(stays_on());
    its.view().removeFromSuperview();
    drop(its);
    assert!(playing.player.0.display.borrow().is_none(), "gone");
    let its = picture(playing.owner.clone());
    assert!(stays_on());
    play("audio");
    assert!(!stays_on(), "sound only");
    play("video");
    assert!(stays_on());
    playing.center(|center, owner| center.stop(owner));
    assert!(playing.player.0.display.borrow().is_none(), "stopped");
    drop((its, others));
}

pub fn a_worker_waits_for_nothing(mtm: MainThreadMarker) {
    let playing = Playing::new(mtm);
    let held = playing.player.0.later(|_, _: ()| {});
    let (done, over) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        drop(held);
        let _ = done.send(());
    });
    // As the main thread waits for the workers when the app quits.
    over.recv_timeout(Duration::from_secs(5)).unwrap();
}

pub fn a_file_that_does_not_come_fails(mtm: MainThreadMarker) {
    let playing = Playing::new(mtm);
    let fails = |why: &str| {
        playing.play(&["/a.wav", "/b.wav"], 0.0);
        playing.wait_for("failed", |state| state["error"] == why);
        assert_eq!(playing.state()["itemId"], "/a.wav");
    };
    playing.server.answer(|_| Answer::status(404));
    fails("not_found");
    playing
        .server
        .answer(|request| Answer::ranged(&[7; 5000], request));
    fails("unsupported_source");
    playing
        .server
        .answer(|_| Answer::whole(b"<p>Sign in").with("content-type", "text/html"));
    fails("unsupported_source");
    // `AVPlayer` has to know how long the file is.
    let file = silence(1.0);
    playing.server.answer(move |request| {
        let answer = Answer::ranged(&file, request);
        let (from, bytes) = (request.from(), answer.body.len());
        answer.with(
            "content-range",
            format!("bytes {from}-{}/*", from + bytes - 1),
        )
    });
    fails("unsupported_source");

    // A server that goes away: what came still plays, and it goes on from
    // there once the server is back.
    let long = silence(120.0);
    let file = long.clone();
    playing
        .server
        .answer(move |request| Answer::ranged(&file, request).pace(160_000));
    playing.play(&["/a.wav"], 0.0);
    playing.wait_for("playing", past(1.0));
    playing
        .server
        .answer(|_| Answer::whole(&[0; 10]).drops_after(0));
    playing.server.drop_all();
    let lost = playing.seconds();
    playing.wait_for("failed", |state| state["error"] == "network");
    let left = playing.seconds();
    assert!(left > lost + 1.0, "from {lost} to {left}");
    playing
        .server
        .answer(move |request| Answer::ranged(&long, request));
    playing.order(Move::Resume);
    playing.wait_for("playing", past(left));
}
