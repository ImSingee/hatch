use super::*;
use crate::paths::Paths;
use crate::shell::{DesktopHost, DesktopShell};
use hatch_desktop_core::apps::fullscreen::PLACE;
use hatch_desktop_core::apps::fullscreen::Refused;
use hatch_desktop_core::apps::sessions::Runner;
use hatch_desktop_core::host::{Host, HostInfo, Question};
use hatch_desktop_core::instance::Instances;
use hatch_desktop_core::store::{InstanceStore, MemoryCredentials};
use nsh_engine::{Bundle, HostChannel};
use nsh_platform_apple::headless;
use nsh_platform_macos::objc2::class;
use nsh_platform_macos::objc2_app_kit::{
    NSApplicationActivationPolicy, NSBackingStoreType, NSEventModifierFlags, NSEventType as Kind,
    NSTextView, NSWindowNumberListOptions,
};
use nsh_platform_macos::objc2_foundation::NSRange;
use nsh_platform_macos::{AppOptions, AppView};
use std::rc::Rc;
use std::sync::{Arc, Mutex};

fn run(seconds: f64) {
    // SAFETY: Foundation's documented API, on the main thread.
    unsafe {
        let until: Retained<AnyObject> =
            msg_send![class!(NSDate), dateWithTimeIntervalSinceNow: seconds];
        let now: Retained<AnyObject> = msg_send![class!(NSRunLoop), currentRunLoop];
        let _: () = msg_send![&now, runUntilDate: &*until];
    }
}

fn wait(what: &str, done: impl Fn() -> bool) {
    let start = Instant::now();
    while !done() {
        assert!(start.elapsed() < Duration::from_secs(20), "no {what}");
        run(0.02);
    }
}

pub fn host(root: &std::path::Path, runtime: &tokio::runtime::Runtime) -> Arc<DesktopHost> {
    let host = Host::new(
        DesktopShell::new(Paths::at(root.to_owned()), None),
        Instances::new("HatchDesktopTest/0"),
        runtime.handle().clone(),
        InstanceStore::load(None, Arc::new(MemoryCredentials::default())),
        HostInfo {
            name: "Hatch".into(),
            version: "0".into(),
            platform: "macos".into(),
            links: false,
            notifications: false,
            app: None,
        },
        None,
    );
    DesktopShell::bind(&host);
    host
}

thread_local! {
    /// The events the host left to the app's views.
    pub static HEARD: Cell<usize> = const { Cell::new(0) };
    /// The system says how a change of the window ended.
    static TELLING: Cell<bool> = const { Cell::new(false) };
    /// The window goes into full screen or out of it. Its style tells that
    /// only as it begins, and until it ends no press reaches the window.
    static CHANGING: Cell<bool> = const { Cell::new(false) };
}

pub struct Telling;

impl Telling {
    pub fn begin() -> Self {
        TELLING.set(true);
        CHANGING.set(false);
        Self
    }
}

impl Drop for Telling {
    fn drop(&mut self) {
        TELLING.set(false);
    }
}

define_class!(
    /// As AppKit's own, and unlike the headless one, it ignores what is
    /// asked of it while it says that a change ended.
    #[unsafe(super(NSWindow))]
    #[thread_kind = MainThreadOnly]
    #[name = "HatchTestWindow"]
    struct TestWindow;

    impl TestWindow {
        #[unsafe(method(toggleFullScreen:))]
        fn toggle(&self, sender: Option<&AnyObject>) {
            if !TELLING.get() {
                CHANGING.set(true);
                // SAFETY: NSWindow's own.
                let _: () = unsafe { msg_send![super(self), toggleFullScreen: sender] };
            }
        }
    }
);

type Heard = Box<dyn Fn(&str) + Send>;

/// An engine that runs `code`, and what it said.
struct Runs {
    view: Rc<AppView>,
    channel: HostChannel,
    said: Arc<Mutex<Vec<String>>>,
    /// Hears each of it as it is said.
    also: Arc<Mutex<Option<Heard>>>,
}

