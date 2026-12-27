use super::*;
use crate::apps::bridge::{AppScope, BridgeShell, Navigated, ServerCall, WidgetReport};
use crate::apps::catalog::{Acts, NativeGrants};
use crate::apps::fullscreen::Entered;
use crate::downloads::{Download, Stop};
use crate::test_server::{Gate, Reply as Answer, StubInstance};
use std::sync::mpsc as std_mpsc;

const HOOK: &str = "/api/app/a1/hook";

/// The session around a bridge, and what it was asked.
type Shown = Box<dyn FnOnce(Result<(), Unpicked>) + Send>;
type Heard = Box<dyn FnOnce(Result<(), String>) + Send>;

#[derive(Default)]
struct Session {
    hidden: AtomicBool,
    picks: Mutex<Vec<Picked>>,
    asked: Mutex<Vec<String>>,
    sent: Mutex<Vec<Value>>,
    staging: PathBuf,
    /// The files that arrived, by name.
    saved: Mutex<Vec<(Option<String>, Vec<u8>)>>,
    /// Files take long to get to the folder: who hears of the one under way.
    slow: AtomicBool,
    placing: Mutex<Option<Heard>>,
    unauthorized: AtomicBool,
    /// What a share sheet showed, and a file with its content.
    shared: Mutex<Vec<(Share, Vec<u8>)>>,
    unshared: Mutex<Option<Unpicked>>,
    /// The sheet waits: whether it is wanted, and who hears of it.
    preparing: AtomicBool,
    prepared: Mutex<Option<(Wanted, Shown)>>,
}

impl BridgeShell for Session {
    fn theme(&self, _: Box<dyn FnOnce(Option<Value>) + Send>) {}
    fn unauthorized(&self) {
        self.unauthorized.store(true, Ordering::SeqCst);
    }
    fn deployment_stale(&self) {}
    fn navigate(&self, _: &str, _: &str) -> Navigated {
        Navigated::Ended
    }
    fn report(&self, _: WidgetReport) {}
    fn action_done(&self, _: &'static Acts, _: &str, _: Value) -> bool {
        false
    }
    fn fullscreen(&self, _: bool, _: Box<dyn FnOnce(Entered) + Send>) {}
    fn media(&self, _: &'static str, _: Value, _: Box<dyn FnOnce(Value) + Send>) {}
    fn on_screen(&self) -> bool {
        !self.hidden.load(Ordering::SeqCst)
    }
    fn send(&self, event: &str, data: Value) {
        assert_eq!(event, PROGRESS_EVENT);
        self.sent.lock().unwrap().push(data);
    }
    fn pick(&self, pick: Pick, reply: Box<dyn FnOnce(Picked) + Send>) {
        self.asked.lock().unwrap().push(format!("{:?}", pick.types));
        reply(self.picks.lock().unwrap().pop().unwrap());
    }
    fn open_link(&self, url: &str) -> bool {
        self.asked.lock().unwrap().push(url.to_owned());
        !url.starts_with("tel:")
    }
    fn copy(&self, text: &str) -> bool {
        self.asked.lock().unwrap().push(text.to_owned());
        true
    }
    fn share(&self, share: Share, wanted: Wanted, reply: Shown) {
        if self.preparing.load(Ordering::SeqCst) {
            *self.prepared.lock().unwrap() = Some((wanted, reply));
            return;
        }
        if let Some(why) = self.unshared.lock().unwrap().take() {
            return reply(Err(why));
        }
        let content = match &share {
            Share::File(path) => std::fs::read(path).unwrap(),
            Share::Words { .. } => Vec::new(),
        };
        self.shared.lock().unwrap().push((share, content));
        reply(Ok(()));
    }
    fn begin_share(&self) -> Option<PathBuf> {
        let folder = self.staging.join(crate::host::random_id());
        std::fs::create_dir(&folder).unwrap();
        Some(folder)
    }
    fn begin_save(&self, _: Stop) -> Option<Download> {
        let staged = self.staging.join(crate::host::random_id());
        Some(Download { id: 1, staged })
    }
    fn end_save(
        &self,
        download: Download,
        name: Option<String>,
        ended: Result<(), String>,
        heard: Heard,
    ) {
        if ended.is_ok() {
            let content = std::fs::read(&download.staged).unwrap();
            self.saved.lock().unwrap().push((name, content));
        }
        let _ = std::fs::remove_file(&download.staged);
        if ended.is_ok() && self.slow.load(Ordering::SeqCst) {
            *self.placing.lock().unwrap() = Some(heard);
        } else {
            heard(ended);
        }
    }
    fn stop_save(&self, _: u64) {
        if let Some(heard) = self.placing.lock().unwrap().take() {
            heard(Err("It was stopped.".into()));
        }
    }
    fn server(&self, _: ServerCall, _: Box<dyn FnOnce(Value) + Send>) {}
}

struct Fixture {
    session: Arc<Session>,
    bridge: Arc<Bridge>,
    alive: Option<watch::Sender<()>>,
    stub: StubInstance,
    dir: tempfile::TempDir,
    runtime: tokio::runtime::Runtime,
}

type Answers = std_mpsc::Receiver<Value>;

fn heard(answers: Answers) -> Value {
    answers.recv_timeout(Duration::from_secs(20)).unwrap()
}

fn eventually(holds: impl Fn() -> bool) {
    let begun = Instant::now();
    while !holds() {
        assert!(begun.elapsed() < Duration::from_secs(20));
        std::thread::sleep(Duration::from_millis(5));
    }
}

impl Fixture {
    /// The folders of files to share.
    fn folders(&self) -> usize {
        std::fs::read_dir(self.dir.path()).unwrap().count()
    }

