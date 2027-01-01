use super::*;
use crate::media::calls::{Caller, Surface};
use crate::media::test_server::{Answer, MediaServer, Request};
use crate::media::{
    CALLS, NEXT, PAUSE, PLAY, PREVIOUS, RESUME, SEEK, SET_RATE, STATUS, STOP, cases,
};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Mutex, MutexGuard};
use std::time::Instant;

const ONE: &str = "https://hatch.example";
const TWO: &str = "https://other.example";
const APP: Surface = Surface::App { in_front: true };
const PLAYING: Report = Report::Moves(true);

/// What the player did, and what a test answers it.
#[derive(Default)]
struct Seen {
    tokens: HashMap<String, String>,
    grants: HashMap<String, Grant>,
    asked: Vec<String>,
    /// Holds the answers about the grant until a test sends them.
    holds: bool,
    held: Vec<Box<dyn FnOnce() + Send>>,
    refused: Vec<String>,
    told: Vec<(Owner, Value, bool)>,
    device: Vec<String>,
    loaded: Option<Load>,
    position: Option<Position>,
    video: Option<String>,
    awake: bool,
    /// What the system paused goes on.
    resumed: bool,
    shown: Option<Shown>,
}

#[derive(Clone, Default)]
struct World(Arc<Mutex<Seen>>);

impl World {
    fn seen(&self) -> MutexGuard<'_, Seen> {
        self.0.lock().unwrap()
    }
    fn did(&self, what: impl Into<String>) {
        self.seen().device.push(what.into());
    }
}

impl Host for World {
    fn is_current(&self, origin: &str, token: &str) -> bool {
        self.seen().tokens.get(origin).is_some_and(|it| it == token)
    }
    fn grant(&self, owner: &Owner, _: &str, answer: Box<dyn FnOnce(Grant) + Send>) {
        let mut seen = self.seen();
        seen.asked.push(owner.app_id.clone());
        let grant = seen.grants.get(&owner.app_id).copied();
        let answer = move || answer(grant.unwrap_or(Grant::Held));
        if seen.holds {
            seen.held.push(Box::new(answer));
        } else {
            drop(seen);
            answer();
        }
    }
    fn refused(&self, origin: &str, token: &str) {
        self.seen().refused.push(format!("{origin} {token}"));
    }
    fn tell(&self, owner: &Owner, state: &Value, each_second: bool) {
        let told = (owner.clone(), state.clone(), each_second);
        self.seen().told.push(told);
    }
}

impl Device for World {
    fn load(&mut self, load: Load) {
        let name = load.request.url.path().rsplit('/').next().unwrap();
        self.did(format!("load {name} {} {}", load.seconds, load.plays));
        self.seen().loaded = Some(load);
    }
    fn play(&mut self) {
        self.did("play");
    }
    fn pause(&mut self) {
        self.did("pause");
    }
    fn seek(&mut self, seconds: f64) {
        self.did(format!("seek {seconds}"));
        let mut seen = self.seen();
        seen.position = seen.position.map(|(_, duration)| (seconds, duration));
    }
    fn resumed(&mut self) -> bool {
        self.seen().resumed
    }
    fn set_rate(&mut self, rate: f64) {
        self.did(format!("rate {rate}"));
    }
    fn position(&self) -> Option<Position> {
        self.seen().position
    }
    fn unload(&mut self) {
        let mut seen = self.seen();
        (seen.loaded, seen.position) = (None, None);
    }
    fn show_video(&mut self, owner: Option<&Owner>) {
        self.seen().video = owner.map(|owner| owner.app_id.clone());
    }
    fn keeps_awake(&mut self, awake: bool) {
        self.seen().awake = awake;
    }
}

impl Controls for World {
    fn show(&mut self, shown: Option<&Shown>) {
        self.seen().shown = shown.cloned();
    }
}

struct Jobs(Mutex<Sender<Job>>);

impl Player for Jobs {
    fn run(&self, job: Job) {
        let _ = self.0.lock().unwrap().send(job);
    }
}

/// A center on this thread.
struct Test {
    center: MediaCenter,
    jobs: Receiver<Job>,
    world: World,
    root: tempfile::TempDir,
    runtime: tokio::runtime::Runtime,
}

impl Test {
    fn new() -> Self {
        Self::in_directory(tempfile::tempdir().unwrap())
    }

