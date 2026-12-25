//! The Apps' items in the menu bar ([`hatch_desktop_core::menu_bar`]): one
//! `NSStatusItem` for each, made with AppKit directly. NSH's own tray is one
//! per process and comes with the whole application menu, so no App has it.
//!
//! An item stays the same object while it shows: the system keeps its place,
//! and a menu that is open takes the new rows.

use super::macos::{bundle_id, on_main, own_bundle};
use super::macos_login;
use crate::paths::Paths;
use crate::shell::DesktopHost;
use block2::RcBlock;
use hatch_desktop_core::host::MenuBar;
use hatch_desktop_core::menu_bar::{Claims, MenuBarItem, Press, Row, claim, spoken};
use hatch_desktop_core::standalone::{StandaloneApp, owner_of};
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::{AnyObject, NSObject, ProtocolObject};
use nsh_platform_macos::objc2::{
    AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel,
};
use nsh_platform_macos::objc2_app_kit::{
    NSAccessibility, NSCellImagePosition, NSControlStateValueOn, NSEvent, NSEventModifierFlags,
    NSImage, NSMenu, NSMenuItem, NSRunningApplication, NSStatusBar, NSStatusItem,
    NSStatusItemBehavior, NSVariableStatusItemLength, NSWorkspace, NSWorkspaceApplicationKey,
    NSWorkspaceDidActivateApplicationNotification, NSWorkspaceDidTerminateApplicationNotification,
};
use nsh_platform_macos::objc2_foundation::{
    NSActivityOptions, NSData, NSDistributedNotificationCenter, NSKeyValueObservingOptions,
    NSNotification, NSNotificationSuspensionBehavior, NSObjectNSKeyValueObserverRegistration,
    NSObjectProtocol, NSProcessInfo, NSSize, NSString,
};
use std::cell::{Cell, RefCell};
use std::fs::File;
use std::path::PathBuf;
use std::ptr::NonNull;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// The sides of an icon in the bar and in a menu, in points.
const BAR_ICON: f64 = 18.0;
const ROW_ICON: f64 = 16.0;
/// What becomes false when the user drags an item out of the bar, and when
/// the system takes the items of an app out that it does not allow there.
const VISIBLE: &str = "visible";
/// How long after Command was let go an item that goes was still dragged:
/// the system says so a moment after the user dropped it.
const LET_GO: Duration = Duration::from_secs(1);
/// How long after an item was asked to show its going is the system's answer.
const ANSWER: Duration = Duration::from_secs(3);

/// Where this copy keeps what the user hid, and what else it can do there.
/// `app` is the App it is the application of.
pub fn menu_bar(paths: &Paths, app: Option<&StandaloneApp>) -> Option<MenuBar> {
    let claims = app.and_then(|_| {
        let id = bundle_id()?;
        Some(Arc::new(Own {
            data: paths.root().to_owned(),
            owner: owner_of(&id)?.to_owned(),
            held: Arc::default(),
        }) as Arc<dyn Claims>)
    });
    // The system keeps one list for a bundle id: only the app that is it,
    // where it stays, may be on it. An application of one App never is.
    let place = own_bundle(paths).filter(|_| app.is_none());
    let login = place.and_then(|place| macos_login::login_item(&place));
    Some(MenuBar {
        hidden: paths.menu_bar_file(),
        claims,
        login,
    })
}

// ---- who draws an App's item ----

/// The application of one App, which takes its item from the Hatch `owner`.
struct Own {
    data: PathBuf,
    owner: String,
    held: Arc<Mutex<Option<File>>>,
}

impl Claims for Own {
    fn claim(&self, takes: bool) {
        let held = self.held.clone();
        let hold = move |file| *held.lock().unwrap_or_else(|e| e.into_inner()) = file;
        if takes {
            match claim(&self.data) {
                Ok(file) => hold(Some(file)),
                Err(why) => log::warn!("hatch: Hatch draws this menu bar item too: {why}"),
            }
            say_changed(&self.owner);
        } else {
            let owner = self.owner.clone();
            // After the drawing that was asked for before this.
            on_main(Box::new(move || {
                hold(None);
                say_changed(&owner);
            }));
        }
    }
}

