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
use nsh_platform_macos::objc2::{
    ClassType, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel,
};
use nsh_platform_macos::objc2_app_kit::{
    NSAccessibilityAnnouncementKey, NSAccessibilityAnnouncementRequestedNotification,
    NSAccessibilityPostNotificationWithUserInfo, NSAccessibilityPriorityKey,
    NSAccessibilityPriorityLevel, NSApplication, NSBackingStoreType, NSBezierPath, NSColor,
    NSEvent, NSEventType, NSFont, NSImage, NSMenu, NSMenuDidSendActionNotification, NSMenuItem,
    NSPanel, NSPopUpMenuWindowLevel, NSTextField, NSTextView, NSView, NSVisualEffectBlendingMode,
    NSVisualEffectMaterial, NSVisualEffectState, NSVisualEffectView, NSWindow,
    NSWindowCollectionBehavior, NSWindowOrderingMode, NSWindowStyleMask, NSWorkspace,
};
use nsh_platform_macos::objc2_foundation::{
    NSDictionary, NSNotification, NSNotificationCenter, NSNumber, NSPoint, NSRange, NSRect, NSSize,
    NSString,
};
use serde_json::json;
use std::cell::{Cell, RefCell};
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
    note: Option<Retained<NSPanel>>,
}

thread_local! {
    static STATE: RefCell<Fullscreen<Reply>> = RefCell::default();
    static COVER: RefCell<Option<Cover>> = const { RefCell::new(None) };
    /// How many times the user chose something in the menu bar.
    static MENU_BAR: Cell<u64> = const { Cell::new(0) };
    /// The mouse buttons that went down in an App and are not up yet.
    static PRESSED: RefCell<Vec<(isize, String)>> = const { RefCell::new(Vec::new()) };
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
    #[cfg(test)]
    let _telling = tests::Telling::begin();
    act(|state| state.window_did(full));
}

pub fn window_failed() {
    #[cfg(test)]
    let _telling = tests::Telling::begin();
    act(Fullscreen::window_failed);
}

/// Asks the system for the change, which ignores it while a dialog or
/// another change is in its way: then it never begins. It also ignores what
/// is asked while it says that the last change ended, so this asks on the
/// main queue's next turn.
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
    super::on_main(Box::new(move || {
        if STATE.with_borrow(|state| state.asks(turn))
            && let Some(window) = macos::window()
        {
            window.toggleFullScreen(None);
        }
    }));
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

/// What has the keyboard in a window.
#[derive(Debug, PartialEq)]
struct Focus {
    view: Retained<NSView>,
    /// What is selected in it, if it is a field of one line: its editor is
    /// the window's, and goes as the field moves.
    selected: Option<NSRange>,
}

impl Focus {
    /// The view that has the keyboard in `window`, if it is in `view`.
    fn find(window: &NSWindow, view: &NSView) -> Option<Self> {
        let focus = window.firstResponder()?;
        let field = focus.downcast_ref::<NSTextView>().and_then(|editor| {
            let field = editor.isFieldEditor().then(|| editor.delegate())??;
            let field = field.downcast::<NSView>().ok()?;
            Some((field, editor.selectedRange()))
        });
        let focus = match field {
            Some((view, selected)) => Self {
                view,
                selected: Some(selected),
            },
            None => Self {
                view: focus.downcast::<NSView>().ok()?,
                selected: None,
            },
        };
        focus.view.isDescendantOf(view).then_some(focus)
    }

    fn give_back(&self, window: &NSWindow) {
        window.makeFirstResponder(Some(&self.view));
        if let Some(selected) = self.selected
            && let Some(editor) = window.firstResponder()
            && let Some(editor) = editor.downcast_ref::<NSTextView>()
        {
            editor.setSelectedRange(selected);
        }
    }
}

fn cover(session: String) {
    let (Some(view), Some(window)) = (macos_apps::view_of(&session), macos::window()) else {
        return;
    };
    let Some(base) = window.contentView() else {
        return;
    };
    // The view loses the keyboard as it moves.
    let focus = Focus::find(&window, &view);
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
    match focus {
        Some(focus) => focus.give_back(&window),
        None => {
            window.makeFirstResponder(Some(&view));
        }
    }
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
        let focus = Focus::find(&window, &cover.view)?;
        Some((window, focus))
    });
    if let Some(note) = cover.note {
        take_away(&note);
    }
    for ui in &cover.hidden {
        ui.setHidden(false);
    }
    macos_apps::back_in_place(&cover.session, &cover.view);
    if let Some((window, focus)) = focus
        && cover.view.window().as_ref() == Some(&window)
    {
        focus.give_back(&window);
    }
    macos_apps::covered(false);
}