impl Runs {
    fn new(mtm: MainThreadMarker, id: &str) -> Self {
        let (channel, said) = (HostChannel::new(), Arc::new(Mutex::new(Vec::new())));
        let also: Arc<Mutex<Option<Heard>>> = Arc::default();
        let (heard, told) = (said.clone(), also.clone());
        channel.handle("said", move |call| {
            let what = call.data().as_str().unwrap_or_default().to_owned();
            if let Some(told) = &*told.lock().unwrap() {
                told(&what);
            }
            heard.lock().unwrap().push(what);
            call.resolve(json!(null));
        });
        let options = AppOptions {
            app_id: id.into(),
            host: channel.clone(),
            ..AppOptions::default()
        };
        Self {
            view: AppView::new(mtm, options),
            channel,
            said,
            also,
        }
    }

    fn load(&self, id: &str, code: &str) {
        let may = json!({ "host": ["said", "enter"] });
        let may = nsh_core::access::Capabilities::from_json(&may).unwrap();
        let mut bundle = Bundle::source(code.to_owned()).with_app_id(Some(id));
        bundle.policy.declared = Some(may.clone());
        bundle.policy.granted = Some(may);
        self.view.load(bundle.into());
    }

    fn hears(&self, what: &str) {
        wait(what, || {
            self.said.lock().unwrap().iter().any(|it| it == what)
        });
        self.said.lock().unwrap().clear();
    }

    fn send(&self, name: &str, data: serde_json::Value) {
        self.channel.send(name, data).unwrap();
    }
}

struct Screen {
    app: Retained<NSApplication>,
    window: Retained<NSWindow>,
    /// The platform UI and its outermost view.
    ui: Runs,
    root: Retained<NSView>,
    /// The App and its view.
    notes: Runs,
    view: Retained<NSView>,
    runner: Arc<dyn Runner>,
    answers: Arc<Mutex<Vec<Entered>>>,
    /// How long the UI takes to attach the App to a surface it made; not at
    /// all without one.
    attaches: Arc<Mutex<Option<Duration>>>,
    _delegate: Box<dyn std::any::Any>,
    _host: (tempfile::TempDir, tokio::runtime::Runtime, Arc<DesktopHost>),
}

impl Screen {
    fn enter(&self) {
        let answers = self.answers.clone();
        let reply = Box::new(move |entered| answers.lock().unwrap().push(entered));
        self.runner.fullscreen("s1", true, reply);
    }

    fn answer(&self) -> Entered {
        wait("answer", || !self.answers.lock().unwrap().is_empty());
        self.answers.lock().unwrap().remove(0)
    }

    fn key(&self, kind: Kind, code: u16, text: &str, held: bool) -> usize {
        self.key_in(
            &self.window,
            kind,
            code,
            text,
            held,
            NSEventModifierFlags::empty(),
        )
    }

    fn key_in(
        &self,
        window: &NSWindow,
        kind: Kind,
        code: u16,
        text: &str,
        held: bool,
        flags: NSEventModifierFlags,
    ) -> usize {
        let text = NSString::from_str(text);
        let event = NSEvent::keyEventWithType_location_modifierFlags_timestamp_windowNumber_context_characters_charactersIgnoringModifiers_isARepeat_keyCode(
            kind, NSPoint::ZERO, flags, 0.0, window.windowNumber(),
            None, &text, &text, held, code,
        );
        let before = HEARD.get();
        self.app.sendEvent(&event.unwrap());
        HEARD.get() - before
    }

    /// Esc down, held and up: how many of them somebody else hears.
    fn esc(&self) -> usize {
        self.key(Kind::KeyDown, 53, "\u{1b}", false)
            + self.key(Kind::KeyDown, 53, "\u{1b}", true)
            + self.key(Kind::KeyUp, 53, "\u{1b}", false)
    }

