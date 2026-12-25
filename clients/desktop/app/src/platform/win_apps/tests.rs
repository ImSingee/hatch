use super::*;
use crate::platform::win_bench::{self as bench, Desk, Said, key, mouse, on_ui, settle, until};
use hatch_desktop_core::apps::bridge::{AppScope, Bridge, BridgeShell, WidgetReport};
use hatch_desktop_core::apps::catalog::{self, NativeGrants};
use serde_json::json;
use std::sync::Mutex;
use std::sync::mpsc::{Receiver, channel};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEEVENTF_XDOWN, MOUSEEVENTF_XUP, VK_A, VK_F6,
    VK_SHIFT, VK_TAB,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetParent, SW_MINIMIZE, SW_RESTORE, SetForegroundWindow, WM_NCCALCSIZE,
};

fn start(session: &str) -> (Rc<NativeApp>, Said) {
    let (options, channel, bundle, said) = bench::app(&format!("com.example.{session}"));
    let app = Rc::new(NativeApp::new(options, channel).unwrap());
    app.view.load(bundle.into());
    add_session(session.to_owned(), Shown::Native(app.clone()));
    (app, said)
}

/// Forgets what `app` said about what happened so far.
fn forget(app: &NativeApp, said: &Said) {
    app.channel.send("say", json!("so far")).unwrap();
    until("the App answers", || said.has("so far"));
    said.take();
}

fn focus() -> HWND {
    // SAFETY: a plain query.
    unsafe { GetFocus() }
}

/// The App is drawn under the platform UI's dialog, not over it, and goes
/// on drawing there.
#[test]
fn the_platform_uis_dialog_is_drawn_over_an_app() {
    on_ui(|| {
        let desk = Desk::new();
        let (app, _said) = start("a");
        desk.shows(400, 330, "#ffffff");
        assert!(attach("a", "v1"));
        desk.shows(400, 330, "#0000ff");
        // The surface's round corner; the platform UI is behind it.
        desk.shows(44, 104, "#ffffff");

        desk.channel.send("dialog", json!(true)).unwrap();
        desk.shows(400, 300, "#ff0000");
        // Under the dimming, which halves the App's blue.
        desk.shows(100, 330, "#00007f");
        app.channel.send("color", json!("#00ff00")).unwrap();
        desk.shows(100, 330, "#007f00");
        desk.shows(400, 300, "#ff0000");
        desk.channel.send("dialog", json!(false)).unwrap();
        desk.shows(400, 300, "#00ff00");

        desk.resize(1000, 700);
        let (width, height) = desk.size();
        desk.shows(width - 60, height - 100, "#00ff00");
        desk.shows(width - 20, height - 100, "#ffffff");
    });
}

/// Each click, key and turn of the wheel reaches what is drawn under it,
/// once, and an App that has the keyboard keeps it as it is clicked.
#[test]
fn an_app_hears_the_mouse_and_the_keyboard() {
    on_ui(|| {
        let desk = Desk::new();
        let (app, said) = start("a");
        attach("a", "v1");
        desk.shows(400, 330, "#0000ff");
        desk.point_at(400, 30);
        forget(&app, &said);

        desk.click(300, 330);
        said.hears(&["in", "focus", "press"]);
        assert_eq!(focus(), app.hwnd());
        LOST.take();
        desk.click(350, 340);
        said.hears(&["press"]);
        assert_eq!(LOST.take(), 0, "a click takes no keyboard away");
        key(VK_A);
        said.hears(&["key a"]);
        desk.wheel(350, 340);
        said.hears(&["wheel"]);
        assert!(desk.said.take().is_empty());

        // Another window comes to the front and goes again.
        let front = desk.other_window();
        until("the App lost the keyboard", || focus() != app.hwnd());
        // SAFETY: windows of this thread.
        unsafe {
            let _ = SetForegroundWindow(desk.window);
            DestroyWindow(front).unwrap();
        }
        until("the App has the keyboard again", || focus() == app.hwnd());
        key(VK_A);
        said.hears(&["key a"]);

        // A press stays the App's until it is let go.
        mouse(MOUSEEVENTF_LEFTDOWN, 0);
        desk.point_at(400, 30);
        mouse(MOUSEEVENTF_LEFTUP, 0);
        said.hears(&["out"]);
        assert!(desk.said.take().is_empty());
        // And the platform UI's its own.
        mouse(MOUSEEVENTF_LEFTDOWN, 0);
        desk.point_at(400, 330);
        mouse(MOUSEEVENTF_LEFTUP, 0);
        desk.point_at(400, 30);
        assert!(!said.take().contains(&"press".to_owned()));
        desk.click(400, 30);
        desk.said.hears(&["header"]);

        // The dialog and its dimming cover the App.
        desk.channel.send("dialog", json!(true)).unwrap();
        desk.shows(400, 300, "#ff0000");
        forget(&app, &said);
        desk.click(400, 300);
        desk.wheel(100, 330);
        desk.said.hears(&["dialog"]);
        desk.click(100, 330);
        desk.said.hears(&["closed"]);
        assert!(
            !said.has("press") && !said.has("wheel"),
            "{:?}",
            said.take()
        );
    });
}

