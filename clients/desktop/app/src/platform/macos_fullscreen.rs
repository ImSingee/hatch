//! An App alone in the window, full screen: its view lies over the platform
//! UI's, which is hidden meanwhile, and the window becomes full screen the
//! system's way. When it may, and what follows what, are the core's
//! ([`hatch_desktop_core::apps::fullscreen`]); this file does it, and hands
//! over what the user and the system do.
//!
//! The way out is the host's: [`HatchApplication`] sees Esc before the App
//! and any other view, whether or not the App answers.

use super::{macos, macos_apps};
use block2::RcBlock;
use hatch_desktop_core::apps::bridge::FULLSCREEN_EVENT;
use hatch_desktop_core::apps::fullscreen::{BEGINS, Do, Entered, Fullscreen, NOTE, note};
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::{AnyObject, NSObjectProtocol};
use nsh_platform_macos::objc2::{MainThreadMarker, MainThreadOnly, define_class, msg_send, sel};
use nsh_platform_macos::objc2_app_kit::{
    NSAccessibilityAnnouncementKey, NSAccessibilityAnnouncementRequestedNotification,
    NSAccessibilityPostNotificationWithUserInfo, NSAccessibilityPriorityKey,
    NSAccessibilityPriorityLevel, NSApplication, NSAutoresizingMaskOptions, NSEvent,
    NSEventModifierFlags, NSEventType, NSFont, NSMenu, NSMenuDidSendActionNotification, NSMenuItem,
    NSResponder, NSTextField, NSView, NSVisualEffectMaterial, NSVisualEffectState,
    NSVisualEffectView, NSWindow, NSWindowStyleMask, NSWorkspace,
};
use nsh_platform_macos::objc2_foundation::{
    NSDictionary, NSNotification, NSNotificationCenter, NSNumber, NSPoint, NSRect, NSSize, NSString,
};
use serde_json::json;
use std::cell::RefCell;
use std::ptr::NonNull;
use std::time::{Duration, Instant};

pub type Reply = Box<dyn FnOnce(Entered) + Send>;

/// What lies over the platform UI.
struct Cover {
    session: String,
    /// The App's view.
    view: Retained<NSView>,
    /// The platform UI's own views, hidden: they take no pointer, no key and
    /// no screen reader.
    hidden: Vec<Retained<NSView>>,
    note: Option<Retained<Note>>,
}

thread_local! {
    static STATE: RefCell<Fullscreen<Reply>> = RefCell::default();
    static COVER: RefCell<Option<Cover>> = const { RefCell::new(None) };
}

/// Hands `what` happened to the rules, and does what they say. Nothing is
/// borrowed while it is done: the system answers some of it at once.
fn act(what: impl FnOnce(&mut Fullscreen<Reply>) -> Vec<Do<Reply>>) {
    for todo in STATE.with_borrow_mut(what) {
        match todo {
            Do::Cover(session) => cover(session),
            Do::Uncover(_) => uncover(),
            Do::Answer(reply, entered) => reply(entered),
            Do::Tell(session, active) => {
                macos_apps::tell(&session, FULLSCREEN_EVENT, json!({ "active": active }));
                if active {
                    say_how_to_leave();
                }
            }
            Do::Window(full, turn) => change_window(full, turn),
            Do::Close => {
                if let Some(window) = macos::window() {
                    window.orderOut(None);
                }
            }
        }
    }
}

fn later(wait: Duration, then: impl FnOnce() + Send + 'static) {
    std::thread::spawn(move || {
        std::thread::sleep(wait);
        super::on_main(Box::new(then));
    });
}

// ---- what the App and the host ask ----

pub fn enter(session: &str, reply: Reply) {
    let front = in_front(session);
    act(|state| state.enter(session, front, reader_runs(), Instant::now(), reply));
}

pub fn exit(session: &str, reply: Reply) {
    act(|state| state.exit(session, reply, Instant::now()));
}

pub fn ended(session: &str) {
    act(|state| state.ended(session));
}

/// The App that is full screen leaves, if `which` means its session.
pub fn leave(which: impl FnOnce(&str) -> bool) {
    act(|state| {
        if state.covering().is_some_and(which) {
            state.leave(Instant::now())
        } else {
            vec![]
        }
    });
}

/// The session that is full screen, and its view.
pub fn covering() -> Option<(String, Retained<NSView>)> {
    COVER.with_borrow(|cover| {
        let cover = cover.as_ref()?;
        Some((cover.session.clone(), cover.view.clone()))
    })
}