    fn mouse(&self, kind: Kind, window: &NSWindow, x: f64, y: f64) {
        let event = NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
            kind, NSPoint::new(x, y), NSEventModifierFlags::empty(), 0.0,
            window.windowNumber(), None, 0, 1, 1.0,
        );
        self.app.sendEvent(&event.unwrap());
    }

    fn press_in(&self, window: &NSWindow, x: f64, y: f64) {
        self.mouse(Kind::LeftMouseDown, window, x, y);
        self.mouse(Kind::LeftMouseUp, window, x, y);
    }

    fn press(&self, x: f64, y: f64) {
        self.press_in(&self.window, x, y);
    }

    /// A press in the App, once the platform UI has laid it out there.
    fn touch(&self) {
        assert!(!CHANGING.get(), "no press reaches a changing window");
        let (x, y) = (300.0, 170.0);
        wait("App under the pointer", || {
            let base = self.window.contentView().unwrap();
            let hit = base.hitTest(NSPoint::new(x, y));
            hit.is_some_and(|hit| hit.isDescendantOf(&self.view))
        });
        self.press(x, y);
    }

    /// Whether the App may enter now; it is not full screen after.
    fn may_enter(&self) -> bool {
        self.enter();
        let may = self.answer();
        if may.is_ok() {
            assert_eq!(self.esc(), 0);
            self.is_back();
        } else {
            assert_eq!(may, Err(Refused::NeedsTouch));
        }
        may.is_ok()
    }

    /// The panels over the window, the platform UI's and the App's.
    fn panels(&self) -> Vec<Retained<NSWindow>> {
        let over = self.window.childWindows().into_iter().flatten();
        over.filter(|over| over.class().name() == c"NshPopupPanel")
            .collect()
    }

    /// Opens the popover of `runs`: its panel.
    fn popover(&self, runs: &Runs) -> Retained<NSWindow> {
        let before = self.panels();
        runs.send("popover", json!(true));
        wait("popover", || self.panels().len() > before.len());
        run(0.3);
        let mut panels = self.panels().into_iter();
        panels.find(|panel| !before.contains(panel)).unwrap()
    }

    fn press_popover(&self, runs: &Runs, panel: &NSWindow) {
        self.press_opened(runs, "popover", panel);
    }

    /// A press in the middle of `window`, where `what` opens: NSH gives it
    /// none until it has opened, so one that came too early is made again.
    fn press_opened(&self, runs: &Runs, what: &str, window: &NSWindow) {
        let size = window.frame().size;
        runs.said.lock().unwrap().clear();
        wait(what, || {
            self.press_in(window, size.width / 2.0, size.height / 2.0);
            run(0.2);
            runs.said.lock().unwrap().iter().any(|it| it == what)
        });
        runs.said.lock().unwrap().clear();
    }

    fn is_full(&self) -> bool {
        self.window
            .styleMask()
            .contains(NSWindowStyleMask::FullScreen)
    }

    /// Full screen, after a press in the App.
    fn fill(&self) {
        self.touch();
        let focus = Focus::find(&self.window, &self.view);
        assert!(focus.is_some(), "the App did not get the press");
        self.enter();
        assert_eq!(self.answer(), Ok(()));
        self.covers();
        assert_eq!(Focus::find(&self.window, &self.view), focus);
        assert!(self.is_full());
    }

    fn covers(&self) {
        let base = self.window.contentView().unwrap();
        assert_eq!(unsafe { self.view.superview() }, Some(base.clone()));
        assert_eq!(self.view.frame(), base.bounds());
        assert!(self.root.isHidden());
        assert!(!self.view.isHiddenOrHasHiddenAncestor());
        assert!(Focus::find(&self.window, &self.view).is_some());
    }

    fn is_in_place(&self) {
        let place = macos_apps::tests::place_of("s1").unwrap();
        assert!(place.isDescendantOf(&self.root));
        assert_eq!(unsafe { self.view.superview() }, Some(place.clone()));
        assert_eq!(self.view.frame(), place.bounds());
    }

    /// The App is back in its place, and the window follows.
    fn is_back(&self) {
        self.is_in_place();
        assert!(!self.root.isHidden());
        assert!(covering().is_none());
        wait("window of its own", || !self.is_full() && !CHANGING.get());
        // The platform UI lays itself out again.
        run(0.2);
    }
}