    fn in_directory(root: tempfile::TempDir) -> Self {
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .enable_all()
            .build()
            .unwrap();
        let world = World::default();
        for origin in [ONE, TWO] {
            let tokens = &mut world.seen().tokens;
            tokens.insert(origin.to_owned(), format!("ada@{origin}"));
        }
        let (sender, jobs) = channel();
        let mut center = MediaCenter::new(Parts {
            device: Box::new(world.clone()),
            controls: Box::new(world.clone()),
            host: Arc::new(world.clone()),
            player: Arc::new(Jobs(Mutex::new(sender))),
            clients: Clients::new("HatchDesktopTest/0"),
            runtime: runtime.handle().clone(),
        });
        // Its seconds pass only when a test says so.
        center.second = Duration::from_secs(3600);
        Self {
            center,
            jobs,
            world,
            root,
            runtime,
        }
    }

    fn seen(&self) -> MutexGuard<'_, Seen> {
        self.world.seen()
    }

    fn directory(&self, origin: &str, account: &str) -> PathBuf {
        let host = origin.split('/').next_back().unwrap().replace(':', "_");
        self.root.path().join(host).join(account)
    }

    fn caller(&self, app_id: &str, origin: &str, surface: Surface) -> Caller {
        Caller {
            owner: Owner {
                origin: origin.to_owned(),
                directory: self.directory(origin, "ada"),
                app_id: app_id.to_owned(),
            },
            token: self.seen().tokens[origin].clone(),
            surface,
        }
    }

    fn podcasts(&self) -> Caller {
        self.caller("podcasts", ONE, APP)
    }

    /// Runs what the player was asked for.
    fn settle(&mut self) {
        while let Ok(job) = self.jobs.try_recv() {
            job(&mut self.center);
        }
    }

    fn wait_until(&mut self, what: &str, holds: impl Fn(&Seen) -> bool) {
        let until = Instant::now() + Duration::from_secs(20);
        while !holds(&self.world.seen()) {
            assert!(Instant::now() < until, "{what}");
            if let Ok(job) = self.jobs.recv_timeout(Duration::from_millis(20)) {
                job(&mut self.center);
            }
        }
    }

    fn call(&mut self, caller: &Caller, name: &str, args: Value) -> Value {
        self.center.answer(caller, name, &args)
    }

    fn play_with(&mut self, caller: &Caller, more: Value) -> Value {
        let mut args = json!({ "items": [
            { "id": "41", "path": "/41.m4a", "title": "Episode 41", "seconds": 1800 },
            { "id": "42", "path": "/42.mp4", "title": "Episode 42", "kind": "video" },
        ] });
        let more = more.as_object().unwrap().clone();
        args.as_object_mut().unwrap().extend(more);
        let answer = self.call(caller, PLAY, args);
        self.settle();
        answer
    }

    fn play(&mut self, caller: &Caller) -> Value {
        self.play_with(caller, json!({}))
    }

    fn at(&self, seconds: f64, duration: f64) {
        self.seen().position = Some((seconds, Some(duration)));
    }

    /// The device tells of what it has loaded.
    fn report(&mut self, report: Report) {
        let id = self.seen().loaded.as_ref().expect("nothing is loaded").id;
        self.center.reported(id, report);
        self.settle();
    }

    /// What the App heard last.
    fn heard(&self) -> Value {
        self.seen().told.last().expect("it heard nothing").1.clone()
    }

    fn device(&self) -> Vec<String> {
        self.seen().device.clone()
    }

    fn kept(&self, origin: &str, app_id: &str) -> bool {
        read(&self.directory(origin, "ada")).contains_key(app_id)
    }
}

