//! The Apps' items in the menu bar.

use super::apps::{FakeRunner, launch_with};
use super::*;
use crate::applications::Applications;
use crate::apps::catalog::ACTION_DONE;
use crate::apps::sessions::ACTION_EVENT;
use crate::menu_bar::{Claims, ItemTag, LoginItem, LoginItems, Press, Row};
use crate::test_server::Feed;
use std::collections::BTreeSet;

const LIST: &str = "POST /api/rpc/hatch.platform.v1.AppService/ListMenuBarItems";
const EVENTS: &str = "GET /api/events";

/// The applications of single Apps, and what they say of themselves.
#[derive(Default)]
struct Others {
    /// The Apps whose application has their item.
    drawing: Mutex<BTreeSet<String>>,
    /// An application that takes its item right after Hatch looked.
    late: Mutex<Option<(String, Arc<Host<FakeShell>>)>>,
    claims: Mutex<Vec<(bool, usize)>>,
    shell: OnceLock<FakeShell>,
}

impl Applications for Others {
    fn made(&self, _: &str, _: &str) -> bool {
        true
    }
    fn make(&self, _: &StandaloneApp, _: Option<&[u8]>) -> Result<(), Trouble> {
        Ok(())
    }
    fn open(&self, _: &str, _: &str) -> bool {
        true
    }
    fn remove(&self, _: &str, _: &str) -> Result<bool, Trouble> {
        Ok(true)
    }
    fn has_menu_bar_item(&self, _: &str, id: &str) -> bool {
        let has = self.drawing.lock().unwrap().contains(id);
        let mut late = self.late.lock().unwrap();
        if let Some((app, host)) = late.take_if(|(app, _)| app == id) {
            self.drawing.lock().unwrap().insert(app);
            host.applications_changed();
            // Time for a look that would not wait for this one.
            std::thread::sleep(Duration::from_millis(200));
        }
        has
    }
}

impl Claims for Others {
    fn claim(&self, takes: bool) {
        // With how many items it had drawn by then.
        let shell = self.shell.get().unwrap().0.lock().unwrap();
        let drawn = shell.bars.last().map_or(0, Vec::len);
        self.claims.lock().unwrap().push((takes, drawn));
    }
}

/// The system's list, and how often it was changed.
#[derive(Default)]
struct Login(Mutex<(Option<LoginItem>, usize)>);

impl LoginItems for Login {
    fn get(&self) -> Result<LoginItem, String> {
        Ok(self.0.lock().unwrap().0.unwrap_or(LoginItem::Off))
    }
    fn set(&self, opens: bool) -> Result<LoginItem, String> {
        let mut state = self.0.lock().unwrap();
        state.1 += 1;
        if state.1 > 2 {
            return Err("the system said no".into());
        }
        let now = match opens {
            true => LoginItem::NeedsApproval,
            false => LoginItem::Off,
        };
        state.0 = Some(now);
        Ok(now)
    }
}

struct Bars {
    f: Fixture,
    stub: StubInstance,
    feed: Arc<Feed>,
    runner: Arc<FakeRunner>,
    others: Arc<Others>,
    login: Arc<Login>,
    dir: tempfile::TempDir,
}

fn item(id: &str, text: &str) -> Value {
    json!({
        "appId": id, "slug": format!("{id}-slug"), "name": id.to_uppercase(),
        "document": {
            "v": 1,
            "layouts": {
                "bar": { "type": "text", "text": text },
                "menu": { "type": "menu", "children": [
                    { "type": "menu-item", "label": "Add", "action": "add" },
                ] },
            },
            "route": "/today",
        },
    })
}

fn answers(items: &[Value]) -> Answer {
    Answer::json(200, json!({ "items": items }))
}

impl Bars {
    /// Signed in to an instance whose list of items answers `list`.
    fn with(list: Answer) -> Self {
        Self::of(None, list)
    }

