//! AppKit: one window whose content is the running engine's view, the
//! standard menu bar, the Keychain, the links the system hands the app and
//! the session check on activation.

use super::{macos_fullscreen, macos_quiet};
use crate::builtin;
use crate::paths::Paths;
use crate::shell::DesktopHost;
use block2::RcBlock;
use hatch_desktop_core::apps::device_http::net;
use hatch_desktop_core::ground::Ground;
use hatch_desktop_core::host::{Agreed, EngineStart, MenuCommand, Question, Role};
use hatch_desktop_core::links;
use hatch_desktop_core::standalone::StandaloneApp;
use hatch_desktop_core::store::Credentials;
use hatch_desktop_core::updates::App;
use nsh_engine::HostChannel;
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::{AnyObject, NSObject, ProtocolObject, Sel};
use nsh_platform_macos::objc2::{
    DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel,
};
use nsh_platform_macos::objc2_app_kit::{
    NSAlert, NSAlertFirstButtonReturn, NSAppearance, NSAppearanceCustomization,
    NSAppearanceNameAqua, NSAppearanceNameDarkAqua, NSApplication, NSApplicationActivationPolicy,
    NSApplicationDelegate, NSApplicationDidBecomeActiveNotification,
    NSApplicationWillTerminateNotification, NSBackingStoreType, NSColor, NSControlStateValueOff,
    NSControlStateValueOn, NSEvent, NSEventModifierFlags, NSEventType, NSMenu, NSMenuItem,
    NSModalResponse, NSPasteboard, NSPasteboardTypeString, NSView, NSWindow, NSWindowDelegate,
    NSWindowOcclusionState, NSWindowStyleMask, NSWorkspace,
};
use nsh_platform_macos::objc2_foundation::{
    NSArray, NSBundle, NSNotification, NSNotificationCenter, NSObjectProtocol, NSPoint,
    NSProcessInfo, NSRect, NSSize, NSString, NSURL,
};
use nsh_platform_macos::{AppOptions, AppView};
use security_framework::item::{ItemClass, ItemSearchOptions, Reference, SearchResult};
use security_framework::os::macos::keychain_item::SecKeychainItem;
use std::cell::{Cell, RefCell};
use std::ffi::c_void;
use std::io::ErrorKind;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode, Stdio};
use std::ptr::NonNull;
use std::rc::Rc;
use std::sync::Arc;
use std::sync::atomic::{AtomicU8, Ordering};

pub const NAME: &str = "macos";
/// `15.2`, or `15.2.1`.
pub fn os_version() -> String {
    let version = NSProcessInfo::processInfo().operatingSystemVersion();
    let (major, minor) = (version.majorVersion, version.minorVersion);
    match version.patchVersion {
        0 => format!("{major}.{minor}"),
        patch => format!("{major}.{minor}.{patch}"),
    }
}

/// errSecItemNotFound.
const NOT_FOUND: i32 = -25300;

struct MainWindow {
    /// The app's name: Hatch's, or that of the App it is the application of.
    name: String,
    window: Retained<NSWindow>,
    engine: Option<Rc<AppView>>,
}

thread_local! {
    static WINDOW: RefCell<Option<MainWindow>> = const { RefCell::new(None) };
    /// The ground of the platform UI, which its view goes with.
    static CONTENT: Cell<Ground> = Cell::new(Ground::default());
    /// The window of the question the host asks ([`ask`]).
    static ASKS: RefCell<Option<Retained<NSWindow>>> = const { RefCell::new(None) };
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
                title: shown.name.clone(),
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
        draw_in(&view.view(), CONTENT.get());
        shown.window.setContentView(Some(&view.view()));
        shown.engine = Some(view);
    });
}

/// The title bar goes with the ground of the App that fills the window; what
/// the platform UI shows in it, its menus too, with its own.
pub fn show_ground(window: Ground, content: Ground) {
    CONTENT.set(content);
    if let Some(shown) = self::window() {
        draw_on(&shown, window);
        if let Some(view) = shown.contentView() {
            draw_in(&view, content);
        }
    }
}