#[test]
fn a_queue_plays_through_and_its_app_and_the_systems_controls_hear_of_it() {
    let mut test = Test::new();
    let app = test.podcasts();
    let answer = test.play_with(&app, json!({ "start": { "seconds": 30 }, "rate": 1.5 }));
    assert_eq!(answer["ok"], true);
    assert_eq!(answer["state"]["status"], "loading");
    assert_eq!(test.device(), ["load 41.m4a 30 true"]);
    let load = test.seen().loaded.clone().unwrap();
    let source = format!("{ONE}/api/app/podcasts/hook/41.m4a");
    assert_eq!(load.request.url.as_str(), source);
    assert_eq!(load.token, format!("ada@{ONE}"));
    assert!(test.seen().awake);

    test.at(30.0, 1799.5);
    test.report(PLAYING);
    assert_eq!(test.heard()["status"], "playing");
    assert_eq!(test.heard()["duration"], 1799.5);
    let shown = Shown {
        title: "Episode 41".into(),
        artist: None,
        album: None,
        artwork: None,
        video: false,
        plays: true,
        seconds: 30.0,
        duration: Some(1799.5),
        rate: 1.5,
        queue: true,
        has_next: true,
    };
    assert_eq!(test.seen().shown.as_ref(), Some(&shown));
    assert_eq!(test.seen().video, None, "sound has no picture");

    // The next item, once the App may still play.
    test.report(Report::Ended);
    assert_eq!(test.seen().asked, ["podcasts", "podcasts"]);
    assert_eq!(test.device().last().unwrap(), "load 42.mp4 0 true");
    assert_eq!(test.seen().video.as_deref(), Some("podcasts"));
    test.at(0.0, 60.0);
    test.report(PLAYING);
    test.at(60.0, 60.0);
    test.report(Report::Ended);
    assert_eq!(test.heard()["status"], "ended");
    assert!(!test.seen().shown.as_ref().unwrap().plays);
    assert!(!test.seen().awake, "nothing keeps the process awake");

    test.call(&app, STOP, json!({}));
    assert_eq!(test.heard(), Value::Null);
    assert_eq!(test.seen().shown, None);
    assert_eq!(test.seen().video, None);
}

#[test]
fn what_is_asked_while_the_grant_is_confirmed_is_what_it_loads_with() {
    let mut test = Test::new();
    test.seen().holds = true;
    let app = test.podcasts();
    test.play(&app);
    test.call(&app, SEEK, json!({ "seconds": 90 }));
    test.call(&app, SET_RATE, json!({ "rate": 2 }));
    test.call(&app, PAUSE, json!({}));
    assert!(test.device().is_empty());
    let answer = test.seen().held.remove(0);
    answer();
    test.settle();
    assert_eq!(test.device(), ["load 41.m4a 90 false"]);
    assert_eq!(test.seen().loaded.as_ref().unwrap().rate, 2.0);
}

#[test]
fn moves_through_the_queue_share_one_question_for_the_grant() {
    let mut test = Test::new();
    test.seen().holds = true;
    let app = test.podcasts();
    test.play(&app);
    for _ in 0..20 {
        test.call(&app, NEXT, json!({}));
        test.call(&app, PREVIOUS, json!({}));
    }
    test.call(&app, NEXT, json!({}));
    test.settle();
    assert_eq!(test.seen().asked, ["podcasts"]);
    // Another App's answer is its own.
    let other = test.caller("radio", ONE, APP);
    test.play(&other);
    assert_eq!(test.seen().asked, ["podcasts", "radio"]);
    let held = std::mem::take(&mut test.seen().held);
    held.into_iter().for_each(|answer| answer());
    test.settle();
    assert_eq!(test.device(), ["load 41.m4a 0 true"]);
}

/// What an ended session was told says nothing of the next one.
#[test]
fn the_answer_to_an_ended_session_is_not_the_next_ones() {
    let mut test = Test::new();
    test.seen().holds = true;
    test.seen().grants.insert("podcasts".into(), Grant::Gone);
    let app = test.podcasts();
    test.play(&app);
    test.center.ended(ONE, &app.owner.directory);
    {
        let mut seen = test.seen();
        seen.tokens.insert(ONE.into(), "new".into());
        seen.holds = false;
        seen.grants.clear();
    }
    let app = test.podcasts();
    test.play(&app);
    let late = test.seen().held.remove(0);
    late();
    test.settle();
    assert_eq!(test.seen().loaded.as_ref().unwrap().token, "new");
    assert!(test.kept(ONE, "podcasts"));
}

