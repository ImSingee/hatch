//! Each native App in the theme its user gave it, and the window around it.

use super::apps::{FakeRunner, launch_with};
use super::*;
use crate::test_server::Feed;
use crate::trust::tests::Keys;

const THEME: &str = "GET /api/theme/native";
const DARK: [u8; 3] = [0x10, 0x14, 0x18];
const SAND: [u8; 3] = [0xF4, 0xE8, 0xD0];

/// A theme on the background `color`.
fn on(color: [u8; 3]) -> Value {
    let [r, g, b] = color;
    let background = format!("#{r:02X}{g:02X}{b:02X}");
    json!({
        "appearance": if color == DARK { "dark" } else { "light" },
        "key": background,
        "theme": { "cssVars": { "light": { "background": background } } },
    })
}

/// The same, whose cards are on `card`.
fn cards(color: [u8; 3], card: [u8; 3]) -> Value {
    let [r, g, b] = card;
    let mut theme = on(color);
    theme["key"] = json!(format!("{color:?} {card:?}"));
    theme["theme"]["cssVars"]["light"]["card"] = json!(format!("#{r:02X}{g:02X}{b:02X}"));
    theme
}

struct Themed {
    f: Fixture,
    runner: Arc<FakeRunner>,
    stub: StubInstance,
    feed: Arc<Feed>,
    /// What the instance signs its Apps' packages with.
    keys: Keys,
    credentials: Arc<MemoryCredentials>,
    dir: tempfile::TempDir,
}

impl Themed {
    /// Signed in to an instance whose user has the theme on [`SAND`], and
    /// gave the App `notes` the one on `notes`.
    fn with(notes: [u8; 3]) -> Self {
        Self::of(None, notes)
    }

    /// The same in the application of the App `app`.
    fn of(app: Option<&str>, notes: [u8; 3]) -> Self {
        let stub = StubInstance::start();
        let feed = Feed::new();
        let events = b"event: resync\ndata: {}\n\n".to_vec();
        stub.route(
            "GET /api/events",
            Answer::bytes(200, "text/event-stream", events).fed(&feed),
        );
        stub.route(
            "POST /api/auth/sign-out",
            Answer::json(200, json!({ "success": true })),
        );
        stub.route(THEME, Answer::json(200, on(SAND)));
        // Before the host starts, which reads it at once.
        Self::routes(&stub, "notes", notes);
        let dir = tempfile::tempdir().unwrap();
        let credentials = Arc::new(MemoryCredentials::default());
        let list = dir.path().join("instances.json");
        let mut saved = InstanceStore::load(Some(list), credentials.clone());
        signed_in(&stub.origin(), "t1")(&mut saved);
        let (f, runner) = Self::launch(&stub, app, saved, &dir);
        Self {
            f,
            runner,
            stub,
            feed,
            keys: Keys::new(),
            credentials,
            dir,
        }
    }

    fn launch(
        stub: &StubInstance,
        app: Option<&str>,
        saved: InstanceStore,
        dir: &tempfile::TempDir,
    ) -> (Fixture, Arc<FakeRunner>) {
        let app = app.map(|id| StandaloneApp {
            origin: stub.origin(),
            id: id.into(),
            slug: id.into(),
            name: id.to_uppercase(),
        });
        let hidden = dir.path().join("menu-bar.json");
        launch_with(app, saved, dir.path(), |host, _| {
            // What has the host follow the instance's events here.
            host.serve_menu_bar(MenuBar {
                hidden,
                claims: None,
                login: None,
            });
        })
    }

    /// Hatch is started again.
    fn restart(&mut self) {
        let list = self.dir.path().join("instances.json");
        let saved = InstanceStore::load(Some(list), self.credentials.clone());
        (self.f, self.runner) = Self::launch(&self.stub, None, saved, &self.dir);
    }

    fn gives(&self, app: &str, theme: [u8; 3]) {
        Self::routes(&self.stub, app, theme);
    }

    fn routes(stub: &StubInstance, app: &str, theme: [u8; 3]) {
        stub.route(&format!("{THEME}?app={app}"), Answer::json(200, on(theme)));
    }

    fn says(&self, event: Value) {
        self.feed.push(&format!("data: {event}\n\n"));
    }

    fn call(&self, name: &str, data: Value) -> Value {
        self.f.call(self.f.engine(), name, data).unwrap()
    }