/// The app is one nobody sees: its windows lie below the desktop picture
/// and it is never active (`nsh_platform_apple::headless`).
fn screen(mtm: MainThreadMarker) -> Screen {
    headless::enable(mtm);
    nsh_platform_macos::set_ui_sets(vec![nsh_base::registry()]);
    let app = application(mtm);
    app.setActivationPolicy(NSApplicationActivationPolicy::Prohibited);
    app.finishLaunching();
    listen(mtm);

    let dir = tempfile::tempdir().unwrap();
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let host = host(dir.path(), &runtime);
    let (style, place) = (
        NSWindowStyleMask::Titled | NSWindowStyleMask::Resizable | NSWindowStyleMask::Closable,
        NSRect::new(NSPoint::new(100.0, 100.0), NSSize::new(600.0, 400.0)),
    );
    let window = TestWindow::alloc(mtm).set_ivars(());
    // SAFETY: NSWindow's designated initializer.
    let window: Retained<TestWindow> = unsafe {
        msg_send![
            super(window),
            initWithContentRect: place,
            styleMask: style,
            backing: NSBackingStoreType::Buffered,
            defer: false,
        ]
    };
    let window = Retained::into_super(window);
    // SAFETY: the window is held until the process ends.
    unsafe { window.setReleasedWhenClosed(false) };
    assert!(window.level() < 0, "{}", window.level());
    // The platform UI has its header over the App's place.
    let ui = Runs::new(mtm, "com.example.ui");
    macos_apps::register_surface(&ui.view);
    let root = ui.view.view().subviews().firstObject().unwrap();
    let delegate = macos::tests::show(mtm, host.clone(), window.clone(), ui.view.clone());
    window.orderFront(None);
    let notes = Runs::new(mtm, "com.example.notes");
    let view = notes.view.view();
    macos_apps::tests::add("s1", "Notes", &notes.view, &notes.channel, "v1");
    notes.load("com.example.notes", include_str!("app.js"));
    let runner = macos_apps::apps_runner(&host).unwrap();
    let attaches = Arc::new(Mutex::new(Some(Duration::ZERO)));
    let (apps, takes) = (runner.clone(), attaches.clone());
    *ui.also.lock().unwrap() = Some(Box::new(move |said| {
        let (Some(id), Some(takes)) = (said.strip_prefix("laid "), *takes.lock().unwrap()) else {
            return;
        };
        let (apps, id) = (apps.clone(), id.to_owned());
        if takes.is_zero() {
            apps.attach("s1", &id, Box::new(|_| {}));
        } else {
            later(takes, move || apps.attach("s1", &id, Box::new(|_| {})));
        }
    }));
    let apps = runner.clone();
    notes.channel.handle("enter", move |call| {
        let reply = Box::new(move |entered: Entered| call.resolve(json!(entered.is_ok())));
        apps.fullscreen("s1", true, reply);
    });
    ui.load("com.example.ui", include_str!("ui.js"));
    notes.hears("started");
    wait("place", || macos_apps::is_seen("s1"));
    let screen = Screen {
        app,
        window,
        ui,
        root,
        notes,
        view,
        runner,
        answers: Arc::default(),
        attaches,
        _delegate: Box::new(delegate),
        _host: (dir, runtime, host),
    };
    run(0.5);
    screen.is_back();
    screen
}

/// Done with `screen`, while the thread still has what the engines' end
/// needs.
fn end(screen: Screen) {
    screen.runner.stop("s1");
    wait("end", || macos_apps::view_of("s1").is_none());
    assert!(!screen.app.isActive());
    screen.window.orderOut(None);
    macos::tests::forget();
}

/// What ends full screen may come while the window is on its way in.
pub fn the_window_follows_a_change_of_mind(mtm: MainThreadMarker) {
    let screen = screen(mtm);
    let on_the_way_in = || {
        screen.touch();
        screen.enter();
        wait("cover", || covering().is_some());
        wait("animation", || screen.is_full());
        assert!(screen.answers.lock().unwrap().is_empty());
    };
    on_the_way_in();
    let answers = screen.answers.clone();
    let reply = Box::new(move |entered| answers.lock().unwrap().push(entered));
    screen.runner.fullscreen("s1", false, reply);
    assert_eq!(screen.answer(), Err(Refused::Failed));
    assert_eq!(screen.answer(), Ok(()));
    screen.is_back();

    on_the_way_in();
    screen.window.performClose(None);
    wait("closed window", || !screen.window.isVisible());
    assert_eq!(screen.answer(), Err(Refused::Failed));
    assert!(!screen.is_full());
    macos::show_window();
    screen.is_back();

    // Back in while the window is on its way out.
    screen.fill();
    assert_eq!(screen.esc(), 0);
    assert!(screen.is_full());
    on_the_way_in();
    assert_eq!(screen.answer(), Ok(()));
    screen.covers();
    assert_eq!(screen.esc(), 0);
    screen.is_back();
    end(screen);
}