    fn new() -> Self {
        let stub = StubInstance::start();
        let origin = stub.origin();
        Self::at(stub, origin)
    }

    fn at(stub: StubInstance, origin: String) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let session = Arc::new(Session {
            staging: dir.path().to_owned(),
            ..Session::default()
        });
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let (alive, ends) = watch::channel(());
        let bridge = Bridge::new(
            AppScope::new("a1", "d1", NativeGrants::default())
                .unwrap()
                .for_app(true),
            origin,
            "sample-token".into(),
            crate::instance::direct_client("HatchDesktopTest/0"),
            runtime.handle().clone(),
            session.clone(),
            ends,
        );
        Self {
            session,
            bridge,
            alive: Some(alive),
            stub,
            dir,
            runtime,
        }
    }

    fn call(&self, name: &str, args: Value) -> Answers {
        let (tx, rx) = std_mpsc::channel();
        let reply = Box::new(move |answer| {
            let _ = tx.send(answer);
        });
        self.bridge.call(name, &args, reply);
        rx
    }

    fn ask(&self, name: &str, args: Value) -> Value {
        heard(self.call(name, args))
    }

    /// Has the user pick `count` new files with `content`.
    fn pick(&self, name: &str, content: &[u8], count: usize) -> Value {
        let paths = (0..count).map(|_| {
            let folder = self.dir.path().join(crate::host::random_id());
            std::fs::create_dir(&folder).unwrap();
            let path = folder.join(name);
            std::fs::write(&path, content).unwrap();
            path
        });
        let paths = Ok(paths.collect());
        self.session.picks.lock().unwrap().push(paths);
        let any = json!({ "source": "files", "types": null, "multiple": true });
        self.ask("hatch.files.pick", any)
    }

    fn held(&self, name: &str, content: &[u8]) -> String {
        let picked = self.pick(name, content, 1);
        picked["files"][0]["id"].as_str().unwrap().to_owned()
    }

    fn upload(&self, transfer: &str, id: &str, path: &str) -> Answers {
        let args = json!({ "transfer": transfer, "id": id, "path": path, "method": "POST" });
        self.call("hatch.files.upload", args)
    }
}