/// A player reports with a job of its own, which may come late.
#[test]
fn a_report_of_an_earlier_item_changes_nothing() {
    let mut test = Test::new();
    let app = test.podcasts();
    test.play(&app);
    let first = test.seen().loaded.as_ref().unwrap().id;
    test.call(&app, NEXT, json!({}));
    let ended = |test: &mut Test| {
        test.center.reported(first, Report::Ended);
        test.center.reported(first, Failure::Network.into());
        test.center.answer(&app, STATUS, &Value::Null)["playback"].clone()
    };
    let waits = ended(&mut test);
    assert_eq!(
        (&waits["itemId"], &waits["status"]),
        (&json!("42"), &json!("loading"))
    );
    test.settle();
    let loads = ended(&mut test);
    assert_eq!(
        (&loads["itemId"], &loads["status"]),
        (&json!("42"), &json!("loading"))
    );
}

#[test]
fn each_second_is_told_apart_and_the_place_is_saved() {
    let mut test = Test::new();
    let app = test.podcasts();
    test.play(&app);
    test.at(0.0, 1800.0);
    test.report(PLAYING);
    let changes = test.seen().told.len();
    for second in 1..=10 {
        test.at(f64::from(second), 1800.0);
        test.center.second_passed();
    }
    {
        let seen = test.seen();
        assert_eq!(seen.told.len(), changes + 10);
        assert!(
            seen.told[changes..]
                .iter()
                .all(|(.., each_second)| *each_second)
        );
    }
    assert_eq!(test.heard()["seconds"], 10.0);
    // As if the process had ended there without a word.
    let Test { root, .. } = test;
    let mut after = Test::in_directory(root);
    let app = after.podcasts();
    let last = after.call(&app, STATUS, Value::Null)["last"].clone();
    assert_eq!(
        (&last["itemId"], &last["seconds"]),
        (&json!("41"), &json!(10.0))
    );
}

#[test]
fn its_clock_runs_while_it_plays() {
    let mut test = Test::new();
    test.center.second = Duration::from_millis(5);
    let app = test.podcasts();
    test.play(&app);
    test.report(PLAYING);
    let seconds = |seen: &Seen| seen.told.iter().filter(|(.., each)| *each).count();
    test.wait_until("a few seconds", |seen| seconds(seen) > 2);
    test.call(&app, PAUSE, json!({}));
    test.settle();
    let passed = seconds(&test.seen());
    std::thread::sleep(Duration::from_millis(50));
    test.settle();
    assert_eq!(seconds(&test.seen()), passed);
}

#[test]
fn only_the_app_in_front_starts_to_play() {
    let mut test = Test::new();
    let behind = Surface::App { in_front: false };
    for surface in [behind, Surface::Widget, Surface::Headless] {
        let caller = test.caller("podcasts", ONE, surface);
        assert_eq!(test.play(&caller)["code"], "not_in_front", "{surface:?}");
    }
    let app = test.podcasts();
    test.play(&app);
    // What each may do while it plays, but for `play`.
    let all = [PAUSE, RESUME, NEXT, PREVIOUS, STATUS, SEEK, SET_RATE];
    for (surface, may) in [
        (Surface::Headless, &[STATUS][..]),
        (Surface::Widget, &[PAUSE, RESUME, STATUS]),
        (behind, &all),
    ] {
        let caller = test.caller("podcasts", ONE, surface);
        for name in CALLS
            .into_iter()
            .filter(|name| ![PLAY, STOP].contains(name))
        {
            let answer = test.call(&caller, name, json!({ "seconds": 1, "rate": 1 }));
            let expected = may.contains(&name);
            assert_eq!(answer["ok"], expected, "{surface:?} {name}: {answer}");
        }
        let stopped = test.call(&caller, STOP, json!({}));
        assert_eq!(stopped["ok"], surface == behind);
    }
}

#[test]
fn an_app_may_start_to_play_30_times_a_minute() {
    let mut test = Test::new();
    test.center.now = || 1_000_000;
    let app = test.podcasts();
    for _ in 0..PLAYS_A_MINUTE {
        assert_eq!(test.play(&app)["ok"], true);
    }
    assert_eq!(test.play(&app)["code"], "too_many");
    let other = test.caller("notes", ONE, APP);
    assert_eq!(test.play(&other)["ok"], true);
    test.center.now = || 1_060_000;
    assert_eq!(test.play(&app)["ok"], true);
}