/// What stands beside a surface that clips nothing takes its own clicks: the
/// button that closes the open App is in a strip above it.
#[test]
fn a_surface_takes_the_mouse_only_where_it_is() {
    on_ui(|| {
        let desk = Desk::new();
        let (app, said) = start("a");
        attach("a", "v1");
        desk.channel.send("strip", json!(true)).unwrap();
        desk.shows(400, 80, "#00ffff");
        desk.shows(400, 330, "#0000ff");
        desk.point_at(400, 30);
        forget(&app, &said);

        desk.click(400, 80);
        desk.said.hears(&["strip"]);
        desk.wheel(400, 80);
        forget(&app, &said);
        desk.click(400, 330);
        said.hears(&["in", "focus", "press"]);
        assert!(desk.said.take().is_empty());
    });
}

/// The platform UI is seen after the last surface went, its App stopped
/// already: Server 2022 shows a blank window then ([`recompose`]). Others do
/// not, so the change of the frame that cures it is looked for too.
#[test]
fn the_ui_is_seen_after_the_last_surface() {
    thread_local! {
        static FRAMED: Cell<u32> = const { Cell::new(0) };
    }
    unsafe extern "system" fn heard(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        _id: usize,
        _data: usize,
    ) -> LRESULT {
        if msg == WM_NCCALCSIZE {
            FRAMED.set(FRAMED.get() + 1);
        }
        // SAFETY: the message as it came.
        unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
    }
    on_ui(|| {
        let desk = Desk::new();
        // SAFETY: a window of this thread, with a procedure that stays.
        unsafe { SetWindowSubclass(desk.window, Some(heard), 7, 0).unwrap() };
        let (app, _said) = start("a");
        attach("a", "v1");
        desk.shows(400, 330, "#0000ff");
        desk.shows(400, 30, "#ffff00");
        stop_session("a");
        drop(app);
        bench::pump(300);
        FRAMED.set(0);
        desk.channel.send("views", json!([])).unwrap();
        until("the surface is gone", || slots().is_empty());
        settle();
        assert_eq!(FRAMED.get(), 1);
        for _ in 0..10 {
            bench::pump(100);
            assert_eq!(desk.color(400, 30), "#ffff00");
        }
    });
}

/// Screen readers find what an App has, while it shows.
#[test]
fn an_app_is_read_out() {
    on_ui(|| {
        let desk = Desk::new();
        let (_app, _said) = start("a");
        attach("a", "v1");
        desk.shows(400, 330, "#0000ff");
        assert!(desk.reads_out("Leaf"));
        stop_session("a");
        assert!(!desk.reads_out("Leaf"));
    });
}

/// Tab goes into a native App and among its controls; F6 leads out.
#[test]
fn the_keyboard_goes_into_an_app_and_out() {
    on_ui(|| {
        let desk = Desk::new();
        let (app, said) = start("a");
        attach("a", "v1");
        desk.channel.send("strip", json!(true)).unwrap();
        desk.shows(400, 80, "#00ffff");
        desk.shows(400, 330, "#0000ff");
        desk.click(400, 80);
        forget(&app, &said);
        for (held, stops) in [(None, 2), (Some(VK_SHIFT), 3)] {
            let press = |stroke| match held {
                Some(held) => bench::chord(held, stroke),
                None => key(stroke),
            };
            for _ in 0..stops {
                if focus() != app.hwnd() {
                    press(VK_TAB);
                }
            }
            assert_eq!(focus(), app.hwnd(), "Tab goes into the App");
            key(VK_A);
            until("a control of the App's hears it", || said.has("key a"));
            press(VK_F6);
            until("the platform UI has it", || focus() == desk.ui.hwnd());
            forget(&app, &said);
        }
        // An App that takes every key for itself.
        app.channel.send("captures", json!("all")).unwrap();
        forget(&app, &said);
        assert!(tabs_to(app.hwnd()), "Tab goes into the App");
        key(VK_A);
        until("it hears the key", || said.has("key a"));
        key(VK_F6);
        until("the platform UI has it", || focus() == desk.ui.hwnd());
        let heard = said.take();
        assert!(!heard.iter().any(|said| said.eq_ignore_ascii_case("key f6")));
    });
}

