//! App sessions on macOS (`apps.open`, `apps.attach`): a `native` App runs
//! in an NSH view of its own, a `web` App and a page of the instance in a
//! `WKWebView` with a store nothing keeps. Each session's view lives here, on the main thread, and
//! is shown in the `HatchAppSurface` component of the view id the platform
//! UI attaches it to; a component that goes away only takes the view out
//! of the window, and the session keeps running.

use super::{macos_downloads, macos_fullscreen, macos_media, macos_serving};
use crate::shell::DesktopHost;
use block2::{Block, RcBlock};
use hatch_desktop_core::apps::APP_SURFACE_COMPONENT;
use hatch_desktop_core::apps::device::{Pick, Picked, Share, Unpicked, Wanted};
use hatch_desktop_core::apps::device_http::net::{Places, places};
use hatch_desktop_core::apps::fullscreen::{Entered, PLACE};
use hatch_desktop_core::apps::sessions::{Ended, Leaves, NativeStart, Runner, Started, WebStart};
use hatch_desktop_core::apps::web::{
    Decision, LoadError, Loaded, NavigationType, Question, Scope, WebSurface, dialog_text,
    is_attachment, replace_with,
};
use hatch_desktop_core::apps::{OpenFailure, Runtime};
use hatch_desktop_core::ground::Ground;
use hatch_desktop_core::pages;
use nsh_engine::HostChannel;
use nsh_platform_macos::objc2::rc::{Allocated, Retained};
use nsh_platform_macos::objc2::runtime::{AnyClass, AnyObject, Bool, NSObject, NSObjectProtocol};
use nsh_platform_macos::objc2::{
    DefinedClass, MainThreadMarker, MainThreadOnly, Message, define_class, msg_send, sel,
};
use nsh_platform_macos::objc2_app_kit::{
    NSAlert, NSAlertFirstButtonReturn, NSAutoresizingMaskOptions, NSModalResponse,
    NSModalResponseCancel, NSModalResponseOK, NSTextField, NSTextView, NSView, NSWindow,
    NSWindowOcclusionState,
};
use nsh_platform_macos::objc2_foundation::{
    NSArray, NSData, NSError, NSHTTPURLResponse, NSPoint, NSRect, NSRectEdge, NSSize, NSString,
    NSURL, NSURLResponse,
};
use nsh_platform_macos::{
    AppOptions, AppView, CacheLocation, CacheOptions, ComponentContext, FocusDirection, Limits,
    NativeComponent,
};
use serde_json::Value;
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use std::sync::{Arc, Weak};
use std::time::Instant;

// WebKit, for the web Apps' views (NSH loads it only for its own).
#[link(name = "WebKit", kind = "framework")]
unsafe extern "C" {}

// The types of file a native App's picker offers.
#[link(name = "UniformTypeIdentifiers", kind = "framework")]
unsafe extern "C" {}

/// The runner the host's App sessions use on this machine.
pub fn apps_runner(host: &Arc<DesktopHost>) -> Option<Arc<dyn Runner>> {
    Some(Arc::new(MacRunner {
        host: Arc::downgrade(host),
    }))
}

struct MacRunner {
    host: Weak<DesktopHost>,
}

/// A session's view.
enum Shown {
    Native {
        /// The App's.
        name: String,
        view: Rc<AppView>,
        channel: HostChannel,
        /// The file panel the App waits on.
        question: Rc<Question>,
    },
    Web {
        web: Retained<AnyObject>,
        delegate: Retained<WebDelegate>,
    },
}

impl Shown {
    fn view(&self) -> Retained<NSView> {
        match self {
            Shown::Native { view, .. } => view.view(),
            // SAFETY: a WKWebView is an NSView.
            Shown::Web { web, .. } => unsafe { Retained::cast_unchecked(web.clone()) },
        }
    }

    fn question(&self) -> &Question {
        match self {
            Shown::Native { question, .. } => question,
            Shown::Web { delegate, .. } => &delegate.ivars().question,
        }
    }

    fn stop(&self) {
        let view = self.view();
        view.removeFromSuperview();
        // What the App waits on goes with it, answered first: WebKit takes
        // no view away with an answer owed.
        self.question().stop();
        match self {
            Shown::Native { view, .. } => view.stop(),
            Shown::Web { web, delegate } => {
                // SAFETY: WebKit's documented API; the delegate goes with
                // the session, and observes the view since `web` made it.
                unsafe {
                    let _: () = msg_send![
                        &**web,
                        removeObserver: &**delegate,
                        forKeyPath: &*NSString::from_str(ADDRESS)
                    ];
                    let _: () = msg_send![&**web, stopLoading];
                    let _: () =
                        msg_send![&**web, setNavigationDelegate: std::ptr::null::<AnyObject>()];
                    let _: () = msg_send![&**web, setUIDelegate: std::ptr::null::<AnyObject>()];
                }
            }
        }
    }
}

/// What the main thread keeps: the sessions' views, the surfaces the
/// platform UI shows, and which session each surface shows.
#[derive(Default)]
struct Apps {
    host: Option<Weak<DesktopHost>>,
    sessions: HashMap<String, Shown>,
    /// Each mounted `HatchAppSurface`'s container, by view id.
    surfaces: HashMap<String, Retained<NSView>>,
    /// What the host last heard was on screen.
    reported: Option<HashSet<String>>,
    /// The session each view id shows, or is to show once its surface
    /// mounts.
    shows: HashMap<String, String>,
    /// The App that is full screen and has no place in the platform UI, and
    /// since when.
    lost: Option<(String, Instant)>,
}

thread_local! {
    static APPS: RefCell<Apps> = RefCell::default();
    static SHARING: RefCell<Option<Sharing>> = const { RefCell::new(None) };
}

/// The app quits: every session stops now, on the main thread.
pub fn stop_all() {
    let sessions = APPS.with_borrow_mut(|apps| {
        apps.host = None;
        apps.shows.clear();
        std::mem::take(&mut apps.sessions)
    });
    for shown in sessions.into_values() {
        shown.stop();
    }
}

/// Forgets view `id`'s surface when it is the one `is` names. `false` once
/// the thread's views are gone: a surface dropped as the process exits may
/// outlive them, and has nothing left to do.
fn forget_surface(id: &str, is: impl FnOnce(&NSView) -> bool) -> bool {
    APPS.try_with(|apps| {
        let surfaces = &mut apps.borrow_mut().surfaces;
        if surfaces.get(id).is_some_and(|c| is(c)) {
            surfaces.remove(id);
        }
    })
    .is_ok()
}

fn on_main(f: impl FnOnce(MainThreadMarker) + Send + 'static) {
    super::on_main(Box::new(move || {
        f(MainThreadMarker::new().expect("the main thread"))
    }));
}

impl Runner for MacRunner {
    fn runtimes(&self) -> &[Runtime] {
        &[Runtime::Native, Runtime::Web]
    }

    fn start_native(&self, start: NativeStart, started: Started) {
        let host = self.host.clone();
        on_main(move |mtm| {
            APPS.with_borrow_mut(|apps| apps.host = Some(host));
            watch_visibility();
            let session = start.session.clone();
            match native(mtm, start) {
                Ok(shown) => {
                    APPS.with_borrow_mut(|apps| apps.sessions.insert(session, shown));
                    started(Ok(()));
                }
                Err(why) => started(Err(OpenFailure::new(OpenFailure::PACKAGE_UNAVAILABLE, why))),
            }
        });
    }

    fn start_web(&self, start: WebStart, started: Started) {
        let host = self.host.clone();
        on_main(move |mtm| {
            APPS.with_borrow_mut(|apps| apps.host = Some(host));
            watch_visibility();
            let session = start.session.clone();
            let shown = web(mtm, start, started);
            APPS.with_borrow_mut(|apps| apps.sessions.insert(session, shown));
        });
    }

    fn stop(&self, session: &str) {
        let session = session.to_owned();
        on_main(move |_| {
            macos_fullscreen::ended(&session);
            let shown = APPS.with_borrow_mut(|apps| {
                apps.shows.retain(|_, s| *s != session);
                apps.sessions.remove(&session)
            });
            if let Some(shown) = shown {
                shown.stop();
            }
            report_visible();
        });
    }

    fn attach(&self, session: &str, view_id: &str, reply: Box<dyn FnOnce(bool) + Send>) {
        let (session, view_id) = (session.to_owned(), view_id.to_owned());
        on_main(move |_| {
            let runs = APPS.with_borrow_mut(|apps| {
                if !apps.sessions.contains_key(&session) {
                    return false;
                }
                // A session shows in one view: the one attached last.
                apps.shows.retain(|_, s| *s != session);
                apps.shows.insert(view_id.clone(), session.clone());
                true
            });
            if runs {
                mount(&view_id);
                // It may have a place again.
                uncover_left();
            }
            reply(runs);
        });
    }

    /// The main queue runs in order: once `done` runs there, every start
    /// and stop queued before it has, and a stopped engine's thread was
    /// joined (NSH writes its storage back as it drops).
    fn settle(&self, done: Box<dyn FnOnce() + Send>) {
        on_main(move |_| done());
    }

    fn set_ground(&self, session: &str, ground: Ground) {
        let session = session.to_owned();
        on_main(move |_| {
            APPS.with_borrow(|apps| {
                if let Some(Shown::Native { view, .. }) = apps.sessions.get(&session) {
                    super::macos::draw_in(&view.view(), ground);
                }
            });
        });
    }