/// What the system draws in `view` goes with `ground`: menus, the pages of
/// web Apps, selections.
pub(super) fn draw_in(view: &NSView, ground: Ground) {
    view.setAppearance(appearance(ground).as_deref());
}

fn appearance(ground: Ground) -> Option<Retained<NSAppearance>> {
    // SAFETY: immutable AppKit constants.
    let name = unsafe {
        if ground.dark {
            NSAppearanceNameDarkAqua
        } else {
            NSAppearanceNameAqua
        }
    };
    NSAppearance::appearanceNamed(name)
}

/// The title bar shows the window's own background, and its text follows the
/// ground, not the system's setting.
fn draw_on(window: &NSWindow, ground: Ground) {
    window.setAppearance(appearance(ground).as_deref());
    window.setTitlebarAppearsTransparent(true);
    let [red, green, blue] = ground.color.map(|channel| f64::from(channel) / 255.0);
    let color = NSColor::colorWithSRGBRed_green_blue_alpha(red, green, blue, 1.0);
    window.setBackgroundColor(Some(&color));
}

pub fn begin() {}

/// A link that launches the app comes to its delegate, as every other.
pub fn launch_link() -> Option<String> {
    None
}

/// A binary outside an app bundle (`cargo run`): the released app is
/// always bundled.
pub fn development_run() -> bool {
    bundle_id().is_none()
}

/// The app bundle the binary runs from; `None` for a bare binary.
pub fn installation() -> Option<App> {
    bundle_id()?;
    let bundle = NSBundle::mainBundle();
    let root = PathBuf::from(bundle.bundlePath().to_string());
    let executable = PathBuf::from(bundle.executablePath()?.to_string());
    if root.extension().is_none_or(|extension| extension != "app") {
        return None;
    }
    Some(App {
        root,
        executable,
        // An app bundle holds nothing else.
        replaceable: |_| Ok(()),
    })
}

/// As `nsh_core::restart::spawn_after_exit` does it, which starts only the
/// path this process ran from: an update may have given the app its own
/// name back.
pub fn start_again(executable: &Path) -> std::io::Result<()> {
    // <app>/Contents/MacOS/<executable>
    let app = executable.ancestors().nth(3).ok_or(ErrorKind::NotFound)?;
    // At most ten seconds, should this process hang as it exits.
    let wait = "i=0; while kill -0 \"$0\" 2>/dev/null && [ $i -lt 100 ]; \
                do sleep 0.1; i=$((i+1)); done; exec /usr/bin/open -n \"$@\"";
    Command::new("/bin/sh")
        .args(["-c", wait, &std::process::id().to_string()])
        .arg(app)
        .arg("--args")
        .args(std::env::args_os().skip(1))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        // A Ctrl+C meant for this process does not stop the wait.
        .process_group(0)
        .spawn()
        .map(drop)
}

/// The bundle of this app where it stays, and is the copy `paths` names:
/// `None` for one the system runs from a place of its own (App
/// Translocation), or with another profile's data. What the system keeps for
/// a bundle id is this one's alone.
pub(super) fn own_bundle(paths: &Paths) -> Option<PathBuf> {
    bundle_id().filter(|id| *id == paths.id())?;
    let place = NSBundle::mainBundle().bundlePath().to_string();
    (!place.contains("/AppTranslocation/")).then(|| place.into())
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

/// Puts `text` on the clipboard; whether it is there now.
pub fn copy(text: &str) -> bool {
    let clipboard = NSPasteboard::generalPasteboard();
    clipboard.clearContents();
    // SAFETY: AppKit's constant.
    let plain = unsafe { NSPasteboardTypeString };
    clipboard.setString_forType(&NSString::from_str(text), plain)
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
                let accept = alert.addButtonWithTitle(&NSString::from_str(accept));
                if question.sudden {
                    // Return, which it answers otherwise, may be meant for
                    // what the user is typing.
                    accept.setKeyEquivalent(&NSString::from_str(""));
                }
                let decline = question.decline.as_deref().unwrap_or("Cancel");
                let decline = alert.addButtonWithTitle(&NSString::from_str(decline));
                // Escape, which only a button named Cancel answers by itself.
                decline.setKeyEquivalent(&NSString::from_str("\u{1b}"));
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
        let own = alert.window();
        let ended = RcBlock::new(move |response: NSModalResponse| {
            // One asked meanwhile stays.
            ASKS.with_borrow_mut(|asks| asks.take_if(|asks| *asks == own));
            if let Some(answer) = answer.take() {
                answer(response == NSAlertFirstButtonReturn);
            }
        });
        ASKS.set(Some(alert.window()));
        alert.beginSheetModalForWindow_completionHandler(&window, Some(&ended));
    }));
}

