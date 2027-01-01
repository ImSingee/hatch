//! App sessions on Windows (`apps.open`, `apps.attach`): a `native` App
//! runs in an NSH view of its own, a `web` App in a WebView2
//! ([`super::win_web`]). Each session's view lives here, on the UI thread,
//! and is shown in the `HatchAppSurface` component of the view id the
//! platform UI attaches it to; a component that goes away only takes the
//! view out of the window, and the session keeps running.
//!
//! A child window would cover all the platform UI draws, its sheets and
//! dialogs included. So a surface shows a session as a DirectComposition
//! visual, which NSH stacks in the order it draws: what the UI draws later
//! is above the App. The visual of a native App is its window's content;
//! the window itself is in one nobody sees ([`Reader`]), which leaves it
//! alive, painting and with the keyboard, but the system no longer gives it
//! the mouse. The engine's window does ([`engine_proc`]): NSH hears each
//! message first, and one whose hit test ended at a surface goes on to the
//! App there.

use super::win::appearance;
use super::win_access::Reader;
use super::win_cover::Cover;
use super::win_web::{self, WebApp};
use super::{main_hwnd, on_main, win_dialog, win_menu, win_pick, win_share};
use crate::shell::DesktopHost;
use hatch_desktop_core::apps::APP_SURFACE_COMPONENT;
use hatch_desktop_core::apps::device::{Pick, Picked, Share, Unpicked, Wanted};
use hatch_desktop_core::apps::sessions::{Ended, NativeStart, Runner, Started, WebStart};
use hatch_desktop_core::apps::web::Question;
use hatch_desktop_core::apps::{OpenFailure, Runtime};
use hatch_desktop_core::ground::Ground;
use hatch_desktop_core::host::MenuCommand;
use nsh_engine::HostChannel;
use nsh_platform_windows::{
    AppOptions, AppView, CacheLocation, CacheOptions, ComponentContext, FocusDirection, Limits,
    NativeComponent, Placement, Pointer, Wheel,
};
use serde_json::Value;
use std::cell::{Cell, RefCell};
use std::collections::{HashMap, HashSet};
use std::ffi::c_void;
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::{Arc, OnceLock, Weak};
use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, POINT, WPARAM};
use windows::Win32::Graphics::DirectComposition::{
    IDCompositionDesktopDevice, IDCompositionRectangleClip, IDCompositionVisual2,
    IDCompositionVisual3,
};
use windows::Win32::Graphics::Dwm::{DWMWA_CLOAKED, DwmGetWindowAttribute};
use windows::Win32::Graphics::Gdi::{MapWindowPoints, RDW_INVALIDATE, RDW_UPDATENOW, RedrawWindow};
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoUninitialize,
};
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::Accessibility::{CUIAutomation, IUIAutomation};
use windows::Win32::UI::Controls::WM_MOUSELEAVE;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetCapture, GetFocus, GetKeyState, GetLastInputInfo, LASTINPUTINFO, SetFocus, VK_F6, VK_SHIFT,
    VK_TAB,
};
use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, CreateWindowExW, DestroyWindow, GWL_EXSTYLE, GWL_STYLE, GetCursorPos,
    GetWindowLongPtrW, HC_ACTION, HCBT_SETFOCUS, IsChild, IsIconic, IsWindow, IsWindowVisible,
    LWA_ALPHA, MSG, PM_REMOVE, RegisterWindowMessageW, SW_HIDE, SWP_FRAMECHANGED, SWP_NOACTIVATE,
    SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW, SendMessageW, SetLayeredWindowAttributes,
    SetParent, SetWindowLongPtrW, SetWindowPos, SetWindowsHookExW, ShowWindow, WH_CBT,
    WH_GETMESSAGE, WINDOW_EX_STYLE, WM_APP, WM_CAPTURECHANGED, WM_KEYDOWN, WM_LBUTTONDBLCLK,
    WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MBUTTONDBLCLK, WM_MBUTTONDOWN, WM_MBUTTONUP, WM_MOUSEHWHEEL,
    WM_MOUSEMOVE, WM_MOUSEWHEEL, WM_NCDESTROY, WM_POINTERCAPTURECHANGED, WM_POINTERDOWN,
    WM_POINTERUP, WM_POINTERUPDATE, WM_RBUTTONDBLCLK, WM_RBUTTONDOWN, WM_RBUTTONUP, WM_SETCURSOR,
    WM_XBUTTONDBLCLK, WM_XBUTTONDOWN, WM_XBUTTONUP, WS_CHILD, WS_CLIPCHILDREN, WS_EX_LAYERED,
    WindowFromPoint, XBUTTON1,
};
use windows::core::{IUnknown, Interface, Result as WinResult, w};

/// The runner the host's App sessions use on this machine. A machine
/// without the WebView2 runtime runs native Apps only.
pub fn apps_runner(host: &Arc<DesktopHost>) -> Option<Arc<dyn Runner>> {
    let mut runtimes = vec![Runtime::Native];
    match win_web::runtime_version() {
        Some(version) => {
            log::info!("hatch: WebView2 {version}");
            runtimes.push(Runtime::Web);
        }
        None => log::warn!("hatch: no WebView2 runtime: web Apps do not open"),
    }
    Some(Arc::new(WinRunner {
        host: Arc::downgrade(host),
        web_data: win_web::data_folder(host.shell().web_data()),
        runtimes,
    }))
}

struct WinRunner {
    host: Weak<DesktopHost>,
    /// WebView2's own folder.
    web_data: PathBuf,
    runtimes: Vec<Runtime>,
}

/// A native App's engine, in a window of its own.
struct NativeApp {
    view: Rc<AppView>,
    channel: HostChannel,
    /// Shown in its place until it draws.
    cover: RefCell<Option<Cover>>,
    /// The file dialog the App waits on.
    question: Rc<Question>,
}

/// A session's view.
#[derive(Clone)]
enum Shown {
    Native(Rc<NativeApp>),
    Web(Rc<WebApp>),
}

/// What the UI thread keeps: the sessions' views, the surfaces the
/// platform UI shows, and which session each surface shows.
#[derive(Default)]
struct Apps {
    host: Option<Weak<DesktopHost>>,
    sessions: HashMap<String, Shown>,
    /// Each mounted `HatchAppSurface`, by view id.
    surfaces: HashMap<String, Rc<Slot>>,
    /// What the host last heard was on screen.
    reported: Option<HashSet<String>>,
    /// The session each view id shows, or is to show once its surface
    /// mounts.
    shows: HashMap<String, String>,
    /// Holds the windows of sessions no surface shows ([`parked`]).
    parked: Option<isize>,
}

thread_local! {
    static APPS: RefCell<Apps> = RefCell::default();
    /// The App that had the keyboard as the window went to the background.
    static KEYBOARD: RefCell<Option<Shown>> = const { RefCell::new(None) };
}

/// The app quits: every session stops now, on the UI thread, while the
/// windows are still there.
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

/// The engine's window goes: a window takes its children along, so the
/// sessions leave it first.
pub fn leave_engine() {
    for slot in slots() {
        slot.show(None);
    }
}

/// The main window goes to the background: the App that has the keyboard
/// gets it back with the window ([`take_keyboard`]).
pub fn keep_keyboard() {
    let has = slots()
        .iter()
        .filter_map(|slot| slot.shown())
        .find(Shown::has_focus);
    KEYBOARD.replace(has);
}