    fn send(&self, session: &str, name: &str, data: Value) {
        let (session, name) = (session.to_owned(), name.to_owned());
        on_main(move |_| tell(&session, &name, data));
    }

    fn pick(&self, session: &str, pick: Pick, reply: Box<dyn FnOnce(Picked) + Send>) {
        let session = session.to_owned();
        on_main(move |_| pick_files(&session, &pick, reply));
    }

    fn has_share(&self) -> bool {
        true
    }

    fn share(
        &self,
        session: &str,
        share: Share,
        wanted: Wanted,
        reply: Box<dyn FnOnce(Result<(), Unpicked>) + Send>,
    ) {
        let session = session.to_owned();
        on_main(move |_| {
            reply(match wanted() {
                true => show_share(&session, share),
                false => Err(Unpicked::NotInFront),
            });
        });
    }

    fn networks(&self) -> Option<Places> {
        Some(Box::new(places))
    }

    fn serves(&self, serves: bool) {
        macos_serving::serves(serves);
    }

    fn has_fullscreen(&self) -> bool {
        true
    }

    fn fullscreen(&self, session: &str, enter: bool, reply: Box<dyn FnOnce(Entered) + Send>) {
        let session = session.to_owned();
        on_main(move |_| {
            if enter {
                macos_fullscreen::enter(&session, reply);
            } else {
                macos_fullscreen::exit(&session, reply);
            }
        });
    }

    fn leave_fullscreen(&self, which: Leaves<'_>) {
        match which {
            Leaves::Any => on_main(|_| macos_fullscreen::leave(|_| true)),
            Leaves::If(session) => {
                let session = session.to_owned();
                on_main(move |_| macos_fullscreen::leave(|one| one == session));
            }
            Leaves::Unless(session) => {
                let session = session.to_owned();
                on_main(move |_| macos_fullscreen::leave(|one| one != session));
            }
        }
    }
}

/// Sends `session`'s native engine an event.
pub(super) fn tell(session: &str, name: &str, data: Value) {
    APPS.with_borrow(|apps| {
        if let Some(Shown::Native { channel, .. }) = apps.sessions.get(session)
            && let Err(why) = channel.send(name.to_owned(), data)
        {
            log::warn!("hatch: {name} did not reach App session {session}: {why}");
        }
    });
}

/// Starts a native App, or one of its widgets: its package's bundle under
/// the grant of its catalog, its own storage and caches, and a channel that
/// answers only its bridge's calls.
fn native(mtm: MainThreadMarker, start: NativeStart) -> Result<Shown, String> {
    let channel = HostChannel::new();
    channel.set_params(start.params);
    for name in start.calls {
        let bridge = start.bridge.clone();
        channel.handle(name, move |call| {
            let name = call.name().to_owned();
            let data = call.data().clone();
            let reply = Box::new(move |answer| call.resolve(answer));
            bridge.call_from_app(&name, data, reply, |work| {
                // Whether the user sees the App now counts, not at the last
                // check. The surfaces are the main thread's.
                on_main(move |_| {
                    report_visible();
                    work();
                });
            });
        });
    }
    let mut bundle = start
        .loaded
        .bundle
        .clone()
        .with_app_id(Some(&start.nsh_app_id));
    let granted = nsh_core::access::Capabilities::from_json(&start.grant)
        .map_err(|e| format!("the App's grant does not read: {e}"))?;
    bundle.policy.granted = Some(granted);
    let view = AppView::new(
        mtm,
        AppOptions {
            app_id: start.nsh_app_id,
            title: start.name.clone(),
            data_dir: Some(start.storage),
            cache: CacheOptions::at(CacheLocation::Dir(start.cache)),
            limits: Limits {
                memory_bytes: start.heap_bytes,
                ..Limits::default()
            },
            asset_base: Some(nsh_core::image::loader::AssetBase::Directory(
                start.loaded.assets,
            )),
            host: channel.clone(),
            ..AppOptions::default()
        },
    );
    if let Some(owner) = start.media {
        macos_media::register_picture(&view, owner);
    }
    // Nothing is painted for it: until it draws, the platform UI around it
    // shows through, in the App's theme too.
    super::macos::draw_in(&view.view(), start.ground);
    view.load(bundle.into());
    Ok(Shown::Native {
        name: start.name,
        view,
        channel,
        question: Rc::default(),
    })
}

/// Has the user pick files for native App `session`, in the system's panel
/// on the window that shows it.
fn pick_files(session: &str, pick: &Pick, reply: Box<dyn FnOnce(Picked) + Send>) {
    let found = APPS.with_borrow(|apps| match apps.sessions.get(session)? {
        Shown::Native { view, question, .. } => Some((view.view(), question.clone())),
        Shown::Web { .. } => None,
    });
    let on_window = found.and_then(|(view, question)| Some((on_show(&view)?, question)));
    let Some((window, question)) = on_window else {
        return reply(Err(Unpicked::NotInFront));
    };
    if question.waits() || window.attachedSheet().is_some() {
        return reply(Err(Unpicked::Busy));
    }
    let panel = open_panel(pick.multiple, false);
    let types: Vec<_> = pick.endings().iter().filter_map(|e| type_of(e)).collect();
    if !types.is_empty() {
        let types = NSArray::from_retained_slice(&types);
        // SAFETY: NSOpenPanel's documented setter, on the main thread.
        let _: () = unsafe { msg_send![&panel, setAllowedContentTypes: &*types] };
    }
    ask_for_files(&panel, Some(&window), Asks::Native(question), |files| {
        let paths = files.iter().flat_map(|files| files.iter());
        reply(Ok(paths.filter_map(|url| url.to_file_path()).collect()));
    });
}

/// The system's share sheet over a native App.
struct Sharing {
    picker: Retained<AnyObject>,
    /// Where it hangs.
    view: Retained<NSView>,
}

impl Drop for Sharing {
    fn drop(&mut self) {
        // SAFETY: NSSharingServicePicker's documented call, on the main
        // thread; one that is closed stays so.
        let _: () = unsafe { msg_send![&self.picker, close] };
    }
}

/// Offers `share` in the system's share sheet over native App `session`,
/// where the pointer is: the user just pressed there.
fn show_share(session: &str, share: Share) -> Result<(), Unpicked> {
    let view = APPS.with_borrow(|apps| match apps.sessions.get(session)? {
        Shown::Native { view, .. } => Some(view.view()),
        Shown::Web { .. } => None,
    });
    let shown = view.and_then(|view| Some((on_show(&view)?, view)));
    let (window, view) = shown.ok_or(Unpicked::NotInFront)?;
    if window.attachedSheet().is_some() {
        return Err(Unpicked::Busy);
    }
    let string = |text: String| NSString::from_str(&text).into_super();
    let mut items: Vec<Retained<NSObject>> = Vec::new();
    match share {
        Share::Words { text, url } => {
            items.extend(text.map(string));
            if let Some(url) = url {
                let url = NSURL::URLWithString(&NSString::from_str(&url));
                items.push(url.ok_or(Unpicked::Failed)?.into_super());
            }
        }
        Share::File(path) => {
            let path = NSString::from_str(&path.to_string_lossy());
            items.push(NSURL::fileURLWithPath(&path).into_super());
        }
    }
    let items = NSArray::from_retained_slice(&items);
    let bounds = view.bounds();
    let mut at = view.convertPoint_fromView(window.mouseLocationOutsideOfEventStream(), None);
    if !contains(bounds, at) {
        at = NSPoint::new(
            bounds.origin.x + bounds.size.width / 2.0,
            bounds.origin.y + bounds.size.height / 2.0,
        );
    }
    let picker = class(c"NSSharingServicePicker").ok_or(Unpicked::Failed)?;
    // SAFETY: AppKit's documented NSSharingServicePicker (reached
    // dynamically, as NSH does), on the main thread, with items that are
    // strings and addresses.
    let picker = unsafe {
        let alloc: Allocated<AnyObject> = msg_send![picker, alloc];
        let picker: Retained<AnyObject> = msg_send![alloc, initWithItems: &*items];
        picker
    };
    // One that still shows goes first.
    SHARING.take();
    SHARING.set(Some(Sharing {
        picker: picker.clone(),
        view: view.clone(),
    }));
    let at = NSRect::new(at, NSSize::new(1.0, 1.0));
    // SAFETY: as above.
    let _: () = unsafe {
        msg_send![
            &picker,
            showRelativeToRect: at,
            ofView: &*view,
            preferredEdge: NSRectEdge::MinY
        ]
    };
    Ok(())
}

fn contains(bounds: NSRect, at: NSPoint) -> bool {
    let inside = |at: f64, from: f64, size: f64| (from..from + size).contains(&at);
    inside(at.x, bounds.origin.x, bounds.size.width)
        && inside(at.y, bounds.origin.y, bounds.size.height)
}

/// The type of the files whose names end in `ending`.
fn type_of(ending: &str) -> Option<Retained<AnyObject>> {
    let class = class(c"UTType")?;
    // SAFETY: UniformTypeIdentifiers' documented UTType.
    unsafe { msg_send![class, typeWithFilenameExtension: &*NSString::from_str(ending)] }
}