#[test]
fn a_call_that_asks_for_something_else_is_refused() {
    let fx = Fixture::new();
    let long = "x".repeat(MAX_ID + 1);
    for (name, args) in [
        ("pick", json!({})),
        ("pick", json!({ "source": "camera" })),
        ("pick", json!({ "source": "files", "multiple": "yes" })),
        ("pick", json!({ "source": "files", "types": ["csv"] })),
        ("pick", json!({ "source": "files", "types": ["*/*"] })),
        (
            "pick",
            json!({ "source": "files", "types": vec![".a"; MAX_TYPES + 1] }),
        ),
        ("read", json!({})),
        (
            "upload",
            json!({ "transfer": "t", "id": "f", "path": "/a", "method": "GET" }),
        ),
        (
            "upload",
            json!({ "transfer": long, "id": "f", "path": "/a", "method": "PUT" }),
        ),
        ("save", json!({ "transfer": "t" })),
        ("save", json!({ "transfer": "t", "content": "" })),
        ("save", json!({ "transfer": "t", "name": "", "path": "/a" })),
        (
            "save",
            json!({ "transfer": "t", "name": "a", "path": "/a", "content": "" }),
        ),
        (
            "save",
            json!({ "transfer": "t", "name": "a", "content": "no base64!" }),
        ),
        ("cancel", json!({})),
        ("release", json!({ "ids": "f" })),
    ] {
        let answer = fx.ask(&format!("hatch.files.{name}"), args.clone());
        assert_eq!(answer["code"], "invalid_argument", "{name} {args}");
    }
    let edge = json!({ "text": "é".repeat(MAX_TEXT) });
    assert_eq!(fx.ask("hatch.clipboard.write", edge)["ok"], true);
    // An astral character counts as the two units it is on the other hosts.
    let over = json!({ "text": format!("{}😀", "é".repeat(MAX_TEXT - 1)) });
    assert_eq!(fx.ask("hatch.clipboard.write", over)["code"], "too_large");
    let content = |length: usize| {
        let content = STANDARD.encode(vec![0; length]);
        json!({ "transfer": "t", "name": "a", "content": content })
    };
    assert_eq!(fx.ask("hatch.files.save", content(MAX_CONTENT))["ok"], true);
    assert_eq!(
        fx.ask("hatch.files.save", content(MAX_CONTENT + 1))["code"],
        "too_large"
    );
}

#[test]
fn a_picked_file_is_the_sessions_until_it_is_released() {
    let mut fx = Fixture::new();
    let picked = fx.pick("a b.CSV", "é".as_bytes(), 1);
    let file = &picked["files"][0];
    assert_eq!(
        (&file["name"], &file["size"], &file["type"]),
        (&json!("a b.CSV"), &json!(2), &json!("text/csv"))
    );
    assert_eq!(file.as_object().unwrap().len(), 4, "no path");
    let id = json!({ "id": file["id"] });
    assert_eq!(
        fx.ask("hatch.files.read", id.clone()),
        json!({ "ok": true, "content": "w6k=" })
    );
    let other = Fixture::new();
    assert_eq!(
        other.ask("hatch.files.read", id.clone())["code"],
        "file_gone"
    );
    let ids = json!({ "ids": [file["id"], "unknown"] });
    assert_eq!(fx.ask("hatch.files.release", ids)["ok"], true);
    assert_eq!(fx.ask("hatch.files.read", id)["code"], "file_gone");

    let read = |id: &str| fx.ask("hatch.files.read", json!({ "id": id }));
    let edge = fx.held("edge", &vec![0; MAX_CONTENT]);
    assert_eq!(read(&edge)["ok"], true);
    let over = fx.held("over", &vec![0; MAX_CONTENT + 1]);
    assert_eq!(read(&over)["code"], "too_large");

    assert_eq!(fx.pick("a", b"", MAX_PICKED + 1)["code"], "too_many");
    assert_eq!(fx.pick("a", b"", MAX_PICKED)["ok"], true);
    // Two are held already.
    let rest = MAX_HELD - MAX_PICKED - 2;
    assert_eq!(fx.pick("a", b"", rest + 1)["code"], "too_many");
    assert_eq!(fx.pick("a", b"", rest)["ok"], true);

    for (why, code) in [
        (Unpicked::Busy, "busy"),
        (Unpicked::Failed, "failed"),
        (Unpicked::NotInFront, "not_in_front"),
    ] {
        fx.session.picks.lock().unwrap().push(Err(why));
        let photos = json!({ "source": "photos", "videos": true });
        assert_eq!(fx.ask("hatch.files.pick", photos)["code"], code);
    }
    // What came after the App closed is nobody's.
    fx.alive = None;
    assert_eq!(fx.pick("a", b"", 1)["code"], "unavailable");
}