/// Whether nothing is on `window`, and the user may see it.
pub(super) fn is_free(window: &NSWindow) -> bool {
    window.isVisible() && window.attachedSheet().is_none()
}

/// The host's question that shows now, for [`asks`].
pub(super) fn asked(window: Option<Retained<NSWindow>>) {
    ASKS.set(window);
}

/// Whether a question of the host is on the window.
pub(super) fn asks() -> bool {
    let shown = window().and_then(|window| window.attachedSheet());
    shown.is_some() && ASKS.with_borrow(|asks| *asks == shown)
}

/// Shows the window, wherever it was: closed, or in the Dock. Every way to
/// the window goes through here.
pub(super) fn show_window() {
    macos_quiet::appear();
    // Also while it leaves full screen to close.
    macos_fullscreen::keep_open();
    if let Some(window) = window() {
        if window.isMiniaturized() {
            window.deminiaturize(None);
        }
        window.makeKeyAndOrderFront(None);
    }
}

pub fn come_forward() {
    show_window();
    let mtm = MainThreadMarker::new().expect("on the main thread");
    #[allow(deprecated)]
    NSApplication::sharedApplication(mtm).activateIgnoringOtherApps(true);
}

pub(super) fn window() -> Option<Retained<NSWindow>> {
    WINDOW.with_borrow(|shown| shown.as_ref().map(|shown| shown.window.clone()))
}

/// Whether any of the window can be seen.
fn in_view(window: &NSWindow) -> bool {
    window
        .occlusionState()
        .contains(NSWindowOcclusionState::Visible)
}

struct AppIvars {
    host: Arc<DesktopHost>,
    /// The App this is the application of.
    app: Option<String>,
}