    /// Opens the App `id`, or its widget at `placement`; its session.
    fn open(&self, id: &str, placement: Option<&str>) -> String {
        self.keys.serve_app(&self.stub, id, 4);
        let mut open = json!({
            "appId": id, "slug": id, "runtime": "native", "surface": "app", "route": "",
        });
        if let Some(placement) = placement {
            open["surface"] = json!("widget:todo");
            open["widget"] = json!({
                "instanceId": placement, "units": { "w": 4, "h": 2 },
            });
        }
        let answer = self.call(APPS_OPEN, open);
        answer["sessionId"]
            .as_str()
            .unwrap_or_else(|| panic!("{id} opens: {answer}"))
            .to_owned()
    }

    /// The background of the theme `session`'s engine is given.
    fn asks(&self, session: &str) -> Value {
        let bridge = self.runner.bridges.lock().unwrap()[session].clone();
        let (tx, rx) = mpsc::channel();
        let reply = Box::new(move |answer| tx.send(answer).unwrap());
        bridge.call("hatch.theme.get", &Value::Null, reply);
        let answer: Value = rx.recv_timeout(Duration::from_secs(20)).expect("an answer");
        answer["theme"]["cssVars"]["light"]["background"].clone()
    }

    /// The background of the theme `session`'s engine was started with.
    fn starts_in(&self, session: &str) -> Value {
        let params = self.runner.params.lock().unwrap();
        params[session].get("theme").map_or(Value::Null, |theme| {
            theme["cssVars"]["light"]["background"].clone()
        })
    }

    /// The backgrounds of the themes `session` was sent since.
    fn hears(&self, session: &str) -> Vec<Value> {
        let sent = self.runner.sent.lock().unwrap();
        sent.iter()
            .filter(|(to, name, _)| to == session && name == THEME_EVENT)
            .map(|(_, _, data)| data["theme"]["cssVars"]["light"]["background"].clone())
            .collect()
    }

    fn grounds(&self, session: &str) -> Vec<[u8; 3]> {
        let grounds = self.runner.grounds.lock().unwrap();
        grounds
            .iter()
            .filter(|(of, _)| of == session)
            .map(|(_, ground)| ground.color)
            .collect()
    }

    /// The window's ground now, and that of the UI in it.
    fn window(&self) -> (Ground, Ground) {
        let shell = self.f.shell.0.lock().unwrap();
        (
            *shell.grounds.last().unwrap(),
            *shell.contents.last().unwrap(),
        )
    }

    fn reads(&self, query: &str) -> usize {
        let asked = self.stub.queries(THEME);
        asked.iter().filter(|q| *q == query).count()
    }

    fn wait(&self, what: &str, done: impl Fn() -> bool) {
        self.f.wait_until(what, |_| done());
    }

    /// Waits for the read the events begin with, and for every one under way.
    fn settle(&self) {
        self.wait("the first read of all", || self.reads("") > 0);
        self.wait("the reads under way", || {
            self.f.host.state().themes.reading_now() == 0
        });
    }
}

/// An App and its widget get the App's theme, another App the one the user
/// has for it, and none of them the platform UI's.
#[test]
fn an_app_gets_the_theme_its_user_gave_it() {
    let it = Themed::with(DARK);
    it.gives("mail", SAND);
    let notes = it.open("notes", None);
    let widget = it.open("notes", Some("p1"));
    let mail = it.open("mail", None);
    assert_eq!(it.asks(&notes), "#101418");
    assert_eq!(it.asks(&widget), "#101418");
    assert_eq!(it.asks(&mail), "#F4E8D0");
    let own = it.call(THEME_GET, Value::Null);
    let own = &own["theme"]["cssVars"]["light"];
    assert_eq!(own["background"], "#F4E8D0");
    let header = it.stub.header_of(THEME, "authorization");
    assert_eq!(header.as_deref(), Some("Bearer t1"));
}

/// The first frame is drawn before `hatch.theme.get` answers: an App and a
/// widget start with their theme, or with the user's while theirs is not
/// read. A read under way holds up neither.
#[test]
fn an_app_starts_with_the_theme_that_is_known() {
    let w = Themed::with(DARK);
    w.wait("the user's theme", || w.window().0.color == SAND);
    let gate = Gate::new();
    w.stub.route(
        &format!("{THEME}?app=notes"),
        Answer::json(200, on(DARK)).gated(&gate),
    );
    let early = w.open("notes", None);
    assert_eq!(w.starts_in(&early), "#F4E8D0");
    gate.open();
    w.wait("the App's theme", || w.hears(&early) == [json!("#101418")]);
    let later = w.open("notes", Some("p1"));
    assert_eq!(w.starts_in(&later), "#101418");
}