/// Whether Tab gets the keyboard to `window`.
fn tabs_to(window: HWND) -> bool {
    (0..8).any(|_| {
        key(VK_TAB);
        focus() == window
    })
}

/// Tab goes on past an App in which nothing takes the keyboard.
#[test]
fn tab_goes_past_an_app_that_takes_no_keyboard() {
    on_ui(|| {
        let desk = Desk::new();
        let (first, said) = start("a");
        let (second, _said) = start("b");
        attach("a", "v1");
        attach("b", "v2");
        desk.channel.send("strip", json!(true)).unwrap();
        desk.channel.send("views", json!(["v1", "v2"])).unwrap();
        desk.shows(400, 80, "#00ffff");
        desk.shows(400, 200, "#0000ff");
        desk.shows(400, 500, "#0000ff");
        first.channel.send("focusable", json!(false)).unwrap();
        forget(&first, &said);
        desk.click(400, 80);
        assert!(tabs_to(second.hwnd()), "Tab goes past the first App");
    });
}

/// What moves under the resting mouse in an App hears it, as in any window.
#[test]
fn an_app_finds_the_mouse_over_it() {
    on_ui(|| {
        let desk = Desk::new();
        let (app, said) = start("a");
        attach("a", "v1");
        desk.shows(400, 330, "#0000ff");
        desk.point_at(400, 330);
        until("the mouse is over it", || said.has("in"));
        said.take();
        app.channel.send("top", json!(400)).unwrap();
        until("the mouse is no longer over it", || said.has("out"));
        app.channel.send("top", json!(0)).unwrap();
        until("the mouse is over it again", || said.has("in"));
    });
}

/// A file dragged from another program is dropped in the App under the
/// mouse, not under the platform UI's dialog.
#[test]
fn an_app_takes_a_dropped_file() {
    on_ui(|| {
        let desk = Desk::new();
        let (_app, said) = start("a");
        attach("a", "v1");
        desk.shows(400, 330, "#0000ff");
        let drop = || {
            let mut source = bench::file_source();
            desk.shows(900, 100, "#ff00ff");
            desk.point_at(900, 100);
            mouse(MOUSEEVENTF_LEFTDOWN, 0);
            for x in [880, 850, 700, 500, 410, 400] {
                desk.point_at(x, 330);
            }
            mouse(MOUSEEVENTF_LEFTUP, 0);
            until("the drag ends", || source.try_wait().unwrap().is_some());
            bench::pump(500);
        };
        drop();
        assert!(said.has("files 1"), "{:?}", said.take());
        said.take();
        desk.channel.send("dialog", json!(true)).unwrap();
        desk.shows(400, 300, "#ff0000");
        drop();
        assert!(!said.has("files 1"));
    });
}

/// The App that had the keyboard has it again in a window that was
/// minimized.
#[test]
fn an_app_has_the_keyboard_again_after_a_minimized_window() {
    on_ui(|| {
        let desk = Desk::new();
        let (app, said) = start("a");
        attach("a", "v1");
        desk.shows(400, 330, "#0000ff");
        desk.click(400, 330);
        assert_eq!(focus(), app.hwnd());
        for _ in 0..2 {
            // SAFETY: plain calls on a window of this thread.
            unsafe {
                let _ = ShowWindow(desk.window, SW_MINIMIZE);
                bench::pump(700);
                let _ = ShowWindow(desk.window, SW_RESTORE);
            }
            desk.shows(400, 330, "#0000ff");
            until("the App has the keyboard", || focus() == app.hwnd());
            forget(&app, &said);
            key(VK_A);
            said.hears(&["key a"]);
        }
    });
}

