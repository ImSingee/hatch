//! What an App plays, as the host's sessions and accounts come and go.

use super::apps::{FakeRunner, launch_with};
use super::*;
use crate::media::center::{
    Controls, Device, Job, MediaCenter, Owner, Parts, Player, Position, Report, Shown,
};
use crate::media::loader::{Clients, Load};
use crate::media::playback::Move;
use crate::media::{EVENT, PLAY, STATUS};
use crate::trust::tests::Keys;
use std::sync::atomic::Ordering;
use std::sync::mpsc::Sender;

const RADIO: &str = "radio";

/// The player's thread, with a device that plays at once, at 12 s.
#[derive(Clone)]
struct Played(Sender<Job>, Arc<Mutex<Option<Load>>>);

impl Player for Played {
    fn run(&self, job: Job) {
        let _ = self.0.send(job);
    }
}

impl Device for Played {
    fn load(&mut self, load: Load) {
        let id = load.id;
        *self.1.lock().unwrap() = Some(load);
        self.run(Box::new(move |center| {
            center.reported(id, Report::Moves(true));
        }));
    }
    fn position(&self) -> Option<Position> {
        let loaded = self.1.lock().unwrap();
        loaded.as_ref().map(|_| (12.0, None))
    }
    fn unload(&mut self) {
        *self.1.lock().unwrap() = None;
    }
    fn play(&mut self) {}
    fn pause(&mut self) {}
    fn seek(&mut self, _: f64) {}
    fn resumed(&mut self) -> bool {
        false
    }
    fn set_rate(&mut self, _: f64) {}
    fn show_video(&mut self, _: Option<&Owner>) {}
    fn keeps_awake(&mut self, _: bool) {}
}

impl Controls for Played {
    fn show(&mut self, _: Option<&Shown>) {}
}

/// Signed in to an instance whose App `radio` holds the grant.
struct Radio {
    f: Fixture,
    runner: Arc<FakeRunner>,
    stub: StubInstance,
    player: Played,
    dir: tempfile::TempDir,
}

/// The instance's App has a deployment with `grants`.
fn serve(stub: &StubInstance, grants: Value) {
    stub.route(
        "POST /api/rpc/hatch.platform.v1.AppService/GetApp",
        Answer::json(
            200,
            json!({ "resource": { "view": {
                "id": RADIO, "slug": RADIO, "name": "Radio", "currentDeploymentId": "d4",
                "frontend": {
                    "runtime": "native", "packageBuild": 4, "nativeGrants": grants,
                },
            } } }),
        ),
    );
}

fn radio() -> Radio {
    let stub = StubInstance::start();
    Keys::new().serve_app(&stub, RADIO, 4);
    stub.route("POST /api/auth/sign-out", Answer::json(200, json!({})));
    serve(
        &stub,
        json!([{ "capability": "media" }, { "capability": "menu-bar" }]),
    );
    let mut saved = InstanceStore::load(None, Arc::new(MemoryCredentials::default()));
    signed_in(&stub.origin(), "t1")(&mut saved);
    let dir = tempfile::tempdir().unwrap();
    let (jobs, asked) = mpsc::channel::<Job>();
    let player = Played(jobs, Arc::default());
    let (device, mut asked) = (player.clone(), Some(asked));
    let (f, runner) = launch_with(None, saved, dir.path(), |host, _| {
        let (told, asked) = (host.serve_media(Arc::new(device.clone())), asked.take());
        let runtime = host.runtime.clone();
        std::thread::spawn(move || {
            let mut center = MediaCenter::new(Parts {
                device: Box::new(device.clone()),
                controls: Box::new(device.clone()),
                host: told,
                player: Arc::new(device),
                clients: Clients::new("HatchDesktopTest/0"),
                runtime,
            });
            for job in asked.unwrap() {
                job(&mut center);
            }
        });
    });
    Radio {
        f,
        runner,
        stub,
        player,
        dir,
    }
}