/// The system's panel for picking files; `folders` lets the user pick those
/// too.
fn open_panel(several: bool, folders: bool) -> Retained<AnyObject> {
    // SAFETY: AppKit's documented NSOpenPanel (reached dynamically, as NSH
    // does), on the main thread.
    unsafe {
        let class = class(c"NSOpenPanel").expect("AppKit is linked");
        let panel: Retained<AnyObject> = msg_send![class, openPanel];
        let _: () = msg_send![&panel, setAllowsMultipleSelection: several];
        let _: () = msg_send![&panel, setCanChooseFiles: true];
        let _: () = msg_send![&panel, setCanChooseDirectories: folders];
        panel
    }
}

/// Shows `panel` as a sheet on `window` for the App that `asks`; `done`
/// hears what the user picked, or `None`.
fn ask_for_files(
    panel: &Retained<AnyObject>,
    window: Option<&NSWindow>,
    asks: Asks,
    done: impl FnOnce(Option<Retained<NSArray<NSURL>>>) + 'static,
) {
    let picked = panel.clone();
    let answer = Box::new(move |agreed: bool| {
        // SAFETY: NSOpenPanel's documented getter, on the main thread.
        done(agreed.then(|| unsafe { msg_send![&picked, URLs] }));
    });
    let asks = Rc::new(asks);
    let hears = asks.clone();
    asks.ask(window.is_some(), answer, move || {
        let ended = RcBlock::new(move |response: NSModalResponse| {
            hears.answered(response == NSModalResponseOK);
        });
        // SAFETY: NSOpenPanel's documented sheet, on the main thread.
        let _: () = unsafe {
            msg_send![
                panel,
                beginSheetModalForWindow: window,
                completionHandler: &*ended
            ]
        };
        let panel = panel.clone();
        Box::new(move || {
            // SAFETY: as above.
            let _: () = unsafe { msg_send![&panel, cancel: std::ptr::null::<AnyObject>()] };
        })
    });
}

// ---- the surfaces ----

/// The component the signed-in platform UI shows App sessions in.
pub fn register_surface(view: &AppView) {
    view.register_component(
        APP_SURFACE_COMPONENT,
        Rc::new(|ctx| {
            let mtm = MainThreadMarker::new().expect("components are made on the main thread");
            let container = NSView::initWithFrame(NSView::alloc(mtm), NSRect::ZERO);
            container.setWantsLayer(true);
            // An App draws in its surface only: an NSView clips nothing
            // unless told to, and what a widget's card is too small for
            // would show over the UI.
            container.setClipsToBounds(true);
            Box::new(Surface {
                container,
                view_id: None,
                _ctx: ctx,
            }) as Box<dyn NativeComponent>
        }),
    );
}

struct Surface {
    container: Retained<NSView>,
    view_id: Option<String>,
    _ctx: ComponentContext,
}

impl Surface {
    fn unmount(&mut self) {
        if let Some(id) = self.view_id.take() {
            if !forget_surface(&id, |c| *c == *self.container) {
                return;
            }
            // The session keeps running; only its view leaves the window.
            for subview in self.container.subviews().iter() {
                subview.removeFromSuperview();
            }
            report_visible();
            // Each place that goes has its own moment for the next.
            APPS.with_borrow_mut(|apps| {
                let shown = apps.shows.get(&id);
                apps.lost.take_if(|(session, _)| Some(&*session) == shown);
            });
            // Once a surface that takes over in the same turn has mounted.
            on_main(|_| {
                dismiss_left();
                uncover_left();
            });
        }
    }
}

impl NativeComponent for Surface {
    fn view(&self) -> Retained<NSView> {
        self.container.clone()
    }

    fn set_prop(&mut self, name: &str, value: Option<&Value>) {
        if name != "viewId" {
            return;
        }
        self.unmount();
        let Some(id) = value.and_then(Value::as_str) else {
            return;
        };
        APPS.with_borrow_mut(|apps| apps.surfaces.insert(id.to_owned(), self.container.clone()));
        self.view_id = Some(id.to_owned());
        mount(id);
    }

    /// Tab or a click landed on the surface: the App's view takes the
    /// keyboard.
    fn focus(&mut self, _direction: FocusDirection) -> bool {
        let subviews = self.container.subviews();
        let (Some(view), Some(window)) = (subviews.firstObject(), self.container.window()) else {
            return false;
        };
        window.makeFirstResponder(Some(&view))
    }
}

impl Drop for Surface {
    fn drop(&mut self) {
        self.unmount();
    }
}

/// Shows in view `id`'s surface the session attached to it, once both are
/// there. Until the surface is, the session leaves the view it was in.
fn mount(id: &str) {
    let covering = macos_fullscreen::covering().map(|(session, _)| session);
    let found = APPS.with_borrow(|apps| {
        // One that is full screen comes back to it later ([`back_in_place`]).
        let session = apps
            .shows
            .get(id)
            .filter(|s| covering.as_ref() != Some(s))?;
        let view = apps.sessions.get(session)?.view();
        Some((apps.surfaces.get(id).cloned(), view))
    });
    let Some((container, view)) = found else {
        return;
    };
    let Some(container) = container else {
        view.removeFromSuperview();
        report_visible();
        return;
    };
    // SAFETY: AppKit's superview, read on the main thread.
    let parent = unsafe { view.superview() };
    if parent.is_some_and(|parent| parent == container) {
        return;
    }
    view.removeFromSuperview();
    for subview in container.subviews().iter() {
        subview.removeFromSuperview();
    }
    view.setFrame(container.bounds());
    view.setAutoresizingMask(
        NSAutoresizingMaskOptions::ViewWidthSizable | NSAutoresizingMaskOptions::ViewHeightSizable,
    );
    container.addSubview(&view);
    report_visible();
}

/// Tells the host which sessions are on screen: those shown in a surface.
/// A session counts as on screen while a surface shows it that the
/// person can see: in a window that is on screen, not minimized and not
/// covered whole, with no hidden view above it. Checked as surfaces and
/// sessions change, and every second for what AppKit does not tell (the
/// UI hiding the surface, the window covered or minimized, Hatch hidden). Of
/// an App that is full screen nothing else is seen.
fn report_visible() {
    let covering = macos_fullscreen::covering();
    let (host, visible) = APPS.with_borrow_mut(|apps| {
        let visible: HashSet<String> = match covering {
            Some((session, view)) => seen(&view).then_some(session).into_iter().collect(),
            None => apps
                .shows
                .iter()
                .filter(|(id, _)| apps.surfaces.get(*id).is_some_and(|c| seen(c)))
                .map(|(_, session)| session.clone())
                .filter(|session| apps.sessions.contains_key(session))
                .collect(),
        };
        if apps.reported.as_ref() == Some(&visible) {
            return (None, visible);
        }
        apps.reported = Some(visible.clone());
        (apps.host.clone(), visible)
    });
    if let Some(host) = host.and_then(|host| host.upgrade()) {
        host.apps_visible(&visible);
    }
}

/// Whether the user can see `session`.
fn on_screen(session: &str) -> bool {
    #[cfg(test)]
    if let Some(seen) = tests::SEEN.get() {
        return seen;
    }
    APPS.with_borrow(|apps| {
        apps.shows
            .iter()
            .any(|(id, shown)| shown == session && apps.surfaces.get(id).is_some_and(|c| seen(c)))
    })
}

/// Whether the user can see `container`: on show, in a window that others
/// do not cover whole.
pub(super) fn seen(container: &NSView) -> bool {
    #[cfg(test)]
    if tests::UNCOVERED.get() {
        return on_show(container).is_some();
    }
    on_show(container).is_some_and(|window| {
        window
            .occlusionState()
            .contains(NSWindowOcclusionState::Visible)
    })
}

/// The window `view` is on show in: open, not minimized, and with nothing
/// hidden above the view. Other apps' windows may cover it.
fn on_show(view: &NSView) -> Option<Retained<NSWindow>> {
    view.window()
        .filter(|window| in_window(view) && window.isVisible() && !window.isMiniaturized())
}

// ---- an App that is full screen (`macos_fullscreen`) ----

pub(super) fn view_of(session: &str) -> Option<Retained<NSView>> {
    APPS.with_borrow(|apps| Some(apps.sessions.get(session)?.view()))
}

pub(super) fn name_of(session: &str) -> String {
    APPS.with_borrow(|apps| match apps.sessions.get(session) {
        Some(Shown::Native { name, .. }) => name.clone(),
        _ => String::new(),
    })
}

/// The native session `view` is in.
pub(super) fn session_at(view: &NSView) -> Option<String> {
    APPS.with_borrow(|apps| {
        let mut sessions = apps.sessions.iter();
        let (session, _) = sessions.find(|(_, shown)| {
            matches!(shown, Shown::Native { .. }) && view.isDescendantOf(&shown.view())
        })?;
        Some(session.clone())
    })
}