/// What an application tells the Hatch `owner` when it takes or leaves its
/// item. Anyone may send it: it only has Hatch look at the locks.
fn changed(owner: &str) -> Retained<NSString> {
    NSString::from_str(&format!("{owner}.menu-bar"))
}

fn say_changed(owner: &str) {
    // SAFETY: a name alone.
    unsafe {
        NSDistributedNotificationCenter::defaultCenter()
            .postNotificationName_object_userInfo_deliverImmediately(
                &changed(owner),
                None,
                None,
                true,
            );
    }
}

struct WatchIvars {
    host: Arc<DesktopHost>,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[ivars = WatchIvars]
    #[name = "HatchMenuBarWatch"]
    struct Watch;

    unsafe impl NSObjectProtocol for Watch {}

    impl Watch {
        #[unsafe(method(changed:))]
        fn changed(&self, _: &NSNotification) {
            self.ivars().host.applications_changed();
        }
    }
);

/// In Hatch: hears of its applications' items from now on, for as long as it
/// runs.
pub(super) fn listen(host: &Arc<DesktopHost>) {
    let Some(own) = bundle_id() else { return };
    let watch = Watch::alloc().set_ivars(WatchIvars { host: host.clone() });
    // SAFETY: `NSObject`'s `init`.
    let watch: Retained<Watch> = unsafe { msg_send![super(watch), init] };
    // SAFETY: the observer answers the selector, and stays.
    unsafe {
        NSDistributedNotificationCenter::defaultCenter()
            .addObserver_selector_name_object_suspensionBehavior(
                &watch,
                sel!(changed:),
                Some(&changed(&own)),
                None,
                // Hatch is in the background when an application starts.
                NSNotificationSuspensionBehavior::DeliverImmediately,
            );
    }
    std::mem::forget(watch);
    // One that crashed, or was ended, says nothing.
    let host = host.clone();
    let ended = RcBlock::new(move |notification: NonNull<NSNotification>| {
        // SAFETY: the notification the center passes, whose user info has
        // the application under this key.
        let app = unsafe {
            notification.as_ref().userInfo().and_then(|info| {
                info.objectForKey(NSWorkspaceApplicationKey)?
                    .downcast::<NSRunningApplication>()
                    .ok()
            })
        };
        let id = app.and_then(|app| app.bundleIdentifier());
        if id.is_some_and(|id| owner_of(&id.to_string()) == Some(own.as_str())) {
            host.applications_changed();
            // The system may say so before the process let its lock go.
            let host = host.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(1));
                host.applications_changed();
            });
        }
    });
    // SAFETY: the block takes the notification and keeps only what it owns;
    // the center keeps it for as long as the app runs.
    let observer = unsafe {
        NSWorkspace::sharedWorkspace()
            .notificationCenter()
            .addObserverForName_object_queue_usingBlock(
                Some(NSWorkspaceDidTerminateApplicationNotification),
                None,
                None,
                &ended,
            )
    };
    std::mem::forget(observer);
}

// ---- drawing ----

struct Shown {
    item: MenuBarItem,
    status: Retained<NSStatusItem>,
    menu: Retained<NSMenu>,
    /// AppKit keeps neither a target nor an observer.
    target: Retained<Target>,
}

#[derive(Default)]
struct Bar {
    shown: Vec<Shown>,
    /// Held while an item shows: the system slows down an app without a
    /// window in view, and the items would be late.
    awake: Option<Retained<ProtocolObject<dyn NSObjectProtocol>>>,
    /// Hears when the user goes to another app, from the first item on.
    watching: bool,
}

thread_local! {
    static BAR: RefCell<Bar> = RefCell::default();
}