define_class!(
    /// The app's delegate: takes the `hatch:` links the system hands the
    /// app, the one that launched it before the first engine starts, what
    /// the menu asks for, and the window's closing.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = AppIvars]
    #[name = "HatchAppDelegate"]
    struct AppDelegate;

    unsafe impl NSObjectProtocol for AppDelegate {}

    impl AppDelegate {
        /// One of the menu's own items ([`COMMANDS`]).
        #[unsafe(method(hatchMenu:))]
        fn menu(&self, item: &NSMenuItem) {
            let Some((command, shows)) = COMMANDS.get(item.tag() as usize) else {
                return;
            };
            // What it shows is in the window, which may be closed.
            if *shows {
                show_window();
            }
            self.ivars().host.menu(*command);
        }

        #[unsafe(method(hatchWindow:))]
        fn show(&self, _item: &NSMenuItem) {
            show_window();
        }

        #[unsafe(method(hatchUpdate:))]
        fn update(&self, _item: &NSMenuItem) {
            // Its dialogs are on the window.
            show_window();
            self.ivars().host.update_pressed();
        }

        /// In the application of one App: its item in the system's menu bar.
        #[unsafe(method(hatchMenuBar:))]
        fn menu_bar(&self, _item: &NSMenuItem) {
            let AppIvars { host, app } = self.ivars();
            if let (Some(app), Some(shown)) = (app, host.own_menu_bar_item()) {
                host.set_menu_bar_item(app, !shown);
            }
        }

        /// The menu's own items need an instance, but for the one about
        /// updates, which says how far they are.
        #[unsafe(method(validateMenuItem:))]
        fn validate(&self, item: &NSMenuItem) -> bool {
            if item.action() == Some(sel!(hatchUpdate:)) {
                let update = self.ivars().host.update_item();
                if let Some(update) = &update {
                    item.setTitle(&NSString::from_str(&update.title));
                }
                update.is_some_and(|update| update.enabled)
            } else if item.action() == Some(sel!(hatchMenuBar:)) {
                let shown = self.ivars().host.own_menu_bar_item();
                item.setState(match shown {
                    Some(true) => NSControlStateValueOn,
                    _ => NSControlStateValueOff,
                });
                shown.is_some()
            } else {
                let ours = item.action() == Some(sel!(hatchMenu:));
                let command = COMMANDS.get(item.tag() as usize).filter(|_| ours);
                command.is_none_or(|(command, _)| self.ivars().host.takes(*command))
            }
        }
    }

    unsafe impl NSWindowDelegate for AppDelegate {
        /// The window closes and the app goes on: the Dock and the Window
        /// menu show it again.
        #[unsafe(method(windowShouldClose:))]
        fn should_close(&self, _window: &NSWindow) -> bool {
            macos_fullscreen::close();
            false
        }

        /// In view, or closed, in the Dock or covered whole.
        #[unsafe(method(windowDidChangeOcclusionState:))]
        fn view_changed(&self, _: &NSNotification) {
            if let Some(window) = window() {
                self.ivars().host.window_shown(in_view(&window));
            }
        }

        #[unsafe(method(windowWillEnterFullScreen:))]
        fn enters(&self, _: &NSNotification) {
            macos_fullscreen::window_will(true);
        }

        #[unsafe(method(windowDidEnterFullScreen:))]
        fn entered(&self, _: &NSNotification) {
            macos_fullscreen::window_did(true);
        }

        #[unsafe(method(windowWillExitFullScreen:))]
        fn exits(&self, _: &NSNotification) {
            macos_fullscreen::window_will(false);
        }

        #[unsafe(method(windowDidExitFullScreen:))]
        fn exited(&self, _: &NSNotification) {
            macos_fullscreen::window_did(false);
        }

        #[unsafe(method(windowDidFailToEnterFullScreen:))]
        fn did_not_enter(&self, _: &NSWindow) {
            macos_fullscreen::window_failed();
        }

        #[unsafe(method(windowDidFailToExitFullScreen:))]
        fn did_not_exit(&self, _: &NSWindow) {
            macos_fullscreen::window_failed();
        }
    }

    unsafe impl NSApplicationDelegate for AppDelegate {
        /// The Dock's icon was pressed.
        #[unsafe(method(applicationShouldHandleReopen:hasVisibleWindows:))]
        fn reopen(&self, _app: &NSApplication, _visible: bool) -> bool {
            show_window();
            false
        }

        #[unsafe(method(application:openURLs:))]
        fn open_urls(&self, _app: &NSApplication, urls: &NSArray<NSURL>) {
            // The system brings the app forward; a window in the Dock, or
            // closed, stays there.
            show_window();
            for url in urls {
                if let Some(url) = url.absoluteString() {
                    self.ivars().host.open_link(&links::from_system(&url.to_string()));
                }
            }
        }
    }
);

impl AppDelegate {
    fn new(mtm: MainThreadMarker, host: Arc<DesktopHost>, app: Option<String>) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(AppIvars { host, app });
        // SAFETY: `NSObject`'s `init`.
        unsafe { msg_send![super(this), init] }
    }
}

pub fn quit(code: u8) {
    EXIT_CODE.store(code, Ordering::SeqCst);
    on_main(Box::new(stop));
}

/// Ends the run loop, on its thread.
pub(super) fn stop() {
    let mtm = MainThreadMarker::new().expect("on the main thread");
    let app = NSApplication::sharedApplication(mtm);
    app.stop(None);
    // It takes effect after the next event: post one.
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
}