/// The UI makes another surface for the App as the width crosses a limit,
/// or for a reason of its own.
pub fn the_app_keeps_its_place(mtm: MainThreadMarker) {
    let screen = screen(mtm);
    let place = || surface_id().unwrap();
    screen.ui.send("swap", json!(null));
    // Twice in a row, the second takes longer than one may.
    for takes in [Duration::ZERO, PLACE * 3 / 5] {
        eprintln!("attached after {takes:?}");
        *screen.attaches.lock().unwrap() = Some(takes);
        let narrow = place();
        screen.fill();
        wait("wide surface", || place() != narrow);
        let wide = place();
        screen.ui.send("another", json!(null));
        wait("other surface", || place() != wide);
        run(PLACE.as_secs_f64() + 1.2);
        screen.covers();
        let wide = place();
        assert_eq!(screen.esc(), 0);
        assert!(covering().is_none());
        wait("narrow surface", || place() != wide);
        screen.is_back();
    }
    // One that is not made again: the page is gone.
    let narrow = place();
    screen.fill();
    wait("wide surface", || place() != narrow);
    *screen.attaches.lock().unwrap() = None;
    screen.ui.send("another", json!(null));
    run(PLACE.as_secs_f64() / 2.0);
    screen.covers();
    let start = Instant::now();
    wait("end", || covering().is_none());
    assert!(start.elapsed() < PLACE * 2, "{:?}", start.elapsed());
    assert!(unsafe { screen.view.superview() }.is_none());
    wait("window of its own", || !screen.is_full());
    end(screen);
}

fn surface_id() -> Option<String> {
    macos_apps::tests::surface_id("s1")
}

/// The user touches the App where it shows, its popovers too, and nowhere
/// else.
pub fn a_touch_is_the_apps_own(mtm: MainThreadMarker) {
    let screen = screen(mtm);
    let (main, down, up) = (&screen.window, Kind::LeftMouseDown, Kind::LeftMouseUp);
    let (ours, its) = (screen.popover(&screen.ui), screen.popover(&screen.notes));
    screen.press_popover(&screen.ui, &ours);
    assert!(!screen.may_enter(), "a popover of the platform UI");
    screen.press_popover(&screen.notes, &its);
    assert!(screen.may_enter(), "a popover of the App");

    // Also where a view in it has the keyboard, which it keeps. NSH may make
    // the panel anew as the App moves.
    screen.ui.send("popover", json!(false));
    wait("closed popover", || screen.panels().len() == 1);
    let its = || screen.panels().pop().unwrap();
    let types = || {
        let focus = its().firstResponder();
        focus.is_some_and(|focus| focus.downcast_ref::<NSTextView>().is_some())
    };
    let none = NSEventModifierFlags::empty();
    let typed = || screen.key_in(&its(), Kind::KeyDown, 0, "a", false, none);
    screen.notes.send("focus popover", json!(null));
    wait("focus", types);
    typed();
    screen.enter();
    assert_eq!(screen.answer(), Ok(()), "a key in a popover");
    assert!(types(), "the popover comes with its keyboard");
    typed();
    assert!(types(), "the popover keeps the keyboard");
    assert_eq!(screen.esc(), 0);
    screen.is_back();
    screen.notes.send("popover", json!(false));
    wait("closed popovers", || screen.panels().is_empty());

    // A drag counts where it began.
    screen.mouse(down, main, 300.0, 380.0);
    screen.mouse(up, main, 300.0, 170.0);
    assert!(!screen.may_enter(), "a drag that ends over the App");
    screen.mouse(down, main, 300.0, 170.0);
    screen.may_enter();
    screen.mouse(up, main, 300.0, 380.0);
    assert!(screen.may_enter(), "a drag that began in the App");

    // What the menu bar takes is not the App's.
    let (bar, menu) = (NSMenu::new(mtm), NSMenu::new(mtm));
    let item = NSMenuItem::new(mtm);
    item.setSubmenu(Some(&menu));
    bar.addItem(&item);
    let item = NSMenuItem::new(mtm);
    item.setKeyEquivalent(&NSString::from_str("O"));
    item.setKeyEquivalentModifierMask(NSEventModifierFlags::Command);
    // SAFETY: a method of the window's that takes any sender and shows
    // nothing.
    unsafe {
        item.setTarget(Some(main));
        item.setAction(Some(sel!(resignMainWindow)));
    }
    menu.setAutoenablesItems(false);
    menu.addItem(&item);
    screen.app.setMainMenu(Some(&bar));
    screen.touch();
    assert!(screen.may_enter());
    screen.notes.send("focus", json!(null));
    wait("focus", || {
        let focus = Focus::find(main, &screen.view);
        focus.is_some_and(|focus| focus.selected.is_some())
    });
    let command = NSEventModifierFlags::Command;
    let shifted = command | NSEventModifierFlags::Shift;
    screen.key_in(main, Kind::KeyDown, 31, "O", false, shifted);
    assert!(!screen.may_enter(), "a shortcut of the menu bar");
    screen.key_in(main, Kind::KeyDown, 40, "k", false, command);
    assert!(screen.may_enter(), "a shortcut of the App");
    end(screen);
}