/// Whether an item that is not visible any more was dragged out by the user,
/// which they do with Command held. The system also takes items out: all of
/// an app's, when "Allow in Menu Bar" is turned off for it in System Settings
/// (macOS 26), and again whenever one asks to show meanwhile. The user hid
/// none of those. `let_go`: since a modifier key was last pressed or let go;
/// `asked`: since the item was asked to show.
fn dragged_out(command: bool, let_go: Duration, asked: Duration) -> bool {
    asked >= ANSWER && (command || let_go < LET_GO)
}

/// How long ago a modifier key was last pressed or let go, in any app.
fn since_modifiers() -> Duration {
    // `CGEventSource.h`, which needs no permission for it.
    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGEventSourceSecondsSinceLastEventType(state: i32, event: u32) -> f64;
    }
    const COMBINED_SESSION_STATE: i32 = 0;
    const FLAGS_CHANGED: u32 = 12;
    // SAFETY: the documented function, which takes any two of its numbers.
    let seconds =
        unsafe { CGEventSourceSecondsSinceLastEventType(COMBINED_SESSION_STATE, FLAGS_CHANGED) };
    Duration::try_from_secs_f64(seconds).unwrap_or(Duration::MAX)
}

struct TargetIvars {
    /// What the rows do, by tag.
    presses: RefCell<Vec<Press>>,
    /// When the item was last asked to show.
    asked: Cell<Instant>,
    pressed: Box<dyn Fn(Press)>,
}

define_class!(
    /// Hears what the user does with one item.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = TargetIvars]
    #[name = "HatchMenuBarTarget"]
    struct Target;

    unsafe impl NSObjectProtocol for Target {}

    impl Target {
        #[unsafe(method(hatchPress:))]
        fn press(&self, row: &NSMenuItem) {
            let ivars = self.ivars();
            let press = ivars.presses.borrow().get(row.tag() as usize).cloned();
            if let Some(press) = press {
                (ivars.pressed)(press);
            }
        }

        /// The item's [`VISIBLE`] changed.
        #[unsafe(method(observeValueForKeyPath:ofObject:change:context:))]
        fn moved(
            &self,
            _path: Option<&NSString>,
            status: Option<&AnyObject>,
            _change: Option<&AnyObject>,
            _context: *mut std::ffi::c_void,
        ) {
            let status = status.and_then(|it| it.downcast_ref::<NSStatusItem>());
            if status.is_none_or(|status| status.isVisible()) {
                return;
            }
            let command = NSEvent::modifierFlags_class().contains(NSEventModifierFlags::Command);
            let asked = self.ivars().asked.get().elapsed();
            if dragged_out(command, since_modifiers(), asked) {
                (self.ivars().pressed)(Press::Hide);
            } else {
                log::info!("hatch: the system took a menu bar item out");
            }
        }
    }
);

impl Target {
    fn new(mtm: MainThreadMarker, pressed: impl Fn(Press) + 'static) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(TargetIvars {
            presses: RefCell::default(),
            asked: Cell::new(Instant::now()),
            pressed: Box::new(pressed),
        });
        // SAFETY: `NSObject`'s `init`.
        unsafe { msg_send![super(this), init] }
    }
}

/// Draws `items` and no others. Any thread; the last call wins.
pub fn show_menu_bar(host: Arc<DesktopHost>, items: Vec<MenuBarItem>) {
    on_main(Box::new(move || {
        let mtm = MainThreadMarker::new().expect("on the main thread");
        BAR.with_borrow_mut(|bar| bar.show(mtm, &host, items));
    }));
}

/// The app ends. The items go with the process: one that is taken out first
/// loses its place.
pub(super) fn leave() {
    let bar = BAR.take();
    for shown in &bar.shown {
        shown.unwatch();
    }
    std::mem::forget(bar);
}