/// The first widgets of an App ask while its theme is being read: one read
/// serves them all.
#[test]
fn widgets_that_start_together_share_one_read() {
    let it = Themed::with(DARK);
    let gate = Gate::new();
    let answer = Answer::json(200, on(DARK)).gated(&gate);
    it.stub.route(&format!("{THEME}?app=notes"), answer);
    let widgets = ["p1", "p2", "p3"].map(|at| it.open("notes", Some(at)));
    let (it, widgets) = (&it, &widgets);
    std::thread::scope(|scope| {
        let asked = widgets.each_ref().map(|w| scope.spawn(|| it.asks(w)));
        gate.wait_reached();
        std::thread::sleep(Duration::from_millis(200));
        gate.open();
        for asked in asked {
            assert_eq!(asked.join().unwrap(), "#101418");
        }
    });
    assert_eq!(it.reads("app=notes"), 1);
}

/// The user gives an App another theme here or elsewhere: that App alone
/// reads and hears of it, and only when it is another.
#[test]
fn a_new_theme_of_an_app_reaches_that_app_alone() {
    let it = Themed::with(SAND);
    let notes = it.open("notes", None);
    let widget = it.open("notes", Some("p1"));
    let mail = it.open("mail", None);
    for session in [&notes, &widget, &mail] {
        assert_eq!(it.asks(session), "#F4E8D0");
    }
    it.settle();
    let own = it.reads("");
    let mails = it.reads("app=mail");
    let heard = it.hears(&notes).len();
    let ui = it.f.shell.sent(THEME_EVENT).len();

    let given =
        json!({ "type": "theme.updated", "userId": "u1", "accent": "teal", "appId": "notes" });
    let before = it.reads("app=notes");
    it.says(given.clone());
    it.wait("the App's read", || it.reads("app=notes") == before + 1);
    it.settle();
    assert_eq!(it.hears(&notes).len(), heard, "it is the one it has");

    it.gives("notes", DARK);
    it.says(json!({ "type": "theme.updated", "userId": "u2", "appId": "notes" }));
    it.says(given);
    for session in [&notes, &widget] {
        it.wait("the App's theme", || {
            it.hears(session).last() == Some(&json!("#101418"))
        });
        assert_eq!(it.grounds(session).last(), Some(&DARK));
    }
    it.settle();
    assert!(it.hears(&mail).is_empty());
    assert_eq!(it.f.shell.sent(THEME_EVENT).len(), ui);
    assert_eq!(it.reads(""), own);
    assert_eq!(it.reads("app=mail"), mails);
    assert_eq!(it.reads("app=notes"), before + 2);
}

/// The user's own theme is also the one of each App without another, so a
/// change of it, one of the shared library's, or the way back to the app
/// reads the running Apps' too.
#[test]
fn a_change_of_the_users_theme_reads_the_running_apps_too() {
    let it = Themed::with(SAND);
    let notes = it.open("notes", None);
    it.open("notes", Some("p1"));
    it.asks(&notes);
    let changes: [(&str, &dyn Fn()); 4] = [
        ("here", &|| drop(it.call(THEME_CHANGED, Value::Null))),
        ("in the library", &|| {
            it.says(json!({ "type": "themes.updated" }));
        }),
        ("elsewhere", &|| {
            it.says(json!({ "type": "theme.updated", "userId": "u1", "accent": "red" }));
        }),
        ("in the background", &|| it.f.host.foreground()),
    ];
    for (n, (what, change)) in (1u8..).zip(changes) {
        it.settle();
        let theme = [n, n, n];
        it.gives("notes", theme);
        let (own, its) = (it.reads(""), it.reads("app=notes"));
        change();
        let name = json!(format!("#{n:02X}{n:02X}{n:02X}"));
        it.wait(what, || it.hears(&notes).last() == Some(&name));
        it.wait(what, || it.reads("") > own);
        it.settle();
        assert_eq!(it.reads("app=notes"), its + 1, "{what}: once for the App");
    }
}