fn the_note() -> Option<Retained<NSPanel>> {
    COVER.with_borrow(|cover| cover.as_ref()?.note.clone())
}

/// The host says who fills the screen where the App cannot hide it.
pub fn the_note_is_over_what_the_app_shows(mtm: MainThreadMarker) {
    let screen = screen(mtm);
    // From the front, as the window server has them.
    let place = |window: &NSWindow| {
        let all = NSWindow::windowNumbersWithOptions(NSWindowNumberListOptions(0), mtm);
        let all = all.expect("the window server's list");
        let at = all
            .iter()
            .position(|one| one.as_isize() == window.windowNumber());
        at.expect("it is on the screen")
    };
    let over = |panel: &NSWindow| {
        let note = the_note().expect("the note shows");
        eprintln!("levels: {} over {}", note.level(), panel.level());
        eprintln!("order: {} before {}", place(&note), place(panel));
        assert!(note.isVisible() && note.level() < 0);
        place(&note) < place(panel)
    };
    // One that was open, and one that opens over it.
    let panel = screen.popover(&screen.notes);
    screen.fill();
    assert!(over(&panel), "a popover open before");
    screen.notes.send("popover", json!(false));
    wait("closed popover", || screen.panels().is_empty());
    let panel = screen.popover(&screen.notes);
    assert!(over(&panel), "a popover opened since");
    let shown = the_note().unwrap();
    let (note, panel) = (shown.frame(), panel.frame());
    assert!(
        note.origin.y < panel.origin.y + panel.size.height,
        "it covers none of it"
    );
    assert!(shown.ignoresMouseEvents() && !shown.canBecomeKeyWindow());
    assert_eq!(screen.esc(), 0);
    assert!(!shown.isVisible());
    screen.is_back();
    end(screen);
}

/// What the user types goes on where they typed, on the way in and out.
pub fn a_text_field_keeps_the_keyboard(mtm: MainThreadMarker) {
    let screen = screen(mtm);
    let types = || {
        let editor = screen
            .window
            .firstResponder()?
            .downcast::<NSTextView>()
            .ok()?;
        let field = editor.delegate()?;
        let field = field.downcast::<NSView>().ok()?;
        Some((field, editor.selectedRange()))
    };
    screen.touch();
    screen.notes.send("focus", json!(null));
    wait("focus", || types().is_some());
    let editor = screen.window.firstResponder().unwrap();
    editor
        .downcast_ref::<NSTextView>()
        .unwrap()
        .setSelectedRange(NSRange::new(1, 2));
    let before = types();
    screen.enter();
    assert_eq!(screen.answer(), Ok(()));
    assert_eq!(types(), before, "full screen");
    assert_eq!(screen.esc(), 0);
    assert_eq!(types(), before, "back");
    screen.is_back();
    end(screen);
}