/// The main window has the keyboard again; whether an App took it. A window
/// that was minimized gets it twice, so what [`keep_keyboard`] found stays.
pub fn take_keyboard() -> bool {
    let Some(app) = KEYBOARD.with_borrow(Clone::clone) else {
        return false;
    };
    let shows = slots()
        .iter()
        .any(|slot| slot.at.get().is_some() && slot.shown().is_some_and(|shown| shown.is(&app)));
    shows && app.focus(FocusDirection::Programmatic)
}

/// The platform UI has another ground: a web App is dark or light with it. A
/// native one has a theme of its own ([`WinRunner::set_ground`]).
pub fn follow_ground() {
    let sessions: Vec<_> = APPS.with_borrow(|apps| apps.sessions.values().cloned().collect());
    for shown in sessions {
        if let Shown::Web(app) = shown {
            app.follow_ground();
        }
    }
}

/// The main window moved: pop-ups of web Apps follow it.
pub fn window_moved() {
    for slot in slots() {
        if let Some(Shown::Web(web)) = slot.shown() {
            web.window_moved();
        }
    }
}

fn slots() -> Vec<Rc<Slot>> {
    APPS.with_borrow(|apps| apps.surfaces.values().cloned().collect())
}

/// The hidden child of the main window that holds the windows no surface
/// shows: they keep the window's scale, and the system never shows them.
pub(super) fn parked() -> Option<HWND> {
    if let Some(raw) = APPS.with_borrow(|apps| apps.parked) {
        let hwnd = HWND(raw as *mut c_void);
        // SAFETY: a plain query.
        if unsafe { IsWindow(Some(hwnd)) }.as_bool() {
            return Some(hwnd);
        }
    }
    // SAFETY: makes a hidden window of a system class in our own window.
    let made = unsafe {
        CreateWindowExW(
            WINDOW_EX_STYLE(0),
            w!("STATIC"),
            w!(""),
            WS_CHILD,
            0,
            0,
            0,
            0,
            Some(main_hwnd()?),
            None,
            None,
            None,
        )
    };
    match made {
        Ok(hwnd) => {
            APPS.with_borrow_mut(|apps| apps.parked = Some(hwnd.0 as isize));
            Some(hwnd)
        }
        Err(error) => {
            log::error!("hatch: no window to keep App sessions in: {error}");
            None
        }
    }
}

pub(super) fn host() -> Option<Arc<DesktopHost>> {
    APPS.with_borrow(|apps| apps.host.clone())
        .and_then(|host| host.upgrade())
}

pub(super) fn take_host(host: Weak<DesktopHost>) {
    APPS.with_borrow_mut(|apps| apps.host = Some(host));
    watch_visibility();
}

fn add_session(session: String, shown: Shown) {
    APPS.with_borrow_mut(|apps| apps.sessions.insert(session, shown));
}

impl Runner for WinRunner {
    fn runtimes(&self) -> &[Runtime] {
        &self.runtimes
    }

    fn start_native(&self, start: NativeStart, started: Started) {
        let host = self.host.clone();
        on_main(Box::new(move || {
            take_host(host);
            let session = start.session.clone();
            match native(start) {
                Ok(app) => {
                    add_session(session, Shown::Native(Rc::new(app)));
                    started(Ok(()));
                }
                Err(why) => started(Err(OpenFailure::new(OpenFailure::PACKAGE_UNAVAILABLE, why))),
            }
        }));
    }

    fn start_web(&self, start: WebStart, started: Started) {
        let host = self.host.clone();
        let data = self.web_data.clone();
        on_main(Box::new(move || {
            take_host(host);
            let session = start.session.clone();
            let app = WebApp::new(start, started);
            add_session(session, Shown::Web(app.clone()));
            app.open(&data);
        }));
    }

    fn stop(&self, session: &str) {
        let session = session.to_owned();
        on_main(Box::new(move || stop_session(&session)));
    }

    fn attach(&self, session: &str, view_id: &str, reply: Box<dyn FnOnce(bool) + Send>) {
        let (session, view_id) = (session.to_owned(), view_id.to_owned());
        on_main(Box::new(move || reply(attach(&session, &view_id))));
    }

    /// The queue runs in order: once `done` runs there, every start and
    /// stop queued before it has, and a stopped engine's thread was joined
    /// (NSH writes its storage back as it drops).
    fn settle(&self, done: Box<dyn FnOnce() + Send>) {
        on_main(done);
    }

    fn set_ground(&self, session: &str, ground: Ground) {
        let session = session.to_owned();
        on_main(Box::new(move || {
            APPS.with_borrow(|apps| {
                if let Some(Shown::Native(app)) = apps.sessions.get(&session) {
                    app.set_ground(ground);
                }
            });
        }));
    }

    fn send(&self, session: &str, name: &str, data: Value) {
        let (session, name) = (session.to_owned(), name.to_owned());
        on_main(Box::new(move || {
            APPS.with_borrow(|apps| {
                if let Some(Shown::Native(app)) = apps.sessions.get(&session)
                    && let Err(why) = app.channel.send(name.clone(), data)
                {
                    log::warn!("hatch: {name} did not reach App session {session}: {why}");
                }
            });
        }));
    }

    fn pick(&self, session: &str, pick: Pick, reply: Box<dyn FnOnce(Picked) + Send>) {
        let session = session.to_owned();
        on_main(Box::new(move || {
            let question = APPS.with_borrow(|apps| match apps.sessions.get(&session)? {
                Shown::Native(app) => Some(app.question.clone()),
                Shown::Web(_) => None,
            });
            match question.filter(|_| on_screen(&session)) {
                None => reply(Err(Unpicked::NotInFront)),
                Some(_) if !win_dialog::free() => reply(Err(Unpicked::Busy)),
                Some(question) => win_pick::pick(question, &pick, reply),
            }
        }));
    }

    fn has_share(&self) -> bool {
        win_share::available()
    }

    fn share(
        &self,
        session: &str,
        share: Share,
        wanted: Wanted,
        reply: Box<dyn FnOnce(Result<(), Unpicked>) + Send>,
    ) {
        let session = session.to_owned();
        let show = move |ready: WinResult<_>| {
            // Making it ready may have taken a while.
            if !wanted() || !on_screen(&session) {
                return Err(Unpicked::NotInFront);
            }
            if !win_dialog::free() {
                return Err(Unpicked::Busy);
            }
            let window = main_hwnd().ok_or(Unpicked::NotInFront)?;
            let shown = ready.and_then(|ready| win_share::show(window, ready));
            shown.map_err(|error| {
                log::error!("hatch: the share sheet did not show: {error}");
                Unpicked::Failed
            })
        };
        win_share::prepare(share, Box::new(move |ready| reply(show(ready))));
    }
}

/// Shows `session` in view `view_id`; `false` when it does not run.
pub(super) fn attach(session: &str, view_id: &str) -> bool {
    let runs = APPS.with_borrow_mut(|apps| {
        if !apps.sessions.contains_key(session) {
            return false;
        }
        // A session shows in one view: the one attached last.
        apps.shows.retain(|_, s| s != session);
        apps.shows.insert(view_id.to_owned(), session.to_owned());
        true
    });
    if runs {
        mount(view_id);
    }
    runs
}

pub(super) fn stop_session(session: &str) {
    let shown = APPS.with_borrow_mut(|apps| {
        apps.shows.retain(|_, s| s != session);
        apps.sessions.remove(session)
    });
    if let Some(shown) = shown {
        shown.stop();
    }
    report_visible();
}