    /// The same in the application of App `app`.
    fn of(app: Option<&str>, list: Answer) -> Self {
        let stub = StubInstance::start();
        let feed = Feed::new();
        let events = b"event: resync\ndata: {}\n\n".to_vec();
        stub.route(
            EVENTS,
            Answer::bytes(200, "text/event-stream", events).fed(&feed),
        );
        stub.route(LIST, list);
        let mut saved = InstanceStore::load(None, Arc::new(MemoryCredentials::default()));
        signed_in(&stub.origin(), "t1")(&mut saved);
        let app = app.map(|id| StandaloneApp {
            origin: stub.origin(),
            id: id.into(),
            slug: format!("{id}-slug"),
            name: id.to_uppercase(),
        });
        let dir = tempfile::tempdir().unwrap();
        let (others, login) = (Arc::new(Others::default()), Arc::new(Login::default()));
        let (f, runner) = {
            let alone = app.is_some();
            launch_with(app, saved, dir.path(), |host, _| {
                let _ = others.shell.set(host.shell.clone());
                host.serve_applications(others.clone());
                host.serve_menu_bar(MenuBar {
                    hidden: dir.path().join("menu-bar.json"),
                    claims: alone.then(|| others.clone() as Arc<dyn Claims>),
                    login: (!alone).then(|| login.clone() as Arc<dyn LoginItems>),
                });
                host.state().bar.settle = Some(Duration::from_millis(20));
            })
        };
        Self {
            f,
            stub,
            feed,
            runner,
            others,
            login,
            dir,
        }
    }

    fn list(&self, items: &[Value]) {
        self.stub.route(LIST, answers(items));
    }

    fn event(&self, kind: &str) {
        let event = json!({ "type": kind });
        self.feed
            .push(&format!("event: platform\ndata: {event}\n\n"));
    }

    fn bar(&self) -> Vec<MenuBarItem> {
        let recorded = self.f.shell.0.lock().unwrap();
        recorded.bars.last().cloned().unwrap_or_default()
    }

    /// Waits until exactly the items with these texts show.
    fn shows(&self, texts: &[&str]) {
        self.f.wait_until("the items", |_| {
            self.bar().iter().map(|item| &item.text).eq(texts)
        });
    }

    /// The rows of the first item's menu that the host adds.
    fn own_rows(&self) -> Vec<String> {
        let menu = self.bar().remove(0).menu;
        let mut rows = menu.into_iter().skip_while(|row| *row != Row::Divider);
        assert_eq!(rows.next(), Some(Row::Divider));
        rows.map(|row| match row {
            Row::Item(row) => row.label,
            Row::Divider => "-".into(),
        })
        .collect()
    }

    fn press(&self, press: Press) {
        let tag = ItemTag {
            origin: self.stub.origin(),
            app_id: "water".into(),
        };
        self.f.host.menu_bar_pressed(&tag, press);
    }

    fn action(&self) {
        self.press(Press::Action {
            id: "add".into(),
            label: "Add".into(),
        });
    }

    /// The instance says that App `water` holds the grant.
    fn grant(&self) {
        self.stub.route(
            "POST /api/rpc/hatch.platform.v1.AppService/GetApp",
            Answer::json(
                200,
                json!({ "resource": { "view": {
                    "id": "water", "slug": "water-slug", "name": "Water", "currentDeploymentId": "d4",
                    "frontend": {
                        "runtime": "native", "packageBuild": 4,
                        "nativeGrants": [{ "capability": "menu-bar" }],
                    },
                } } }),
            ),
        );
    }

    /// The UI says `hello`, as one of contract 1.`minor`.
    fn ui(&self, minor: u32) -> Value {
        let hello = json!({ "contract": { "major": 1, "minor": minor } });
        self.f.call(self.f.engine(), HELLO, hello).unwrap()
    }

    fn call(&self, name: &str, data: Value) -> Value {
        self.f.call(self.f.engine(), name, data).unwrap()
    }
}

#[test]
fn the_items_follow_the_instance() {
    let it = Bars::with(answers(&[item("water", "5"), item("train", "T")]));
    it.shows(&["5", "T"]);
    let bar = it.bar();
    assert_eq!(bar[0].name, "WATER");
    assert_ne!(bar[0].place, bar[1].place);
    it.list(&[item("water", "6")]);
    it.event("menu-bar.updated");
    it.shows(&["6"]);
    // The same one, for the system.
    assert_eq!(it.bar()[0].place, bar[0].place);
    it.list(&[]);
    it.event("apps.updated");
    it.shows(&[]);
    // A deployment may begin or cease to declare the capability.
    it.list(&[item("water", "7")]);
    it.event("app.deployment.activated");
    it.shows(&["7"]);
}