#[test]
fn an_upload_streams_the_file_to_the_apps_webhook() {
    let fx = Fixture::new();
    let content: Vec<u8> = (0..300_000u32).map(|n| n as u8).collect();
    let id = fx.held("a.csv", &content);
    let route = format!("POST {HOOK}/rows");
    fx.stub
        .route(&route, Answer::json(201, json!({ "rows": 3 })));
    // It goes on while the App is off the screen.
    fx.session.hidden.store(true, Ordering::SeqCst);
    assert_eq!(
        heard(fx.upload("t1", &id, "/rows?name=a")),
        json!({ "ok": true, "status": 201, "type": "application/json", "body": "{\"rows\":3}" })
    );
    fx.session.hidden.store(false, Ordering::SeqCst);
    let request = fx.stub.last(&route).unwrap();
    assert!(request.body == content);
    assert_eq!(request.query, "name=a");
    for (name, value) in [
        ("authorization", "Bearer sample-token"),
        ("content-type", "text/csv"),
        ("content-length", "300000"),
        ("x-hatch-body", "streamed"),
    ] {
        assert_eq!(fx.stub.header_of(&route, name).as_deref(), Some(value));
    }
    let told = std::mem::take(&mut *fx.session.sent.lock().unwrap());
    let whole = json!({ "transfer": "t1", "sent": 300_000, "total": 300_000 });
    assert_eq!(told.last(), Some(&whole));

    // The App hears what the backend said; only the host judges a 401.
    for (status, refused) in [(413, false), (401, true)] {
        let route_to = Answer::bytes(status, "text/plain", b"No".to_vec());
        fx.stub.route(&route, route_to);
        let answer = heard(fx.upload("t1", &id, "/rows"));
        assert_eq!(
            (&answer["status"], &answer["body"]),
            (&json!(status), &json!("No"))
        );
        assert_eq!(fx.session.unauthorized.load(Ordering::SeqCst), refused);
    }
    // No redirect is followed, wherever it leads.
    fx.stub
        .route(&route, Answer::redirect(&format!("{HOOK}/b")));
    assert_eq!(heard(fx.upload("t1", &id, "/rows"))["code"], "not_allowed");
    assert_eq!(fx.stub.requests().len(), 4);
    for path in [
        "rows",
        "/../../b1/hook/rows",
        "/a%2f..%2fb",
        "https://a.example/",
    ] {
        assert_eq!(heard(fx.upload("t1", &id, path))["code"], "not_allowed");
    }
    assert_eq!(fx.stub.requests().len(), 4);
    let long = Answer::bytes(200, "text/plain", vec![b'x'; MAX_ANSWER + 1]);
    fx.stub.route(&route, long);
    assert_eq!(heard(fx.upload("t1", &id, "/rows"))["code"], "failed");

    // An empty file has a length too.
    fx.stub.route(&route, Answer::json(200, json!({})));
    let empty = fx.held("empty", b"");
    assert_eq!(heard(fx.upload("t1", &empty, "/rows"))["ok"], true);
    assert_eq!(
        fx.stub.header_of(&route, "content-length").as_deref(),
        Some("0")
    );
    assert_eq!(
        fx.stub.header_of(&route, "content-type").as_deref(),
        Some(OCTETS)
    );
    // The file went before it was sent.
    for folder in std::fs::read_dir(fx.dir.path()).unwrap().flatten() {
        std::fs::remove_dir_all(folder.path()).unwrap();
    }
    assert_eq!(heard(fx.upload("t1", &id, "/rows"))["code"], "file_gone");
}