/// The native session whose engine drew `panel`, a popover or a menu over
/// the main window. NSH names no owner. Its panels lay out in their root
/// view's coordinates, so where those begin tells: an App's do where the
/// App does. An App that fills the window begins where the platform UI does:
/// then a panel of either counts as the App's.
pub(super) fn session_of(panel: &NSWindow) -> Option<String> {
    if panel.class().name() != c"NshPopupPanel" {
        return None;
    }
    // The platform UI shows nothing meanwhile.
    if let Some((session, _)) = macos_fullscreen::covering() {
        return Some(session);
    }
    let begins = |view: &NSView| {
        let at = view.convertPoint_toView(NSPoint::ZERO, None);
        Some(view.window()?.convertPointToScreen(at))
    };
    let at = begins(&*panel.contentView()?)?;
    let near = |one: NSPoint| (one.x - at.x).abs() < 1.0 && (one.y - at.y).abs() < 1.0;
    APPS.with_borrow(|apps| {
        let mut sessions = apps.sessions.iter();
        let (session, _) = sessions.find(|(_, shown)| {
            let view = shown.view();
            matches!(shown, Shown::Native { .. })
                && on_show(&view).is_some()
                && view
                    .subviews()
                    .firstObject()
                    .is_some_and(|root| begins(&root).is_some_and(near))
        })?;
        Some(session.clone())
    })
}

/// The surface that shows `session`, or is to.
fn surface_of(session: &str) -> Option<(String, Option<Retained<NSView>>)> {
    APPS.with_borrow(|apps| {
        let (id, _) = apps.shows.iter().find(|(_, shown)| *shown == session)?;
        Some((id.clone(), apps.surfaces.get(id).cloned()))
    })
}

/// Whether the user sees `session` where the platform UI shows it.
pub(super) fn is_seen(session: &str) -> bool {
    surface_of(session).is_some_and(|(_, surface)| surface.is_some_and(|surface| seen(&surface)))
}

/// `session`'s view goes back from over the platform UI into its surface.
pub(super) fn back_in_place(session: &str, view: &NSView) {
    match surface_of(session) {
        Some((id, _)) => mount(&id),
        None => view.removeFromSuperview(),
    }
}

/// An App covers the platform UI, or no longer does: the host hears it, and
/// what is on screen now.
pub(super) fn covered(covered: bool) {
    #[cfg(test)]
    tests::TOLD.with_borrow_mut(|told| told.push(format!("covered {covered}")));
    let host = APPS.with_borrow_mut(|apps| {
        apps.lost = None;
        apps.host.clone()
    });
    if let Some(host) = host.and_then(|host| host.upgrade()) {
        host.apps_covered(covered);
    }
    report_visible();
}

/// Ends full screen once the platform UI has had no place for the App under
/// it for [`PLACE`]: it went to another screen, or closed it. One that lays
/// itself out for the new width may make the App's surface anew, and says
/// only then which App it is for.
fn uncover_left() {
    let covering = macos_fullscreen::covering().map(|(session, _)| session);
    let lost = covering.filter(|session| !has_place(session));
    let now = Instant::now();
    let since = APPS.with_borrow_mut(|apps| {
        let since = apps.lost.take();
        let session = lost?;
        let since = since.filter(|(one, _)| *one == session);
        let begins = since.is_none();
        let since = since.map_or(now, |(_, since)| since);
        apps.lost = Some((session, since));
        Some((begins, since))
    });
    let Some((begins, since)) = since else { return };
    if begins {
        std::thread::spawn(|| {
            std::thread::sleep(PLACE);
            on_main(|_| uncover_left());
        });
    } else if since.elapsed() >= PLACE {
        macos_fullscreen::leave(|_| true);
    }
}

/// Whether the platform UI has a place for `session`, which covers it.
fn has_place(session: &str) -> bool {
    let base = super::macos::window().and_then(|window| window.contentView());
    let surface = surface_of(session).and_then(|(_, surface)| surface);
    surface.zip(base).is_some_and(|(surface, base)| {
        // The UI's outermost view is hidden for this App.
        let mut view = surface;
        let size = view.bounds().size;
        loop {
            // SAFETY: AppKit's superview, read on the main thread.
            let Some(over) = (unsafe { view.superview() }) else {
                break false;
            };
            if over == base {
                break size.width > 0.0 && size.height > 0.0;
            }
            if view.isHidden() {
                break false;
            }
            view = over;
        }
    })
}

/// Takes away the dialogs of Apps that left the UI's screen while they
/// waited (a link or the host's own switch goes past a sheet): over
/// another screen, one would seem to be that screen's. A window that is
/// covered, minimized or hidden keeps its dialog.
fn dismiss_left() {
    let shares = SHARING.take().filter(|sharing| in_window(&sharing.view));
    SHARING.set(shares);
    let left: Vec<Asks> = APPS.with_borrow(|apps| {
        apps.sessions
            .values()
            .filter(|shown| shown.question().waits() && !in_window(&shown.view()))
            .map(|shown| match shown {
                Shown::Native { question, .. } => Asks::Native(question.clone()),
                Shown::Web { delegate, .. } => Asks::Web(delegate.clone()),
            })
            .collect()
    });
    // Outside the borrow: the App goes on as it hears the answer.
    for asks in left {
        asks.dismiss();
    }
}

/// Holds on to the question of an App.
enum Asks {
    Native(Rc<Question>),
    Web(Retained<WebDelegate>),
}

impl std::ops::Deref for Asks {
    type Target = Question;

    fn deref(&self) -> &Question {
        match self {
            Asks::Native(question) => question,
            Asks::Web(delegate) => &delegate.ivars().question,
        }
    }
}

/// Whether `view` has a place in its window's layout, with nothing hidden
/// above it, whether or not the window is on screen.
fn in_window(view: &NSView) -> bool {
    let bounds = view.bounds();
    view.window().is_some()
        && !view.isHiddenOrHasHiddenAncestor()
        && bounds.size.width > 0.0
        && bounds.size.height > 0.0
}

/// Starts the once-a-second visibility check, once.
fn watch_visibility() {
    static STARTED: std::sync::Once = std::sync::Once::new();
    STARTED.call_once(|| {
        std::thread::spawn(|| {
            loop {
                std::thread::sleep(std::time::Duration::from_secs(1));
                on_main(|_| {
                    report_visible();
                    macos_media::look();
                    dismiss_left();
                    uncover_left();
                });
            }
        });
    });
}

/// The platform ends a session itself: the host tells the UI why.
fn ended(session: &str, reason: Ended) {
    #[cfg(test)]
    tests::TOLD.with_borrow_mut(|told| told.push(format!("ended {}", reason.as_str())));
    let host = APPS.with_borrow(|apps| apps.host.clone());
    if let Some(host) = host.and_then(|host| host.upgrade()) {
        let session = session.to_owned();
        // Off the main thread: the host stops the session, which comes
        // back here.
        std::thread::spawn(move || host.app_ended(&session, reason));
    }
}

/// The page of the instance in `session` shows `url`.
fn page_at(session: &str, url: &str) {
    #[cfg(test)]
    tests::TOLD.with_borrow_mut(|told| told.push(format!("at {url}")));
    let host = APPS.with_borrow(|apps| apps.host.clone());
    if let Some(host) = host.and_then(|host| host.upgrade()) {
        host.page_at(session, url);
    }
}

// ---- web Apps and the instance's pages ----

/// WKWebView's address, which also changes as the page's own routing does,
/// and as soon as a load starts (see [`page_of`]).
const ADDRESS: &str = "URL";

struct WebIvars {
    session: String,
    /// Whose the page's dialogs are: the App's name.
    name: String,
    /// The dialog or file panel the page waits on.
    question: Question,
    surface: RefCell<WebSurface>,
    page: String,
    started: RefCell<Option<Started>>,
}

