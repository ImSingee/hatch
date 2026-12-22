//! AppKit: one window whose content is the running engine's view, the
//! standard menu bar, the Keychain, the links the system hands the app and
//! the session check on activation.

use crate::builtin;
use crate::shell::DesktopHost;
use block2::RcBlock;
use hatch_desktop_core::host::{Agreed, EngineStart, Question, Role};
use hatch_desktop_core::links;
use hatch_desktop_core::store::Credentials;
use nsh_engine::HostChannel;
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::{AnyObject, NSObject, ProtocolObject, Sel};
use nsh_platform_macos::objc2::{
    DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel,
};
use nsh_platform_macos::objc2_app_kit::{
    NSAlert, NSAlertFirstButtonReturn, NSApplication, NSApplicationActivationPolicy,
    NSApplicationDelegate, NSApplicationDidBecomeActiveNotification,
    NSApplicationWillTerminateNotification, NSBackingStoreType, NSEvent, NSEventModifierFlags,
    NSEventType, NSMenu, NSMenuItem, NSModalResponse, NSWindow, NSWindowStyleMask,
    NSWindowWillCloseNotification, NSWorkspace,
};
use nsh_platform_macos::objc2_foundation::{
    NSArray, NSBundle, NSNotification, NSNotificationCenter, NSObjectProtocol, NSPoint, NSRect,
    NSSize, NSString, NSURL,
};
use nsh_platform_macos::{AppOptions, AppView};
use std::cell::{Cell, RefCell};
use std::ffi::c_void;
use std::path::PathBuf;
use std::process::ExitCode;
use std::ptr::NonNull;
use std::rc::Rc;
use std::sync::Arc;
use std::sync::atomic::{AtomicU8, Ordering};

pub const NAME: &str = "macos";
/// The app bundle registers the scheme (`scripts/bundle-macos.sh`).
pub const LINKS: bool = true;

/// errSecItemNotFound.
const NOT_FOUND: i32 = -25300;

struct MainWindow {
    window: Retained<NSWindow>,
    engine: Option<Rc<AppView>>,
}

thread_local! {
    static WINDOW: RefCell<Option<MainWindow>> = const { RefCell::new(None) };
}

static EXIT_CODE: AtomicU8 = AtomicU8::new(0);

pub fn on_main(f: Box<dyn FnOnce() + Send>) {
    dispatch2::DispatchQueue::main().exec_async(f);
}

pub fn show_engine(start: EngineStart, channel: HostChannel, storage: PathBuf) {
    let mtm = MainThreadMarker::new().expect("engines start on the main thread");
    WINDOW.with_borrow_mut(|shown| {
        let Some(shown) = shown else { return };
        if let Some(old) = shown.engine.take() {
            old.stop();
        }
        let (bundle, assets) = builtin::engine_bundle(&start);
        let view = AppView::new(
            mtm,
            AppOptions {
                app_id: builtin::APP_ID.into(),
                title: "Hatch".into(),
                data_dir: Some(storage),
                host: channel,
                asset_base: assets.map(nsh_core::image::loader::AssetBase::Directory),
                ..AppOptions::default()
            },
        );
        // Only a signed-in engine shows App sessions.
        if matches!(start.role, Role::SignedIn { .. }) {
            super::macos_apps::register_surface(&view);
        }
        view.load(bundle.into());
        shown.window.setContentView(Some(&view.view()));
        shown.engine = Some(view);
    });
}

/// A binary outside an app bundle (`cargo run`): the released app is
/// always bundled.
pub fn development_run() -> bool {
    bundle_id().is_none()
}

/// The id of the app bundle the binary runs from; `None` for a bare binary
/// (`cargo run`).
pub fn bundle_id() -> Option<String> {
    NSBundle::mainBundle()
        .bundleIdentifier()
        .map(|id| id.to_string())
}

pub fn open_url(url: &str) -> bool {
    let Some(url) = NSURL::URLWithString(&NSString::from_str(url)) else {
        return false;
    };
    NSWorkspace::sharedWorkspace().openURL(&url)
}