/// Whoever answers once the sockets are full, and takes no more: the App has
/// the answer all the same.
#[test]
fn an_upload_may_be_refused_before_all_of_it_is_sent() {
    let stands = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let origin = format!("http://{}", stands.local_addr().unwrap());
    let fx = Fixture::at(StubInstance::start(), origin);
    let answers = std::thread::spawn(move || {
        let (mut socket, _) = stands.accept().unwrap();
        std::thread::sleep(Duration::from_millis(300));
        let answer = "HTTP/1.1 413 x\r\ncontent-length: 3\r\n\r\nwhy";
        socket.write_all(answer.as_bytes()).unwrap();
        socket
    });
    let id = fx.held("large", &vec![0; 60_000_000]);
    let answer = heard(fx.upload("t1", &id, "/rows"));
    assert_eq!(
        (&answer["status"], &answer["body"]),
        (&json!(413), &json!("why"))
    );
    drop(answers.join());
}

#[tokio::test(start_paused = true)]
async fn an_upload_waits_less_for_the_network_than_for_the_rest() {
    for (reads, sent, seconds) in
        [(false, false, 120), (true, false, 360), (false, true, 360)]
    {
        let (moved, moves) = watch::channel(());
        let moved = (!sent).then_some(moved);
        let begun = tokio::time::Instant::now();
        silent(moves, &AtomicBool::new(reads)).await;
        assert_eq!(begun.elapsed().as_secs(), seconds);
        drop(moved);
    }
}

#[test]
fn transfers_end_as_the_app_cancels_them_or_closes() {
    let mut fx = Fixture::new();
    let id = fx.held("a", b"abc");
    let gate = Gate::new();
    let route = format!("POST {HOOK}/a");
    fx.stub
        .route(&route, Answer::json(200, json!({})).gated(&gate));
    let mut waits: Vec<_> = (0..MAX_TRANSFERS)
        .map(|n| fx.upload(&n.to_string(), &id, "/a"))
        .collect();
    assert_eq!(heard(fx.upload("0", &id, "/a"))["code"], "invalid_argument");
    assert_eq!(heard(fx.upload("9", &id, "/a"))["code"], "too_many");
    for transfer in ["0", "0", "unknown"] {
        let args = json!({ "transfer": transfer });
        assert_eq!(fx.ask("hatch.files.cancel", args)["ok"], true);
    }
    assert_eq!(heard(waits.remove(0))["code"], "cancelled");
    fx.alive = None;
    for wait in waits {
        assert_eq!(heard(wait)["code"], "unavailable");
    }
    gate.open();
}

#[test]
fn a_cancel_comes_after_the_call_it_ends() {
    let fx = Fixture::new();
    fx.session.slow.store(true, Ordering::SeqCst);
    let mut ui: Vec<Box<dyn FnOnce() + Send>> = Vec::new();
    let mut call = |name: &str, args: Value| {
        let (tx, answers) = std_mpsc::channel();
        let reply = Box::new(move |answer| drop(tx.send(answer)));
        fx.bridge
            .call_from_app(name, args, reply, |work| ui.push(work));
        answers
    };
    let file = json!({ "transfer": "t", "name": "a.txt", "content": "w6k=" });
    let saved = call("hatch.files.save", file);
    let cancelled = call("hatch.files.cancel", json!({ "transfer": "t" }));
    // The UI thread has time only now.
    ui.into_iter().for_each(|work| work());
    assert_eq!(heard(cancelled)["ok"], true);
    assert_eq!(heard(saved)["code"], "cancelled");
}

#[test]
fn the_players_calls_keep_their_order() {
    let fx = Fixture::new();
    let mut waiting = 0;
    for name in media::CALLS {
        fx.bridge
            .call_from_app(name, json!({}), Box::new(|_| {}), |_| waiting += 1);
    }
    assert_eq!(waiting, media::CALLS.len());
}