/// Starts a native App, or one of its widgets: its package's bundle under
/// the grant of its catalog, its own storage and caches, and a channel that
/// answers only its bridge's calls.
fn native(start: NativeStart) -> Result<NativeApp, String> {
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
                on_main(Box::new(move || {
                    report_visible();
                    work();
                }));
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
    let app = NativeApp::new(
        AppOptions {
            app_id: start.nsh_app_id,
            title: start.name,
            data_dir: Some(start.storage),
            cache: CacheOptions::at(CacheLocation::Dir(start.cache)),
            limits: Limits {
                memory_bytes: start.heap_bytes,
                ..Limits::default()
            },
            asset_base: Some(nsh_core::image::loader::AssetBase::Directory(
                start.loaded.assets,
            )),
            ..AppOptions::default()
        },
        channel,
        start.ground,
    )?;
    app.view.load(bundle.into());
    Ok(app)
}

impl NativeApp {
    /// An engine in a window the system draws only as a visual's content.
    fn new(options: AppOptions, channel: HostChannel, ground: Ground) -> Result<Self, String> {
        let parent = parked().ok_or("there is no window to show it in")?;
        let view = AppView::new(
            Some(parent),
            AppOptions {
                host: channel.clone(),
                ..options
            },
        )
        .map_err(|e| format!("the App's view was not made: {e}"))?;
        view.set_appearance(appearance(ground));
        let cover = Cover::new(parent, ground)
            .inspect_err(|error| log::warn!("hatch: an App opens on no ground: {error}"))
            .ok();
        let app = Self {
            view,
            channel,
            cover: RefCell::new(cover),
            question: Rc::default(),
        };
        if let Err(error) = layer(app.hwnd()) {
            app.stop();
            return Err(format!("the App's window was not set up: {error}"));
        }
        Ok(app)
    }

    fn hwnd(&self) -> HWND {
        self.view.hwnd()
    }

    /// Its window, and the one shown in its place until it draws.
    fn windows(&self) -> Vec<HWND> {
        let cover = self.cover.borrow().as_ref().map(Cover::hwnd);
        std::iter::once(self.hwnd()).chain(cover).collect()
    }

    /// What the system draws in it goes with `ground`, which shows until the
    /// App draws.
    fn set_ground(&self, ground: Ground) {
        self.view.set_appearance(appearance(ground));
        if let Some(cover) = &*self.cover.borrow() {
            cover.set_ground(ground);
        }
    }

    /// Its first frame is there: it shows from now on.
    fn first_frame(self: &Rc<Self>) {
        let Some(cover) = self.cover.take() else {
            return;
        };
        if let Some(slot) = slot_of(self.hwnd()) {
            // Drawn before it shows: NSH's own ground is in the window yet.
            // SAFETY: a plain call on a window of this thread.
            let _ = unsafe {
                RedrawWindow(
                    Some(self.hwnd()),
                    None,
                    None,
                    RDW_INVALIDATE | RDW_UPDATENOW,
                )
            };
            Shown::Native(self.clone()).dress(&slot);
        }
        drop(cover);
    }

    fn has_focus(&self) -> bool {
        // SAFETY: plain queries.
        unsafe {
            let focus = GetFocus();
            focus == self.hwnd() || IsChild(self.hwnd(), focus).as_bool()
        }
    }

    fn stop(&self) {
        self.question.stop();
        self.view.stop();
        self.cover.take();
        // SAFETY: the engine's window, on its thread.
        let _ = unsafe { DestroyWindow(self.hwnd()) };
    }

    /// Gives the keyboard back to the platform UI when this App has it.
    fn yield_focus(&self, engine: HWND) {
        if self.has_focus() {
            // SAFETY: a window of this thread.
            let _ = unsafe { SetFocus(Some(engine)) };
        }
    }
}

/// Makes `hwnd` a window a visual can show: layered, as DirectComposition
/// asks of a window it reads. A layered child window needs the app's manifest
/// (`app.manifest`).
fn layer(hwnd: HWND) -> WinResult<()> {
    // SAFETY: plain calls on a window of this thread.
    unsafe {
        let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, style | WS_EX_LAYERED.0 as isize);
        SetLayeredWindowAttributes(hwnd, COLORREF(0), 255, LWA_ALPHA)?;
        SetWindowSubclass(hwnd, Some(app_proc), SUBCLASS, 0).ok()
    }
}

impl Shown {
    /// The same session's view.
    fn is(&self, other: &Shown) -> bool {
        match (self, other) {
            (Shown::Native(a), Shown::Native(b)) => Rc::ptr_eq(a, b),
            (Shown::Web(a), Shown::Web(b)) => Rc::ptr_eq(a, b),
            _ => false,
        }
    }

    fn stop(&self) {
        // Out of the surface it is in, if any.
        for slot in slots() {
            if slot.shown().is_some_and(|shown| shown.is(self)) {
                slot.show(None);
            }
        }
        ROUTE.with_borrow_mut(|route| route.forget(self));
        KEYBOARD.with_borrow_mut(|app| {
            if app.as_ref().is_some_and(|app| app.is(self)) {
                *app = None;
            }
        });
        match self {
            Shown::Native(app) => app.stop(),
            Shown::Web(app) => app.stop(),
        }
    }

    /// Joins `slot`'s window.
    fn enter(&self, slot: &Rc<Slot>) {
        match self {
            Shown::Native(app) => {
                let Some(reader) = slot.reader.borrow().as_ref().map(Reader::hwnd) else {
                    return;
                };
                for hwnd in app.windows() {
                    // SAFETY: two windows of this thread.
                    if let Err(error) = unsafe { SetParent(hwnd, Some(reader)) } {
                        log::error!(
                            "hatch: an App's window did not join the platform UI's: {error}"
                        );
                    }
                }
            }
            Shown::Web(app) => app.enter(slot),
        }
        self.dress(slot);
        self.place(slot, slot.at.get().as_ref());
    }

    fn leave(&self, slot: &Slot) {
        match self {
            Shown::Native(app) => {
                app.yield_focus(slot.engine);
                for hwnd in app.windows() {
                    // SAFETY: windows of this thread.
                    unsafe {
                        let _ = ShowWindow(hwnd, SW_HIDE);
                        if let Err(error) = SetParent(hwnd, parked()) {
                            log::error!("hatch: an App's window did not leave: {error}");
                        }
                    }
                }
            }
            Shown::Web(app) => app.leave(slot.engine),
        }
    }

    /// Draws in `slot`'s visual, once it has one.
    fn dress(&self, slot: &Slot) {
        let visuals = slot.visuals.borrow();
        let Some(visuals) = &*visuals else { return };
        let done = match self {
            // SAFETY: DirectComposition calls on live objects of this
            // thread, with a live window.
            Shown::Native(app) => unsafe {
                let cover = app.cover.borrow().as_ref().map(Cover::hwnd);
                visuals
                    .device
                    .CreateSurfaceFromHwnd(cover.unwrap_or(app.hwnd()))
                    .and_then(|content| visuals.inner.SetContent(&content))
            },
            Shown::Web(app) => app.draw_in(Some(&visuals.inner)),
        };
        if let Err(error) = done {
            log::error!("hatch: an App's view does not show: {error}");
        }
        visuals.commit();
    }