impl Radio {
    /// Opens the App: its session.
    fn open(&self) -> String {
        let request = json!({ "appId": RADIO, "surface": "app", "route": "" });
        let opened = self.f.call(self.f.engine(), APPS_OPEN, request).unwrap();
        opened["sessionId"].as_str().unwrap().to_owned()
    }

    fn close(&self, session: &str, by_user: Value) {
        let mut request = json!({ "sessionId": session });
        if by_user != Value::Null {
            request["byUser"] = by_user;
        }
        self.f.call(self.f.engine(), APPS_CLOSE, request).unwrap();
    }

    fn ask(&self, session: &str, name: &str, data: Value) -> Value {
        let bridge = self.runner.bridges.lock().unwrap()[session].clone();
        let (tx, rx) = mpsc::channel();
        let reply = Box::new(move |answer| tx.send(answer).unwrap());
        bridge.call(name, &data, reply);
        rx.recv_timeout(Duration::from_secs(20)).unwrap()
    }

    /// The session of the App, once it plays.
    fn playing(&self) -> String {
        let session = self.open();
        let item = json!({ "id": "1", "path": "/1.mp3", "title": "One" });
        let answer = self.ask(&session, PLAY, json!({ "items": [item] }));
        assert_eq!(answer["ok"], true, "{answer}");
        self.f.wait_until("it plays", |_| {
            self.heard(&session)
                .is_some_and(|state| state["status"] == "playing")
        });
        session
    }

    /// What the App in `session` heard last.
    fn heard(&self, session: &str) -> Option<Value> {
        let sent = self.runner.sent.lock().unwrap();
        let its = |sent: &&(String, String, Value)| sent.0 == session && sent.1 == EVENT;
        let last = sent.iter().rev().find(its);
        last.map(|(.., data)| data["state"].clone())
    }

    /// The user goes back to the list of instances.
    fn leave(&self) {
        let engine = self.f.engine();
        self.f.call(engine, INSTANCES_CHOOSE, Value::Null).unwrap();
        self.f
            .wait_until("the list", |f| f.shell.last_start().role == Role::Picker);
    }

    /// An action of the App runs, with no UI on its account: its engine.
    fn act(&self) -> String {
        let engines = || {
            let bridges = self.runner.bridges.lock().unwrap();
            bridges.keys().cloned().collect::<HashSet<_>>()
        };
        let before = engines();
        let sessions = self.f.host.account_sessions(&self.stub.origin()).unwrap();
        self.f
            .runtime
            .spawn(async move { sessions.act(RADIO, "add").await });
        let new = || engines().difference(&before).next().cloned();
        self.f.wait_until("its engine", |_| new().is_some());
        new().unwrap()
    }

    fn plays(&self) -> bool {
        // What was asked for before is done.
        let (done, rx) = mpsc::channel();
        self.player.run(Box::new(move |_| done.send(()).unwrap()));
        rx.recv_timeout(Duration::from_secs(20)).unwrap();
        self.player.1.lock().unwrap().is_some()
    }

    /// The files with the Apps' places, wherever they are.
    fn places(&self) -> Vec<PathBuf> {
        fn find(dir: &std::path::Path, found: &mut Vec<PathBuf>) {
            for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
                let path = entry.path();
                if path.is_dir() {
                    find(&path, found);
                } else if path.ends_with("media.json") {
                    found.push(path);
                }
            }
        }
        let mut found = Vec::new();
        find(&self.dir.path().join("apps/data"), &mut found);
        found
    }
}