impl Bar {
    fn show(&mut self, mtm: MainThreadMarker, host: &Arc<DesktopHost>, items: Vec<MenuBarItem>) {
        let gone = |shown: &mut Shown| items.iter().all(|item| item.place != shown.item.place);
        for shown in self.shown.extract_if(.., gone) {
            shown.remove();
        }
        for item in items {
            let there = self.shown.iter_mut().find(|it| it.item.place == item.place);
            match there {
                Some(shown) => shown.change(mtm, item),
                None => self.shown.push(Shown::new(mtm, host, item)),
            }
        }
        self.stay_awake();
        if !self.shown.is_empty() && !std::mem::replace(&mut self.watching, true) {
            watch_apps();
        }
    }

    fn stay_awake(&mut self) {
        let process = NSProcessInfo::processInfo();
        match (self.shown.is_empty(), self.awake.take()) {
            (false, None) => {
                self.awake = Some(process.beginActivityWithOptions_reason(
                    NSActivityOptions::UserInitiatedAllowingIdleSystemSleep,
                    &NSString::from_str("Apps show in the menu bar"),
                ));
            }
            (false, awake) => self.awake = awake,
            // SAFETY: what `beginActivity` gave.
            (true, Some(awake)) => unsafe { process.endActivity(&awake) },
            (true, None) => {}
        }
    }
}

/// Has the items the system took out ask to show again whenever the user
/// goes to another app, as from System Settings, where they may have allowed
/// them again.
fn watch_apps() {
    let activated = RcBlock::new(|_: NonNull<NSNotification>| {
        // Not from within a drawing.
        on_main(Box::new(|| {
            BAR.with_borrow(|bar| bar.shown.iter().for_each(Shown::ask_again));
        }));
    });
    // SAFETY: the block takes the notification and keeps nothing; the center
    // keeps it for as long as the app runs.
    let observer = unsafe {
        NSWorkspace::sharedWorkspace()
            .notificationCenter()
            .addObserverForName_object_queue_usingBlock(
                Some(NSWorkspaceDidActivateApplicationNotification),
                None,
                None,
                &activated,
            )
    };
    std::mem::forget(observer);
}

impl Shown {
    fn new(mtm: MainThreadMarker, host: &Arc<DesktopHost>, item: MenuBarItem) -> Self {
        let status =
            NSStatusBar::systemStatusBar().statusItemWithLength(NSVariableStatusItemLength);
        status.setAutosaveName(Some(&NSString::from_str(&item.place)));
        // The system remembers that the user dragged it out, and they have
        // since asked for it again.
        status.setVisible(true);
        let (host, tag) = (host.clone(), item.tag.clone());
        let target = Target::new(mtm, move |press| host.menu_bar_pressed(&tag, press));
        let menu = NSMenu::new(mtm);
        fill(mtm, &menu, &item.menu, &target);
        status.setMenu(Some(&menu));
        let shown = Self {
            item,
            status,
            menu,
            target,
        };
        shown.draw(mtm);
        // SAFETY: the target answers it, and stays until `unwatch`.
        unsafe {
            shown.status.addObserver_forKeyPath_options_context(
                &shown.target,
                &NSString::from_str(VISIBLE),
                NSKeyValueObservingOptions::empty(),
                std::ptr::null_mut(),
            );
        }
        shown
    }

    /// Shows, if the system lets it, an item that it took out.
    fn ask_again(&self) {
        if !self.status.isVisible() {
            self.target.ivars().asked.set(Instant::now());
            self.status.setVisible(true);
        }
    }

    fn change(&mut self, mtm: MainThreadMarker, item: MenuBarItem) {
        let before = std::mem::replace(&mut self.item, item);
        if before.menu != self.item.menu {
            fill(mtm, &self.menu, &self.item.menu, &self.target);
        }
        self.draw(mtm);
    }