#[test]
fn a_shared_file_that_nobody_was_given_is_gone_at_once() {
    let mut fx = Fixture::new();
    let gate = Gate::new();
    let route = format!("GET {HOOK}/a.pdf");
    fx.stub
        .route(&route, Answer::json(200, json!({})).gated(&gate));
    let under_way = |fx: &Fixture| {
        let args = json!({ "transfer": "t", "path": "/a.pdf" });
        let answers = fx.call("hatch.share.open", args);
        eventually(|| fx.folders() == 1);
        answers
    };
    let answers = under_way(&fx);
    fx.ask("hatch.files.cancel", json!({ "transfer": "t" }));
    assert_eq!(heard(answers)["code"], "cancelled");
    assert_eq!(fx.folders(), 0);
    let answers = under_way(&fx);
    fx.alive = None;
    assert_eq!(heard(answers)["code"], "unavailable");
    assert_eq!(fx.folders(), 0);
    gate.open();
}

#[test]
fn a_cancelled_share_shows_no_sheet() {
    let fx = Fixture::new();
    fx.session.preparing.store(true, Ordering::SeqCst);
    let under_way = || {
        let args = json!({ "transfer": "t", "name": "a.txt", "content": "w6k=" });
        let answers = fx.call("hatch.share.open", args);
        eventually(|| fx.session.prepared.lock().unwrap().is_some());
        let (wanted, shown) = fx.session.prepared.lock().unwrap().take().unwrap();
        (answers, wanted, shown)
    };
    let (answers, wanted, shown) = under_way();
    assert!(wanted());
    shown(Ok(()));
    assert_eq!(heard(answers)["ok"], true);
    eventually(|| fx.folders() == 0);

    let (answers, wanted, shown) = under_way();
    fx.ask("hatch.files.cancel", json!({ "transfer": "t" }));
    assert!(!wanted());
    assert_eq!(heard(answers)["code"], "cancelled");
    shown(Err(Unpicked::NotInFront));
    assert_eq!(fx.folders(), 0);
}

#[test]
fn a_shared_file_stays_a_while_from_when_the_sheet_has_it() {
    let fx = Fixture::new();
    let gate = Gate::new();
    let route = format!("GET {HOOK}/a.pdf");
    fx.stub
        .route(&route, Answer::json(200, json!({})).gated(&gate));
    let answers = fx.call(
        "hatch.share.open",
        json!({ "transfer": "t", "path": "/a.pdf" }),
    );
    eventually(|| fx.folders() == 1);
    // On its way for longer than it is kept afterwards.
    std::thread::sleep(SHARED * 2);
    assert_eq!(fx.folders(), 1);
    gate.open();
    assert_eq!(heard(answers), json!({ "ok": true }));
    assert_eq!(fx.folders(), 1);
    eventually(|| fx.folders() == 0);
}

#[test]
fn a_save_can_be_stopped_until_the_file_is_in_the_folder() {
    let mut fx = Fixture::new();
    fx.session.slow.store(true, Ordering::SeqCst);
    let under_way = |fx: &Fixture| {
        let args = json!({ "transfer": "t", "name": "a.txt", "content": "w6k=" });
        let answers = fx.call("hatch.files.save", args);
        eventually(|| fx.session.placing.lock().unwrap().is_some());
        answers
    };
    let answers = under_way(&fx);
    fx.ask("hatch.files.cancel", json!({ "transfer": "t" }));
    assert_eq!(heard(answers)["code"], "cancelled");
    let answers = under_way(&fx);
    fx.alive = None;
    assert_eq!(heard(answers)["code"], "unavailable");
}