/// An App's view, and the window while the App fills it, are drawn on the
/// App's ground; what the platform UI shows stays on the user's.
#[test]
fn the_window_goes_with_the_app_that_fills_it() {
    let it = Themed::with(DARK);
    it.call(THEME_GET, Value::Null);
    let sand = Ground {
        color: SAND,
        dark: false,
    };
    assert_eq!(it.window(), (sand, sand));
    // Before the App's theme was ever read.
    it.call(THEME_SHOWN, json!({ "appId": "notes" }));
    let dark = Ground {
        color: DARK,
        dark: true,
    };
    it.wait("the App's ground", || it.window() == (dark, sand));
    let notes = it.open("notes", None);
    assert_eq!(it.grounds(&notes), [DARK]);
    // It gets another as it shows.
    it.gives("notes", [1, 2, 3]);
    it.says(json!({ "type": "theme.updated", "userId": "u1", "appId": "notes" }));
    it.wait("its new ground", || it.window().0.color == [1, 2, 3]);
    assert_eq!(it.window().1, sand);
    it.call(THEME_SHOWN, json!({ "appId": null }));
    assert_eq!(it.window(), (sand, sand));
}

/// The next run starts an App on the theme it had last, until the instance
/// answered; a sign-out leaves nothing of it.
#[test]
fn the_theme_an_app_had_last_is_kept_until_the_sign_out() {
    let mut it = Themed::with(DARK);
    let notes = it.open("notes", None);
    assert_eq!(it.asks(&notes), "#101418");

    it.restart();
    let gate = Gate::new();
    let answer = Answer::json(200, on([1, 2, 3])).gated(&gate);
    it.stub.route(&format!("{THEME}?app=notes"), answer);
    let notes = it.open("notes", None);
    assert_eq!(it.grounds(&notes), [DARK]);
    assert_eq!(it.asks(&notes), "#101418");
    gate.open();
    it.wait("the theme it has now", || {
        it.hears(&notes) == [json!("#010203")]
    });

    let kept = || {
        let mut files = vec![];
        let mut left = vec![it.dir.path().to_owned()];
        while let Some(dir) = left.pop() {
            // A sign-out may take a folder away meanwhile.
            for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
                let path = entry.path();
                if path.is_dir() {
                    left.push(path);
                } else if path.ends_with(".themes/notes.json") {
                    files.push(path);
                }
            }
        }
        files.len()
    };
    assert_eq!(kept(), 1);
    it.call(SESSION_SIGN_OUT, Value::Null);
    it.wait("the sign-out", || kept() == 0);
}

/// Without a theme of the App's, as while the instance does not answer, it
/// is drawn in the user's.
#[test]
fn an_app_whose_theme_does_not_read_gets_the_users() {
    let it = Themed::with(DARK);
    it.call(THEME_GET, Value::Null);
    let failed = Answer::json(500, json!({}));
    it.stub.route(&format!("{THEME}?app=notes"), failed);
    let notes = it.open("notes", None);
    assert_eq!(it.asks(&notes), "#F4E8D0");
    it.gives("notes", DARK);
    it.f.host.foreground();
    it.wait("its own", || it.hears(&notes) == [json!("#101418")]);
}

/// The application of one App is drawn in that App's theme as a whole.
#[test]
fn an_application_of_one_app_has_that_apps_theme() {
    let it = Themed::of(Some("notes"), DARK);
    let own = it.call(THEME_GET, Value::Null);
    let own = &own["theme"]["cssVars"]["light"];
    assert_eq!(own["background"], "#101418");
    assert_eq!(it.window().0.color, DARK);
    assert_eq!(it.window().1.color, DARK);
    let notes = it.open("notes", None);
    assert_eq!(it.asks(&notes), "#101418");
    it.gives("notes", [1, 2, 3]);
    it.says(json!({ "type": "theme.updated", "userId": "u1", "appId": "notes" }));
    it.wait("the App hears", || {
        it.hears(&notes).last() == Some(&json!("#010203"))
    });
    it.f.wait_until("the UI hears", |f| !f.shell.sent(THEME_EVENT).is_empty());
    assert_eq!(it.window().0.color, [1, 2, 3]);
    assert_eq!(it.reads(""), 0);
}