/// The window's close button, or Command-W.
pub fn close() {
    act(|state| state.close(Instant::now()));
}

/// The window is to show, though it may be leaving full screen to close.
pub fn keep_open() {
    STATE.with_borrow_mut(Fullscreen::keep_open);
}

// ---- what the system does ----

pub fn window_will(full: bool) {
    act(|state| state.window_will(full, Instant::now()));
}

pub fn window_did(full: bool) {
    act(|state| state.window_did(full));
}

pub fn window_failed() {
    act(Fullscreen::window_failed);
}

/// Asks the system for the change, which ignores it while a dialog or
/// another change is in its way: then it never begins.
fn change_window(full: bool, turn: u64) {
    let Some(window) = macos::window() else {
        window_failed();
        return;
    };
    if window.styleMask().contains(NSWindowStyleMask::FullScreen) == full {
        window_did(full);
        return;
    }
    later(BEGINS, move || act(|state| state.overdue(turn)));
    window.toggleFullScreen(None);
}

// ---- the cover ----

/// Whether the user sees `session`'s App, with no dialog over it.
fn in_front(session: &str) -> bool {
    let mtm = MainThreadMarker::new().expect("on the main thread");
    // A test's app is never active: it would take the user's keyboard.
    let active = cfg!(test) || NSApplication::sharedApplication(mtm).isActive();
    macos_apps::is_seen(session)
        && active
        && macos::window().is_some_and(|window| window.attachedSheet().is_none())
}

/// Whether the user presses buttons in a way no host sees.
fn reader_runs() -> bool {
    let workspace = NSWorkspace::sharedWorkspace();
    workspace.isVoiceOverEnabled() || workspace.isSwitchControlEnabled()
}

/// The view that has the keyboard in `window`, if it is in `view`.
fn focus_in(window: &NSWindow, view: &NSView) -> Option<Retained<NSResponder>> {
    window.firstResponder().filter(|focus| {
        focus
            .downcast_ref::<NSView>()
            .is_some_and(|focus| focus.isDescendantOf(view))
    })
}

fn cover(session: String) {
    let (Some(view), Some(window)) = (macos_apps::view_of(&session), macos::window()) else {
        return;
    };
    let Some(base) = window.contentView() else {
        return;
    };
    // The view loses the keyboard as it moves.
    let focus = focus_in(&window, &view);
    let hidden: Vec<_> = base
        .subviews()
        .iter()
        .filter(|view| !view.isHidden())
        .collect();
    view.setFrame(base.bounds());
    base.addSubview(&view);
    for ui in &hidden {
        ui.setHidden(true);
    }
    window.makeFirstResponder(Some(focus.as_deref().unwrap_or(&view)));
    COVER.set(Some(Cover {
        session,
        view,
        hidden,
        note: None,
    }));
    macos_apps::covered(true);
}

fn uncover() {
    let Some(cover) = COVER.take() else { return };
    let focus = macos::window().and_then(|window| {
        let focus = focus_in(&window, &cover.view)?;
        Some((window, focus))
    });
    if let Some(note) = cover.note {
        note.removeFromSuperview();
    }
    for ui in &cover.hidden {
        ui.setHidden(false);
    }
    macos_apps::back_in_place(&cover.session, &cover.view);
    if let Some((window, focus)) = focus
        && cover.view.window().as_ref() == Some(&window)
    {
        window.makeFirstResponder(Some(&focus));
    }
    macos_apps::covered(false);
}

define_class!(
    /// The host's words over the App: pressed, the App is.
    #[unsafe(super(NSVisualEffectView))]
    #[thread_kind = MainThreadOnly]
    #[name = "HatchFullscreenNote"]
    struct Note;

    impl Note {
        #[unsafe(method_id(hitTest:))]
        fn hit_test(&self, _at: NSPoint) -> Option<Retained<NSView>> {
            None
        }
    }
);

/// Names the App and the way out, for a few seconds on each entry.
fn say_how_to_leave() {
    let Some((session, view)) = covering() else {
        return;
    };
    let words = note(&macos_apps::name_of(&session));
    let shown = draw_note(&words, &view);
    announce(&words);
    let this = Retained::as_ptr(&shown) as usize;
    COVER.with_borrow_mut(|cover| {
        if let Some(cover) = cover {
            cover.note = Some(shown);
        }
    });
    later(NOTE, move || {
        COVER.with_borrow_mut(|cover| {
            // One of a later entry stays its own time.
            let note = cover.as_mut().and_then(|cover| {
                cover
                    .note
                    .take_if(|note| Retained::as_ptr(note) as usize == this)
            });
            if let Some(note) = note {
                note.removeFromSuperview();
            }
        });
    });
}