#[test]
fn what_an_app_plays_outlives_its_session_until_the_user_closes_it() {
    let it = radio();
    let first = it.playing();
    let load = it.player.1.lock().unwrap().clone().unwrap();
    let source = format!("{}/api/app/{RADIO}/hook/1.mp3", it.stub.origin());
    assert_eq!((load.request.url.as_str(), &*load.token), (&*source, "t1"));

    it.close(&first, Value::Null);
    assert!(it.plays());
    let second = it.open();
    let status = it.ask(&second, STATUS, json!({}));
    assert_eq!(status["playback"]["itemId"], "1");
    // The user closes the App after its engine ended by itself.
    it.close(&second, Value::Null);
    it.close(&second, json!(true));
    assert!(!it.plays());
    let third = it.open();
    let status = it.ask(&third, STATUS, json!({}));
    assert_eq!(status["playback"], Value::Null);
    assert_eq!(status["last"]["seconds"], 12.0);
}

/// The item an App plays goes on when a new version of it may play no more.
#[test]
fn the_user_closes_an_app_that_lost_the_grant_while_it_played() {
    let it = radio();
    let first = it.playing();
    serve(&it.stub, json!([]));
    it.close(&first, Value::Null);
    let second = it.open();
    let refused = it.ask(&second, STATUS, json!({}));
    assert_eq!(refused["code"], "ERR_ACCESS_DENIED");
    assert!(it.plays());
    it.close(&second, json!(true));
    assert!(!it.plays());
}

/// What it played as a native App goes on after a rollback.
#[test]
fn the_user_closes_an_app_that_was_rolled_back_to_its_web_version() {
    let it = radio();
    let first = it.playing();
    let origin = it.stub.origin();
    it.stub.route(
        "POST /api/rpc/hatch.platform.v1.AppService/GetApp",
        Answer::json(
            200,
            json!({ "resource": { "view": {
                "id": RADIO, "slug": RADIO, "name": "Radio", "currentDeploymentId": "d3",
                "frontend": { "runtime": "web" },
            } } }),
        ),
    );
    it.stub.route(
        "POST /api/rpc/hatch.platform.v1.AuthService/CreateHandoff",
        Answer::json(
            200,
            json!({
                "url": format!("{origin}/api/auth/handoffs/consume"),
                "ticket": "ticket-0123456789abcdef",
                "completionUrl": format!("{origin}/api/auth/handoffs/complete"),
            }),
        ),
    );
    it.close(&first, Value::Null);
    let web = it.open();
    assert!(!it.runner.bridges.lock().unwrap().contains_key(&web));
    assert!(it.plays());
    it.close(&web, json!(true));
    assert!(!it.plays());
}

#[test]
fn an_app_off_screen_does_not_start_to_play() {
    let it = radio();
    let session = it.playing();
    it.f.host.apps_visible(&[session.clone()].into());
    it.f.host.apps_visible(&HashSet::new());
    let item = json!({ "id": "2", "path": "/2.mp3", "title": "Two" });
    let answer = it.ask(&session, PLAY, json!({ "items": [item] }));
    assert_eq!(answer["code"], "not_in_front");
    assert!(it.plays());
}

#[test]
fn a_sign_out_stops_it_and_takes_its_place_away() {
    let it = radio();
    let session = it.playing();
    assert_eq!(it.places().len(), 1);
    it.f.call(it.f.engine(), SESSION_SIGN_OUT, Value::Null)
        .unwrap();
    assert!(!it.plays());
    it.f.wait_until("its place is gone", |_| it.places().is_empty());
    // Its engine had ended first.
    assert_eq!(it.heard(&session).unwrap()["status"], "playing");
}

#[test]
fn an_ended_session_stops_it() {
    let it = radio();
    it.playing();
    let refusal = Answer::json(401, json!({ "code": "unauthenticated" }));
    it.stub.route(super::STATUS, refusal);
    it.f.host.ask_session(&it.stub.origin(), "t1");
    it.f.wait_until("it stops", |_| !it.plays());
    it.f.wait_until("its place is gone", |_| it.places().is_empty());
}

#[test]
fn it_plays_over_the_list_of_instances_until_its_own_is_removed() {
    let it = radio();
    it.playing();
    it.leave();
    assert!(it.plays());
    let request = json!({ "origin": it.stub.origin() });
    it.f.call(it.f.engine(), INSTANCES_REMOVE, request).unwrap();
    it.f.wait_until("it stops", |_| !it.plays());
    it.f.wait_until("its place is gone", |_| it.places().is_empty());
}