/// A theme of the instance just left that ends late takes nothing from the
/// one shown now.
#[test]
fn a_late_read_of_the_instance_left_keeps_the_themes_of_the_one_shown() {
    let it = Themed::with(DARK);
    let other = StubInstance::start();
    other.route(THEME, Answer::json(200, on([1, 2, 3])));
    let origin = other.origin();
    let there = signed_in(&origin, "t2");
    there(&mut it.f.host.state().store);
    it.settle();
    let gate = Gate::new();
    let answer = Answer::json(200, on([4, 5, 6])).gated(&gate);
    it.stub.route(&format!("{THEME}?app=notes"), answer);
    it.says(json!({ "type": "theme.updated", "userId": "u1", "appId": "notes" }));
    gate.wait_reached();

    it.call(INSTANCES_CHOOSE, Value::Null);
    it.call(INSTANCES_SELECT, json!({ "origin": other.origin() }));
    it.call(THEME_GET, Value::Null);
    assert_eq!(it.window().0.color, [1, 2, 3]);
    let asked = other.queries(THEME).len();
    gate.open();
    it.wait("the late read", || {
        it.f.host.state().themes.reading_now() == 0
    });
    it.call(THEME_GET, Value::Null);
    assert_eq!(other.queries(THEME).len(), asked, "it is read once");
}

/// A widget is drawn on its card, an App on its background, when the theme
/// changes as when they start.
#[test]
fn a_widget_is_drawn_on_the_card_of_a_new_theme() {
    let it = Themed::with(DARK);
    let route = format!("{THEME}?app=notes");
    it.stub
        .route(&route, Answer::json(200, cards(DARK, [1, 2, 3])));
    it.asks(&it.open("notes", None));
    it.settle();
    let notes = it.open("notes", None);
    let widget = it.open("notes", Some("p1"));
    assert_eq!(it.grounds(&widget), [[1, 2, 3]]);
    it.stub
        .route(&route, Answer::json(200, cards(SAND, [4, 5, 6])));
    it.f.host.foreground();
    it.wait("the App's ground", || {
        it.grounds(&notes).last() == Some(&SAND)
    });
    it.wait("the widget's", || {
        it.grounds(&widget).last() == Some(&[4, 5, 6])
    });
}

/// An App the user gave no theme has theirs, so one that did not run when
/// they changed it does not start in the one from before, now or in the next
/// run. One that runs keeps what it was just given.
#[test]
fn an_app_that_did_not_run_starts_in_the_users_new_theme() {
    let mut it = Themed::with(SAND);
    let mail = it.open("mail", None);
    let notes = it.open("notes", None);
    assert_eq!(it.asks(&mail), "#F4E8D0");
    assert_eq!(it.asks(&notes), "#F4E8D0");
    it.settle();
    it.call(APPS_CLOSE, json!({ "sessionId": notes }));

    it.stub.route(THEME, Answer::json(200, on(DARK)));
    it.gives("notes", DARK);
    it.call(THEME_CHANGED, Value::Null);
    it.wait("the change", || it.hears(&mail) == [json!("#101418")]);
    it.settle();
    let gate = Gate::new();
    let answer = Answer::json(200, on(DARK)).gated(&gate);
    it.stub.route(&format!("{THEME}?app=notes"), answer);
    let notes = it.open("notes", None);
    assert_eq!(it.grounds(&notes), [DARK]);
    gate.open();
    assert_eq!(it.asks(&notes), "#101418");
    it.settle();

    it.call(APPS_CLOSE, json!({ "sessionId": notes }));
    it.stub.route(THEME, Answer::json(200, on([1, 2, 3])));
    it.call(THEME_CHANGED, Value::Null);
    it.wait("the next change", || it.window().1.color == [1, 2, 3]);
    it.settle();
    it.restart();
    it.call(THEME_GET, Value::Null);
    let gate = Gate::new();
    let answer = Answer::json(200, on([1, 2, 3])).gated(&gate);
    it.stub.route(&format!("{THEME}?app=notes"), answer);
    let notes = it.open("notes", None);
    assert_eq!(it.grounds(&notes), [[1, 2, 3]]);
    gate.open();
    it.asks(&notes);
    it.call(APPS_CLOSE, json!({ "sessionId": notes }));
    it.settle();

    // One the user gives a theme on its page.
    it.gives("notes", DARK);
    it.call(THEME_CHANGED, Value::Null);
    it.settle();
    let gate = Gate::new();
    let answer = Answer::json(200, on(DARK)).gated(&gate);
    it.stub.route(&format!("{THEME}?app=notes"), answer);
    let notes = it.open("notes", None);
    assert_eq!(it.grounds(&notes), [DARK]);
    gate.open();
}