define_class!(
    /// The navigation and UI delegate of a web App or a page: what its view
    /// loads, and when its session started or ended.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = WebIvars]
    #[name = "HatchWebAppDelegate"]
    struct WebDelegate;

    unsafe impl NSObjectProtocol for WebDelegate {}

    impl WebDelegate {
        #[unsafe(method(webView:decidePolicyForNavigationAction:decisionHandler:))]
        fn decide_policy(
            &self,
            _web: &AnyObject,
            action: &AnyObject,
            decide: &block2::Block<dyn Fn(isize)>,
        ) {
            // SAFETY: WebKit's documented WKNavigationAction.
            let (frame, saves) = unsafe {
                let frame: Option<Retained<AnyObject>> = msg_send![action, targetFrame];
                let saves: bool = msg_send![action, shouldPerformDownload];
                (frame, saves)
            };
            if saves {
                let url = asked_for(action);
                let decision = self.ivars().surface.borrow().decide_download(&url);
                let saved = decision == Decision::Download;
                self.act(decision);
                // WKNavigationActionPolicyCancel = 0, Download = 2.
                decide.call((if saved { 2 } else { 0 },));
                return;
            }
            let Some(frame) = frame else {
                // A new window: it goes on to `createWebView`, which opens
                // it outside the app and never in this view.
                decide.call((1,));
                return;
            };
            // SAFETY: as above.
            let (top, kind) = unsafe {
                let top: bool = msg_send![&*frame, isMainFrame];
                let kind: isize = msg_send![action, navigationType];
                (top, kind)
            };
            let url = asked_for(action);
            let kind = match kind {
                0 => NavigationType::Click,
                1 => NavigationType::FormSubmit,
                2 => NavigationType::BackForward,
                3 => NavigationType::Reload,
                4 => NavigationType::FormResubmit,
                _ => NavigationType::Other,
            };
            let (decision, ends) = {
                let surface = self.ivars().surface.borrow();
                let decision = surface.decide_load(&url, top, kind);
                // WebKit does not say whether the load was sent on here; it
                // reports that one as `LoadError::Refused`.
                let seen = on_screen(&self.ivars().session);
                let ends = surface.refusal_ends_open(&decision, top, false, seen);
                (decision, ends)
            };
            if ends {
                self.failed(OpenFailure::page_refused());
            }
            // WKNavigationActionPolicyCancel = 0, Allow = 1.
            decide.call((self.act(decision) as isize,));
        }

        /// A new window (`target="_blank"`, `window.open`): an App's opens
        /// outside the app, another page of the instance in this one's
        /// place, and none of its own.
        #[unsafe(method(webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:))]
        fn new_window(
            &self,
            web: &AnyObject,
            _configuration: &AnyObject,
            action: &AnyObject,
            _features: &AnyObject,
        ) -> *mut AnyObject {
            let url = asked_for(action);
            let decision = self.ivars().surface.borrow().decide_new_window(&url);
            if self.act(decision) {
                load(web, &url, None);
            }
            std::ptr::null_mut()
        }

        /// A page's script gets no camera or microphone.
        #[unsafe(method(webView:requestMediaCapturePermissionForOrigin:initiatedByFrame:type:decisionHandler:))]
        fn capture(
            &self,
            _web: &AnyObject,
            _origin: &AnyObject,
            _frame: &AnyObject,
            _kind: isize,
            decide: &Block<dyn Fn(isize)>,
        ) {
            // WKPermissionDecisionDeny = 2.
            decide.call((2,));
        }

        /// The view's address changed.
        #[unsafe(method(observeValueForKeyPath:ofObject:change:context:))]
        fn address_changed(
            &self,
            _path: Option<&NSString>,
            web: Option<&AnyObject>,
            _change: Option<&AnyObject>,
            _context: *mut std::ffi::c_void,
        ) {
            if let Some(web) = web {
                self.landed(web);
            }
        }

        #[unsafe(method(webView:decidePolicyForNavigationResponse:decisionHandler:))]
        fn decide_response(
            &self,
            _web: &AnyObject,
            response: &AnyObject,
            decide: &block2::Block<dyn Fn(isize)>,
        ) {
            // SAFETY: WebKit's documented WKNavigationResponse; only an
            // NSHTTPURLResponse has a status.
            let (top, url, status, attachment, shows) = unsafe {
                let top: bool = msg_send![response, isForMainFrame];
                let shows: bool = msg_send![response, canShowMIMEType];
                let answer: Retained<NSURLResponse> = msg_send![response, response];
                let http = answer.downcast_ref::<NSHTTPURLResponse>();
                let disposition = http.and_then(|http| {
                    http.valueForHTTPHeaderField(&NSString::from_str("Content-Disposition"))
                });
                (
                    top,
                    absolute(msg_send![&answer, URL]),
                    http.map_or(0, |http| http.statusCode()) as i64,
                    disposition.is_some_and(|value| is_attachment(&value.to_string())),
                    shows,
                )
            };
            let (refused, answer) = {
                let surface = self.ivars().surface.borrow();
                (
                    surface.refused(top, status),
                    surface.answer(&url, top, status, attachment, shows),
                )
            };
            // Before the App's page showed, an error page ends the open.
            let failed = refused.is_some_and(|why| self.failed(why));
            // WKNavigationResponsePolicyCancel = 0, Allow = 1, Download = 2.
            decide.call((match answer {
                _ if failed => 0,
                Loaded::Drop => 0,
                Loaded::Save => 2,
                Loaded::Show => 1,
            },));
        }

        #[unsafe(method(webView:navigationAction:didBecomeDownload:))]
        fn action_downloads(&self, web: &AnyObject, _action: &AnyObject, download: &AnyObject) {
            self.downloads(web, download);
        }

        #[unsafe(method(webView:navigationResponse:didBecomeDownload:))]
        fn response_downloads(&self, web: &AnyObject, _response: &AnyObject, download: &AnyObject) {
            self.downloads(web, download);
        }

        /// The page a load led to is there. The view's address named it
        /// before, and does not change again.
        #[unsafe(method(webView:didCommitNavigation:))]
        fn did_commit(&self, web: &AnyObject, _navigation: Option<&AnyObject>) {
            let url = page_of(web);
            self.ivars().surface.borrow_mut().committed(&url);
            self.landed(web);
        }

        #[unsafe(method(webView:didFinishNavigation:))]
        fn did_finish(&self, web: &AnyObject, _navigation: Option<&AnyObject>) {
            let url = page_of(web);
            let ivars = self.ivars();
            let signing_in = {
                let mut surface = ivars.surface.borrow_mut();
                if !surface.signed_in {
                    // The exact completion page: the session cookie is in
                    // the view's store, and the App's page loads.
                    if url == surface.completion_url {
                        surface.signed_in = true;
                        true
                    } else {
                        false
                    }
                } else {
                    false
                }
            };
            if signing_in {
                // In its place: going back never leads to the sign-in.
                run_script(web, &replace_with(&ivars.page));
                return;
            }
            let decision = ivars.surface.borrow().decide_landed(&url);
            if decision != Decision::Load {
                self.act(decision);
                return;
            }
            let ready = {
                let mut surface = ivars.surface.borrow_mut();
                let ready = surface.signed_in && !surface.ready;
                surface.ready |= surface.signed_in;
                ready
            };
            if ready && let Some(started) = ivars.started.borrow_mut().take() {
                started(Ok(()));
            }
        }

        #[unsafe(method(webView:didFailProvisionalNavigation:withError:))]
        fn did_fail_provisional(&self, _web: &AnyObject, _navigation: Option<&AnyObject>, error: &NSError) {
            self.load_failed(error);
        }

        #[unsafe(method(webView:didFailNavigation:withError:))]
        fn did_fail(&self, _web: &AnyObject, _navigation: Option<&AnyObject>, error: &NSError) {
            self.load_failed(error);
        }

        #[unsafe(method(webView:runJavaScriptAlertPanelWithMessage:initiatedByFrame:completionHandler:))]
        fn alert(
            &self,
            web: &AnyObject,
            message: &NSString,
            frame: &AnyObject,
            done: &Block<dyn Fn()>,
        ) {
            let done = done.copy();
            self.dialog(web, frame, message, None, false, move |_| done.call(()));
        }

        #[unsafe(method(webView:runJavaScriptConfirmPanelWithMessage:initiatedByFrame:completionHandler:))]
        fn confirm(
            &self,
            web: &AnyObject,
            message: &NSString,
            frame: &AnyObject,
            done: &Block<dyn Fn(Bool)>,
        ) {
            let done = done.copy();
            self.dialog(web, frame, message, None, true, move |answer| {
                done.call((Bool::new(answer.is_some()),));
            });
        }

        #[unsafe(method(webView:runJavaScriptTextInputPanelWithPrompt:defaultText:initiatedByFrame:completionHandler:))]
        fn prompt(
            &self,
            web: &AnyObject,
            message: &NSString,
            text: Option<&NSString>,
            frame: &AnyObject,
            done: &Block<dyn Fn(*mut NSString)>,
        ) {
            let done = done.copy();
            let empty = NSString::new();
            let text = Some(text.unwrap_or(&empty));
            self.dialog(web, frame, message, text, true, move |answer| {
                let text = answer.map(|text| NSString::from_str(&text));
                done.call((text.as_deref().map_or(std::ptr::null_mut(), |t| {
                    std::ptr::from_ref(t).cast_mut()
                }),));
            });
        }

        /// `<input type=file>`: the system's own panel, which shows the
        /// page only what the user picks. WebKit asks for it only on the
        /// user's click, in any frame, as iOS shows its own picker.
        #[unsafe(method(webView:runOpenPanelWithParameters:initiatedByFrame:completionHandler:))]
        fn open_panel(
            &self,
            web: &AnyObject,
            parameters: &AnyObject,
            _frame: &AnyObject,
            done: &Block<dyn Fn(*mut NSArray<NSURL>)>,
        ) {
            let done = done.copy();
            // SAFETY: WebKit's WKOpenPanelParameters, on the main thread.
            let (several, folders): (bool, bool) = unsafe {
                (
                    msg_send![parameters, allowsMultipleSelection],
                    msg_send![parameters, allowsDirectories],
                )
            };
            let panel = open_panel(several, folders);
            let asks = Asks::Web(self.retain());
            let window = asks_on(web);
            ask_for_files(&panel, window.as_deref(), asks, move |files| {
                done.call((files.as_deref().map_or(std::ptr::null_mut(), |f| {
                    std::ptr::from_ref(f).cast_mut()
                }),));
            });
        }

        #[unsafe(method(webViewWebContentProcessDidTerminate:))]
        fn process_terminated(&self, _web: &AnyObject) {
            if !self.failed(unavailable("the page crashed as it loaded")) {
                ended(&self.ivars().session, Ended::Crashed);
            }
        }
    }
);