/// The title bar and what an App draws nothing on are dark on a dark ground,
/// whatever the system is set to.
#[test]
fn the_window_and_its_apps_follow_the_ground() {
    on_ui(|| {
        let desk = Desk::new();
        let (app, _said) = start("a");
        app.channel.send("color", json!("transparent")).unwrap();
        attach("a", "v1");
        let ground = |color: &str| {
            let theme = json!({ "cssVars": { "light": { "background": color } } });
            crate::platform::win::show_ground(hatch_desktop_core::ground::Ground::of(&theme));
        };
        let bar = |dark: bool| {
            until("the title bar follows", || {
                let color = desk.color(400, -14);
                let channel = u8::from_str_radix(&color[1..3], 16).unwrap();
                if dark { channel < 0x40 } else { channel > 0xc0 }
            });
        };
        ground("#101820");
        desk.shows(400, 330, "#0a0a0a");
        bar(true);
        ground("#f4f0e8");
        desk.shows(400, 330, "#ffffff");
        bar(false);
        ground("#101820");
        bar(true);
        // One that starts then.
        let (late, _said) = start("b");
        late.channel.send("color", json!("transparent")).unwrap();
        attach("b", "v1");
        desk.shows(400, 330, "#0a0a0a");
        ground("#edebe6");
    });
}

/// The mouse's Back button is the platform UI's, over an App too.
#[test]
fn the_back_button_goes_back_over_an_app() {
    on_ui(|| {
        let desk = Desk::new();
        let went = Rc::new(Cell::new(0));
        let back = went.clone();
        win_menu::serve(
            desk.window,
            win_menu::Serves {
                does: Box::new(move |command| {
                    assert_eq!(command, MenuCommand::Back);
                    back.set(back.get() + 1);
                }),
                takes: Box::new(|_| true),
                update: Box::new(|| None),
                updates: Box::new(|| {}),
            },
        );
        let (app, said) = start("a");
        attach("a", "v1");
        desk.shows(400, 330, "#0000ff");
        for (times, y) in [(1, 30), (2, 330)] {
            desk.point_at(400, y);
            forget(&app, &said);
            mouse(MOUSEEVENTF_XDOWN, XBUTTON1.into());
            mouse(MOUSEEVENTF_XUP, XBUTTON1.into());
            until("it goes back", || went.get() == times);
            forget(&app, &said);
        }
        assert!(desk.said.take().is_empty());
    });
}

/// A session's view moves between surfaces and engines, and runs on while
/// none shows it.
#[test]
fn a_session_outlives_the_surfaces_that_show_it() {
    on_ui(|| {
        let mut desk = Desk::new();
        let (app, _said) = start("a");
        assert!(!attach("b", "v1"));
        attach("a", "v1");
        desk.shows(400, 330, "#0000ff");
        desk.click(400, 330);
        let shown = |app: &NativeApp| {
            // SAFETY: plain queries.
            unsafe {
                (
                    GetParent(app.hwnd()).ok() == parked(),
                    IsWindowVisible(app.hwnd()).as_bool(),
                )
            }
        };
        assert_eq!(shown(&app), (false, true));

        desk.channel.send("views", json!([])).unwrap();
        desk.shows(400, 330, "#ffffff");
        assert_eq!(shown(&app), (true, false));
        until("the keyboard goes back", || focus() == desk.ui.hwnd());

        // Attached first, its surface mounts later.
        app.channel.send("color", json!("#00ff00")).unwrap();
        attach("a", "v2");
        desk.channel.send("views", json!(["v2"])).unwrap();
        desk.shows(400, 330, "#00ff00");

        desk.next_engine();
        assert!(bench::exists(app.hwnd()));
        assert_eq!(shown(&app), (true, false));
        attach("a", "v1");
        desk.shows(400, 330, "#00ff00");

        // Another session takes the surface.
        let (other, _said) = start("b");
        attach("b", "v1");
        desk.shows(400, 330, "#0000ff");
        assert_eq!((shown(&app), shown(&other)), ((true, false), (false, true)));

        let window = other.hwnd();
        stop_session("b");
        settle();
        assert!(!bench::exists(window));
        desk.shows(400, 330, "#ffffff");
    });
}