    /// Where the frame just drawn put the surface; `None` when it drew
    /// none.
    fn place(&self, slot: &Slot, at: Option<&Placement>) {
        let app = match self {
            Shown::Native(app) => app,
            Shown::Web(app) => return app.place(slot.engine, at),
        };
        let hwnd = app.hwnd();
        let Some(at) = at else {
            app.yield_focus(slot.engine);
            for hwnd in app.windows() {
                // SAFETY: a plain call on a window of this thread.
                let _ = unsafe { ShowWindow(hwnd, SW_HIDE) };
            }
            return;
        };
        // SAFETY: plain calls on a window of this thread.
        unsafe {
            let hidden = !IsWindowVisible(hwnd).as_bool();
            for hwnd in app.windows() {
                let _ = SetWindowPos(
                    hwnd,
                    None,
                    0,
                    0,
                    at.size.0,
                    at.size.1,
                    SWP_NOACTIVATE | SWP_NOZORDER | SWP_SHOWWINDOW,
                );
            }
            if let Some(cover) = &*app.cover.borrow() {
                cover.draw();
            }
            if hidden {
                // A hidden window may have lost its content.
                self.dress(slot);
            }
        }
    }

    fn focus(&self, direction: FocusDirection) -> bool {
        match self {
            // SAFETY: plain calls on a window of this thread.
            Shown::Native(app) => unsafe {
                let taken = SetFocus(Some(app.hwnd())).is_ok();
                if !taken || direction == FocusDirection::Programmatic {
                    return taken;
                }
                // The Tab that led here goes on to a control of the App's.
                let tab = Some(WPARAM(VK_TAB.0.into()));
                SendMessageW(app.hwnd(), WM_KEYDOWN, tab, None);
                give_back_unused(app.hwnd(), 10);
                true
            },
            Shown::Web(app) => app.focus(direction),
        }
    }

    fn has_focus(&self) -> bool {
        match self {
            Shown::Native(app) => app.has_focus(),
            Shown::Web(app) => app.has_focus(),
        }
    }

    fn yield_focus(&self, engine: HWND) {
        match self {
            Shown::Native(app) => app.yield_focus(engine),
            Shown::Web(app) => app.yield_focus(engine),
        }
    }

    /// Whether the App follows the mouse wherever it goes (a press began in
    /// it).
    fn holds_mouse(&self) -> bool {
        match self {
            // SAFETY: a plain query.
            Shown::Native(app) => unsafe { GetCapture() == app.hwnd() },
            Shown::Web(app) => app.pressed(),
        }
    }

    /// A mouse message of `engine`'s window at `point` in it.
    fn mouse(&self, engine: HWND, msg: u32, wparam: WPARAM, point: POINT) {
        match self {
            Shown::Native(app) => {
                let mut at = [point];
                // SAFETY: windows of this thread; the message takes plain
                // values.
                unsafe {
                    MapWindowPoints(Some(engine), Some(app.hwnd()), &mut at);
                    SendMessageW(app.hwnd(), msg, Some(wparam), Some(packed(at[0])));
                }
            }
            Shown::Web(app) => app.mouse(msg, wparam, point),
        }
    }

    fn mouse_left(&self) {
        match self {
            Shown::Native(app) => {
                TOLD_LEFT.set(true);
                // SAFETY: a window of this thread.
                unsafe { SendMessageW(app.hwnd(), WM_MOUSELEAVE, None, None) };
                TOLD_LEFT.set(false);
            }
            Shown::Web(app) => app.mouse_left(),
        }
    }

    /// A message whose position is on the screen, or in the system's
    /// record of a touch: the same for every window.
    fn pass_on(&self, engine: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) {
        match self {
            // SAFETY: a window of this thread.
            Shown::Native(app) => unsafe {
                SendMessageW(app.hwnd(), msg, Some(wparam), Some(lparam));
            },
            Shown::Web(app) => app.pass_on(engine, msg, wparam, lparam),
        }
    }
}

/// The surface's top left in its window, in pixels.
pub(super) fn origin(at: &Placement) -> POINT {
    POINT {
        x: at.matrix.M31.round() as i32,
        y: at.matrix.M32.round() as i32,
    }
}

fn packed(p: POINT) -> LPARAM {
    LPARAM(((p.y as isize) << 16) | (p.x as isize & 0xffff))
}

/// The position a mouse message carries, in its window's client pixels.
fn point(lparam: LPARAM) -> POINT {
    POINT {
        x: i32::from(lparam.0 as i16),
        y: i32::from((lparam.0 >> 16) as i16),
    }
}

// ---- the surfaces ----

/// The visuals a surface shows its session in: the outer one has the
/// surface's visible part and opacity, the inner one its place and corners,
/// as NSH stacks its own web views.
struct Visuals {
    device: IDCompositionDesktopDevice,
    outer: IDCompositionVisual2,
    inner: IDCompositionVisual2,
    corners: IDCompositionRectangleClip,
}

impl Visuals {
    fn new(device: &IDCompositionDesktopDevice) -> WinResult<Self> {
        // SAFETY: plain calls on the live device and the visuals made here.
        unsafe {
            let outer = device.CreateVisual()?;
            let inner = device.CreateVisual()?;
            let corners = device.CreateRectangleClip()?;
            inner.SetClip(&corners)?;
            outer.AddVisual(&inner, true, None)?;
            Ok(Self {
                device: device.clone(),
                outer,
                inner,
                corners,
            })
        }
    }

    fn place(&self, at: &Placement) -> WinResult<()> {
        let [tl, tr, br, bl] = at.radii;
        let c = &self.corners;
        // SAFETY: plain calls on the live visuals, on their thread.
        unsafe {
            self.inner.SetTransform2(&at.matrix)?;
            c.SetLeft2(0.0)?;
            c.SetTop2(0.0)?;
            c.SetRight2(at.size.0 as f32)?;
            c.SetBottom2(at.size.1 as f32)?;
            c.SetTopLeftRadiusX2(tl)?;
            c.SetTopLeftRadiusY2(tl)?;
            c.SetTopRightRadiusX2(tr)?;
            c.SetTopRightRadiusY2(tr)?;
            c.SetBottomRightRadiusX2(br)?;
            c.SetBottomRightRadiusY2(br)?;
            c.SetBottomLeftRadiusX2(bl)?;
            c.SetBottomLeftRadiusY2(bl)?;
            self.outer.SetClip2(&at.clip)?;
            self.outer
                .cast::<IDCompositionVisual3>()?
                .SetOpacity2(at.alpha.clamp(0.0, 1.0))
        }
    }

    /// Shows what changed now: a window that draws no new frame commits
    /// nothing by itself.
    fn commit(&self) {
        // SAFETY: a plain call on the live device, on its thread.
        if let Err(error) = unsafe { self.device.Commit() } {
            log::warn!("hatch: an App's view was not composed: {error}");
        }
    }

    fn clear(&self) {
        // SAFETY: a plain call on the live visual, on its thread.
        let _ = unsafe { self.inner.SetContent(None::<&IUnknown>) };
        self.commit();
    }
}

/// A mounted surface.
pub(super) struct Slot {
    /// The window of the engine that shows it.
    pub(super) engine: HWND,
    pub(super) ctx: ComponentContext,
    visuals: RefCell<Option<Visuals>>,
    /// Where the last frame drew it; `None`: it did not.
    at: Cell<Option<Placement>>,
    /// NSH took it out of a window that is minimized or hidden, where `at`
    /// stays: how many checks found the window open since ([`settle_places`]).
    taken_out: Cell<Option<u8>>,
    shown: RefCell<Option<Shown>>,
    /// Answers screen readers for what it shows.
    reader: RefCell<Option<Reader>>,
}