#[test]
fn a_connection_lost_leaves_the_items_and_says_so() {
    let it = Bars::with(answers(&[item("water", "5")]));
    it.shows(&["5"]);
    assert_eq!(it.own_rows(), ["Open WATER"]);
    // One that does not come back.
    it.stub.route(EVENTS, Answer::json(503, json!({})));
    it.feed.hang_up();
    it.f.host.network_changed();
    it.f.wait_until("the row that says so", |_| {
        it.own_rows() == ["Not connected", "Open WATER"]
    });
    // What changed meanwhile is not told again.
    it.list(&[item("water", "6")]);
    let events = b"event: resync\ndata: {}\n\n".to_vec();
    it.stub.route(
        EVENTS,
        Answer::bytes(200, "text/event-stream", events).fed(&it.feed),
    );
    it.f.host.network_changed();
    it.f.wait_until("the connection", |_| it.own_rows() == ["Open WATER"]);
    it.shows(&["6"]);

    // The events come, and the items do not: also when something refuses only
    // the list, and the instance says that the session lives.
    let connections = |it: &Bars| {
        let requests = it.stub.requests();
        requests.iter().filter(|one| *one == EVENTS).count()
    };
    let user = json!({ "session": { "user": { "id": "u1", "name": "A", "email": null } } });
    it.stub.route(STATUS, Answer::json(200, user));
    for status in [503, 401] {
        it.list(&[item("water", "7")]);
        it.event("menu-bar.updated");
        it.f.wait_until("the items to be read", |_| it.own_rows() == ["Open WATER"]);
        it.stub.route(LIST, Answer::json(status, json!({})));
        let before = connections(&it);
        it.event("menu-bar.updated");
        it.f.wait_until("the row that says so", |_| {
            it.own_rows() == ["Not connected", "Open WATER"]
        });
        assert_eq!(connections(&it), before);
    }
}

#[test]
fn an_instance_from_before_the_menu_bar_has_no_items() {
    for status in [404, 501] {
        let it = Bars::with(Answer::json(status, json!({})));
        it.f.wait_until("the list to be asked for", |_| {
            it.stub.requests().iter().any(|one| one == LIST)
        });
        std::thread::sleep(Duration::from_millis(200));
        let requests = it.stub.requests();
        for once in [LIST, EVENTS] {
            assert_eq!(requests.iter().filter(|one| *one == once).count(), 1);
        }
        assert!(it.bar().is_empty());
        assert!(it.f.shell.sent(SESSION_CHANGED).is_empty());
    }
}

#[test]
fn the_items_go_with_the_session() {
    let shown = || {
        let it = Bars::with(answers(&[item("water", "5")]));
        it.shows(&["5"]);
        it
    };
    let refusal = || Answer::json(401, json!({ "code": "unauthenticated" }));
    // At once: before the instance, or the engines, had their say.
    let it = shown();
    let gate = Gate::new();
    let sign_out = "POST /api/auth/sign-out";
    it.stub
        .route(sign_out, Answer::json(200, json!({})).gated(&gate));
    let engine = it.f.engine();
    it.f.host
        .call(engine, SESSION_SIGN_OUT, Value::Null, Box::new(|_| {}));
    assert!(it.bar().is_empty());
    gate.open();

    let it = shown();
    it.stub.route(STATUS, refusal());
    let refused = json!({ "origin": it.stub.origin(), "token": "t1" });
    it.call(SESSION_EXPIRED, refused);
    it.shows(&[]);

    let it = shown();
    it.stub.route(STATUS, refusal());
    it.stub.route(LIST, Answer::json(401, json!({})));
    it.event("menu-bar.updated");
    it.shows(&[]);

    // The instance picker shows no instance; coming back shows them again.
    let it = shown();
    it.call(INSTANCES_CHOOSE, Value::Null);
    assert!(it.bar().is_empty());
    let origin = json!({ "origin": it.stub.origin() });
    it.f.wait_until("the picker", |f| f.shell.last_start().role == Role::Picker);
    it.call(INSTANCES_SELECT, origin.clone());
    it.shows(&["5"]);

    // A removed instance is forgotten with what the user hid of it.
    it.f.host.set_menu_bar_item("water", false);
    assert!(it.bar().is_empty());
    let hidden = || std::fs::read_to_string(it.dir.path().join("menu-bar.json")).unwrap();
    assert!(hidden().contains("water"));
    it.call(INSTANCES_CHOOSE, Value::Null);
    it.call(INSTANCES_REMOVE, origin);
    assert!(!hidden().contains("water"));
}