impl WebDelegate {
    fn new(
        mtm: MainThreadMarker,
        session: String,
        name: String,
        surface: WebSurface,
        page: String,
        started: Started,
    ) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(WebIvars {
            session,
            name,
            question: Question::default(),
            surface: RefCell::new(surface),
            page,
            started: RefCell::new(Some(started)),
        });
        // SAFETY: NSObject's designated initializer.
        unsafe { msg_send![super(this), init] }
    }

    /// Shows the page's own dialog on the window, as iOS shows it over the
    /// app: from the App's own page while it is on show, one at a time.
    /// `done` gets what was typed (nothing without a `field`), or `None`
    /// when it was dismissed or never shown.
    fn dialog(
        &self,
        web: &AnyObject,
        frame: &AnyObject,
        message: &NSString,
        field: Option<&NSString>,
        confirm: bool,
        done: impl FnOnce(Option<String>) + 'static,
    ) {
        let mtm = self.mtm();
        // SAFETY: WebKit's documented WKFrameInfo.
        let (top, url) = unsafe {
            let top: bool = msg_send![frame, isMainFrame];
            let request: Option<Retained<AnyObject>> = msg_send![frame, request];
            let url: Option<Retained<NSURL>> = request.and_then(|request| msg_send![&request, URL]);
            (top, absolute(url))
        };
        let ivars = self.ivars();
        let window = asks_on(web).filter(|_| ivars.surface.borrow().may_ask(&url, top));
        let input = field.map(|text| {
            let input = NSTextField::textFieldWithString(text, mtm);
            input.setFrame(NSRect::new(
                NSPoint::new(0.0, 0.0),
                NSSize::new(ACCESSORY_WIDTH, input.fittingSize().height),
            ));
            input
        });
        let typed = input.clone();
        let answer = Box::new(move |agreed: bool| {
            done(agreed.then(|| typed.map_or_else(String::new, |t| t.stringValue().to_string())));
        });
        ivars.question.ask(window.is_some(), answer, || {
            let window = window.expect("asked only with a window");
            let alert = NSAlert::new(mtm);
            alert.setMessageText(&NSString::from_str(&ivars.name));
            let text = NSString::from_str(dialog_text(&message.to_string()));
            let long = long_text(&text, mtm);
            if long.is_none() {
                alert.setInformativeText(&text);
            }
            alert.addButtonWithTitle(&NSString::from_str("OK"));
            if confirm {
                // Escape answers a button of this title.
                alert.addButtonWithTitle(&NSString::from_str("Cancel"));
            }
            let sheet = alert.window();
            // A page that asks again and again cannot keep Hatch from
            // quitting: the App stops, and its question with it.
            sheet.setPreventsApplicationTerminationWhenModal(false);
            if let Some(accessory) = accessory(long.as_deref(), input.as_deref(), mtm) {
                alert.setAccessoryView(Some(&accessory));
                alert.layout();
            }
            if let Some(input) = &input {
                sheet.setInitialFirstResponder(Some(input));
            }
            let this = self.retain();
            let shown = sheet.clone();
            let ended = RcBlock::new(move |response: NSModalResponse| {
                // Off the window before the page goes on: its next dialog
                // finds the window free.
                shown.orderOut(None);
                let ok = response == NSAlertFirstButtonReturn;
                this.ivars().question.answered(ok);
            });
            alert.beginSheetModalForWindow_completionHandler(&window, Some(&ended));
            Box::new(move || window.endSheet_returnCode(&sheet, NSModalResponseCancel))
        });
    }

    /// What the page asked for goes to the Downloads folder.
    fn downloads(&self, web: &AnyObject, download: &AnyObject) {
        let host = APPS.with_borrow(|apps| apps.host.clone());
        if let Some(host) = host.and_then(|host| host.upgrade()) {
            let origin = self.ivars().surface.borrow().origin.clone();
            macos_downloads::take(self.mtm(), &host, &origin, web, download.retain());
        }
    }

    /// Does what `decision` says beyond loading; whether the view loads.
    fn act(&self, decision: Decision) -> bool {
        let ivars = self.ivars();
        match decision {
            Decision::Load => true,
            // A download is WebKit's to begin.
            Decision::Block | Decision::Download => false,
            Decision::External(_) | Decision::Link(_)
                if !ivars.surface.borrow().leads_away(on_screen(&ivars.session)) =>
            {
                false
            }
            Decision::External(url) => {
                #[cfg(test)]
                tests::TOLD.with_borrow_mut(|told| told.push(url.clone()));
                #[cfg(not(test))]
                super::open_url(&url);
                false
            }
            Decision::Link(link) => {
                #[cfg(test)]
                tests::TOLD.with_borrow_mut(|told| told.push(link.clone()));
                let host = APPS.with_borrow(|apps| apps.host.clone());
                if let Some(host) = host.and_then(|host| host.upgrade()) {
                    host.open_link(&link);
                }
                false
            }
            Decision::Expired => {
                self.close();
                false
            }
        }
    }

    /// The view's browser session ended, and so does the App's or the
    /// page's, or its open: from now on the page leads nowhere.
    fn close(&self) {
        self.ivars().surface.borrow_mut().signed_in = false;
        if !self.failed(unavailable("The view could not sign in.")) {
            ended(&self.ivars().session, Ended::Closed);
        }
    }

    fn load_failed(&self, error: &NSError) {
        let domain = error.domain().to_string();
        match LoadError::of(&domain, error.code() as i64) {
            LoadError::Replaced => {}
            LoadError::Refused => {
                self.failed(OpenFailure::page_refused());
            }
            LoadError::Failed => {
                self.failed(unavailable(&error.localizedDescription().to_string()));
            }
        }
    }

    /// A load failed: before the view's page showed, the open fails;
    /// whether it was still opening.
    fn failed(&self, why: OpenFailure) -> bool {
        let Some(started) = self.ivars().started.borrow_mut().take() else {
            return false;
        };
        started(Err(why));
        true
    }

    /// The instance's pages move by their own routing, without a load to
    /// decide: one the platform UI has a screen for opens there, the
    /// sign-in page means the session ended, and any other the view may not
    /// show is left again.
    fn landed(&self, web: &AnyObject) {
        let ivars = self.ivars();
        // SAFETY: WKWebView's documented URL.
        let url = absolute(unsafe { msg_send![web, URL] });
        // A load on its way, or where a redirect leads it: the navigation's
        // decision answers for those, and may leave the page here.
        if url != page_of(web) {
            return;
        }
        let decision = {
            let surface = ivars.surface.borrow();
            if surface.scope != Scope::Pages {
                return;
            }
            surface.decide_landed(&url)
        };
        if matches!(decision, Decision::Load) {
            page_at(&ivars.session, &url);
        }
        let leaves = matches!(decision, Decision::Link(_) | Decision::Block);
        self.act(decision);
        if leaves {
            // SAFETY: WKWebView's documented history.
            unsafe {
                if msg_send![web, canGoBack] {
                    let _: Option<Retained<AnyObject>> = msg_send![web, goBack];
                } else {
                    self.close();
                }
            }
        }
    }
}

fn unavailable(why: &str) -> OpenFailure {
    OpenFailure::new(OpenFailure::PACKAGE_UNAVAILABLE, why)
}

/// How wide a prompt's text field and a long text are.
const ACCESSORY_WIDTH: f64 = 260.0;
/// A dialog's text taller than this scrolls.
const TEXT_HEIGHT: f64 = 240.0;

/// A dialog's text in a view that scrolls, when it is taller than
/// [`TEXT_HEIGHT`]: an alert grows with its text, and its buttons would
/// leave the screen.
fn long_text(text: &NSString, mtm: MainThreadMarker) -> Option<Retained<NSView>> {
    let label = NSTextField::wrappingLabelWithString(text, mtm);
    label.setPreferredMaxLayoutWidth(ACCESSORY_WIDTH);
    if label.fittingSize().height <= TEXT_HEIGHT {
        return None;
    }
    let scroll = NSTextView::scrollableTextView(mtm);
    scroll.setFrame(NSRect::new(
        NSPoint::new(0.0, 0.0),
        NSSize::new(ACCESSORY_WIDTH, TEXT_HEIGHT),
    ));
    scroll.setDrawsBackground(false);
    let view = scroll.documentView()?.downcast::<NSTextView>().ok()?;
    view.setString(text);
    // Neither lets it take the focus, which would scroll it to its middle.
    view.setEditable(false);
    view.setSelectable(false);
    view.setDrawsBackground(false);
    view.setFont(label.font().as_deref());
    view.setTextColor(label.textColor().as_deref());
    Some(Retained::into_super(scroll))
}

/// `long` above `input`, or the one there is.
fn accessory(
    long: Option<&NSView>,
    input: Option<&NSTextField>,
    mtm: MainThreadMarker,
) -> Option<Retained<NSView>> {
    const GAP: f64 = 8.0;
    let (Some(long), Some(input)) = (long, input) else {
        return long
            .or(input.map(|input| -> &NSView { input }))
            .map(NSView::retain);
    };
    let below = input.frame().size.height + GAP;
    let size = long.frame().size;
    long.setFrameOrigin(NSPoint::new(0.0, below));
    let both = NSView::initWithFrame(
        NSView::alloc(mtm),
        NSRect::new(
            NSPoint::new(0.0, 0.0),
            NSSize::new(size.width, size.height + below),
        ),
    );
    both.addSubview(long);
    both.addSubview(input);
    Some(both)
}