/// A sheet on the window: one that shows already ends first.
pub fn ask(question: Question, answer: Agreed) {
    on_main(Box::new(move || {
        let mtm = MainThreadMarker::new().expect("on the main thread");
        let Some(window) = window() else {
            answer(false);
            return;
        };
        let alert = NSAlert::new(mtm);
        alert.setMessageText(&NSString::from_str(&question.title));
        alert.setInformativeText(&NSString::from_str(&question.message));
        match &question.accept {
            Some(accept) => {
                alert.addButtonWithTitle(&NSString::from_str(accept));
                // Escape answers a button of this title.
                alert.addButtonWithTitle(&NSString::from_str("Cancel"));
            }
            None => {
                alert.addButtonWithTitle(&NSString::from_str("OK"));
            }
        }
        // It never keeps Hatch from quitting.
        alert
            .window()
            .setPreventsApplicationTerminationWhenModal(false);
        let answer = Cell::new(Some(answer));
        let ended = RcBlock::new(move |response: NSModalResponse| {
            if let Some(answer) = answer.take() {
                answer(response == NSAlertFirstButtonReturn);
            }
        });
        alert.beginSheetModalForWindow_completionHandler(&window, Some(&ended));
    }));
}

fn window() -> Option<Retained<NSWindow>> {
    WINDOW.with_borrow(|shown| shown.as_ref().map(|shown| shown.window.clone()))
}

define_class!(
    /// The app's delegate: takes the `hatch:` links the system hands the
    /// app, the one that launched it before the first engine starts.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Arc<DesktopHost>]
    #[name = "HatchAppDelegate"]
    struct AppDelegate;

    unsafe impl NSObjectProtocol for AppDelegate {}

    unsafe impl NSApplicationDelegate for AppDelegate {
        #[unsafe(method(application:openURLs:))]
        fn open_urls(&self, _app: &NSApplication, urls: &NSArray<NSURL>) {
            // The system brings the app forward; a window in the Dock
            // stays there.
            if let Some(window) = window() {
                if window.isMiniaturized() {
                    window.deminiaturize(None);
                }
                window.makeKeyAndOrderFront(None);
            }
            for url in urls {
                if let Some(url) = url.absoluteString() {
                    self.ivars().open_link(&links::from_system(&url.to_string()));
                }
            }
        }
    }
);

impl AppDelegate {
    fn new(mtm: MainThreadMarker, host: Arc<DesktopHost>) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(host);
        // SAFETY: `NSObject`'s `init`.
        unsafe { msg_send![super(this), init] }
    }
}

pub fn quit(code: u8) {
    EXIT_CODE.store(code, Ordering::SeqCst);
    on_main(Box::new(|| {
        let mtm = MainThreadMarker::new().expect("on the main thread");
        let app = NSApplication::sharedApplication(mtm);
        app.stop(None);
        // `stop` takes effect after the next event: post one.
        if let Some(event) = NSEvent::otherEventWithType_location_modifierFlags_timestamp_windowNumber_context_subtype_data1_data2(
            NSEventType::ApplicationDefined,
            NSPoint::new(0.0, 0.0),
            NSEventModifierFlags::empty(),
            0.0,
            0,
            None,
            0,
            0,
            0,
        ) {
            app.postEvent_atStart(&event, true);
        }
    }));
}

pub fn fatal(message: &str) {
    eprintln!("Hatch cannot start: {message}");
}

/// The Keychain: one generic password per credential name
/// ([`hatch_desktop_core::store::credential`]) under `service`.
struct Keychain {
    service: String,
}

impl Credentials for Keychain {
    fn get(&self, name: &str) -> Result<Option<String>, String> {
        match security_framework::passwords::get_generic_password(&self.service, name) {
            Ok(bytes) => String::from_utf8(bytes)
                .map(Some)
                .map_err(|_| "the saved session is unreadable".to_owned()),
            Err(error) if error.code() == NOT_FOUND => Ok(None),
            Err(error) => Err(format!("Keychain: {error}")),
        }
    }

    fn set(&self, name: &str, token: &str) -> Result<(), String> {
        security_framework::passwords::set_generic_password(&self.service, name, token.as_bytes())
            .map_err(|error| format!("Keychain: {error}"))
    }

    fn delete(&self, name: &str) -> Result<(), String> {
        match security_framework::passwords::delete_generic_password(&self.service, name) {
            Ok(()) => Ok(()),
            Err(error) if error.code() == NOT_FOUND => Ok(()),
            Err(error) => Err(format!("Keychain: {error}")),
        }
    }
}

pub fn credentials(service: &str) -> Arc<dyn Credentials> {
    Arc::new(Keychain {
        service: service.to_owned(),
    })
}

fn item(
    mtm: MainThreadMarker,
    title: &str,
    action: Option<Sel>,
    key: &str,
) -> Retained<NSMenuItem> {
    // SAFETY: the actions are AppKit's standard responder actions, which
    // take the sender.
    unsafe {
        NSMenuItem::initWithTitle_action_keyEquivalent(
            NSMenuItem::alloc(mtm),
            &NSString::from_str(title),
            action,
            &NSString::from_str(key),
        )
    }
}