    /// All but the menu.
    fn draw(&self, mtm: MainThreadMarker) {
        let MenuBarItem {
            name, icon, text, ..
        } = &self.item;
        self.status.setBehavior(match self.item.hides {
            true => NSStatusItemBehavior::RemovalAllowed,
            false => NSStatusItemBehavior::empty(),
        });
        let Some(button) = self.status.button(mtm) else {
            return;
        };
        let image = icon.and_then(|path| picture(path, BAR_ICON));
        // One that could not be seen could not be pressed either.
        let title = match (&image, text.is_empty()) {
            (None, true) => name,
            _ => text,
        };
        button.setImage(image.as_deref());
        button.setImagePosition(match title.is_empty() {
            true => NSCellImagePosition::ImageOnly,
            false => NSCellImagePosition::ImageLeading,
        });
        button.setTitle(&NSString::from_str(title));
        button.setToolTip(Some(&NSString::from_str(name)));
        let said = spoken(name, text);
        button.setAccessibilityLabel(Some(&NSString::from_str(&said)));
    }

    fn remove(self) {
        // Taken out, it is not visible either: the user did not hide it.
        self.unwatch();
        self.menu.cancelTrackingWithoutAnimation();
        NSStatusBar::systemStatusBar().removeStatusItem(&self.status);
    }

    fn unwatch(&self) {
        // SAFETY: added in `new`, and removed once.
        unsafe {
            self.status
                .removeObserver_forKeyPath(&self.target, &NSString::from_str(VISIBLE));
        }
    }
}

/// Has `menu`, which may be open, show `rows`.
fn fill(mtm: MainThreadMarker, menu: &NSMenu, rows: &[Row], target: &Target) {
    let mut presses = Vec::new();
    menu.removeAllItems();
    add(mtm, menu, rows, target, &mut presses);
    target.ivars().presses.replace(presses);
}

fn add(
    mtm: MainThreadMarker,
    menu: &NSMenu,
    rows: &[Row],
    target: &Target,
    presses: &mut Vec<Press>,
) {
    // The rows say themselves which can be pressed.
    menu.setAutoenablesItems(false);
    for row in rows {
        let row = match row {
            Row::Divider => {
                menu.addItem(&NSMenuItem::separatorItem(mtm));
                continue;
            }
            Row::Item(row) => row,
        };
        let item = NSMenuItem::new(mtm);
        item.setTitle(&NSString::from_str(&row.label));
        item.setImage(row.icon.and_then(|path| picture(path, ROW_ICON)).as_deref());
        if row.checked {
            item.setState(NSControlStateValueOn);
        }
        item.setEnabled(row.press.is_some() || !row.children.is_empty());
        if let Some(press) = &row.press {
            item.setTag(presses.len() as isize);
            presses.push(press.clone());
            // SAFETY: the target answers the action, and lives as long as
            // the menu, in the item's `Shown`.
            unsafe {
                item.setTarget(Some(target));
                item.setAction(Some(sel!(hatchPress:)));
            }
        }
        if !row.children.is_empty() {
            let children = NSMenu::new(mtm);
            add(mtm, &children, &row.children, target, presses);
            item.setSubmenu(Some(&children));
        }
        menu.addItem(&item);
    }
}