/// The window `web`'s questions show on, while the App is on show there
/// and nothing else asks on that window. A window other apps cover counts:
/// the question waits there for the user to come back, who has not said no.
fn asks_on(web: &AnyObject) -> Option<Retained<NSWindow>> {
    on_show(web.downcast_ref::<NSView>()?).filter(|window| window.attachedSheet().is_none())
}

fn class(name: &std::ffi::CStr) -> Option<&'static AnyClass> {
    AnyClass::get(name)
}

/// The address a WKNavigationAction goes to.
fn asked_for(action: &AnyObject) -> String {
    // SAFETY: WebKit's documented WKNavigationAction.
    unsafe {
        let request: Retained<AnyObject> = msg_send![action, request];
        absolute(msg_send![&request, URL])
    }
}

fn absolute(url: Option<Retained<NSURL>>) -> String {
    url.and_then(|u| u.absoluteString())
        .map(|s| s.to_string())
        .unwrap_or_default()
}

/// The address of the page `web` is at: its history's, as the view's own
/// already names a load that may never arrive.
fn page_of(web: &AnyObject) -> String {
    // SAFETY: WKWebView's documented history.
    unsafe {
        let history: Retained<AnyObject> = msg_send![web, backForwardList];
        let at: Option<Retained<AnyObject>> = msg_send![&history, currentItem];
        absolute(at.and_then(|at| msg_send![&at, URL]))
    }
}

/// Loads `address` in `web`: a POST of `form` when given (the handoff's
/// ticket goes in the body, never in an address).
fn load(web: &AnyObject, address: &str, form: Option<&str>) {
    let (Some(url), Some(requests)) = (
        NSURL::URLWithString(&NSString::from_str(address)),
        class(c"NSMutableURLRequest"),
    ) else {
        return;
    };
    // SAFETY: Foundation's and WebKit's documented API.
    unsafe {
        let request: Retained<AnyObject> = msg_send![requests, requestWithURL: &*url];
        if let Some(form) = form {
            let _: () = msg_send![&request, setHTTPMethod: &*NSString::from_str("POST")];
            let _: () = msg_send![
                &request,
                setValue: &*NSString::from_str("application/x-www-form-urlencoded"),
                forHTTPHeaderField: &*NSString::from_str("Content-Type")
            ];
            let body = NSData::with_bytes(form.as_bytes());
            let _: () = msg_send![&request, setHTTPBody: &*body];
        }
        let _: Option<Retained<AnyObject>> = msg_send![web, loadRequest: &*request];
    }
}

fn run_script(web: &AnyObject, script: &str) {
    // SAFETY: WKWebView's documented API, which takes no handler too.
    unsafe {
        let _: () = msg_send![
            web,
            evaluateJavaScript: &*NSString::from_str(script),
            completionHandler: std::ptr::null::<AnyObject>()
        ];
    }
}

/// The view draws nothing of its own under its page. It shows for a moment
/// before the page's first frame is there: the theme's background behind it
/// shows then, not white. The Web UI always draws a background; a web App may
/// count on the white one, so its view keeps that.
fn see_through(web: &AnyObject) {
    // WebKit has no documented call for it on macOS. Without this one the view
    // stays white.
    let sets = sel!(_setDrawsBackground:);
    // SAFETY: NSObject's documented check, then a setter that takes a BOOL.
    unsafe {
        let can: bool = msg_send![web, respondsToSelector: sets];
        if can {
            let _: () = msg_send![web, _setDrawsBackground: false];
        }
    }
}