/// Names the App and the way out, for a few seconds on each entry.
fn say_how_to_leave() {
    let Some((session, view)) = covering() else {
        return;
    };
    let words = note(&macos_apps::name_of(&session));
    announce(&words);
    let Some(shown) = show_note(&words, &view) else {
        return;
    };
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
                take_away(&note);
            }
        });
    });
}

/// The words at the top of `over`, in a window of the host's own: the App's
/// popovers are windows too, and one of them could hide a view.
fn show_note(words: &str, over: &NSView) -> Option<Retained<NSPanel>> {
    const BESIDE: NSSize = NSSize::new(16.0, 9.0);
    const TOP: f64 = 28.0;
    let mtm = MainThreadMarker::new()?;
    let window = over.window()?;
    let text = NSTextField::labelWithString(&NSString::from_str(words), mtm);
    text.setFont(Some(&NSFont::systemFontOfSize(13.0)));
    text.sizeToFit();
    let words = text.frame().size;
    let size = NSSize::new(
        words.width + 2.0 * BESIDE.width,
        words.height + 2.0 * BESIDE.height,
    );
    text.setFrameOrigin(NSPoint::new(BESIDE.width, BESIDE.height));
    let app = window.convertRectToScreen(over.convertRect_toView(over.bounds(), None));
    let at = NSPoint::new(
        (app.origin.x + (app.size.width - size.width) / 2.0).round(),
        app.origin.y + app.size.height - size.height - TOP,
    );

    let back = NSVisualEffectView::initWithFrame(
        NSVisualEffectView::alloc(mtm),
        NSRect::new(NSPoint::ZERO, size),
    );
    back.setMaterial(NSVisualEffectMaterial::HUDWindow);
    // The App is another window, behind this one.
    back.setBlendingMode(NSVisualEffectBlendingMode::BehindWindow);
    back.setState(NSVisualEffectState::Active);
    back.setMaskImage(Some(&capsule(size)));
    back.addSubview(&text);

    let note = NSPanel::initWithContentRect_styleMask_backing_defer(
        NSPanel::alloc(mtm),
        NSRect::new(at, size),
        NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel,
        NSBackingStoreType::Buffered,
        false,
    );
    // SAFETY: the reference held here is the one that keeps it.
    unsafe { note.setReleasedWhenClosed(false) };
    note.setOpaque(false);
    note.setBackgroundColor(Some(&NSColor::clearColor()));
    note.setHasShadow(true);
    note.setHidesOnDeactivate(false);
    // Pressed, the App under it is.
    note.setIgnoresMouseEvents(true);
    note.setCollectionBehavior(
        NSWindowCollectionBehavior::FullScreenAuxiliary | NSWindowCollectionBehavior::Transient,
    );
    note.setContentView(Some(&back));
    // SAFETY: the note is a window of its own, in no other.
    unsafe { window.addChildWindow_ordered(&note, NSWindowOrderingMode::Above) };
    // Over the popovers and menus that open later, too.
    note.setLevel(NSPopUpMenuWindowLevel + 1);
    Some(note)
}

fn take_away(note: &NSPanel) {
    if let Some(window) = note.parentWindow() {
        window.removeChildWindow(note);
    }
    note.orderOut(None);
}

/// What shows of a view of this size whose ends are round.
fn capsule(size: NSSize) -> Retained<NSImage> {
    let draw = RcBlock::new(|rect: NSRect| {
        let round = rect.size.height / 2.0;
        NSColor::blackColor().set();
        NSBezierPath::bezierPathWithRoundedRect_xRadius_yRadius(rect, round, round).fill();
        true.into()
    });
    NSImage::imageWithSize_flipped_drawingHandler(size, false, &draw)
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
            if takes(event) {
                return;
            }
            #[cfg(test)]
            tests::HEARD.set(tests::HEARD.get() + 1);
            // A key counts unless the menu bar takes it, which only AppKit
            // knows: it matches a shortcut in ways of its own.
            let (typed, chosen) = (typed_in(event), MENU_BAR.get());
            // SAFETY: NSApplication's own handling.
            let _: () = unsafe { msg_send![super(self), sendEvent: event] };
            if MENU_BAR.get() == chosen {
                touched(typed);
            }
        }
    }
);