impl Slot {
    /// Puts the unseen window where the App is on screen. Whether it made
    /// the window just now.
    fn stand_reader(&self) -> bool {
        let shows = self.shown.borrow().is_some();
        let mut reader = self.reader.borrow_mut();
        let missing = reader.is_none();
        if shows && missing {
            match Reader::new(self.engine) {
                Ok(made) => *reader = Some(made),
                Err(error) => log::error!("hatch: an App has no window here: {error}"),
            }
        }
        match (&*reader, self.at.get().filter(|_| shows)) {
            (Some(reader), Some(at)) => {
                let corner = origin(&at);
                reader.place((corner.x, corner.y), at.size);
            }
            (Some(reader), None) => reader.hide(),
            (None, _) => {}
        }
        missing && reader.is_some()
    }

    fn shown(&self) -> Option<Shown> {
        self.shown.borrow().clone()
    }

    /// Shows `new` in place of what it shows. No borrow is held while the
    /// views move: Win32 calls send messages.
    fn show(self: &Rc<Self>, new: Option<Shown>) {
        let old = self.shown.replace(new.clone());
        match (&old, &new) {
            (Some(old), Some(new)) if old.is(new) => return,
            _ => {}
        }
        if let Some(old) = old {
            ROUTE.with_borrow_mut(|route| route.forget(&old));
            old.leave(self);
            if let Some(visuals) = &*self.visuals.borrow() {
                visuals.clear();
            }
        }
        self.stand_reader();
        if let Some(new) = new {
            new.enter(self);
        }
    }

    /// A frame drew it at `at`; `None`: it did not.
    fn put(self: &Rc<Self>, at: Option<Placement>) {
        self.taken_out.set(None);
        let before = self.at.replace(at);
        if before == at {
            return;
        }
        if let (Some(at), Some(visuals)) = (&at, &*self.visuals.borrow())
            && let Err(error) = visuals.place(at)
        {
            log::warn!("hatch: an App's view was not placed: {error}");
        }
        // An App's window is in this one: shown after it, hidden before it.
        let late = at.is_some() && self.stand_reader();
        if let Some(shown) = self.shown() {
            if late {
                // It could not enter before.
                shown.enter(self);
            } else {
                shown.place(self, at.as_ref());
            }
        }
        // Only hidden, not made: an App enters it as it is made.
        if at.is_none()
            && let Some(reader) = &*self.reader.borrow()
        {
            reader.hide();
        }
        if before.is_some() != at.is_some() {
            on_main(Box::new(report_visible));
        }
    }

    /// Whether the user can see it: drawn, in a window that is open, not
    /// minimized and on this virtual desktop. (Win32 does not say whether
    /// other apps' windows cover it.)
    fn seen(&self) -> bool {
        let Some(window) = main_hwnd().filter(|_| self.at.get().is_some()) else {
            return false;
        };
        let mut cloaked = 0u32;
        // SAFETY: plain queries with a local out value of the size given.
        unsafe {
            let _ = DwmGetWindowAttribute(
                window,
                DWMWA_CLOAKED,
                (&raw mut cloaked).cast(),
                size_of::<u32>() as u32,
            );
            IsWindowVisible(window).as_bool() && !IsIconic(window).as_bool() && cloaked == 0
        }
    }
}

/// Answers `WM_GETOBJECT`, asked of the window `reader`, for the App there.
pub(super) fn read(reader: HWND, wparam: WPARAM, lparam: LPARAM) -> Option<LRESULT> {
    let asked = |slot: &Rc<Slot>| {
        // Held while its window is made or moved, which asks for nothing.
        let own = slot.reader.try_borrow().ok()?;
        own.as_ref().filter(|own| own.is(reader)).map(|_| ())
    };
    match slots().into_iter().find(|s| asked(s).is_some())?.shown()? {
        // Its own window is in there.
        Shown::Native(_) => None,
        Shown::Web(app) => app.read(reader, wparam, lparam),
    }
}

/// The component the signed-in platform UI shows App sessions in, and the
/// input of the ones it shows.
pub fn register_surface(view: &AppView) {
    let engine = view.hwnd();
    route_input(engine);
    view.register_component(
        APP_SURFACE_COMPONENT,
        Rc::new(move |ctx| {
            Box::new(Surface {
                slot: Rc::new(Slot {
                    engine,
                    ctx,
                    visuals: RefCell::new(None),
                    at: Cell::new(None),
                    taken_out: Cell::new(None),
                    shown: RefCell::new(None),
                    reader: RefCell::new(None),
                }),
                view_id: None,
            }) as Box<dyn NativeComponent>
        }),
    );
}

struct Surface {
    slot: Rc<Slot>,
    view_id: Option<String>,
}

/// Forgets view `id`'s surface when it is `slot`. `false` once the
/// thread's views are gone: a surface dropped as the process exits may
/// outlive them, and has nothing left to do.
fn forget_surface(id: &str, is: impl FnOnce(&Rc<Slot>) -> bool) -> bool {
    APPS.try_with(|apps| {
        let surfaces = &mut apps.borrow_mut().surfaces;
        if surfaces.get(id).is_some_and(is) {
            surfaces.remove(id);
        }
    })
    .is_ok()
}

impl Surface {
    fn unmount(&mut self) {
        if let Some(id) = self.view_id.take() {
            if !forget_surface(&id, |slot| Rc::ptr_eq(slot, &self.slot)) {
                return;
            }
            // The session keeps running; only its view leaves the window.
            self.slot.show(None);
            report_visible();
            // Once a surface that takes over in the same turn has mounted.
            on_main(Box::new(dismiss_left));
        }
    }
}

impl NativeComponent for Surface {
    fn composed(&self) -> bool {
        true
    }

    fn visual(&mut self, device: &IDCompositionDesktopDevice) -> Option<IDCompositionVisual2> {
        let visuals = Visuals::new(device)
            .inspect_err(|error| log::error!("hatch: no visual for an App: {error}"))
            .ok()?;
        // A new visual in place of one that was drawn already (the display
        // device was lost) hears of no new place.
        if let Some(at) = self.slot.at.get()
            && let Err(error) = visuals.place(&at)
        {
            log::warn!("hatch: an App's view was not placed: {error}");
        }
        let outer = visuals.outer.clone();
        self.slot.visuals.replace(Some(visuals));
        if let Some(shown) = self.slot.shown() {
            shown.dress(&self.slot);
        }
        Some(outer)
    }

    /// NSH takes every surface out of a window that is minimized or hidden,
    /// and puts it back with the first frame after. The App stays where it was
    /// meanwhile: hidden, it would lose the keyboard it is to have when the
    /// window is back, and its dialog.
    fn placed(&mut self, at: Option<Placement>) {
        if at.is_none() && self.slot.at.get().is_some() && !window_open() {
            self.slot.taken_out.set(Some(0));
            return;
        }
        self.slot.put(at);
    }

    fn set_prop(&mut self, name: &str, value: Option<&Value>) {
        if name != "viewId" {
            return;
        }
        self.unmount();
        let Some(id) = value.and_then(Value::as_str) else {
            return;
        };
        APPS.with_borrow_mut(|apps| apps.surfaces.insert(id.to_owned(), self.slot.clone()));
        self.view_id = Some(id.to_owned());
        mount(id);
    }

    /// NSH's hit test ended here: the message it answers is the App's too.
    /// NSH asks about points beside the surface as well, which are those of
    /// what stands there.
    fn hit(&self, x: f32, y: f32, (width, height): (f32, f32)) -> bool {
        let inside = x >= 0.0 && y >= 0.0 && x < width && y < height;
        let takes = inside && self.slot.shown.borrow().is_some();
        if takes {
            HIT.replace(Some(self.slot.clone()));
        }
        takes
    }