/// Starts a web App or a page of the instance: a view with a store nothing
/// keeps (in memory, gone with the view), signed in with the session's
/// handoff, then on its page. `started` hears when the page showed or
/// failed.
fn web(mtm: MainThreadMarker, start: WebStart, started: Started) -> Shown {
    let is_page = start.scope == Scope::Pages;
    let surface = WebSurface::new(&start.origin, start.scope, &start.handoff);
    let delegate = WebDelegate::new(mtm, start.session, start.name, surface, start.page, started);
    // SAFETY: WebKit's documented API, sent dynamically (WebKit is linked
    // above, so its classes are there); a WKWebView is an NSView.
    let web = unsafe {
        let class = |name| class(name).expect("WebKit is linked");
        let config: Retained<AnyObject> = msg_send![class(c"WKWebViewConfiguration"), new];
        let store: Retained<AnyObject> =
            msg_send![class(c"WKWebsiteDataStore"), nonPersistentDataStore];
        let _: () = msg_send![&config, setWebsiteDataStore: &*store];
        if is_page {
            let token = NSString::from_str(pages::USER_AGENT_TOKEN);
            let _: () = msg_send![&config, setApplicationNameForUserAgent: &*token];
        }
        // Only a click opens a window (macOS lets scripts by default).
        let preferences: Retained<AnyObject> = msg_send![&config, preferences];
        let _: () = msg_send![
            &preferences,
            setJavaScriptCanOpenWindowsAutomatically: false
        ];
        let alloc: Allocated<AnyObject> = msg_send![class(c"WKWebView"), alloc];
        let web: Retained<AnyObject> =
            msg_send![alloc, initWithFrame: NSRect::ZERO, configuration: &*config];
        let _: () = msg_send![&web, setNavigationDelegate: &*delegate];
        let _: () = msg_send![&web, setUIDelegate: &*delegate];
        let _: () = msg_send![
            &web,
            addObserver: &*delegate,
            forKeyPath: &*NSString::from_str(ADDRESS),
            options: 0usize,
            context: std::ptr::null_mut::<std::ffi::c_void>()
        ];
        web
    };
    if is_page {
        see_through(&web);
    }
    load(
        &web,
        &start.handoff.consume_url,
        Some(&start.handoff.body()),
    );
    Shown::Web { web, delegate }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use hatch_desktop_core::apps::web::WebHandoff;
    use std::cell::Cell;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::time::{Duration, Instant};

    thread_local! {
        /// What a view told the host: the page it is at, the links it left
        /// by, and its session's end.
        pub(super) static TOLD: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
        /// Whether the user sees every view, for one that is in no window;
        /// `None`: what the surfaces say.
        pub(super) static SEEN: Cell<Option<bool>> = const { Cell::new(None) };
        /// No window is covered, for a test whose own always is.
        pub static UNCOVERED: Cell<bool> = const { Cell::new(false) };
    }

    /// Tickets answered by leading elsewhere: with a redirect, and with a
    /// page that goes there, as a proxy in front of the instance may.
    const LED: &str = "led-elsewhere-0123456789";
    const PROXY: &str = "proxy-0123456789abcdef";

    pub fn told() -> Vec<String> {
        TOLD.take()
    }

    /// `view` runs native session `session`, which shows in the surface `id`
    /// once there is one.
    pub fn add(session: &str, name: &str, view: &Rc<AppView>, channel: &HostChannel, id: &str) {
        APPS.with_borrow_mut(|apps| {
            let shown = Shown::Native {
                name: name.into(),
                view: view.clone(),
                channel: channel.clone(),
                question: Rc::default(),
            };
            apps.sessions.insert(session.into(), shown);
            apps.shows.insert(id.into(), session.into());
        });
        watch_visibility();
    }

    /// The surface that shows `session`.
    pub fn place_of(session: &str) -> Option<Retained<NSView>> {
        surface_of(session)?.1
    }

    /// Its id, once it is there.
    pub fn surface_id(session: &str) -> Option<String> {
        surface_of(session).map(|(id, _)| id)
    }

    /// An instance: the handoff, its pages, and `/hop`, which it answers
    /// with an App's screen.
    fn instance() -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                std::thread::spawn(move || {
                    let mut stream = stream.unwrap();
                    let mut asked = BufReader::new(stream.try_clone().unwrap());
                    let (mut head, mut length) = (Vec::new(), 0);
                    while !head.ends_with(b"\r\n\r\n") {
                        let from = head.len();
                        if asked.read_until(b'\n', &mut head).unwrap_or(0) == 0 {
                            return;
                        }
                        let line = String::from_utf8_lossy(&head[from..]).to_lowercase();
                        if let Some(value) = line.strip_prefix("content-length:") {
                            length = value.trim().parse().unwrap();
                        }
                    }
                    // Unread, it would reset the connection.
                    let mut body = vec![0; length];
                    asked.read_exact(&mut body).unwrap();
                    let asked_with = String::from_utf8_lossy(&body);
                    let asked_with = asked_with.trim_start_matches("ticket=");
                    let first = String::from_utf8_lossy(&head).into_owned();
                    let path = first.split(' ').nth(1).unwrap_or_default();
                    let to = match path {
                        "/api/auth/handoffs/consume" if asked_with == LED => Some("/apps"),
                        "/api/auth/handoffs/consume" if asked_with == PROXY => None,
                        "/api/auth/handoffs/consume" => Some("/api/auth/handoffs/complete"),
                        "/hop" => Some("/app/notes"),
                        // An App's page that leads to what follows.
                        _ => path.strip_prefix("/app/notes/embed/leaves?"),
                    };
                    let head = match to {
                        Some(to) => format!("303 See Other\r\nLocation: {to}"),
                        None => "200 OK\r\nContent-Type: text/html".into(),
                    };
                    if path == "/app/notes/embed/slow" {
                        std::thread::sleep(Duration::from_millis(500));
                    }
                    let page = match path {
                        "/app/notes/embed/goes" => {
                            "<script>setTimeout(()=>location.href='/apps')</script><img src=slow>"
                        }
                        "/api/auth/handoffs/consume" => {
                            "<script>location.href='http://sign-in.example.test/'</script>"
                        }
                        _ => "<a href=/hop>Open</a>",
                    };
                    let _ = write!(
                        stream,
                        "HTTP/1.1 {head}\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{page}",
                        page.len()
                    );
                });
            }
        });
        origin
    }

    /// Runs the main thread for `seconds`; what views told meanwhile.
    fn settle_for(seconds: f64) -> Vec<String> {
        // SAFETY: Foundation's documented API, on the main thread.
        unsafe {
            let date: Retained<AnyObject> = msg_send![
                class(c"NSDate").unwrap(),
                dateWithTimeIntervalSinceNow: seconds
            ];
            let now: Retained<AnyObject> = msg_send![class(c"NSRunLoop").unwrap(), currentRunLoop];
            let _: () = msg_send![&now, runUntilDate: &*date];
        }
        TOLD.take()
    }

    /// Runs the main thread until `done`, then as long again as a second
    /// report would take.
    fn settle(done: impl Fn(&[String]) -> bool) -> Vec<String> {
        let start = Instant::now();
        let mut told = Vec::new();
        while !done(&told) {
            assert!(start.elapsed() < Duration::from_secs(20), "{told:?}");
            told.extend(settle_for(0.05));
        }
        told.extend(settle_for(0.5));
        told
    }

    /// WebKit names a page as the view's address before it is there, and a
    /// redirect's target before it asks whether to go: only the decision
    /// answers for those. An App's screen opens once, and the page behind
    /// it stays where it was.
    pub fn a_page_leaves_for_a_screen(mtm: MainThreadMarker) {
        let origin = instance();
        let shown = web(
            mtm,
            WebStart {
                session: "s1".into(),
                name: "Hatch".into(),
                origin: origin.clone(),
                handoff: WebHandoff {
                    consume_url: format!("{origin}/api/auth/handoffs/consume"),
                    completion_url: format!("{origin}/api/auth/handoffs/complete"),
                    ticket: "t".repeat(24),
                },
                scope: Scope::Pages,
                page: format!("{origin}/passkeys"),
            },
            Box::new(|started| {
                started.unwrap();
                TOLD.with_borrow_mut(|told| told.push("started".into()));
            }),
        );
        let Shown::Web { web, .. } = &shown else {
            unreachable!()
        };
        // Nothing white shows before the page's first frame.
        // SAFETY: the getter of what `see_through` sets.
        let white: bool = unsafe { msg_send![&**web, _drawsBackground] };
        assert!(!white);
        let at = |path: &str| format!("at {origin}{path}");
        let opened = settle(|told| told.iter().any(|one| one == "started"));
        assert_eq!(opened.last().map(String::as_str), Some("started"));
        assert!(opened.contains(&at("/passkeys")), "{opened:?}");

        let leaves_from = |page: &str, leave: &str| {
            run_script(web, leave);
            let told = settle(|told| told.iter().any(|one| one.starts_with("hatch:")));
            let left: Vec<_> = told.iter().filter(|one| !one.starts_with("at ")).collect();
            assert_eq!(left, ["hatch:app/notes"], "{leave}: {told:?}");
            // SAFETY: WKWebView's documented URL.
            let url = absolute(unsafe { msg_send![&**web, URL] });
            assert_eq!(url, format!("{origin}{page}"), "{leave}");
        };
        // Off screen it stays where it is, and takes the user nowhere.
        SEEN.set(Some(false));
        for leave in [
            "location.href = '/hop'",
            "document.querySelector('a').click()",
            "location.href = 'https://elsewhere.example/a'",
        ] {
            run_script(web, leave);
            let told = settle_for(1.0);
            assert!(told.iter().all(|one| one.starts_with("at ")), "{told:?}");
        }
        SEEN.set(Some(true));

        // The page the view opened with has none before it to go back to.
        leaves_from("/passkeys", "location.href = '/hop'");

        // A load to another page, and the page's own routing.
        run_script(web, "location.href = '/passkeys/more'");
        assert_eq!(settle(|told| !told.is_empty()), [at("/passkeys/more")]);
        run_script(web, "history.pushState({}, '', '/passkeys/add')");
        assert_eq!(settle(|told| !told.is_empty()), [at("/passkeys/add")]);

        for leave in [
            "location.href = '/hop'",
            "document.querySelector('a').click()",
            "location.href = '/app/notes'",
        ] {
            leaves_from("/passkeys/add", leave);
        }
        shown.stop();
    }

    /// What the UI hears of an App whose page cannot come, and that no
    /// session ended with it. A page that is there and only asks to go
    /// elsewhere stays, and its App opens.
    pub(in super::super) fn an_app_led_elsewhere_does_not_open(mtm: MainThreadMarker) {
        let origin = instance();
        for (page, ticket, told) in [
            ("leaves?/apps", "t", "page_refused"),
            ("leaves?http://sign-in.example.test/", "t", "page_refused"),
            ("", LED, "page_refused"),
            ("", PROXY, "page_refused"),
            ("leaves?/login", "t", "package_unavailable"),
            ("goes", "t", "started"),
        ] {
            let view = web(
                mtm,
                WebStart {
                    session: "s1".into(),
                    name: "Notes".into(),
                    origin: origin.clone(),
                    handoff: WebHandoff {
                        consume_url: format!("{origin}/api/auth/handoffs/consume"),
                        completion_url: format!("{origin}/api/auth/handoffs/complete"),
                        ticket: ticket.into(),
                    },
                    scope: Scope::App {
                        target: "/app/notes/embed/".into(),
                    },
                    page: format!("{origin}/app/notes/embed/{page}"),
                },
                Box::new(|started| {
                    let heard = started.map_or_else(|why| why.code, |()| "started");
                    TOLD.with_borrow_mut(|told| told.push(heard.into()));
                }),
            );
            assert_eq!(settle(|told| !told.is_empty()), [told], "{page}");
            view.stop();
        }
    }

    /// An engine for an action runs in an app that shows nothing and has no
    /// window, as one that Shortcuts started.
    pub(in super::super) fn an_action_runs_with_no_window(mtm: MainThreadMarker) {
        use nsh_platform_macos::objc2_app_kit::{NSApplication, NSApplicationActivationPolicy};
        let app = NSApplication::sharedApplication(mtm);
        let nothing = NSApplicationActivationPolicy::Prohibited;
        app.setActivationPolicy(nothing);
        app.finishLaunching();
        let channel = HostChannel::new();
        let action = serde_json::json!({ "requestId": "r1", "name": "water" });
        channel.set_params(serde_json::Map::from_iter([(
            "appAction".to_owned(),
            action,
        )]));
        // The engine calls from its own thread.
        let (tell, told) = std::sync::mpsc::channel();
        channel.handle("done", move |call| {
            tell.send(call.data()["requestId"].clone()).unwrap();
            call.resolve(Value::Null);
        });
        let id = "com.example.water";
        let view = AppView::new(
            mtm,
            AppOptions {
                app_id: id.into(),
                host: channel.clone(),
                ..AppOptions::default()
            },
        );
        let code = r#"
import { target, setup } from 'nsh:rt';
import { host } from 'nsh';
target?.('0.11.0');
setup(null, null, null, null, '{"id":"com.example.water","name":"water"}');
setTimeout(() => host.call('done', host.params.appAction), 50);
"#;
        let mut bundle = nsh_engine::Bundle::source(code.to_owned()).with_app_id(Some(id));
        let may = serde_json::json!({ "host": ["done"] });
        let may = nsh_core::access::Capabilities::from_json(&may).unwrap();
        bundle.policy.declared = Some(may.clone());
        bundle.policy.granted = Some(may);
        view.load(bundle.into());
        let start = Instant::now();
        let answer = loop {
            settle_for(0.02);
            if let Ok(answer) = told.try_recv() {
                break answer;
            }
            assert!(start.elapsed() < Duration::from_secs(20), "no answer");
        };
        assert_eq!(answer, "r1");
        assert!(app.windows().is_empty());
        assert_eq!(app.activationPolicy(), nothing);
        view.stop();
    }

    #[test]
    fn an_action_needs_no_window() {
        super::super::macos_main_thread::run("an action runs with no window");
    }

    #[test]
    fn a_page_leaves_for_a_screen_once() {
        super::super::macos_main_thread::run("a page leaves for a screen");
    }

    #[test]
    fn an_app_led_elsewhere_says_so() {
        super::super::macos_main_thread::run("an App led elsewhere does not open");
    }

    /// Leaving the process drops a thread's values newest first: the
    /// window (and the surfaces in it) after the Apps' views. A surface
    /// dropped then must not panic, which would abort the process.
    #[test]
    fn a_surface_dropped_after_the_apps_views_does_nothing() {
        struct Window(std::sync::mpsc::Sender<bool>);
        impl Drop for Window {
            fn drop(&mut self) {
                let _ = self.0.send(forget_surface("v1", |_| true));
            }
        }
        thread_local! {
            static WINDOW: RefCell<Option<Window>> = const { RefCell::new(None) };
        }
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            WINDOW.set(Some(Window(tx)));
            assert!(forget_surface("v1", |_| true));
        })
        .join()
        .unwrap();
        assert_eq!(rx.recv(), Ok(false));
    }
}