/// Signing in again replaces the session it plays with.
#[test]
fn a_new_session_stops_what_the_old_one_played() {
    let it = radio();
    it.playing();
    sign_in_routes(&it.stub, 1);
    let (origin, cancel) = (it.stub.origin(), Arc::new(Cancel::default()));
    it.f.host.state().attempt = Some(Attempt {
        id: "again".into(),
        origin: origin.clone(),
        cancel: cancel.clone(),
    });
    let (engine, token) = (it.f.engine(), "t2".into());
    let approved =
        it.f.host
            .approved("again", &origin, engine, token, &cancel, || false);
    it.f.runtime.block_on(approved);
    assert_eq!(it.f.shell.sent(SIGN_IN_ENDED)[0].1["outcome"], "signed_in");
    assert!(!it.plays());
    // The same user goes on where it stopped.
    assert_eq!(it.places().len(), 1);
}

/// An action's engine on an account no UI shows is told what the App plays,
/// and starts nothing.
#[test]
fn an_action_without_a_ui_hears_what_plays() {
    let it = radio();
    it.playing();
    it.leave();
    let action = it.act();
    let status = it.ask(&action, STATUS, json!({}));
    assert_eq!(status["playback"]["itemId"], "1");
    let item = json!({ "id": "2", "path": "/2.mp3", "title": "Two" });
    let answer = it.ask(&action, PLAY, json!({ "items": [item] }));
    assert_eq!(answer["code"], "not_in_front");
    it.player
        .run(Box::new(|center| center.command(Move::Pause)));
    it.f.wait_until("it hears", |_| {
        it.heard(&action)
            .is_some_and(|state| state["status"] == "paused")
    });

    // A UI that starts takes over the engine: it hears on.
    let to = json!({ "origin": it.stub.origin() });
    it.f.call(it.f.engine(), INSTANCES_SELECT, to).unwrap();
    it.f.wait_until("the UI", |f| f.shell.last_start().role != Role::Picker);
    it.player
        .run(Box::new(|center| center.command(Move::Resume)));
    it.f.wait_until("it hears on", |_| {
        it.heard(&action)
            .is_some_and(|state| state["status"] != "paused")
    });
    assert!(it.plays());
}

/// What was saved for an instance goes once neither an engine nor the player
/// writes there any more.
#[test]
fn a_removal_waits_for_the_engines_and_for_the_player() {
    let it = radio();
    it.playing();
    it.leave();
    it.act();
    it.runner.hold.store(true, Ordering::SeqCst);
    let (release, held) = mpsc::channel::<()>();
    it.player.run(Box::new(move |_| held.recv().unwrap()));
    let request = json!({ "origin": it.stub.origin() });
    it.f.call(it.f.engine(), INSTANCES_REMOVE, request).unwrap();
    it.f.wait_until("the engines stop", |_| {
        it.runner.held.lock().unwrap().is_some()
    });
    it.runner.held.lock().unwrap().take().unwrap()();
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(it.places().len(), 1);
    release.send(()).unwrap();
    it.f.wait_until("its place is gone", |_| it.places().is_empty());
    assert!(!it.plays());
}

/// The session ends while no UI shows its account: the player and the action
/// stop.
#[test]
fn an_ended_session_without_a_ui_stops_both() {
    let it = radio();
    it.playing();
    it.leave();
    let action = it.act();
    let refusal = Answer::json(401, json!({ "code": "unauthenticated" }));
    it.stub.route(super::STATUS, refusal);
    it.f.host.ask_session(&it.stub.origin(), "t1");
    it.f.wait_until("it stops", |_| !it.plays());
    it.f.wait_until("the action stops", |_| {
        it.runner.stopped.lock().unwrap().contains(&action)
    });
    it.f.wait_until("its place is gone", |_| it.places().is_empty());
}