    /// The App gets the message itself ([`engine_proc`]).
    fn pointer(&mut self, _event: &Pointer) -> bool {
        true
    }

    fn wheel(&mut self, _event: &Wheel) -> bool {
        let shows = self.slot.shown.borrow().is_some();
        if shows {
            HIT.replace(Some(self.slot.clone()));
            TOOK_WHEEL.set(true);
        }
        shows
    }

    /// Tab or a click landed on the surface: the App's view takes the
    /// keyboard.
    fn focus(&mut self, direction: FocusDirection) -> bool {
        self.slot
            .shown()
            .is_some_and(|shown| shown.focus(direction))
    }

    fn blur(&mut self) {
        if let Some(shown) = self.slot.shown() {
            shown.yield_focus(self.slot.engine);
        }
    }
}

impl Drop for Surface {
    fn drop(&mut self) {
        self.unmount();
        // Once NSH let go of the visuals it stacked the surface with.
        on_main(Box::new(|| {
            if slots().is_empty() {
                recompose();
            }
        }));
    }
}

/// Has the system show again what the platform UI draws. NSH drops the
/// window's composition with its last surface, and when no App's own is left
/// either, Windows Server 2022 shows the window blank, whatever it
/// draws, until its frame changes.
fn recompose() {
    let Some(window) = main_hwnd() else { return };
    let how = SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE;
    // SAFETY: a plain call on a window of this thread.
    if let Err(error) = unsafe { SetWindowPos(window, None, 0, 0, 0, 0, how) } {
        log::warn!("hatch: the window was not composed again: {error}");
    }
}

/// Shows in view `id`'s surface the session attached to it, once both are
/// there. Until the surface is, the session leaves the view it was in.
fn mount(id: &str) {
    let found = APPS.with_borrow(|apps| {
        let session = apps.shows.get(id)?;
        let shown = apps.sessions.get(session)?.clone();
        Some((apps.surfaces.get(id).cloned(), shown))
    });
    let Some((slot, shown)) = found else {
        return;
    };
    for other in slots() {
        let here = slot.as_ref().is_some_and(|slot| Rc::ptr_eq(slot, &other));
        if !here && other.shown().is_some_and(|s| s.is(&shown)) {
            other.show(None);
        }
    }
    if let Some(slot) = slot {
        slot.show(Some(shown));
    }
    report_visible();
}