/// An app's own dialog: nobody sees what a bundled app prints.
pub fn fatal(message: &str) {
    eprintln!("Hatch cannot start: {message}");
    if macos_quiet::is_quiet() {
        // It shows nothing, and the shortcut says to open it.
        return super::macos_shortcuts::farewell();
    }
    let (Some(_), Some(mtm)) = (bundle_id(), MainThreadMarker::new()) else {
        return;
    };
    let app = NSApplication::sharedApplication(mtm);
    app.setActivationPolicy(NSApplicationActivationPolicy::Regular);
    let alert = NSAlert::new(mtm);
    alert.setMessageText(&NSString::from_str("This application can\u{2019}t start"));
    alert.setInformativeText(&NSString::from_str(message));
    #[allow(deprecated)]
    app.activateIgnoringOtherApps(true);
    alert.runModal();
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
        // A new item, which is this app's: changed, one that a Hatch signed
        // by another wrote stays theirs, and each read of it asks the user.
        self.delete(name)?;
        security_framework::passwords::set_generic_password(&self.service, name, token.as_bytes())
            .map_err(|error| format!("Keychain: {error}"))
    }

    fn delete(&self, name: &str) -> Result<(), String> {
        let delete =
            || match security_framework::passwords::delete_generic_password(&self.service, name) {
                Err(error) if error.code() != NOT_FOUND => Err(format!("Keychain: {error}")),
                _ => Ok(()),
            };
        delete().or_else(|_| {
            // `SecItemDelete` refuses an item that a Hatch signed by another
            // wrote; the item itself does not, and nobody is asked.
            for item in self.items(name) {
                item.delete();
            }
            delete()
        })
    }
}

impl Keychain {
    fn items(&self, name: &str) -> Vec<SecKeychainItem> {
        let mut search = ItemSearchOptions::new();
        search.class(ItemClass::generic_password());
        search.service(&self.service).account(name).load_refs(true);
        let found = search.search().unwrap_or_default().into_iter();
        found
            .filter_map(|it| match it {
                SearchResult::Ref(Reference::KeychainItem(item)) => Some(item),
                _ => None,
            })
            .collect()
    }
}

/// [`credentials`], for a process that never has the system ask the user:
/// what the system would ask about is refused.
pub fn silent_credentials(service: &str) -> Result<Arc<dyn Credentials>, String> {
    // For as long as the process runs.
    std::mem::forget(macos_quiet::silence_keychain()?);
    Ok(credentials(service))
}

pub fn credentials(service: &str) -> Arc<dyn Credentials> {
    Arc::new(Keychain {
        service: service.to_owned(),
    })
}

/// What the menu's own items do, by tag, and whether that shows in the
/// window.
const COMMANDS: [(MenuCommand, bool); 14] = [
    (MenuCommand::Desk, true),
    (MenuCommand::Agent, true),
    (MenuCommand::NewChat, true),
    (MenuCommand::Apps, true),
    (MenuCommand::Notifications, true),
    (MenuCommand::Settings, true),
    (MenuCommand::Back, true),
    (MenuCommand::OpenInBrowser, false),
    (MenuCommand::ToggleSidebar, true),
    (MenuCommand::OpenOnWeb, false),
    (MenuCommand::ChooseInstance, true),
    (MenuCommand::SignOut, true),
    (MenuCommand::Reload, true),
    (MenuCommand::ShowInHatch, false),
];

/// An item that does `command` on the instance shown.
fn command(
    mtm: MainThreadMarker,
    title: &str,
    command: MenuCommand,
    key: &str,
) -> Retained<NSMenuItem> {
    let item = item(mtm, title, Some(sel!(hatchMenu:)), key);
    let tag = COMMANDS.iter().position(|(c, _)| *c == command);
    item.setTag(tag.expect("every command has a tag") as isize);
    item
}