#[test]
fn an_app_hears_and_moves_nothing_of_what_another_plays() {
    let mut test = Test::new();
    let app = test.podcasts();
    test.play(&app);
    test.report(PLAYING);
    let device = test.device();
    for notes in [
        test.caller("notes", ONE, APP),
        test.caller("podcasts", TWO, APP),
    ] {
        assert_eq!(
            test.call(&notes, STATUS, Value::Null)["playback"],
            Value::Null
        );
        for name in [PAUSE, NEXT, STOP] {
            let answer = test.call(&notes, name, json!({}));
            assert_eq!(answer, json!({ "ok": true, "state": null }));
        }
    }
    assert_eq!(test.device(), device);
    assert!(
        test.seen()
            .told
            .iter()
            .all(|(owner, ..)| *owner == app.owner)
    );
}

#[test]
fn the_systems_controls_move_it() {
    let mut test = Test::new();
    let app = test.podcasts();
    test.play_with(&app, json!({ "start": { "seconds": 100 } }));
    test.at(100.0, 1800.0);
    test.report(PLAYING);
    for wanted in [Move::Skip(15.0), Move::Skip(-30.0), Move::Seek(5000.0)] {
        test.center.command(wanted);
    }
    assert_eq!(test.device()[1..], ["seek 115", "seek 85", "seek 1800"]);
    test.center.command(Move::Toggle);
    assert_eq!(test.heard()["status"], "paused");
    test.center.command(Move::Toggle);
    assert_eq!(test.device().last().unwrap(), "play");
    // The system may pause it, too.
    test.report(PLAYING);
    test.report(Report::Paused);
    assert_eq!(test.heard()["status"], "paused");
    // And go on by itself, which is no order to play. Paused again before
    // that is heard, it stays so.
    let orders = test.device().len();
    test.report(Report::Resumed);
    test.report(PLAYING);
    assert_eq!(test.heard()["status"], "paused");
    test.seen().resumed = true;
    test.report(Report::Resumed);
    test.report(PLAYING);
    assert_eq!(test.heard()["status"], "playing");
    assert_eq!(test.device().len(), orders);
    test.center.command(Move::Next);
    assert_eq!(test.heard()["itemId"], "42");
}

#[test]
fn artwork_comes_with_its_item() {
    let mut test = Test::new();
    let server = MediaServer::start(|request| match request.path.as_str() {
        "/api/app/podcasts/hook/41.jpg" => Answer::status(302).with("location", "b.jpg"),
        _ => Answer::whole(&[1, 2, 3]),
    });
    let origin = server.origin();
    test.seen().tokens.insert(origin.clone(), "t1".into());
    let app = test.caller("podcasts", &origin, APP);
    let item = json!({ "id": "41", "path": "/41.m4a", "title": "41", "artwork": "/41.jpg" });
    test.play_with(&app, json!({ "items": [item] }));
    test.wait_until("the artwork", |seen| {
        let shown = seen.shown.as_ref().and_then(|shown| shown.artwork.as_ref());
        shown.is_some_and(|picture| ***picture == [1, 2, 3])
    });
    let requests = server.requests();
    assert_eq!(requests.len(), 2);
    let bearer = |request: &Request| request.header("authorization") == Some("Bearer t1");
    assert!(requests.iter().all(bearer));
}

/// A server that sends one byte now and then would hold each of them.
#[test]
fn artwork_nobody_waits_for_is_not_loaded_on() {
    let mut test = Test::new();
    let server = MediaServer::start(|_| Answer::whole(&[0; 2000]).pace(20));
    let origin = server.origin();
    test.seen().tokens.insert(origin.clone(), "t1".into());
    let app = test.caller("podcasts", &origin, APP);
    let item = |id: &str| {
        let (path, artwork) = (format!("/{id}.m4a"), format!("/{id}.jpg"));
        json!({ "id": id, "path": path, "title": id, "artwork": artwork })
    };
    test.play_with(&app, json!({ "items": [item("41"), item("42")] }));
    let begun = |count: usize| {
        let server = &server;
        move |_: &Seen| server.requests().len() == count
    };
    let tasks = test.runtime.metrics();
    let tasks = move || tasks.num_alive_tasks();
    test.wait_until("the first", begun(1));
    let of_one = tasks();
    for (moves, to) in [Move::Next, Move::Previous, Move::Next]
        .into_iter()
        .enumerate()
    {
        test.center.command(to);
        test.settle();
        test.wait_until("the next", begun(moves + 2));
    }
    test.wait_until("only the last loads", |_| tasks() <= of_one);
    test.call(&app, STOP, json!({}));
    test.wait_until("none loads", |_| tasks() == 0);
}