/// Two Apps side by side, as the Desk shows its widgets: each hears what is
/// over it.
#[test]
fn the_mouse_goes_from_one_app_to_another() {
    on_ui(|| {
        let desk = Desk::new();
        let (left, first) = start("a");
        let (right, second) = start("b");
        right.channel.send("color", json!("#00ff00")).unwrap();
        desk.channel.send("views", json!(["v1", "v2"])).unwrap();
        attach("a", "v1");
        attach("b", "v2");
        desk.shows(200, 330, "#0000ff");
        desk.shows(600, 330, "#00ff00");
        desk.point_at(400, 30);
        forget(&left, &first);
        forget(&right, &second);

        desk.click(200, 330);
        first.hears(&["in", "focus", "press"]);
        assert!(second.take().is_empty());
        desk.click(600, 330);
        first.hears(&["out"]);
        second.hears(&["in", "focus", "press"]);
        assert_eq!(focus(), right.hwnd());
        key(VK_A);
        second.hears(&["key a"]);
        assert!(first.take().is_empty());

        // A button held down keeps the mouse with the App it was pressed in.
        mouse(MOUSEEVENTF_LEFTDOWN, 0);
        desk.point_at(200, 330);
        assert!(first.take().is_empty());
        mouse(MOUSEEVENTF_LEFTUP, 0);
        desk.point_at(210, 330);
        first.hears(&["in"]);
        second.hears(&["out"]);
        assert_ne!(focus(), left.hwnd());
    });
}

/// What the Apps asked to open.
#[derive(Default)]
struct Asked(Mutex<Vec<String>>);

impl BridgeShell for Asked {
    fn theme(&self, _: Box<dyn FnOnce(Option<Value>) + Send>) {}
    fn unauthorized(&self) {}
    fn deployment_stale(&self) {}
    fn navigate(&self, slug: &str, _: &str) -> bool {
        self.0.lock().unwrap().push(slug.to_owned());
        true
    }
    fn report(&self, _: WidgetReport) {}
}

/// A signed package of the test's App, which opens another App per click.
fn package(id: &str, root: &std::path::Path) -> nsh_engine::LoadedPackage {
    use nsh_package::{App, Contents, SecretKey, TrustStore, certify};
    let keys = [(); 2].map(|()| SecretKey::generate().unwrap());
    let certificate = certify(
        &keys[0],
        &keys[1].public(),
        &["dev.hatch.app.*".to_owned()],
        0,
        u64::MAX / 2,
    );
    let code = bench::INNER.replace(
        "host.post('said', what)",
        "host.post('hatch.nav.open', { slug: what })",
    );
    let app = App {
        id: id.into(),
        name: "Plants".into(),
        version: "1".into(),
        build: 1,
    };
    let contents = Contents::new(app, code).capabilities(json!({ "host": ["hatch.nav.open"] }));
    let bytes = nsh_package::build(&contents, &keys[1], &certificate).unwrap();
    let mut trust = TrustStore::new();
    trust.add_root(keys[0].public());
    let profile = crate::platform::host_profile();
    nsh_engine::load_package(&mut trust, &bytes, root, &profile).unwrap()
}

fn started() -> (Started, Receiver<Result<(), String>>) {
    let (tx, rx) = channel();
    let started: Started = Box::new(move |result| {
        let _ = tx.send(result.map_err(|e| e.message));
    });
    (started, rx)
}