/// Tells the host which sessions are on screen: those shown in a surface
/// the user can see ([`Slot::seen`]). Checked as surfaces and sessions
/// change, and every second for what no message tells.
fn report_visible() {
    let (host, visible) = APPS.with_borrow_mut(|apps| {
        let visible: HashSet<String> = apps
            .shows
            .iter()
            .filter(|(id, _)| apps.surfaces.get(*id).is_some_and(|slot| slot.seen()))
            .map(|(_, session)| session.clone())
            .filter(|session| apps.sessions.contains_key(session))
            .collect();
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
pub(super) fn on_screen(session: &str) -> bool {
    APPS.with_borrow(|apps| {
        apps.shows
            .iter()
            .any(|(id, shown)| shown == session && apps.surfaces.get(id).is_some_and(|s| s.seen()))
    })
}

/// Takes away the dialogs of Apps that left the UI's screen while they
/// waited (a link or the host's own switch goes past a sheet): over
/// another screen, one would seem to be that screen's. A window that is
/// covered, minimized or hidden keeps its dialog.
fn dismiss_left() {
    let left: Vec<_> = APPS.with_borrow(|apps| {
        let placed = |shown: &Shown| {
            let mut slots = apps.surfaces.values();
            slots.any(|slot| slot.at.get().is_some() && slot.shown().is_some_and(|s| s.is(shown)))
        };
        apps.sessions
            .values()
            .filter(|shown| match shown {
                Shown::Native(app) => app.question.waits() && !placed(shown),
                Shown::Web(app) => app.asks() && !app.placed(),
            })
            .cloned()
            .collect()
    });
    // Outside the borrow: the App goes on as it hears the answer.
    for shown in left {
        match shown {
            Shown::Native(app) => app.question.dismiss(),
            Shown::Web(app) => app.dismiss_question(),
        }
    }
}

/// Whether the main window is open and not minimized.
fn window_open() -> bool {
    // SAFETY: plain queries.
    main_hwnd().is_some_and(|window| unsafe {
        IsWindowVisible(window).as_bool() && !IsIconic(window).as_bool()
    })
}

/// A surface NSH took out of a hidden window and did not put back once the
/// window was open for a second is no longer drawn: the platform UI went to
/// another screen meanwhile.
fn settle_places() {
    let open = window_open();
    for slot in slots() {
        match slot.taken_out.get() {
            None => {}
            Some(_) if !open => slot.taken_out.set(Some(0)),
            Some(0) => slot.taken_out.set(Some(1)),
            Some(_) => slot.put(None),
        }
    }
}

/// Starts the once-a-second visibility check, once.
fn watch_visibility() {
    static STARTED: std::sync::Once = std::sync::Once::new();
    STARTED.call_once(|| {
        std::thread::spawn(|| {
            loop {
                std::thread::sleep(std::time::Duration::from_secs(1));
                on_main(Box::new(|| {
                    settle_places();
                    report_visible();
                    dismiss_left();
                }));
            }
        });
    });
}

/// The platform ends a session itself: the host tells the UI why.
pub(super) fn ended(session: &str, reason: Ended) {
    #[cfg(test)]
    ENDED.with_borrow_mut(|ended| ended.push((session.to_owned(), reason)));
    if let Some(host) = host() {
        let session = session.to_owned();
        // Off the UI thread: the host stops the session, which comes back
        // here.
        std::thread::spawn(move || host.app_ended(&session, reason));
    }
}

/// A `hatch:` link the user followed in a web App.
pub(super) fn open_link(link: &str) {
    #[cfg(test)]
    LEFT.with_borrow_mut(|left| left.push(link.to_owned()));
    if let Some(host) = host() {
        host.open_link(link);
    }
}

/// An address for the system to open.
pub(super) fn leave_app(url: &str) {
    #[cfg(test)]
    LEFT.with_borrow_mut(|left| left.extend(super::win_open::openable(url)));
    #[cfg(not(test))]
    super::open_url(url);
}

// ---- input ----

/// Names our window procedures among a window's subclasses.
const SUBCLASS: usize = 1;

/// Which App the engine window's messages go on to.
#[derive(Default)]
struct Route {
    /// The App the mouse is over.
    over: Option<Shown>,
    /// The App a press began in: it gets the mouse until every button is
    /// up.
    pressed: Option<Shown>,
    /// The App each touch began in, by pointer id.
    touches: HashMap<u32, Shown>,
}

impl Route {
    /// `shown` left: no message goes to it any more.
    fn forget(&mut self, shown: &Shown) {
        for app in [&mut self.over, &mut self.pressed] {
            if app.as_ref().is_some_and(|app| app.is(shown)) {
                *app = None;
            }
        }
        self.touches.retain(|_, app| !app.is(shown));
    }
}

thread_local! {
    static ROUTE: RefCell<Route> = RefCell::default();
    /// The surface NSH's hit test ended at during the message it answers.
    static HIT: RefCell<Option<Rc<Slot>>> = const { RefCell::new(None) };
    /// NSH offered the wheel to a surface.
    static TOOK_WHEEL: Cell<bool> = const { Cell::new(false) };
    /// The engine window whose press NSH answers now.
    static PRESSING: Cell<isize> = const { Cell::new(0) };
    /// NSH answers a button's release, and lets go of the mouse with it.
    static RELEASING: Cell<bool> = const { Cell::new(false) };
    /// We say the mouse left the App, not the system.
    static TOLD_LEFT: Cell<bool> = const { Cell::new(false) };
}

/// Sends the input over `engine`'s surfaces on to their Apps.
fn route_input(engine: HWND) {
    thread_local! {
        static HOOKED: Cell<bool> = const { Cell::new(false) };
    }
    // SAFETY: a window procedure and hooks of this thread, on this thread's
    // window; they live as long as the program.
    unsafe {
        // As NSH draws a frame it validates its window, and without this
        // style the windows in it too: an App that waits to be painted would
        // lose that paint, and NSH asks for no other until it came.
        let style = GetWindowLongPtrW(engine, GWL_STYLE);
        SetWindowLongPtrW(engine, GWL_STYLE, style | WS_CLIPCHILDREN.0 as isize);
        if !SetWindowSubclass(engine, Some(engine_proc), SUBCLASS, 0).as_bool() {
            log::error!("hatch: Apps get no input");
        }
        if !HOOKED.replace(true) {
            let thread = GetCurrentThreadId();
            if let Err(error) = SetWindowsHookExW(WH_CBT, Some(focus_hook), None, thread) {
                log::warn!("hatch: a click in an App makes it lose the keyboard first: {error}");
            }
            if let Err(error) = SetWindowsHookExW(WH_GETMESSAGE, Some(key_hook), None, thread) {
                log::warn!("hatch: no key leads out of a native App: {error}");
            }
        }
    }
}

/// NSH gives its window the keyboard on every press, before the App under
/// the press can take it: an App that has it would lose it and get it back
/// on each click. The press is the App's: the platform UI does not take
/// the keyboard for it.
unsafe extern "system" fn focus_hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code == HCBT_SETFOCUS as i32 && app_is_pressed(HWND(wparam.0 as *mut _)) {
        return LRESULT(1);
    }
    // SAFETY: the hook chain's own contract.
    unsafe { CallNextHookEx(None, code, wparam, lparam) }
}

/// Whether NSH answers a press in `engine`'s window that is an App's.
pub(super) fn app_is_pressed(engine: HWND) -> bool {
    engine.0 as isize == PRESSING.get()
        && HIT.with(|hit| hit.try_borrow().is_ok_and(|hit| hit.is_some()))
}

/// F6 leads out of a native App, as it does between the parts of a window
/// (Tab stays among the App's controls: NSH does not say that the last one was
/// passed). It becomes a message of ours before NSH's own hook, set earlier
/// and so called later, may give it to an App that takes every key.
unsafe extern "system" fn key_hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    // SAFETY: the message about to leave the queue, which the hook may change.
    if code == HC_ACTION as i32
        && wparam.0 == PM_REMOVE.0 as usize
        && let Some(msg) = unsafe { (lparam.0 as *mut MSG).as_mut() }
        && msg.message == WM_KEYDOWN
        && msg.wParam.0 == usize::from(VK_F6.0)
        && slot_of(msg.hwnd).is_some()
    {
        msg.message = leave_message();
    }
    // SAFETY: the hook chain's own contract.
    unsafe { CallNextHookEx(None, code, wparam, lparam) }
}

/// Tells a native App's window that the keyboard leaves it.
fn leave_message() -> u32 {
    static MESSAGE: OnceLock<u32> = OnceLock::new();
    // SAFETY: registers a name.
    *MESSAGE.get_or_init(|| unsafe { RegisterWindowMessageW(w!("HatchLeaveApp")) })
}

fn is_press(msg: u32) -> bool {
    matches!(
        msg,
        WM_LBUTTONDOWN
            | WM_RBUTTONDOWN
            | WM_MBUTTONDOWN
            | WM_XBUTTONDOWN
            | WM_LBUTTONDBLCLK
            | WM_RBUTTONDBLCLK
            | WM_MBUTTONDBLCLK
            | WM_XBUTTONDBLCLK
    )
}

fn is_release(msg: u32) -> bool {
    matches!(
        msg,
        WM_LBUTTONUP | WM_RBUTTONUP | WM_MBUTTONUP | WM_XBUTTONUP
    )
}

/// The engine window's messages: NSH answers each one, and what it found
/// over a surface goes on to the App there.
unsafe extern "system" fn engine_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _id: usize,
    _data: usize,
) -> LRESULT {
    // SAFETY: the next procedure of the same window's message.
    let answer = || unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) };
    // The mouse's Back button goes back in the platform UI wherever it is
    // pressed, over an App too, as Alt+Left does.
    if matches!(msg, WM_XBUTTONDOWN | WM_XBUTTONDBLCLK | WM_XBUTTONUP)
        && (wparam.0 >> 16) as u16 == XBUTTON1
    {
        if msg == WM_XBUTTONUP {
            win_menu::run(MenuCommand::Back);
        }
        return LRESULT(1);
    }
    let mouse = msg == WM_MOUSEMOVE || is_press(msg) || is_release(msg);
    let screen = matches!(
        msg,
        WM_SETCURSOR
            | WM_MOUSEWHEEL
            | WM_MOUSEHWHEEL
            | WM_POINTERDOWN
            | WM_POINTERUPDATE
            | WM_POINTERUP
            | WM_POINTERCAPTURECHANGED
    );
    if !mouse && !screen {
        match msg {
            WM_MOUSELEAVE => mouse_left_engine(hwnd),
            WM_CAPTURECHANGED if !RELEASING.get() => {
                // The App's own window took over, or the press is lost.
                let pressed = ROUTE.with_borrow_mut(|route| route.pressed.take());
                if let Some(Shown::Web(app)) = pressed {
                    app.press_lost();
                }
            }
            WM_NCDESTROY => {
                ROUTE.take();
                // SAFETY: undoes `route_input` as the window goes.
                let _ = unsafe { RemoveWindowSubclass(hwnd, Some(engine_proc), SUBCLASS) };
            }
            _ => {}
        }
        return answer();
    }

    // A press that began in the platform UI is its own wherever it goes.
    // SAFETY: a plain query.
    let held = unsafe { GetCapture() } == hwnd;
    // NSH may send its window another of these messages while it answers.
    let outer = (
        HIT.take(),
        TOOK_WHEEL.replace(false),
        PRESSING.replace(if is_press(msg) { hwnd.0 as isize } else { 0 }),
    );
    let releasing = RELEASING.replace(is_release(msg));
    let mine = answer();
    RELEASING.set(releasing);
    PRESSING.set(outer.2);
    let wheel = TOOK_WHEEL.replace(outer.1);
    let hit = HIT.replace(outer.0).and_then(|slot| slot.shown());

    if mouse {
        let target = ROUTE.with_borrow_mut(|route| {
            let target = route.pressed.clone().or_else(|| hit.filter(|_| !held));
            if is_press(msg) {
                route.pressed.clone_from(&target);
            } else if is_release(msg) && wparam.0 & MOUSE_BUTTONS == 0 {
                route.pressed = None;
            }
            target
        });
        mouse_over(target.clone());
        if let Some(app) = target {
            app.mouse(hwnd, msg, wparam, point(lparam));
        }
        return mine;
    }
    let id = wparam.0 as u32 & 0xffff;
    let target = match msg {
        WM_SETCURSOR => hit.filter(|_| !held),
        WM_MOUSEWHEEL | WM_MOUSEHWHEEL => hit.filter(|_| wheel),
        _ => ROUTE.with_borrow_mut(|route| match msg {
            WM_POINTERDOWN => {
                let app = hit?;
                route.touches.insert(id, app.clone());
                Some(app)
            }
            WM_POINTERUPDATE => route.touches.get(&id).cloned(),
            _ => route.touches.remove(&id),
        }),
    };
    if let Some(app) = target {
        app.pass_on(hwnd, msg, wparam, lparam);
    }
    mine
}