fn draw_note(words: &str, over: &NSView) -> Retained<Note> {
    const BESIDE: NSSize = NSSize::new(16.0, 9.0);
    const TOP: f64 = 28.0;
    let mtm = MainThreadMarker::new().expect("on the main thread");
    let text = NSTextField::labelWithString(&NSString::from_str(words), mtm);
    text.setFont(Some(&NSFont::systemFontOfSize(13.0)));
    text.sizeToFit();
    let (bounds, words) = (over.frame(), text.frame().size);
    let size = NSSize::new(
        words.width + 2.0 * BESIDE.width,
        words.height + 2.0 * BESIDE.height,
    );
    text.setFrameOrigin(NSPoint::new(BESIDE.width, BESIDE.height));
    let at = NSPoint::new(
        ((bounds.size.width - size.width) / 2.0).round(),
        bounds.size.height - size.height - TOP,
    );
    let this = Note::alloc(mtm).set_ivars(());
    // SAFETY: NSView's designated initializer.
    let shown: Retained<Note> =
        unsafe { msg_send![super(this), initWithFrame: NSRect::new(at, size)] };
    shown.setMaterial(NSVisualEffectMaterial::HUDWindow);
    shown.setState(NSVisualEffectState::Active);
    shown.setAutoresizingMask(
        NSAutoresizingMaskOptions::ViewMinXMargin
            | NSAutoresizingMaskOptions::ViewMaxXMargin
            | NSAutoresizingMaskOptions::ViewMinYMargin,
    );
    shown.setWantsLayer(true);
    if let Some(layer) = shown.layer() {
        layer.setCornerRadius(size.height / 2.0);
        layer.setMasksToBounds(true);
    }
    shown.addSubview(&text);
    // SAFETY: AppKit's superview, read on the main thread.
    if let Some(base) = unsafe { over.superview() } {
        base.addSubview(&shown);
    }
    shown
}

/// Has a screen reader say `words`.
fn announce(words: &str) {
    let Some(window) = macos::window() else {
        return;
    };
    let words = NSString::from_str(words);
    let priority = NSNumber::new_isize(NSAccessibilityPriorityLevel::High.0);
    // SAFETY: AppKit's constants, and the values their keys take.
    unsafe {
        let said = NSDictionary::<NSString, AnyObject>::from_slices(
            &[NSAccessibilityAnnouncementKey, NSAccessibilityPriorityKey],
            &[&**words as &AnyObject, &**priority as &AnyObject],
        );
        NSAccessibilityPostNotificationWithUserInfo(
            &window,
            NSAccessibilityAnnouncementRequestedNotification,
            Some(&said),
        );
    }
}

// ---- what the user does ----

define_class!(
    /// The app: it sees every event before anything else in it does, event
    /// monitors too.
    #[unsafe(super(NSApplication))]
    #[thread_kind = MainThreadOnly]
    #[name = "HatchApplication"]
    pub struct HatchApplication;

    unsafe impl NSObjectProtocol for HatchApplication {}

    impl HatchApplication {
        #[unsafe(method(sendEvent:))]
        fn send_event(&self, event: &NSEvent) {
            if !takes(event) {
                #[cfg(test)]
                tests::HEARD.set(tests::HEARD.get() + 1);
                // SAFETY: NSApplication's own handling.
                let _: () = unsafe { msg_send![super(self), sendEvent: event] };
            }
        }
    }
);

/// The app, of this class if this is the first call for it in the process.
pub fn application(mtm: MainThreadMarker) -> Retained<NSApplication> {
    let _ = mtm;
    // SAFETY: NSApplication's documented class method, which makes the app of
    // the class it is sent to.
    unsafe {
        msg_send![
            <HatchApplication as nsh_platform_macos::objc2::ClassType>::class(),
            sharedApplication
        ]
    }
}