#[test]
fn the_user_hides_an_item_and_brings_it_back() {
    let it = Bars::with(answers(&[item("water", "5"), item("train", "T")]));
    it.shows(&["5", "T"]);
    // A platform UI with no page to bring one back.
    let hello = it.ui(MENU_BAR_MINOR - 1);
    let capabilities = hello["capabilities"].as_array().unwrap();
    assert!(capabilities.contains(&json!("menuBar")));
    assert_eq!(it.own_rows(), ["Open WATER"]);
    assert!(!it.bar()[0].hides);
    // Nor does it hear of a change.
    it.f.host.set_menu_bar_item("train", false);
    it.shows(&["5"]);
    it.f.host.set_menu_bar_item("train", true);
    it.shows(&["5", "T"]);
    assert!(it.f.shell.sent(MENU_BAR_CHANGED).is_empty());
    it.ui(MENU_BAR_MINOR);
    assert_eq!(it.own_rows(), ["Open WATER", "Hide from Menu Bar"]);
    assert!(it.bar()[0].hides);

    let told = it.f.shell.sent(MENU_BAR_CHANGED).len();
    it.press(Press::Hide);
    it.shows(&["T"]);
    assert_eq!(it.f.shell.sent(MENU_BAR_CHANGED).len(), told + 1);
    let listed = |shown: bool| {
        json!([
            { "appId": "water", "name": "WATER", "shown": shown, "fits": true,
              "elsewhere": false },
            { "appId": "train", "name": "TRAIN", "shown": true, "fits": true,
              "elsewhere": false },
        ])
    };
    assert_eq!(it.call(MENU_BAR_GET, Value::Null)["items"], listed(false));
    // It stays hidden when it changes.
    it.list(&[item("water", "6"), item("train", "U")]);
    it.event("menu-bar.updated");
    it.shows(&["U"]);
    // Which the settings page shows nothing of.
    assert_eq!(it.f.shell.sent(MENU_BAR_CHANGED).len(), told + 1);
    let answer = it.call(MENU_BAR_SET, json!({ "appId": "water", "shown": true }));
    assert_eq!(answer["items"], listed(true));
    it.shows(&["6", "U"]);
    // One that leaves while it is hidden changes what the page shows, and
    // nothing in the bar.
    it.call(MENU_BAR_SET, json!({ "appId": "water", "shown": false }));
    let told = it.f.shell.sent(MENU_BAR_CHANGED).len();
    it.list(&[item("train", "U")]);
    it.event("menu-bar.updated");
    it.f.wait_until("the page is told", |f| {
        f.shell.sent(MENU_BAR_CHANGED).len() == told + 1
    });
    it.shows(&["U"]);
}

#[test]
fn a_dozen_items_show_and_the_settings_name_the_others() {
    let ids: Vec<String> = (0..14).map(|n| format!("a{n}")).collect();
    let items: Vec<Value> = ids.iter().map(|id| item(id, id)).collect();
    let it = Bars::with(answers(&items));
    let ids: Vec<&str> = ids.iter().map(String::as_str).collect();
    it.shows(&ids[..12]);
    let out = |list: &Value| -> Vec<String> {
        let items = list["items"].as_array().unwrap().iter();
        items
            .filter(|item| item["fits"] == false)
            .map(|item| item["appId"].as_str().unwrap().to_owned())
            .collect()
    };
    assert_eq!(out(&it.call(MENU_BAR_GET, Value::Null)), ["a12", "a13"]);
    // One the user hides makes room.
    let list = it.call(MENU_BAR_SET, json!({ "appId": "a3", "shown": false }));
    assert_eq!(out(&list), ["a13"]);
    assert_eq!(it.bar().len(), 12);
    assert_eq!(it.bar()[11].text, "a12");
}

#[test]
fn a_press_opens_the_app() {
    let it = Bars::with(answers(&[item("water", "5")]));
    it.shows(&["5"]);
    it.ui(MENU_BAR_MINOR);
    let Some(Row::Item(open)) = it.bar()[0].menu.get(2).cloned() else {
        panic!("no row that opens the App");
    };
    assert_eq!(open.label, "Open WATER");
    it.press(open.press.unwrap());
    it.press(Press::Route("".into()));
    let opened = it.f.shell.sent(LINK_OPEN);
    let paths: Vec<&Value> = opened.iter().map(|(_, data)| &data["path"]).collect();
    assert_eq!(paths, ["/app/water-slug#/today", "/app/water-slug"]);
    assert!(it.f.shell.0.lock().unwrap().came_forward);
}