/// The buttons among the keys a mouse message says are down: MK_LBUTTON,
/// MK_RBUTTON, MK_MBUTTON, MK_XBUTTON1 and MK_XBUTTON2.
pub(super) const MOUSE_BUTTONS: usize = 0x73;

/// The mouse is over `app` now; the App it was over hears that it left.
fn mouse_over(app: Option<Shown>) {
    let left = ROUTE.with_borrow_mut(|route| {
        let same = match (&route.over, &app) {
            (Some(a), Some(b)) => a.is(b),
            (None, None) => true,
            _ => false,
        };
        if same {
            return None;
        }
        std::mem::replace(&mut route.over, app)
    });
    if let Some(left) = left {
        left.mouse_left();
    }
}

/// The mouse may have left the engine's window: the system says so too when a
/// window of an App takes it, or lets go of it. An App that holds it (a press
/// began there) keeps following it.
fn mouse_left_engine(engine: HWND) {
    let mut at = POINT::default();
    // SAFETY: plain queries with a local out value. A window that lets the
    // mouse through is not found.
    let there = unsafe {
        let _ = GetCursorPos(&mut at);
        let under = WindowFromPoint(at);
        under == engine || IsChild(engine, under).as_bool()
    };
    let over = ROUTE.with_borrow(|route| route.over.clone());
    if !there && over.is_some_and(|app| !app.holds_mouse()) {
        mouse_over(None);
    }
}

/// Gives the keyboard to what stands after the App with window `app` in the
/// platform UI, or before it while Shift is down.
fn leave_by_key(app: HWND) {
    let Some(slot) = slot_of(app) else { return };
    // SAFETY: a plain query, and a call on a window of this thread.
    let back = unsafe {
        let _ = SetFocus(Some(slot.engine));
        GetKeyState(VK_SHIFT.0.into()) < 0
    };
    if back {
        slot.ctx.focus_previous();
    } else {
        slot.ctx.focus_next();
    }
}

/// Gives the keyboard back to the platform UI when nothing in the App with
/// window `app` took it, so that the next Tab goes on from the surface. NSH
/// tells no host, but it tells screen readers: where no control has the
/// keyboard, the window itself does. Asked from another thread, as Microsoft
/// says to: this one may have to answer. A press or a key since then may have
/// given it to a control, so it is asked again, `more` times at most: the
/// mouse may not rest.
fn give_back_unused(app: HWND, more: u8) {
    let app = app.0 as isize;
    let input = last_input();
    std::thread::spawn(move || {
        // SAFETY: COM calls on objects this thread makes, which are gone before
        // it leaves COM.
        let unused = unsafe {
            if CoInitializeEx(None, COINIT_MULTITHREADED).is_err() {
                return;
            }
            let has = window_with_focus();
            CoUninitialize();
            has
        };
        match unused {
            Ok(window) if window.0 as isize == app => on_main(Box::new(move || {
                let app = HWND(app as *mut _);
                // SAFETY: plain calls on windows of this thread.
                if let Some(slot) = slot_of(app).filter(|_| unsafe { GetFocus() } == app) {
                    if more > 0 && last_input() != input {
                        return give_back_unused(app, more - 1);
                    }
                    let _ = unsafe { SetFocus(Some(slot.engine)) };
                }
            })),
            Ok(_) => {}
            Err(error) => log::warn!("hatch: Tab may end at an App: {error}"),
        }
    });
}

/// When the user last pressed or moved something.
fn last_input() -> u32 {
    let mut last = LASTINPUTINFO {
        cbSize: size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    // SAFETY: a plain query with a local out value.
    let _ = unsafe { GetLastInputInfo(&mut last) };
    last.dwTime
}

/// The window that is itself what has the keyboard; null where that is
/// something in a window.
///
/// # Safety
/// The thread is in COM.
unsafe fn window_with_focus() -> WinResult<HWND> {
    // SAFETY: COM calls on objects made here.
    unsafe {
        let reader: IUIAutomation = CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)?;
        reader.GetFocusedElement()?.CurrentNativeWindowHandle()
    }
}

/// The surface that shows the native App with window `app`.
fn slot_of(app: HWND) -> Option<Rc<Slot>> {
    slots()
        .into_iter()
        .find(|slot| matches!(slot.shown(), Some(Shown::Native(native)) if native.hwnd() == app))
}

/// The native App with window `hwnd`, whether a surface shows it or not.
fn native_with(hwnd: HWND) -> Option<Rc<NativeApp>> {
    APPS.with_borrow(|apps| {
        apps.sessions.values().find_map(|shown| match shown {
            Shown::Native(app) if app.hwnd() == hwnd => Some(app.clone()),
            _ => None,
        })
    })
}

/// NSH tells an App's window that its engine has something for it. The first
/// time it is the App's first frame: an engine runs the App's code and lays
/// it out before it says anything (`Driver::start` in nsh-engine 0.12.0), but
/// for an error in that code. NSH has no public word for it: what it sends is
/// its own (`WM_NSH_WAKE` in nsh-platform-windows 0.12.0), at the one release
/// this app is built with, and the tests see that an App shows.
const WM_NSH_WAKE: u32 = WM_APP + 1;

/// A native App's window. The mouse is never over an unseen window, so the
/// system tells it at once that the mouse left: only what the engine's
/// window says counts.
unsafe extern "system" fn app_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _id: usize,
    _data: usize,
) -> LRESULT {
    if msg == WM_MOUSELEAVE && !TOLD_LEFT.get() {
        return LRESULT(0);
    }
    if msg == leave_message() {
        leave_by_key(hwnd);
        return LRESULT(0);
    }
    // SAFETY: the next procedure of the same window's message.
    let answer = unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) };
    match msg {
        #[cfg(test)]
        windows::Win32::UI::WindowsAndMessaging::WM_KILLFOCUS => LOST.set(LOST.get() + 1),
        WM_NSH_WAKE => {
            if let Some(app) = native_with(hwnd) {
                app.first_frame();
            }
        }
        // The press ended: the mouse may be anywhere by now.
        WM_CAPTURECHANGED => {
            if let Some(slot) = slot_of(hwnd) {
                mouse_left_engine(slot.engine);
            }
        }
        WM_NCDESTROY => {
            // SAFETY: undoes `layer` as the window goes.
            let _ = unsafe { RemoveWindowSubclass(hwnd, Some(app_proc), SUBCLASS) };
        }
        _ => {}
    }
    answer
}

#[cfg(test)]
thread_local! {
    /// The sessions that ended by themselves.
    pub(super) static ENDED: RefCell<Vec<(String, Ended)>> = const { RefCell::new(Vec::new()) };
    /// How often an App's view lost the keyboard.
    pub(super) static LOST: Cell<usize> = const { Cell::new(0) };
    /// The addresses and links that left an App.
    pub(super) static LEFT: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
}

#[cfg(test)]
pub(super) fn show_web(session: &str, app: &Rc<WebApp>) {
    add_session(session.to_owned(), Shown::Web(app.clone()));
}

#[cfg(test)]
mod tests;