/// The host's own way to a session: started through the runner, a package's
/// App calls its bridge and hears its events, and a web App signs in; both
/// show where they are attached and are gone once stopped.
#[test]
fn the_runner_starts_shows_and_stops_both_kinds() {
    on_ui(|| {
        let desk = Desk::new();
        let folder = tempfile::tempdir().unwrap();
        let io = tokio::runtime::Runtime::new().unwrap();
        let instance = win_web::tests::Instance::new();
        let runner = WinRunner {
            host: Weak::new(),
            web_data: win_web::tests::folder(),
            runtimes: vec![Runtime::Native, Runtime::Web],
        };
        let asked = Arc::new(Asked::default());
        let scope = AppScope::new("plants", "d1", NativeGrants::default()).unwrap();
        let bridge = Bridge::new(
            scope,
            "http://127.0.0.1:1".into(),
            "sample-token".into(),
            Default::default(),
            io.handle().clone(),
            asked.clone(),
        );
        let id = "dev.hatch.app.plants";
        let (tell, native) = started();
        runner.start_native(
            NativeStart {
                session: "native".into(),
                nsh_app_id: id.into(),
                name: "Plants".into(),
                loaded: package(id, folder.path()),
                grant: catalog::grant(&NativeGrants::default(), false),
                calls: catalog::host_calls(false).collect(),
                params: Default::default(),
                storage: folder.path().join("storage"),
                cache: folder.path().join("cache"),
                heap_bytes: 64 << 20,
                bridge,
            },
            tell,
        );
        let (tell, web) = started();
        runner.start_web(instance.start("?platform=windows"), tell);
        for (kind, rx) in [("native", native), ("web", web)] {
            let mut result = None;
            until(&format!("the {kind} App starts"), || {
                result = rx.try_recv().ok();
                result.is_some()
            });
            assert_eq!(result, Some(Ok(())));
        }

        desk.channel.send("views", json!(["v1", "v2"])).unwrap();
        let attached = Arc::new(Mutex::new(Vec::new()));
        for (session, view) in [("native", "v1"), ("web", "v2"), ("none", "v3")] {
            let attached = attached.clone();
            let reply = move |runs| attached.lock().unwrap().push(runs);
            runner.attach(session, view, Box::new(reply));
        }
        desk.shows(200, 330, "#0000ff");
        desk.shows(600, 330, "#00ff00");
        assert_eq!(*attached.lock().unwrap(), [true, true, false]);
        runner.send("native", "color", json!("#ff00ff"));
        desk.shows(200, 330, "#ff00ff");
        desk.click(200, 330);
        until("the App asks", || {
            asked.0.lock().unwrap().contains(&"press".to_owned())
        });

        runner.stop("native");
        runner.stop("web");
        let (tx, rx) = channel();
        runner.settle(Box::new(move || {
            let _ = tx.send(APPS.with_borrow(|apps| apps.sessions.len()));
        }));
        let mut left = None;
        until("the queue runs", || {
            left = rx.try_recv().ok();
            left.is_some()
        });
        assert_eq!(left, Some(0));
        desk.shows(200, 330, "#ffffff");
        desk.shows(600, 330, "#ffffff");
    });
}

/// Trial only: where a drag from another program goes.
#[test]
fn zz_drop() {
    use windows::Win32::UI::WindowsAndMessaging::GetClassNameW;
    fn class(hwnd: HWND) -> String {
        let mut name = [0u16; 64];
        // SAFETY: a plain query.
        let length = unsafe { GetClassNameW(hwnd, &mut name) } as usize;
        format!("{:?} {}", hwnd.0, String::from_utf16_lossy(&name[..length]))
    }
    let under = || {
        let mut at = POINT::default();
        // SAFETY: plain queries.
        let own = class(unsafe {
            GetCursorPos(&mut at).unwrap();
            WindowFromPoint(at)
        });
        let (tx, rx) = channel();
        std::thread::spawn(move || tx.send(class(unsafe { WindowFromPoint(at) })).unwrap());
        let mut other = None;
        until("the other thread looks", || {
            other = rx.try_recv().ok();
            other.is_some()
        });
        format!("{},{}: own {own}; other {}", at.x, at.y, other.unwrap())
    };
    on_ui(move || {
        let desk = Desk::new();
        let (app, said) = start("a");
        attach("a", "v1");
        desk.shows(400, 330, "#0000ff");
        println!(
            "PROBE engine {} app {}",
            class(desk.ui.hwnd()),
            class(app.hwnd())
        );
        desk.point_at(400, 330);
        forget(&app, &said);
        println!("PROBE over the App {}", under());
        app.channel.send("top", json!(400)).unwrap();
        bench::pump(1500);
        println!("PROBE moved: {} {:?}", desk.color(400, 330), said.take());
        desk.point_at(401, 331);
        println!("PROBE nudged: {:?}", said.take());
        app.channel.send("top", json!(0)).unwrap();
        bench::pump(1500);
        println!("PROBE back: {} {:?}", desk.color(400, 330), said.take());
        for (what, x, y) in [("header", 400, 30), ("app", 400, 330)] {
            let mut source = bench::file_source();
            desk.shows(900, 100, "#ff00ff");
            desk.point_at(900, 100);
            println!("PROBE {what} at the source {}", under());
            mouse(MOUSEEVENTF_LEFTDOWN, 0);
            bench::pump(500);
            for step in [880, 850, 700, 500, 410, x] {
                desk.point_at(step, y);
            }
            println!(
                "PROBE {what} dragging: ended {:?} {}",
                source.try_wait().unwrap(),
                under()
            );
            bench::pump(500);
            mouse(MOUSEEVENTF_LEFTUP, 0);
            let ended = bench::wait(std::time::Duration::from_secs(20), || {
                source.try_wait().unwrap().is_some()
            });
            bench::pump(500);
            println!(
                "PROBE {what} dropped: ended {ended} ui {:?} app {:?}",
                desk.said.take(),
                said.take()
            );
            if !ended {
                source.kill().unwrap();
            }
        }
    });
}