/// Whether nobody else hears of `event`; an App touched is noted.
fn takes(event: &NSEvent) -> bool {
    const ESC: u16 = 53;
    let kind = event.r#type();
    match kind {
        NSEventType::KeyDown | NSEventType::KeyUp if event.keyCode() == ESC => {
            if kind == NSEventType::KeyUp {
                return STATE.with_borrow_mut(Fullscreen::esc_up);
            }
            let Some(window) = window_of(event) else {
                return false;
            };
            let mut taken = false;
            let spoken_for = macos::asks() || composes(&window);
            act(|state| {
                let (takes, todo) = state.esc_down(event.isARepeat(), spoken_for, Instant::now());
                taken = takes;
                todo
            });
            taken
        }
        NSEventType::KeyDown => {
            if !event.isARepeat() && !is_shortcut(event) {
                touched(focused(event));
            }
            keep_keyboard();
            false
        }
        NSEventType::LeftMouseDown
        | NSEventType::LeftMouseUp
        | NSEventType::RightMouseDown
        | NSEventType::RightMouseUp
        | NSEventType::OtherMouseDown
        | NSEventType::OtherMouseUp => {
            touched(under(event));
            false
        }
        _ => false,
    }
}

fn touched(session: Option<String>) {
    if let Some(session) = session {
        STATE.with_borrow_mut(|state| state.touched(&session, Instant::now()));
    }
}

/// The window `event` is for: the main one, or one of the App's over it (a
/// dialog, a popover).
fn window_of(event: &NSEvent) -> Option<Retained<NSWindow>> {
    let mtm = MainThreadMarker::new()?;
    let (window, main) = (event.window(mtm)?, macos::window()?);
    let over = |window: &NSWindow| {
        let parent = window.sheetParent().or_else(|| window.parentWindow());
        parent.is_some_and(|parent| parent == main)
    };
    (window == main || over(&window)).then_some(window)
}

/// Whether the input method has text in `window` that is not entered yet:
/// Esc gives that up first.
fn composes(window: &NSWindow) -> bool {
    window.firstResponder().is_some_and(|focus| {
        // SAFETY: NSTextInputClient's own, asked only of one that has it.
        focus.respondsToSelector(sel!(hasMarkedText)) && unsafe { msg_send![&focus, hasMarkedText] }
    })
}

/// The App that has the keyboard, for an event in the main window or over
/// it, but for the host's own dialog.
fn focused(event: &NSEvent) -> Option<String> {
    window_of(event)?;
    (!macos::asks()).then(focus)?
}

fn focus() -> Option<String> {
    let focus = macos::window()?.firstResponder()?;
    macos_apps::session_at(focus.downcast_ref::<NSView>()?)
}

/// The App under the pointer.
fn under(event: &NSEvent) -> Option<String> {
    let window = window_of(event)?;
    if Some(&window) != macos::window().as_ref() {
        return focused(event);
    }
    let base = window.contentView()?;
    // SAFETY: AppKit's superview, read on the main thread.
    let parent = unsafe { base.superview() }?;
    let at = parent.convertPoint_fromView(event.locationInWindow(), None);
    macos_apps::session_at(&*base.hitTest(at)?)
}

/// Whether the menu bar takes this key.
fn is_shortcut(event: &NSEvent) -> bool {
    fn has(menu: &NSMenu, key: &str, held: NSEventModifierFlags) -> bool {
        menu.itemArray().iter().any(|item| {
            let takes = item.keyEquivalent().to_string();
            !takes.is_empty() && takes == key && item.keyEquivalentModifierMask() == held
                || item.submenu().is_some_and(|menu| has(&menu, key, held))
        })
    }
    let keys = NSEventModifierFlags::Command
        | NSEventModifierFlags::Control
        | NSEventModifierFlags::Option
        | NSEventModifierFlags::Shift;
    let held = event.modifierFlags() & keys;
    if !held.contains(NSEventModifierFlags::Command) {
        return false;
    }
    let mtm = MainThreadMarker::new().expect("on the main thread");
    let key = event.charactersIgnoringModifiers();
    let key = key.map(|key| key.to_string().to_lowercase());
    NSApplication::sharedApplication(mtm)
        .mainMenu()
        .is_some_and(|menu| key.is_some_and(|key| has(&menu, &key, held)))
}

/// Without a view that has the keyboard, the platform UI under the App would
/// take its keys.
fn keep_keyboard() {
    let (Some((_, view)), Some(window)) = (covering(), macos::window()) else {
        return;
    };
    let nobody = window
        .firstResponder()
        .is_none_or(|focus| focus.downcast_ref::<NSWindow>().is_some());
    if nobody {
        window.makeFirstResponder(Some(&view));
    }
}