fn item(
    mtm: MainThreadMarker,
    title: &str,
    action: Option<Sel>,
    key: &str,
) -> Retained<NSMenuItem> {
    // SAFETY: the actions are AppKit's standard responder actions and the
    // app delegate's, which take the sender.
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

/// The menu bar: the app, the instance's sections, editing (so text fields
/// take the standard shortcuts) and the window. The app delegate answers
/// for the items of its own, at the end of the responder chain. Only an app
/// with `updates` has an item about them. The application `of` one App has
/// its name and none of what leads elsewhere in Hatch.
fn menu_bar(
    mtm: MainThreadMarker,
    of: Option<&StandaloneApp>,
    updates: bool,
) -> (Retained<NSMenu>, Retained<NSMenu>) {
    let name = name(of);
    let hatch = of.is_none();
    let bar = NSMenu::initWithTitle(NSMenu::alloc(mtm), &NSString::from_str(""));
    let hide_others = item(mtm, "Hide Others", Some(sel!(hideOtherApplications:)), "h");
    hide_others
        .setKeyEquivalentModifierMask(NSEventModifierFlags::Option | NSEventModifierFlags::Command);
    let services = item(mtm, "Services", None, "");
    let offered = NSMenu::initWithTitle(NSMenu::alloc(mtm), &NSString::from_str("Services"));
    services.setSubmenu(Some(&offered));
    NSApplication::sharedApplication(mtm).setServicesMenu(Some(&offered));
    let about = sel!(orderFrontStandardAboutPanel:);
    let mut app = vec![item(mtm, &format!("About {name}"), Some(about), "")];
    if updates {
        let title = "Check for Updates\u{2026}";
        app.push(item(mtm, title, Some(sel!(hatchUpdate:)), ""));
    }
    app.push(NSMenuItem::separatorItem(mtm));
    if hatch {
        app.extend([
            command(mtm, "Settings\u{2026}", MenuCommand::Settings, ","),
            NSMenuItem::separatorItem(mtm),
            command(
                mtm,
                "Switch Instance\u{2026}",
                MenuCommand::ChooseInstance,
                "",
            ),
        ]);
    } else {
        let title = "Show in Menu Bar";
        app.extend([
            item(mtm, title, Some(sel!(hatchMenuBar:)), ""),
            NSMenuItem::separatorItem(mtm),
        ]);
    }
    app.extend([
        command(mtm, "Sign Out\u{2026}", MenuCommand::SignOut, ""),
        NSMenuItem::separatorItem(mtm),
        services,
        NSMenuItem::separatorItem(mtm),
        item(mtm, &format!("Hide {name}"), Some(sel!(hide:)), "h"),
        hide_others,
        item(mtm, "Show All", Some(sel!(unhideAllApplications:)), ""),
        NSMenuItem::separatorItem(mtm),
        item(mtm, &format!("Quit {name}"), Some(sel!(terminate:)), "q"),
    ]);
    submenu(mtm, &bar, name, app);
    // The capital letter is Shift's.
    let in_browser = command(mtm, "Open in Browser", MenuCommand::OpenInBrowser, "O");
    let mut file = if hatch {
        vec![
            command(mtm, "New Chat\u{2026}", MenuCommand::NewChat, "n"),
            NSMenuItem::separatorItem(mtm),
            in_browser,
        ]
    } else {
        let in_hatch = command(mtm, "Show in Hatch", MenuCommand::ShowInHatch, "");
        vec![in_browser, in_hatch]
    };
    file.extend([
        NSMenuItem::separatorItem(mtm),
        item(mtm, "Close Window", Some(sel!(performClose:)), "w"),
    ]);
    submenu(mtm, &bar, "File", file);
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
    let full_screen = item(mtm, "Enter Full Screen", Some(sel!(toggleFullScreen:)), "f");
    full_screen.setKeyEquivalentModifierMask(
        NSEventModifierFlags::Control | NSEventModifierFlags::Command,
    );
    let first = if hatch {
        let sidebar = command(mtm, "Toggle Sidebar", MenuCommand::ToggleSidebar, "s");
        sidebar.setKeyEquivalentModifierMask(
            NSEventModifierFlags::Control | NSEventModifierFlags::Command,
        );
        sidebar
    } else {
        command(mtm, "Reload", MenuCommand::Reload, "r")
    };
    let view = vec![first, NSMenuItem::separatorItem(mtm), full_screen];
    submenu(mtm, &bar, "View", view);
    if hatch {
        submenu(
            mtm,
            &bar,
            "Go",
            vec![
                command(mtm, "Back", MenuCommand::Back, "["),
                NSMenuItem::separatorItem(mtm),
                command(mtm, "Desk", MenuCommand::Desk, "1"),
                command(mtm, "Agent", MenuCommand::Agent, "2"),
                command(mtm, "All Apps", MenuCommand::Apps, "3"),
                command(mtm, "Notifications", MenuCommand::Notifications, "4"),
            ],
        );
    }
    let window = submenu(
        mtm,
        &bar,
        "Window",
        vec![
            item(mtm, "Minimize", Some(sel!(performMiniaturize:)), "m"),
            item(mtm, "Zoom", Some(sel!(performZoom:)), ""),
            NSMenuItem::separatorItem(mtm),
            item(mtm, name, Some(sel!(hatchWindow:)), "0"),
        ],
    );
    if !hatch {
        return (bar, window);
    }
    let help = submenu(
        mtm,
        &bar,
        "Help",
        vec![command(
            mtm,
            "Open Hatch on the Web",
            MenuCommand::OpenOnWeb,
            "",
        )],
    );
    NSApplication::sharedApplication(mtm).setHelpMenu(Some(&help));
    (bar, window)
}

/// What the app is called: Hatch, or the App it is the application of.
fn name(of: Option<&StandaloneApp>) -> &str {
    of.map_or("Hatch", |app| &app.name)
}

fn main_window(mtm: MainThreadMarker, of: Option<&StandaloneApp>) -> Retained<NSWindow> {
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
    window.setTitle(&NSString::from_str(name(of)));
    // The Window menu has an item of its own for it, which also brings it
    // back once closed: AppKit would list the open window a second time.
    window.setExcludedFromWindowsMenu(true);
    // An App alone may be as narrow as on a phone.
    window.setContentMinSize(match of {
        None => NSSize::new(720.0, 520.0),
        Some(_) => NSSize::new(360.0, 400.0),
    });
    draw_on(&window, Ground::default());
    window.center();
    // Where the person left it, from the last run: in the preferences of
    // this bundle id, so each application has its own.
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
    super::macos_links::leave();
    super::macos_menu_bar::leave();
    super::macos_media::quit();
    super::macos_apps::stop_all();
    let engine = WINDOW.with_borrow_mut(|shown| shown.as_mut().and_then(|s| s.engine.take()));
    if let Some(engine) = engine {
        engine.stop();
    }
    ended();
}

pub fn run(
    host: Arc<DesktopHost>,
    of: Option<StandaloneApp>,
    ended: Box<dyn FnOnce()>,
) -> ExitCode {
    let mtm = MainThreadMarker::new().expect("the app starts on the main thread");
    let app = macos_fullscreen::application(mtm);
    let quiet = macos_quiet::is_quiet();
    app.setActivationPolicy(match quiet {
        true => NSApplicationActivationPolicy::Prohibited,
        false => NSApplicationActivationPolicy::Regular,
    });
    macos_fullscreen::listen(mtm);
    let (bar, windows) = menu_bar(mtm, of.as_ref(), host.update_item().is_some());
    app.setMainMenu(Some(&bar));
    app.setWindowsMenu(Some(&windows));
    // The app does not keep its delegate: this does, until `run` returns.
    let delegate = AppDelegate::new(mtm, host.clone(), of.as_ref().map(|app| app.id.clone()));
    app.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));

    let window = main_window(mtm, of.as_ref());
    WINDOW.set(Some(MainWindow {
        name: name(of.as_ref()).to_owned(),
        window: window.clone(),
        engine: None,
    }));

    window.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));

    watch_network(host.clone());
    {
        let host = host.clone();
        let data = host.shell().data().to_owned();
        super::macos_links::serve(&data, move |link| host.open_link(link));
    }
    // Before the app finishes launching: a press may be what started it.
    super::macos_notices::listen(host.clone());
    if of.is_none() {
        super::macos_menu_bar::listen(&host);
    }

    let center = NSNotificationCenter::defaultCenter();
    // Back in the foreground: check the session ("The session").
    let active = {
        let host = host.clone();
        RcBlock::new(move |_: NonNull<NSNotification>| host.foreground())
    };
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
                Some(NSApplicationWillTerminateNotification),
                None,
                None,
                &terminating,
            ),
        ]
    };

    if !quiet {
        window.makeKeyAndOrderFront(None);
    }
    // macOS tells of changes only, and there is none for a window that opens
    // behind others and stays there.
    host.window_shown(in_view(&window));
    if quiet {
        macos_quiet::start(&host);
    } else {
        #[allow(deprecated)]
        app.activateIgnoringOtherApps(true);
        // The window first: the first engine waits on the Keychain, which
        // may ask the user.
        super::spawn_launch(&host);
    }
    app.run();

    for observer in observers {
        // SAFETY: each was added to this center above.
        unsafe { center.removeObserver(AsRef::<AnyObject>::as_ref(&*observer)) };
    }
    end(&ended);
    window.setDelegate(None);
    app.setDelegate(None);
    ExitCode::from(EXIT_CODE.load(Ordering::SeqCst))
}