/// Trial only: what tells whether something in an App has the keyboard, and
/// which window is under the mouse for others.
#[test]
fn zz_probe() {
    use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance};
    use windows::Win32::System::Variant::VARIANT;
    use windows::Win32::UI::Accessibility::{
        CUIAutomation, IUIAutomation, TreeScope_Subtree, UIA_HasKeyboardFocusPropertyId,
    };
    use windows::Win32::UI::WindowsAndMessaging::GetClassNameW;
    fn class(hwnd: HWND) -> String {
        let mut name = [0u16; 64];
        // SAFETY: a plain query.
        let length = unsafe { GetClassNameW(hwnd, &mut name) } as usize;
        format!("{:?} {}", hwnd.0, String::from_utf16_lossy(&name[..length]))
    }
    on_ui(|| {
        let desk = Desk::new();
        let (app, said) = start("a");
        attach("a", "v1");
        desk.shows(400, 330, "#0000ff");
        println!("engine {}", class(desk.ui.hwnd()));
        println!("app {}", class(app.hwnd()));
        // SAFETY: plain calls on windows of this thread.
        let reader = unsafe { GetParent(app.hwnd()).unwrap() };
        println!("reader {}", class(reader));
        let exstyle = unsafe { GetWindowLongPtrW(reader, GWL_EXSTYLE) };
        for (through, alpha) in [(true, 0), (false, 0), (false, 1)] {
            let style = match through {
                true => exstyle,
                false => exstyle & !(0x20),
            };
            // SAFETY: as above.
            unsafe {
                SetWindowLongPtrW(reader, GWL_EXSTYLE, style);
                SetLayeredWindowAttributes(reader, COLORREF(0), alpha, LWA_ALPHA).unwrap();
            }
            desk.point_at(400, 330);
            bench::pump(300);
            let mut at = POINT::default();
            unsafe { GetCursorPos(&mut at).unwrap() };
            let own = class(unsafe { WindowFromPoint(at) });
            let (tx, rx) = channel();
            std::thread::spawn(move || {
                let found = unsafe { WindowFromPoint(at) };
                tx.send(class(found)).unwrap();
            });
            let mut other = None;
            until("the other thread looks", || {
                other = rx.try_recv().ok();
                other.is_some()
            });
            forget(&app, &said);
            desk.click(400, 330);
            bench::pump(300);
            println!(
                "through {through} alpha {alpha}: own {own}; other {}; color {}; click {:?}",
                other.unwrap(),
                desk.color(400, 330),
                said.take()
            );
        }
        for focusable in [true, false] {
            app.channel.send("focusable", json!(focusable)).unwrap();
            forget(&app, &said);
            unsafe {
                let _ = SetFocus(Some(desk.ui.hwnd()));
                let _ = SetFocus(Some(app.hwnd()));
            }
            key(VK_TAB);
            for _ in 0..2 {
                let begins = std::time::Instant::now();
                // SAFETY: COM calls on this thread.
                unsafe {
                    let uia: IUIAutomation =
                        CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).unwrap();
                    let made = begins.elapsed();
                    let focused = uia.GetFocusedElement().map(|e| {
                        (
                            e.CurrentName().map(|n| n.to_string()),
                            e.CurrentNativeWindowHandle().map(|w| w.0),
                            e.CurrentClassName().map(|n| n.to_string()),
                        )
                    });
                    let got = begins.elapsed();
                    let has = uia
                        .CreatePropertyCondition(
                            UIA_HasKeyboardFocusPropertyId,
                            &VARIANT::from(true),
                        )
                        .unwrap();
                    let found = uia
                        .ElementFromHandle(app.hwnd())
                        .and_then(|e| e.FindFirst(TreeScope_Subtree, &has))
                        .and_then(|e| e.CurrentName().map(|n| n.to_string()));
                    println!(
                        "focusable {focusable}: {focused:?} (made {made:?}, got {got:?}); found {found:?} in {:?}",
                        begins.elapsed()
                    );
                }
            }
        }
    });
}