pub fn an_app_is_full_screen(mtm: MainThreadMarker) {
    let screen = screen(mtm);

    // Only after a touch, of the App and not of what is beside it.
    screen.press(300.0, 380.0);
    screen.ui.hears("header");
    screen.enter();
    assert_eq!(screen.answer(), Err(Refused::NeedsTouch));
    screen.fill();
    assert_eq!(macos_apps::tests::told(), ["covered true"]);
    screen.notes.hears("press");
    // The host says who fills the screen, for a while.
    let note = |_: &Screen| the_note().is_some_and(|note| note.isVisible());
    assert!(note(&screen));
    // A press there is the App's, and a key without a view to take it is
    // not the platform UI's.
    let top = screen.window.contentView().unwrap().bounds().size;
    let at = NSPoint::new(top.width / 2.0, top.height - 40.0);
    screen.press(at.x, at.y);
    screen.notes.hears("press");
    screen.window.makeFirstResponder(None);
    assert_eq!(screen.key(Kind::KeyDown, 0, "a", false), 1);
    screen.covers();
    wait("end of the note", || !note(&screen));

    assert_eq!(screen.esc(), 0);
    screen.is_back();
    assert!(Focus::find(&screen.window, &screen.view).is_some());
    assert_eq!(macos_apps::tests::told(), ["covered false"]);
    assert_eq!(screen.esc(), 3);
    // Not back in without another touch.
    screen.enter();
    assert_eq!(screen.answer(), Err(Refused::NeedsTouch));
    // The UI draws and takes presses again.
    screen.press(300.0, 380.0);
    screen.ui.hears("header");

    // An App that waited for the answer has heard that it is in.
    screen.touch();
    screen.notes.send("enter", json!(null));
    screen.notes.hears("entered, active: true");
    assert_eq!(screen.esc(), 0);
    screen.is_back();

    // The first Esc leaves with a dialog of the App's own open, too.
    screen.fill();
    screen.notes.channel.send("dialog", json!(true)).unwrap();
    screen.press_opened(&screen.notes, "dialog", &screen.window);
    assert_eq!(screen.esc(), 0);
    screen.is_back();
    run(0.3);
    assert!(!screen.notes.said.lock().unwrap().contains(&"closed".into()));
    screen.notes.channel.send("dialog", json!(false)).unwrap();
    run(0.5);

    // The host's question shows over the App, and Esc answers that.
    screen.fill();
    let question = Question::tell("Hatch".into(), "A question.".into());
    macos::ask(question, Box::new(|_| {}));
    wait("question", macos::asks);
    assert_eq!(screen.esc(), 3);
    screen.covers();
    let sheet = screen.window.attachedSheet().unwrap();
    screen.window.endSheet(&sheet);
    wait("end of the question", || !macos::asks());

    // The platform UI shows another screen.
    let shows = |views: &[&str]| {
        screen.ui.channel.send("views", json!(views)).unwrap();
    };
    shows(&[]);
    wait("end", || covering().is_none());
    assert!(!screen.root.isHidden());
    shows(&["v1"]);
    wait("place", || macos_apps::is_seen("s1"));
    screen.is_back();

    // The user leaves the system's way.
    screen.fill();
    screen.window.toggleFullScreen(None);
    screen.is_back();

    // Closed, the window leaves first; shown again, it is a window.
    screen.fill();
    screen.window.performClose(None);
    wait("closed window", || !screen.window.isVisible());
    screen.is_back();
    macos::show_window();

    // An App that hangs is left as any other.
    screen.fill();
    screen.notes.channel.send("hang", json!(null)).unwrap();
    run(0.3);
    assert_eq!(screen.esc(), 0);
    screen.is_back();

    // Another engine takes the window: the host ends the sessions, then
    // shows it.
    screen.fill();
    macos_apps::tests::told();
    screen.runner.stop("s1");
    super::super::on_main(Box::new(|| {
        assert!(covering().is_none());
        let mtm = MainThreadMarker::new().unwrap();
        let next = NSView::new(mtm);
        macos::window().unwrap().setContentView(Some(&next));
    }));
    wait("end", || covering().is_none());
    run(0.2);
    assert_eq!(macos_apps::tests::told(), ["covered false"]);
    assert!(!screen.root.isHidden());
    assert!(unsafe { screen.view.superview() }.is_none());
    wait("window of its own", || !screen.is_full());
    assert!(!screen.app.isActive());
    screen.window.orderOut(None);
    macos::tests::forget();
}

#[test]
fn an_app_fills_the_screen_and_the_user_leaves() {
    super::super::macos_main_thread::run("an app is full screen");
}

#[test]
fn the_user_leaves_on_the_way_in() {
    super::super::macos_main_thread::run("the window follows a change of mind");
}

#[test]
fn an_app_keeps_its_place_in_a_ui_that_lays_itself_out_anew() {
    super::super::macos_main_thread::run("the app keeps its place");
}

#[test]
fn only_what_the_user_does_in_an_app_lets_it_in() {
    super::super::macos_main_thread::run("a touch is the app's own");
}

#[test]
fn an_app_cannot_hide_the_way_out() {
    super::super::macos_main_thread::run("the note is over what the app shows");
}

#[test]
fn a_field_keeps_the_keyboard_into_full_screen_and_back() {
    super::super::macos_main_thread::run("a text field keeps the keyboard");
}