fn submenu(
    mtm: MainThreadMarker,
    bar: &NSMenu,
    title: &str,
    items: Vec<Retained<NSMenuItem>>,
) -> Retained<NSMenu> {
    let menu = NSMenu::initWithTitle(NSMenu::alloc(mtm), &NSString::from_str(title));
    for item in items {
        menu.addItem(&item);
    }
    let holder = item(mtm, title, None, "");
    holder.setSubmenu(Some(&menu));
    bar.addItem(&holder);
    menu
}

/// The menu bar: the app, editing (so text fields take the standard
/// shortcuts) and the window.
fn menu_bar(mtm: MainThreadMarker) -> (Retained<NSMenu>, Retained<NSMenu>) {
    let bar = NSMenu::initWithTitle(NSMenu::alloc(mtm), &NSString::from_str(""));
    let hide_others = item(mtm, "Hide Others", Some(sel!(hideOtherApplications:)), "h");
    hide_others
        .setKeyEquivalentModifierMask(NSEventModifierFlags::Option | NSEventModifierFlags::Command);
    submenu(
        mtm,
        &bar,
        "Hatch",
        vec![
            item(
                mtm,
                "About Hatch",
                Some(sel!(orderFrontStandardAboutPanel:)),
                "",
            ),
            NSMenuItem::separatorItem(mtm),
            item(mtm, "Hide Hatch", Some(sel!(hide:)), "h"),
            hide_others,
            item(mtm, "Show All", Some(sel!(unhideAllApplications:)), ""),
            NSMenuItem::separatorItem(mtm),
            item(mtm, "Quit Hatch", Some(sel!(terminate:)), "q"),
        ],
    );
    let redo = item(mtm, "Redo", Some(sel!(redo:)), "z");
    redo.setKeyEquivalentModifierMask(NSEventModifierFlags::Shift | NSEventModifierFlags::Command);
    submenu(
        mtm,
        &bar,
        "Edit",
        vec![
            item(mtm, "Undo", Some(sel!(undo:)), "z"),
            redo,
            NSMenuItem::separatorItem(mtm),
            item(mtm, "Cut", Some(sel!(cut:)), "x"),
            item(mtm, "Copy", Some(sel!(copy:)), "c"),
            item(mtm, "Paste", Some(sel!(paste:)), "v"),
            item(mtm, "Select All", Some(sel!(selectAll:)), "a"),
        ],
    );
    let window = submenu(
        mtm,
        &bar,
        "Window",
        vec![
            item(mtm, "Minimize", Some(sel!(performMiniaturize:)), "m"),
            item(mtm, "Zoom", Some(sel!(performZoom:)), ""),
            item(mtm, "Close", Some(sel!(performClose:)), "w"),
        ],
    );
    (bar, window)
}

fn main_window(mtm: MainThreadMarker) -> Retained<NSWindow> {
    let frame = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(1200.0, 800.0));
    // SAFETY: a plain titled window; it is kept (not released on close)
    // because the app holds it until it quits.
    let window = unsafe {
        NSWindow::initWithContentRect_styleMask_backing_defer(
            NSWindow::alloc(mtm),
            frame,
            NSWindowStyleMask::Titled
                | NSWindowStyleMask::Closable
                | NSWindowStyleMask::Miniaturizable
                | NSWindowStyleMask::Resizable,
            NSBackingStoreType::Buffered,
            false,
        )
    };
    unsafe { window.setReleasedWhenClosed(false) };
    window.setTitle(&NSString::from_str("Hatch"));
    window.setContentMinSize(NSSize::new(720.0, 520.0));
    window.center();
    // Where the person left it, from the last run.
    window.setFrameAutosaveName(&NSString::from_str("Hatch"));
    window
}

/// Sets the UI sets every engine serves (all of `nsh/base`), and names
/// what they offer: an instance's package that needs more is refused.
/// Called once, before the host starts.
pub fn host_profile() -> nsh_package::HostProfile {
    nsh_platform_macos::set_ui_sets(vec![nsh_base::registry()]);
    nsh_platform_macos::host_profile()
}

/// Stops what runs, once, however the app quits: the Apps, the platform
/// UI's engine, then what the app itself keeps (`ended`).
fn end(ended: &RefCell<Option<Box<dyn FnOnce()>>>) {
    let Some(ended) = ended.take() else { return };
    super::macos_apps::stop_all();
    let engine = WINDOW.with_borrow_mut(|shown| shown.as_mut().and_then(|s| s.engine.take()));
    if let Some(engine) = engine {
        engine.stop();
    }
    ended();
}