/// Listens for choices in the menus Apps open, whose presses AppKit keeps to
/// itself: each is a touch. The menu bar's, and the host's own, are not.
pub fn listen(mtm: MainThreadMarker) {
    let app = NSApplication::sharedApplication(mtm);
    let chosen = RcBlock::new(move |chosen: NonNull<NSNotification>| {
        // SAFETY: the notification the center hands over, and the menu item
        // it names.
        let (menu, item) = unsafe {
            let chosen = chosen.as_ref();
            let info = chosen.userInfo();
            let item = info.and_then(|info| info.objectForKey(&*NSString::from_str("MenuItem")));
            (chosen.object(), item)
        };
        let (Some(menu), Some(item)) = (
            menu.and_then(|menu| menu.downcast::<NSMenu>().ok()),
            item.and_then(|item| item.downcast::<NSMenuItem>().ok()),
        ) else {
            return;
        };
        let mut top = menu;
        // SAFETY: AppKit's supermenu, read on the main thread.
        while let Some(over) = unsafe { top.supermenu() } {
            top = over;
        }
        let host = item
            .action()
            .is_some_and(|action| action.name().to_bytes().starts_with(b"hatch"));
        if !host && app.mainMenu().as_ref() != Some(&top) {
            touched(focus());
        }
    });
    // SAFETY: the block takes the notification and keeps only the app. It
    // listens until the process ends.
    let _observer = unsafe {
        NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
            Some(NSMenuDidSendActionNotification),
            None,
            None,
            &chosen,
        )
    };
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use crate::paths::Paths;
    use crate::shell::{DesktopHost, DesktopShell};
    use hatch_desktop_core::apps::fullscreen::Refused;
    use hatch_desktop_core::apps::sessions::Runner;
    use hatch_desktop_core::host::{Host, HostInfo, Question};
    use hatch_desktop_core::instance::Instances;
    use hatch_desktop_core::store::{InstanceStore, MemoryCredentials};
    use nsh_engine::{Bundle, HostChannel};
    use nsh_platform_apple::headless;
    use nsh_platform_macos::objc2::class;
    use nsh_platform_macos::objc2_app_kit::{
        NSApplicationActivationPolicy, NSBackingStoreType, NSEventType as Kind,
    };
    use nsh_platform_macos::{AppOptions, AppView};
    use std::cell::Cell;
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

    fn host(root: &std::path::Path, runtime: &tokio::runtime::Runtime) -> Arc<DesktopHost> {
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
    }

    /// An engine that runs `code`, and what it said.
    struct Runs {
        view: Rc<AppView>,
        channel: HostChannel,
        said: Arc<Mutex<Vec<String>>>,
    }

    impl Runs {
        fn new(mtm: MainThreadMarker, id: &str) -> Self {
            let (channel, said) = (HostChannel::new(), Arc::new(Mutex::new(Vec::new())));
            let heard = said.clone();
            channel.handle("said", move |call| {
                let what = call.data().as_str().unwrap_or_default().to_owned();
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
            }
        }

        fn load(&self, id: &str, code: &str) {
            let may = json!({ "host": ["said"] });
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
            let text = NSString::from_str(text);
            let event = NSEvent::keyEventWithType_location_modifierFlags_timestamp_windowNumber_context_characters_charactersIgnoringModifiers_isARepeat_keyCode(
                kind, NSPoint::ZERO, NSEventModifierFlags::empty(), 0.0, self.window.windowNumber(),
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

        fn press(&self, x: f64, y: f64) {
            for kind in [Kind::LeftMouseDown, Kind::LeftMouseUp] {
                let event = NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
                    kind, NSPoint::new(x, y), NSEventModifierFlags::empty(), 0.0,
                    self.window.windowNumber(), None, 0, 1, 1.0,
                );
                self.app.sendEvent(&event.unwrap());
            }
        }

        fn is_full(&self) -> bool {
            self.window
                .styleMask()
                .contains(NSWindowStyleMask::FullScreen)
        }

        /// Full screen, after a press in the App.
        fn fill(&self) {
            self.press(300.0, 170.0);
            wait("focus", || focus_in(&self.window, &self.view).is_some());
            let focus = focus_in(&self.window, &self.view);
            self.enter();
            assert_eq!(self.answer(), Ok(()));
            self.covers();
            assert_eq!(focus_in(&self.window, &self.view), focus);
            assert!(self.is_full());
        }

        fn covers(&self) {
            let base = self.window.contentView().unwrap();
            assert_eq!(unsafe { self.view.superview() }, Some(base.clone()));
            assert_eq!(self.view.frame(), base.bounds());
            assert!(self.root.isHidden());
            assert!(!self.view.isHiddenOrHasHiddenAncestor());
            assert!(focus_in(&self.window, &self.view).is_some());
        }

        /// The App is back in its place, and the window follows.
        fn is_back(&self) {
            let place = macos_apps::tests::place("v1").unwrap();
            assert!(place.isDescendantOf(&self.root));
            assert_eq!(unsafe { self.view.superview() }, Some(place.clone()));
            assert_eq!(self.view.frame(), place.bounds());
            assert!(!self.root.isHidden());
            assert!(covering().is_none());
            wait("window of its own", || !self.is_full());
            // The platform UI lays itself out again.
            run(0.2);
        }
    }

    /// The app is one nobody sees: its windows lie below the desktop picture
    /// and it is never active (`nsh_platform_apple::headless`).
    pub fn an_app_is_full_screen(mtm: MainThreadMarker) {
        headless::enable(mtm);
        let app = application(mtm);
        app.setActivationPolicy(NSApplicationActivationPolicy::Prohibited);
        app.finishLaunching();

        let dir = tempfile::tempdir().unwrap();
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let host = host(dir.path(), &runtime);
        let window = unsafe {
            NSWindow::initWithContentRect_styleMask_backing_defer(
                NSWindow::alloc(mtm),
                NSRect::new(NSPoint::new(100.0, 100.0), NSSize::new(600.0, 400.0)),
                NSWindowStyleMask::Titled
                    | NSWindowStyleMask::Resizable
                    | NSWindowStyleMask::Closable,
                NSBackingStoreType::Buffered,
                false,
            )
        };
        // SAFETY: the window is held until the process ends.
        unsafe { window.setReleasedWhenClosed(false) };
        assert!(window.level() < 0, "{}", window.level());
        // The platform UI has its header over the App's place.
        let ui = Runs::new(mtm, "com.example.outer");
        macos_apps::register_surface(&ui.view);
        let root = ui.view.view().subviews().firstObject().unwrap();
        let _delegate = macos::tests::show(mtm, host.clone(), window.clone(), ui.view.clone());
        window.orderFront(None);
        let notes = Runs::new(mtm, "com.example.notes");
        let view = notes.view.view();
        macos_apps::tests::add("s1", "Notes", &notes.view, &notes.channel, "v1");
        notes.load("com.example.notes", include_str!("macos_fullscreen/app.js"));
        ui.load("com.example.outer", include_str!("win_bench/outer.js"));
        notes.hears("started");
        wait("place", || macos_apps::is_seen("s1"));
        let screen = Screen {
            app,
            window,
            ui,
            root,
            notes,
            view,
            runner: macos_apps::apps_runner(&host).unwrap(),
            answers: Arc::default(),
        };
        run(0.5);
        screen.is_back();

        // Only after a touch, of the App and not of what is beside it.
        screen.press(300.0, 380.0);
        screen.ui.hears("header");
        screen.enter();
        assert_eq!(screen.answer(), Err(Refused::NeedsTouch));
        screen.fill();
        assert_eq!(macos_apps::tests::told(), ["covered true"]);
        screen.notes.hears("press");
        // The host says who fills the screen, for a while.
        let note = |screen: &Screen| {
            let base = screen.window.contentView().unwrap();
            base.subviews()
                .iter()
                .any(|view| view.downcast_ref::<Note>().is_some())
        };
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
        assert!(focus_in(&screen.window, &screen.view).is_some());
        assert_eq!(macos_apps::tests::told(), ["covered false"]);
        assert_eq!(screen.esc(), 3);
        // Not back in without another touch.
        screen.enter();
        assert_eq!(screen.answer(), Err(Refused::NeedsTouch));
        // The UI draws and takes presses again.
        screen.press(300.0, 380.0);
        screen.ui.hears("header");

        // The first Esc leaves with a dialog of the App's own open, too.
        screen.fill();
        screen.notes.channel.send("dialog", json!(true)).unwrap();
        run(0.5);
        screen.press(top.width / 2.0, top.height / 2.0);
        screen.notes.hears("dialog");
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
}