#[test]
fn a_press_runs_the_action_and_says_when_it_failed() {
    let it = Bars::with(answers(&[item("water", "5")]));
    it.shows(&["5"]);
    let keys = crate::trust::tests::Keys::new();
    keys.serve_app(&it.stub, "water", 4);
    // Not granted any more, as far as the instance knows.
    it.action();
    it.f.wait_until("the failure", |_| {
        it.own_rows() == ["“Add” failed", "Open WATER"]
    });
    it.grant();
    it.action();
    // The next try is under way: what the last one came to is over.
    assert_eq!(it.own_rows(), ["Open WATER"]);
    let session = || it.runner.bridges.lock().unwrap().keys().next().cloned();
    it.f.wait_until("the engine", |_| session().is_some());
    let session = session().unwrap();
    let action = it.runner.params.lock().unwrap()[&session]["glanceAction"].clone();
    let bridge = it.runner.bridges.lock().unwrap()[&session].clone();
    let supported = {
        let (tx, rx) = mpsc::channel();
        let reply = Box::new(move |answer| tx.send(answer).unwrap());
        bridge.call("hatch.native.supports", &Value::Null, reply);
        rx.recv_timeout(Duration::from_secs(20)).unwrap()
    };
    assert_eq!(supported["granted"], json!(["menu-bar"]));
    let done = json!({ "requestId": action["requestId"], "ok": true });
    bridge.call(
        ACTION_DONE,
        &done,
        Box::new(|answer| assert_eq!(answer["ok"], true)),
    );
    std::thread::sleep(Duration::from_millis(400));
    assert_eq!(it.own_rows(), ["Open WATER"]);
    let sent = it.runner.sent.lock().unwrap();
    assert!(sent.iter().all(|(_, name, _)| name != ACTION_EVENT));
}

#[test]
fn an_app_open_since_before_the_grant_is_to_be_opened_again() {
    // In its own application the App runs until that quits.
    for (own, way) in [(None, "close"), (Some("water"), "quit")] {
        let it = Bars::of(own, answers(&[item("water", "5")]));
        it.shows(&["5"]);
        let keys = crate::trust::tests::Keys::new();
        keys.serve_app(&it.stub, "water", 4);
        let opened = it.call(APPS_OPEN, json!({ "appId": "water", "slug": "water", "runtime": "native", "surface": "app", "route": "" }));
        assert!(opened["sessionId"].is_string(), "{opened}");
        it.grant();
        it.action();
        it.f.wait_until("the failure", |_| {
            it.own_rows()[0] == format!("“Add” failed: {way} WATER and open it again")
        });
    }
}

/// The application of one App has its App's item while it runs signed in.
#[test]
fn an_application_draws_its_own_item_and_hatch_leaves_it_out() {
    let items = [item("water", "5"), item("train", "T")];
    let own = Bars::of(Some("train"), answers(&items));
    own.shows(&["T"]);
    // Its own before it drew it.
    assert_eq!(*own.others.claims.lock().unwrap(), [(true, 0)]);
    let hello = own.ui(MENU_BAR_MINOR);
    let capabilities = hello["capabilities"].as_array().unwrap();
    assert!(!capabilities.contains(&json!("menuBar")));
    let engine = own.f.engine();
    assert!(own.f.call(engine, MENU_BAR_GET, Value::Null).is_err());
    assert_eq!(own.own_rows(), ["Open TRAIN", "Hide from Menu Bar"]);
    assert_eq!(own.f.host.own_menu_bar_item(), Some(true));
    // Hidden there, it is still its own: Hatch does not bring it back.
    own.f.host.set_menu_bar_item("train", false);
    assert!(own.bar().is_empty());
    assert_eq!(own.f.host.own_menu_bar_item(), Some(false));
    own.f.host.set_menu_bar_item("train", true);
    assert_eq!(own.others.claims.lock().unwrap().len(), 1);
    own.f
        .host
        .call(engine, SESSION_SIGN_OUT, Value::Null, Box::new(|_| {}));
    // Hatch's again once it is off the bar.
    assert_eq!(own.others.claims.lock().unwrap().last(), Some(&(false, 0)));
    assert_eq!(own.f.host.own_menu_bar_item(), None);

    let hatch = Bars::with(answers(&items));
    hatch.shows(&["5", "T"]);
    hatch.ui(MENU_BAR_MINOR);
    let told = hatch.f.shell.sent(MENU_BAR_CHANGED).len();
    hatch.others.drawing.lock().unwrap().insert("train".into());
    hatch.f.host.applications_changed();
    hatch.shows(&["5"]);
    // Whose switch here would do nothing.
    let list = hatch.call(MENU_BAR_GET, Value::Null);
    let elsewhere = |at: usize| list["items"][at]["elsewhere"].clone();
    assert_eq!([elsewhere(0), elsewhere(1)], [false, true]);
    assert_eq!(hatch.f.shell.sent(MENU_BAR_CHANGED).len(), told + 1);
    // Also for a list read while that one runs.
    hatch.list(&[item("water", "6"), item("train", "U")]);
    hatch.event("menu-bar.updated");
    hatch.shows(&["6"]);
    hatch.others.drawing.lock().unwrap().clear();
    hatch.f.host.applications_changed();
    hatch.shows(&["6", "U"]);

    // One that takes its item while Hatch reads the list.
    let hatch = Bars::with(answers(&[]));
    hatch.f.wait_until("the list", |_| {
        !hatch.call(MENU_BAR_GET, Value::Null)["items"].is_null()
    });
    *hatch.others.late.lock().unwrap() = Some(("train".into(), hatch.f.host.clone()));
    hatch.list(&items);
    hatch.event("menu-bar.updated");
    hatch.shows(&["5"]);
}