pub fn run(host: Arc<DesktopHost>, ended: Box<dyn FnOnce()>) -> ExitCode {
    let mtm = MainThreadMarker::new().expect("the app starts on the main thread");
    let app = NSApplication::sharedApplication(mtm);
    app.setActivationPolicy(NSApplicationActivationPolicy::Regular);
    let (bar, windows) = menu_bar(mtm);
    app.setMainMenu(Some(&bar));
    app.setWindowsMenu(Some(&windows));
    // The app does not keep its delegate: this does, until `run` returns.
    let delegate = AppDelegate::new(mtm, host.clone());
    app.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));

    let window = main_window(mtm);
    WINDOW.set(Some(MainWindow {
        window: window.clone(),
        engine: None,
    }));

    watch_network(host.clone());

    let center = NSNotificationCenter::defaultCenter();
    // Back in the foreground: check the session ("The session").
    let active = {
        let host = host.clone();
        RcBlock::new(move |_: NonNull<NSNotification>| host.foreground())
    };
    // The window closes: the app quits.
    let closed = RcBlock::new(|_: NonNull<NSNotification>| quit(0));
    // Quit from the menu, the Dock, or a log-out or shutdown: AppKit exits
    // the process after this and `app.run()` never returns, so everything
    // ends here.
    let ended = Rc::new(RefCell::new(Some(ended)));
    let terminating = {
        let ended = ended.clone();
        RcBlock::new(move |_: NonNull<NSNotification>| end(&ended))
    };
    // SAFETY: the blocks take the notification and keep only what they own.
    let observers = unsafe {
        [
            center.addObserverForName_object_queue_usingBlock(
                Some(NSApplicationDidBecomeActiveNotification),
                None,
                None,
                &active,
            ),
            center.addObserverForName_object_queue_usingBlock(
                Some(NSWindowWillCloseNotification),
                Some(&window),
                None,
                &closed,
            ),
            center.addObserverForName_object_queue_usingBlock(
                Some(NSApplicationWillTerminateNotification),
                None,
                None,
                &terminating,
            ),
        ]
    };

    window.makeKeyAndOrderFront(None);
    #[allow(deprecated)]
    app.activateIgnoringOtherApps(true);
    // The window first: the first engine waits on the Keychain, which may
    // ask the user.
    super::spawn_launch(&host);
    app.run();

    for observer in observers {
        // SAFETY: each was added to this center above.
        unsafe { center.removeObserver(AsRef::<AnyObject>::as_ref(&*observer)) };
    }
    end(&ended);
    app.setDelegate(None);
    ExitCode::from(EXIT_CODE.load(Ordering::SeqCst))
}

/// Nudges the package and trust checks when the network comes back
/// (Network.framework's path monitor). The monitor lives as long as the app.
fn watch_network(host: Arc<DesktopHost>) {
    #[link(name = "Network", kind = "framework")]
    unsafe extern "C" {
        fn nw_path_monitor_create() -> *mut c_void;
        fn nw_path_monitor_set_update_handler(
            monitor: *mut c_void,
            handler: &block2::Block<dyn Fn(*mut c_void)>,
        );
        fn nw_path_monitor_set_queue(monitor: *mut c_void, queue: *mut c_void);
        fn nw_path_monitor_start(monitor: *mut c_void);
        fn nw_path_get_status(path: *mut c_void) -> i32;
    }
    const SATISFIED: i32 = 1;
    // 0: no path seen yet; 1: none; 2: one that reaches the network.
    let last = AtomicU8::new(0);
    let handler = RcBlock::new(move |path: *mut c_void| {
        // SAFETY: the path the monitor hands its handler.
        let up = unsafe { nw_path_get_status(path) } == SATISFIED;
        let before = last.swap(if up { 2 } else { 1 }, Ordering::Relaxed);
        // The first path is the one the app started on.
        if up && before == 1 {
            host.network_changed();
        }
    });
    let queue = dispatch2::DispatchQueue::new("app.hatch.desktop.network", None);
    // SAFETY: a monitor of our own; Network copies the handler and retains
    // the queue. Neither is released: they serve until the app quits.
    unsafe {
        let monitor = nw_path_monitor_create();
        if monitor.is_null() {
            return;
        }
        nw_path_monitor_set_update_handler(monitor, &handler);
        nw_path_monitor_set_queue(
            monitor,
            dispatch2::DispatchRetained::as_ptr(&queue).as_ptr().cast(),
        );
        nw_path_monitor_start(monitor);
    }
    std::mem::forget(queue);
}