/// The glance icon with the path `path`
/// ([`hatch_desktop_core::menu_bar::icon`]), `side` points wide, in whatever
/// colour is legible where it is.
fn picture(path: &str, side: f64) -> Option<Retained<NSImage>> {
    let svg = format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"24\" viewBox=\"0 0 24 24\" \
         fill=\"none\" stroke=\"#000\" stroke-width=\"2\" stroke-linecap=\"round\" \
         stroke-linejoin=\"round\"><path d=\"{path}\"/></svg>"
    );
    let data = NSData::with_bytes(svg.as_bytes());
    let image = NSImage::initWithData(NSImage::alloc(), &data).filter(|image| image.isValid())?;
    image.setSize(NSSize::new(side, side));
    image.setTemplate(true);
    Some(image)
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use hatch_desktop_core::menu_bar::{RowItem, icon};
    use nsh_platform_macos::objc2_app_kit::{NSApplication, NSBitmapImageRep};
    use std::rc::Rc;

    #[test]
    fn a_press_does_what_its_row_says() {
        super::super::macos_main_thread::run("a menu is pressed");
    }

    /// Without an item in the bar: a test shows nothing there.
    pub fn a_menu_is_pressed(mtm: MainThreadMarker) {
        // What a menu sends its actions through.
        NSApplication::sharedApplication(mtm);
        let pressed = Rc::new(RefCell::new(Vec::new()));
        let heard = pressed.clone();
        let target = Target::new(mtm, move |press| heard.borrow_mut().push(press));
        let action = |id: &str| Press::Action {
            id: id.into(),
            label: id.into(),
        };
        let button = |id: &str| RowItem::button(id.into(), action(id));
        let rows = [
            RowItem::text("5 of 8".into()),
            Row::Divider,
            Row::Item(RowItem {
                label: "add".into(),
                icon: icon("plus"),
                checked: true,
                press: Some(action("add")),
                children: vec![],
            }),
            Row::Item(RowItem {
                label: "More".into(),
                children: vec![button("first"), button("second")],
                ..RowItem::default()
            }),
            RowItem::button("Hide".into(), Press::Hide),
        ];
        let menu = NSMenu::new(mtm);
        fill(mtm, &menu, &rows, &target);
        let at = |menu: &NSMenu, index| menu.itemAtIndex(index).unwrap();
        let enabled: Vec<bool> = (0..5).map(|index| at(&menu, index).isEnabled()).collect();
        assert_eq!(enabled, [false, false, true, true, true]);
        assert!(at(&menu, 1).isSeparatorItem());
        assert_eq!(at(&menu, 2).state(), NSControlStateValueOn);
        assert!(at(&menu, 2).image().unwrap().isTemplate());
        menu.performActionForItemAtIndex(2);
        at(&menu, 3)
            .submenu()
            .unwrap()
            .performActionForItemAtIndex(1);
        menu.performActionForItemAtIndex(4);
        assert_eq!(
            pressed.take(),
            [action("add"), action("second"), Press::Hide]
        );
        // The rows change under a menu that may be open: a press is the new
        // row's.
        fill(mtm, &menu, &[button("other")], &target);
        assert_eq!(menu.numberOfItems(), 1);
        menu.performActionForItemAtIndex(0);
        assert_eq!(pressed.take(), [action("other")]);
    }

    #[test]
    fn only_a_drag_hides_an_item() {
        let (long, now) = (Duration::from_secs(60), Duration::ZERO);
        assert!(dragged_out(true, long, long));
        // Command let go with the button.
        assert!(dragged_out(false, now, long));
        // The switch in System Settings, and its answer to an item that asks
        // to show while the user goes to another app with Command and Tab.
        assert!(!dragged_out(false, long, long));
        assert!(!dragged_out(true, now, now));
        // The system answers, whatever it says.
        since_modifiers();
    }

    /// The system draws them from a format it says little about.
    #[test]
    fn an_icon_is_a_picture() {
        for name in ["droplet", "plus", "alarm", "barbell"] {
            let image = picture(icon(name).unwrap(), BAR_ICON).unwrap();
            assert!(image.isTemplate());
            let tiff = image.TIFFRepresentation().unwrap();
            let drawn = NSBitmapImageRep::imageRepWithData(&tiff).unwrap();
            let (wide, high) = (drawn.pixelsWide(), drawn.pixelsHigh());
            let ink = (0..wide * high)
                .filter_map(|at| drawn.colorAtX_y(at % wide, at / wide))
                .filter(|colour| colour.alphaComponent() > 0.5)
                .count() as isize;
            // Lines on nothing.
            assert!(ink > wide && ink < wide * high / 2, "{name}: {ink}");
        }
    }
}