/// The app, of this class if this is the first call for it in the process.
pub fn application(mtm: MainThreadMarker) -> Retained<NSApplication> {
    let _ = mtm;
    // SAFETY: NSApplication's documented class method, which makes the app of
    // the class it is sent to.
    let app: Retained<NSApplication> =
        unsafe { msg_send![HatchApplication::class(), sharedApplication] };
    debug_assert!(
        app.isKindOfClass(HatchApplication::class()),
        "something made the app before, of another class: Esc would not leave full screen"
    );
    app
}

const ESC: u16 = 53;

/// Whether nobody else hears of `event`; an App touched is noted.
fn takes(event: &NSEvent) -> bool {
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
            keep_keyboard(event);
            false
        }
        NSEventType::LeftMouseDown | NSEventType::RightMouseDown | NSEventType::OtherMouseDown => {
            let app = under(event);
            PRESSED.with_borrow_mut(|pressed| {
                pressed.retain(|(button, _)| *button != event.buttonNumber());
                if let Some(app) = &app {
                    pressed.push((event.buttonNumber(), app.clone()));
                }
            });
            touched(app);
            false
        }
        // Whoever took the press takes this too, wherever the pointer is.
        NSEventType::LeftMouseUp | NSEventType::RightMouseUp | NSEventType::OtherMouseUp => {
            let app = PRESSED.with_borrow_mut(|pressed| {
                let button = event.buttonNumber();
                let at = pressed.iter().position(|(one, _)| *one == button)?;
                Some(pressed.swap_remove(at).1)
            });
            touched(app);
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
    let window = event.window(mtm)?;
    (Some(&window) == macos::window().as_ref() || is_over(&window)).then_some(window)
}

/// Whether `window` belongs to the main one.
fn is_over(window: &NSWindow) -> bool {
    let parent = window.sheetParent().or_else(|| window.parentWindow());
    parent.is_some() && parent == macos::window()
}

/// Whether the input method has text in `window` that is not entered yet:
/// Esc gives that up first.
fn composes(window: &NSWindow) -> bool {
    window.firstResponder().is_some_and(|focus| {
        // SAFETY: NSTextInputClient's own, asked only of one that has it.
        focus.respondsToSelector(sel!(hasMarkedText)) && unsafe { msg_send![&focus, hasMarkedText] }
    })
}

/// The App that has the keyboard in the window `event` is for, but for the
/// host's own dialog.
fn focused(event: &NSEvent) -> Option<String> {
    let window = window_of(event)?;
    (!macos::asks()).then(|| focus(&window))?
}

fn focus(window: &NSWindow) -> Option<String> {
    if Some(window) != macos::window().as_deref() {
        return macos_apps::session_of(window);
    }
    macos_apps::session_at(window.firstResponder()?.downcast_ref::<NSView>()?)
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

/// The App a key goes down in. Esc is no touch: pressed once more than it
/// takes to leave, it would let the App back in.
fn typed_in(event: &NSEvent) -> Option<String> {
    let down = event.r#type() == NSEventType::KeyDown && !event.isARepeat();
    (down && event.keyCode() != ESC).then(|| focused(event))?
}

/// Without a view that has the keyboard, the platform UI under the App would
/// take its keys. One in a popover of the App's keeps it.
fn keep_keyboard(event: &NSEvent) {
    let (Some((_, view)), Some(window)) = (covering(), macos::window()) else {
        return;
    };
    let mtm = MainThreadMarker::new().expect("on the main thread");
    if event.window(mtm).is_some_and(|its| its != window) {
        return;
    }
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
        if app.mainMenu().as_ref() == Some(&top) {
            MENU_BAR.set(MENU_BAR.get() + 1);
            return;
        }
        let host = item
            .action()
            .is_some_and(|action| action.name().to_bytes().starts_with(b"hatch"));
        if !host {
            let over = app.keyWindow().filter(|key| is_over(key));
            let window = over.or_else(macos::window);
            touched(window.and_then(|window| focus(&window)));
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
#[path = "macos_fullscreen/tests.rs"]
pub(super) mod tests;