/// Tells the host of every change of the network, and has it check the
/// packages and the trust again when the network comes back
/// (Network.framework's path monitor), and which networks macOS says it is
/// in. Both are watched as long as the app runs.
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
    let watching = host.clone();
    if let Err(error) = net::watch(move || watching.path_changed(false)) {
        log::warn!("hatch: cannot watch which networks this device is in: {error}");
    }
    let handler = RcBlock::new(move |path: *mut c_void| {
        // SAFETY: the path the monitor hands its handler.
        let up = unsafe { nw_path_get_status(path) } == SATISFIED;
        let before = last.swap(if up { 2 } else { 1 }, Ordering::Relaxed);
        // The first path is the one the app started on.
        if before == 0 {
            return;
        }
        host.path_changed(!up);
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

#[cfg(test)]
pub(super) mod tests {
    use super::*;

    /// Whatever comes of a test, nothing stays in the user's keychain.
    struct Cleared(String);

    impl Drop for Cleared {
        fn drop(&mut self) {
            let delete = || {
                Command::new("/usr/bin/security")
                    .args(["delete-generic-password", "-s", &self.0])
                    .output()
            };
            // One of them at a time.
            while delete().is_ok_and(|it| it.status.success()) {}
        }
    }

    /// An item that a Hatch signed by another wrote cannot be read, stays
    /// theirs when it is changed, and is not deleted as one's own is.
    #[test]
    fn an_item_another_app_wrote_is_replaced() {
        let _silence = macos_quiet::silence_keychain().unwrap();
        // `security` would have the system ask for the password of a locked
        // keychain, and wait. This process is refused instead.
        let service = format!("app.hatch.desktop.test.{}", std::process::id());
        let probe = format!("{service}.probe");
        let open = security_framework::passwords::set_generic_password(&probe, "a", b"a");
        // errSecInteractionNotAllowed.
        if open.is_err_and(|it| it.code() == -25308) {
            eprintln!("skipped: the keychain is locked");
            return;
        }
        let _cleared = (Cleared(probe), Cleared(service.clone()));
        let theirs = || {
            let made = Command::new("/usr/bin/security")
                .args(["add-generic-password", "-s", &service, "-a", "a"])
                .args(["-w", "theirs"])
                .status();
            assert!(made.unwrap().success());
        };
        let keychain = Keychain {
            service: service.clone(),
        };
        theirs();
        let theirs_read = keychain.get("a").is_ok();
        let set = keychain.set("a", "ours");
        let read = keychain.get("a");
        let deleted = keychain.delete("a");
        theirs();
        let theirs_deleted = keychain.delete("a");
        let left = keychain.get("a");
        assert!(!theirs_read);
        assert_eq!((set, read), (Ok(()), Ok(Some("ours".into()))));
        assert_eq!((deleted, theirs_deleted), (Ok(()), Ok(())));
        assert_eq!(left, Ok(None));
    }

    /// Shows `window` as the main one, with `engine` for the platform UI's.
    /// The app keeps the delegate as long as the caller does.
    pub fn show(
        mtm: MainThreadMarker,
        host: Arc<DesktopHost>,
        window: Retained<NSWindow>,
        engine: Rc<AppView>,
    ) -> Retained<impl NSObjectProtocol> {
        let delegate = AppDelegate::new(mtm, host, None);
        window.setContentView(Some(&engine.view()));
        window.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        WINDOW.set(Some(MainWindow {
            name: "Hatch".into(),
            window,
            engine: Some(engine),
        }));
        delegate
    }

    /// Lets go of what [`show`] keeps, while the thread still has what the
    /// engine's end needs.
    pub fn forget() {
        WINDOW.take();
    }

    /// Whether the window has the platform UI.
    pub fn has_engine() -> bool {
        WINDOW.with_borrow(|shown| shown.as_ref().is_some_and(|it| it.engine.is_some()))
    }
}