/// `ends` of the shared cases, but for what a file is answered with (the
/// loader's tests).
#[test]
fn what_ends_a_queue() {
    let mut ran = 0;
    for case in cases("player.json")["ends"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let (event, expected) = (&case["event"], &case["expected"]);
        let text = |key: &str| event[key].as_str().unwrap_or_default();
        let (origin, app_id) = (text("instance"), text("app"));
        if origin.is_empty() {
            continue;
        }
        ran += 1;
        let mut test = Test::new();
        let app = test.podcasts();
        test.play_with(&app, json!({ "start": { "seconds": 30 } }));
        test.at(31.0, 1800.0);
        test.report(PLAYING);
        let before = test.seen().told.len();
        let its = test.caller(app_id, origin, APP);
        match text("kind") {
            // The center hears of none of these.
            "offScreen" | "engineEnded" | "deployed" => {}
            "appClosed" => test.center.stop(&its.owner),
            "played" => {
                test.play(&its);
            }
            "signedOut" | "sessionEnded" => {
                let directory = test.directory(origin, text("account"));
                test.center.ended(origin, &directory);
            }
            kind @ ("notAllowed" | "grantUnknown") => {
                let gone = kind == "notAllowed";
                let grant = if gone { Grant::Gone } else { Grant::Unknown };
                test.seen().grants.insert(app_id.into(), grant);
                test.report(Report::Ended);
            }
            kind => panic!("{name}: an unknown event {kind}"),
        }
        assert_eq!(
            test.kept(ONE, "podcasts"),
            expected["last"] == "kept",
            "{name}"
        );
        let seen = test.seen();
        let told: Vec<&Value> = seen.told[before..]
            .iter()
            .filter(|(owner, ..)| *owner == app.owner)
            .map(|(_, state, _)| state)
            .collect();
        if expected["playback"] == "stops" {
            assert_eq!(told.last(), Some(&&Value::Null), "{name}");
            let errors = told.iter().filter_map(|state| state["error"].as_str());
            let errors: Vec<_> = errors.collect();
            let error: Vec<_> = expected["error"].as_str().into_iter().collect();
            assert_eq!(errors, error, "{name}");
        } else {
            assert!(!told.contains(&&Value::Null), "{name}");
            assert!(seen.shown.is_some() && seen.loaded.is_some(), "{name}");
        }
    }
    assert!(ran > 10);
}

#[test]
fn a_last_place_is_kept_until_the_app_plays_again() {
    let mut test = Test::new();
    test.center.now = || 1_800_000_000_000;
    let app = test.podcasts();
    test.play(&app);
    test.at(77.0, 1800.0);
    test.call(&app, STOP, json!({}));
    let last = json!({ "itemId": "41", "seconds": 77.0, "at": 1_800_000_000_000_u64 });
    let status = test.call(&app, STATUS, Value::Null);
    assert_eq!(
        status,
        json!({ "ok": true, "playback": null, "last": last })
    );
    test.play(&app);
    assert_eq!(test.call(&app, STATUS, Value::Null)["last"], Value::Null);

    // A sign-out keeps it with what the Apps save, which it moves aside.
    test.center.leave_account(TWO, &app.owner.directory);
    assert!(test.seen().shown.is_some(), "another instance's");
    test.center.leave_account(ONE, &app.owner.directory);
    assert_eq!(test.heard(), Value::Null);
    assert!(test.kept(ONE, "podcasts"));
}

#[test]
fn an_engine_of_an_ended_session_moves_nothing() {
    let mut test = Test::new();
    let app = test.podcasts();
    test.play(&app);
    test.seen().tokens.insert(ONE.into(), "new".into());
    for name in CALLS {
        let answer = test.call(&app, name, json!({ "seconds": 1, "rate": 1 }));
        assert_eq!(answer["code"], "unauthenticated", "{name}");
    }
}

#[test]
fn a_file_refused_the_token_has_the_session_checked() {
    let mut test = Test::new();
    let app = test.podcasts();
    for (token_refused, asked) in [(false, 0), (true, 1)] {
        test.play(&app);
        test.report(Report::Failed(Lost {
            failure: Failure::Unauthorized,
            token_refused,
        }));
        assert_eq!(test.heard()["error"], "unauthorized");
        assert_eq!(test.seen().refused.len(), asked);
    }
}