#[test]
fn a_file_is_saved_under_its_name_and_a_refusal_is_not() {
    let fx = Fixture::new();
    let save = |args: Value| {
        let mut args = args;
        args["transfer"] = json!("t");
        fx.ask("hatch.files.save", args)
    };
    let done = json!({ "ok": true, "result": "saved" });
    let named = |name: &str| {
        let header = format!("attachment; filename=\"{name}\"");
        Answer::bytes(200, "application/pdf", name.as_bytes().to_vec())
            .with_header("content-disposition", &header)
    };
    let route = |path: &str| format!("GET {HOOK}{path}");
    fx.stub.route(&route("/one"), named("b.pdf"));
    fx.stub.route(
        &route("/a%20c.pdf"),
        Answer::bytes(200, "application/pdf", b"three".to_vec()),
    );
    assert_eq!(save(json!({ "path": "/one" })), done);
    assert_eq!(save(json!({ "path": "/one", "name": "own.pdf" })), done);
    assert_eq!(save(json!({ "path": "/a%20c.pdf" })), done);
    assert_eq!(save(json!({ "name": "é.txt", "content": "w6k=" })), done);
    let saved = std::mem::take(&mut *fx.session.saved.lock().unwrap());
    let saved: Vec<_> = saved
        .iter()
        .map(|(name, content)| (name.as_deref().unwrap(), &content[..]))
        .collect();
    assert_eq!(
        saved,
        [
            ("b.pdf", &b"b.pdf"[..]),
            ("own.pdf", b"b.pdf"),
            ("a c.pdf", b"three"),
            ("é.txt", "é".as_bytes()),
        ]
    );
    assert_eq!(
        fx.stub
            .header_of(&route("/one"), "authorization")
            .as_deref(),
        Some("Bearer sample-token")
    );

    fx.stub.route(
        &route("/none"),
        Answer::bytes(404, "text/plain", b"No".to_vec()),
    );
    let refused = save(json!({ "path": "/none" }));
    assert_eq!(
        (&refused["status"], &refused["body"]),
        (&json!(404), &json!("No"))
    );
    fx.stub
        .route(&route("/moved"), Answer::redirect("/api/app/a1/hook/one"));
    assert_eq!(save(json!({ "path": "/moved" }))["code"], "not_allowed");
    fx.stub
        .route(&route("/half"), named("half.pdf").cut_short());
    assert_eq!(save(json!({ "path": "/half" }))["code"], "unavailable");
    assert!(fx.session.saved.lock().unwrap().is_empty());
    assert_eq!(std::fs::read_dir(fx.dir.path()).unwrap().count(), 0);
    drop(fx.runtime);
}

#[test]
fn an_app_off_the_screen_opens_nothing_and_copies_nothing() {
    let fx = Fixture::new();
    let calls = [
        ("hatch.files.pick", json!({ "source": "files" })),
        (
            "hatch.files.save",
            json!({ "transfer": "t", "name": "a", "content": "" }),
        ),
        ("hatch.links.open", json!({ "url": "https://a.example/" })),
        ("hatch.clipboard.write", json!({ "text": "a" })),
        ("hatch.share.open", json!({ "text": "a" })),
        (
            "hatch.share.open",
            json!({ "transfer": "t", "name": "a", "content": "" }),
        ),
    ];
    fx.session.hidden.store(true, Ordering::SeqCst);
    for (name, args) in calls {
        assert_eq!(fx.ask(name, args)["code"], "not_in_front", "{name}");
    }
    assert!(fx.session.asked.lock().unwrap().is_empty());
    fx.session.hidden.store(false, Ordering::SeqCst);
    let open = |url: &str| fx.ask("hatch.links.open", json!({ "url": url }));
    assert_eq!(open("https://a.example/"), json!({ "ok": true }));
    assert_eq!(open("tel:1")["code"], "no_handler");
    assert_eq!(open("file:///etc/hosts")["code"], "not_allowed");
    assert_eq!(
        *fx.session.asked.lock().unwrap(),
        ["https://a.example/", "tel:1"]
    );
}