#[test]
fn a_list_that_was_not_read_is_no_empty_one() {
    let it = Bars::with(Answer::json(503, json!({})));
    it.ui(MENU_BAR_MINOR);
    it.f.wait_until("the list to be asked for", |_| {
        it.stub.requests().iter().any(|one| one == LIST)
    });
    let items = || it.call(MENU_BAR_GET, Value::Null)["items"].clone();
    assert_eq!(items(), Value::Null);
    assert!(it.f.shell.sent(MENU_BAR_CHANGED).is_empty());
    it.list(&[]);
    it.event("menu-bar.updated");
    it.f.wait_until("the page is told", |f| {
        !f.shell.sent(MENU_BAR_CHANGED).is_empty()
    });
    assert_eq!(items(), json!([]));
}

/// What else the events say does not wait for the list.
#[test]
fn a_slow_list_holds_nothing_up() {
    let it = Bars::with(answers(&[item("water", "5")]));
    it.shows(&["5"]);
    let gate = Gate::new();
    it.stub
        .route(LIST, answers(&[item("water", "6")]).gated(&gate));
    it.event("menu-bar.updated");
    gate.wait_reached();
    let themes = || {
        let requests = it.stub.requests();
        requests.iter().filter(|one| one.contains("theme")).count()
    };
    let before = themes();
    let asked = std::time::Instant::now();
    it.event("themes.updated");
    it.f.wait_until("the theme to be read", |_| themes() > before);
    // Not once the read of the list was given up.
    assert!(asked.elapsed() < Duration::from_secs(5));
    // An event during the read calls for another.
    let lists = || {
        let requests = it.stub.requests();
        requests.iter().filter(|one| *one == LIST).count()
    };
    let before = lists();
    it.event("menu-bar.updated");
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(lists(), before);
    it.list(&[item("water", "7")]);
    gate.open();
    it.shows(&["7"]);
}

/// The user looked at the system's settings and comes back.
#[test]
fn the_page_hears_of_a_login_item_changed_elsewhere() {
    let it = Bars::with(answers(&[]));
    it.ui(MENU_BAR_MINOR);
    it.f.wait_until("the list", |_| {
        !it.call(MENU_BAR_GET, Value::Null)["items"].is_null()
    });
    it.call(MENU_BAR_LOGIN, json!({ "open": true }));
    let told = || it.f.shell.sent(MENU_BAR_CHANGED).len();
    let before = told();
    it.f.host.foreground();
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(told(), before);
    it.login.0.lock().unwrap().0 = Some(LoginItem::On);
    it.f.host.foreground();
    it.f.wait_until("the page is told", |_| told() == before + 1);
}

#[test]
fn only_the_user_has_hatch_open_at_login() {
    let it = Bars::with(answers(&[item("water", "5")]));
    it.shows(&["5"]);
    it.ui(MENU_BAR_MINOR);
    let login = |answer: Value| answer["openAtLogin"].clone();
    assert_eq!(login(it.call(MENU_BAR_GET, Value::Null)), "off");
    it.call(MENU_BAR_SET, json!({ "appId": "water", "shown": false }));
    assert_eq!(it.login.0.lock().unwrap().1, 0);
    let on = it.call(MENU_BAR_LOGIN, json!({ "open": true }));
    assert_eq!(login(on), "needsApproval");
    assert_eq!(
        login(it.call(MENU_BAR_LOGIN, json!({ "open": false }))),
        "off"
    );
    let failed = it.call(MENU_BAR_LOGIN, json!({ "open": true }));
    assert_eq!(failed["error"]["code"], "failed");
}