#[test]
fn a_share_sheet_shows_words_and_files_under_one_name() {
    let fx = Fixture::new();
    let share = |mut args: Value| {
        if args.get("text").or(args.get("url")).is_none() {
            args["transfer"] = json!("t");
        }
        fx.ask("hatch.share.open", args)
    };
    let shown = json!({ "ok": true });
    let link = "https://a.example/";
    assert_eq!(share(json!({ "text": "Beds", "url": link })), shown);
    assert_eq!(share(json!({ "url": link })), shown);
    let picked = fx.pick("a.csv", b"1,2", 1);
    assert_eq!(share(json!({ "id": picked["files"][0]["id"] })), shown);
    assert_eq!(
        share(json!({ "name": "../b/\u{e9}.txt", "content": "w6k=" })),
        shown
    );
    let route = |path: &str| format!("GET {HOOK}{path}");
    let said = |status, body: &str| Answer::bytes(status, "text/plain", body.into());
    fx.stub.route(&route("/one%20.pdf"), said(200, "one"));
    assert_eq!(share(json!({ "path": "/one%20.pdf" })), shown);
    let shared = std::mem::take(&mut *fx.session.shared.lock().unwrap());
    let words = |text: Option<&str>| Share::Words {
        text: text.map(str::to_owned),
        url: Some(link.to_owned()),
    };
    assert_eq!(shared[0].0, words(Some("Beds")));
    assert_eq!(shared[1].0, words(None));
    let files: Vec<_> = shared[2..]
        .iter()
        .map(|(share, content)| match share {
            Share::File(path) => (path.file_name().unwrap().to_str().unwrap(), &content[..]),
            Share::Words { .. } => panic!("not a file"),
        })
        .collect();
    assert_eq!(
        files,
        [
            ("a.csv", &b"1,2"[..]),
            ("\u{e9}.txt", "\u{e9}".as_bytes()),
            ("one .pdf", b"one"),
        ]
    );

    // What does not come up leaves no file, and the App hears why.
    let left = || std::fs::read_dir(fx.dir.path()).unwrap().count();
    let before = left();
    fx.stub.route(&route("/none"), said(404, "No"));
    let refused = share(json!({ "path": "/none" }));
    assert_eq!(
        (&refused["status"], &refused["body"]),
        (&json!(404), &json!("No"))
    );
    *fx.session.unshared.lock().unwrap() = Some(Unpicked::NotInFront);
    let late = share(json!({ "path": "/one%20.pdf" }));
    assert_eq!(late["code"], "not_in_front");
    assert_eq!(left(), before);
    for (args, code) in [
        (json!({}), "invalid_argument"),
        (json!({ "text": "" }), "invalid_argument"),
        (json!({ "text": "a", "id": "f" }), "invalid_argument"),
        (json!({ "id": "f", "path": "/a" }), "invalid_argument"),
        (json!({ "content": "" }), "invalid_argument"),
        (json!({ "id": "f" }), "file_gone"),
        (json!({ "path": "/../a" }), "not_allowed"),
        (json!({ "url": "" }), "not_allowed"),
        (json!({ "text": "a", "url": 1 }), "invalid_argument"),
        (json!({ "url": "mailto:a@a.example" }), "not_allowed"),
        (json!({ "url": "file:///etc/hosts" }), "not_allowed"),
        (json!({ "text": "a".repeat(MAX_TEXT + 1) }), "too_large"),
    ] {
        assert_eq!(share(args.clone())["code"], code, "{args}");
    }
    assert!(fx.session.shared.lock().unwrap().is_empty());
}

#[test]
fn a_dialog_offers_the_endings_of_the_types_an_app_asks_for() {
    let endings = |types: &[&str]| {
        Pick {
            types: types.iter().map(|&kind| kind.to_owned()).collect(),
            multiple: false,
        }
        .endings()
    };
    assert_eq!(endings(&["text/csv", ".csv", ".tsv"]), ["csv", "tsv"]);
    let images = endings(&["image/*"]);
    assert!(
        ["png", "jpg", "heic"]
            .iter()
            .all(|e| images.iter().any(|i| i == e))
    );
    // One nobody knows an ending of: any file, rather than not that one.
    assert!(endings(&["text/csv", "application/x-of-its-own"]).is_empty());
    assert!(endings(&[]).is_empty());
}
