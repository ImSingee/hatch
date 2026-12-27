//! A web App, or a page of the instance, on Windows: a WebView2 of its own, drawn in the visual of the
//! surface that shows it ([`super::win_apps`]). Its cookies and storage are
//! in memory (an InPrivate profile no other session shares), it signs in
//! with the session's handoff, and [`WebSurface`] decides each address it
//! asks for.
//!
//! WebView2 has no window of ours to give it the mouse, so the engine's
//! window passes that on. The keyboard is its own once it has the focus.

use super::win_apps::{Slot, ended, host, leave_app, on_screen, open_link, origin, parked};
use super::win_dialog::{self, Answer, Dialog};
use super::win_downloads;
use hatch_desktop_core::apps::OpenFailure;
use hatch_desktop_core::apps::sessions::{Ended, Started, WebStart};
use hatch_desktop_core::apps::web::{
    Decision, Loaded, NavigationType, Question, Scope, WebSurface, dialog_text, is_attachment,
    replace_with,
};
use hatch_desktop_core::pages;
use nsh_platform_windows::{Appearance, ComponentContext, FocusDirection, Placement};
use std::cell::{Cell, RefCell};
use std::path::{Path, PathBuf};
use std::rc::{Rc, Weak};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{
    CallDevToolsProtocolMethodCompletedHandler, ContentLoadingEventHandler,
    CreateCoreWebView2CompositionControllerCompletedHandler,
    CreateCoreWebView2EnvironmentCompletedHandler, CursorChangedEventHandler,
    DownloadStartingEventHandler, FocusChangedEventHandler, FrameChildFrameCreatedEventHandler,
    FrameContentLoadingEventHandler, FrameCreatedEventHandler, FrameNavigationStartingEventHandler,
    LaunchingExternalUriSchemeEventHandler, MoveFocusRequestedEventHandler,
    NavigationCompletedEventHandler, NavigationStartingEventHandler,
    NewWindowRequestedEventHandler, PermissionRequestedEventHandler, ProcessFailedEventHandler,
    ScriptDialogOpeningEventHandler, SourceChangedEventHandler, WebResourceRequestedEventHandler,
    take_pwstr,
};
use windows::Win32::Foundation::{E_POINTER, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::Graphics::DirectComposition::IDCompositionVisual2;
use windows::Win32::Graphics::Gdi::ScreenToClient;
use windows::Win32::UI::Accessibility::{
    IRawElementProviderSimple, UiaReturnRawElementProvider, UiaRootObjectId,
};
use windows::Win32::UI::Controls::WM_MOUSELEAVE;
use windows::Win32::UI::HiDpi::GetDpiForWindow;
use windows::Win32::UI::Input::KeyboardAndMouse::SetFocus;
use windows::Win32::UI::Input::Pointer::{
    GetPointerDeviceRects, GetPointerInfo, GetPointerPenInfo, GetPointerTouchInfo, POINTER_INFO,
    POINTER_PEN_INFO, POINTER_TOUCH_INFO,
};
use windows::Win32::UI::Shell::SHCreateMemStream;
use windows::Win32::UI::WindowsAndMessaging::{
    HCURSOR, PT_PEN, PT_TOUCH, SetCursor, WM_MOUSEHWHEEL, WM_MOUSEWHEEL, WM_POINTERCAPTURECHANGED,
    WM_POINTERDOWN, WM_SETCURSOR,
};
use windows::core::{BOOL, HSTRING, IUnknown, Interface, PCWSTR, PWSTR, Result as WinResult, w};

/// The WebView2 runtime this machine has, if any.
pub fn runtime_version() -> Option<String> {
    text(|out| {
        // SAFETY: the loader fills `out` with a string `text` frees.
        unsafe { GetAvailableCoreWebView2BrowserVersionString(PCWSTR::null(), out) }
    })
    .ok()
    .filter(|version| !version.is_empty())
}

/// The folder WebView2 keeps its own files in for this run: a browser that
/// has not quit yet holds the folder of the run before. Those are deleted.
pub fn data_folder(root: PathBuf) -> PathBuf {
    let mine = root.join(std::process::id().to_string());
    let keep = mine.clone();
    std::thread::spawn(move || {
        let others = std::fs::read_dir(&root).into_iter().flatten().flatten();
        for old in others.map(|entry| entry.path()).filter(|p| *p != keep) {
            if let Err(error) = std::fs::remove_dir_all(&old) {
                log::info!(
                    "hatch: {} is deleted at a later start: {error}",
                    old.display()
                );
            }
        }
    });
    mine
}

/// `url` without the part after `#`.
fn document(url: &str) -> &str {
    url.split('#').next().unwrap_or_default()
}

/// A string a WebView2 call fills in, freed here.
pub(super) fn text(get: impl FnOnce(*mut PWSTR) -> WinResult<()>) -> WinResult<String> {
    let mut out = PWSTR::null();
    get(&raw mut out)?;
    Ok(take_pwstr(out))
}

fn flag(get: impl FnOnce(*mut BOOL) -> WinResult<()>) -> bool {
    let mut out = BOOL(0);
    get(&raw mut out).is_ok() && out.as_bool()
}

// ---- the browser the sessions share ----

type EnvironmentReady = Box<dyn FnOnce(WinResult<ICoreWebView2Environment>)>;

#[derive(Default)]
enum Browser {
    #[default]
    None,
    /// Asked for; who waits for it.
    Starting(Vec<EnvironmentReady>),
    Runs(ICoreWebView2Environment),
}

thread_local! {
    static BROWSER: RefCell<Browser> = RefCell::default();
}

/// Calls `ready` with the environment every web App's view is made in.
fn environment(folder: &Path, ready: EnvironmentReady) {
    let ready = BROWSER.with_borrow_mut(|browser| match browser {
        Browser::Runs(environment) => Some((ready, environment.clone())),
        Browser::Starting(waiting) => {
            waiting.push(ready);
            None
        }
        Browser::None => {
            *browser = Browser::Starting(vec![ready]);
            None
        }
    });
    if let Some((ready, environment)) = ready {
        return ready(Ok(environment));
    }
    // The first to wait starts it.
    let starts = BROWSER.with_borrow(|browser| match browser {
        Browser::Starting(waiting) => waiting.len() == 1,
        _ => false,
    });
    if !starts {
        return;
    }
    let made = CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(|result, made| {
        environment_made(result.and_then(|()| made.ok_or_else(|| E_POINTER.into())));
        Ok(())
    }));
    // SAFETY: a WebView2 call with strings that live through it.
    let asked = unsafe {
        CreateCoreWebView2EnvironmentWithOptions(
            PCWSTR::null(),
            &HSTRING::from(folder),
            None,
            &made,
        )
    };
    if let Err(error) = asked {
        environment_made(Err(error));
    }
}

fn environment_made(made: WinResult<ICoreWebView2Environment>) {
    let next = match &made {
        Ok(environment) => Browser::Runs(environment.clone()),
        Err(_) => Browser::None,
    };
    let Browser::Starting(waiting) = BROWSER.replace(next) else {
        return;
    };
    for ready in waiting {
        ready(made.clone());
    }
}

/// The browser process of `environment` is gone, as each of its views says:
/// the next web App starts another.
fn browser_stopped(environment: &ICoreWebView2Environment) {
    let runs = BROWSER
        .with_borrow(|browser| matches!(browser, Browser::Runs(running) if running == environment));
    if runs {
        BROWSER.take();
        win_downloads::browser_stopped();
    }
}

/// Whether WebView2 shows what has the MIME type `kind` in the page, not as
/// a file: Chromium's lists (`blink/common/mime_util/mime_util.cc` and
/// `media/base/mime_util_internal.cc`). One that only some of its builds
/// show counts as a file, which is saved.
fn shows(kind: &str) -> bool {
    let kind = kind.split(';').next().unwrap_or_default().trim();
    let kind = kind.to_ascii_lowercase();
    match kind.split_once('/') {
        Some(("image", sub)) => matches!(
            sub,
            "jpeg"
                | "pjpeg"
                | "jpg"
                | "webp"
                | "png"
                | "apng"
                | "gif"
                | "bmp"
                | "vnd.microsoft.icon"
                | "x-icon"
                | "x-xbitmap"
                | "x-png"
                | "avif"
                | "svg+xml"
        ),
        Some(("audio", sub)) => matches!(
            sub,
            "wav"
                | "x-wav"
                | "webm"
                | "ogg"
                | "flac"
                | "mpeg"
                | "mp3"
                | "x-mp3"
                | "mp4"
                | "aac"
                | "x-m4a"
        ),
        Some(("video", sub)) => matches!(sub, "webm" | "mp4" | "x-m4v" | "3gpp"),
        // Every other text is shown.
        Some(("text", sub)) => !matches!(
            sub,
            "calendar"
                | "x-calendar"
                | "x-vcalendar"
                | "vcalendar"
                | "vcard"
                | "x-vcard"
                | "directory"
                | "ldif"
                | "qif"
                | "x-qif"
                | "x-csv"
                | "x-vcf"
                | "rtf"
                | "comma-separated-values"
                | "csv"
                | "tab-separated-values"
                | "tsv"
                | "ofx"
                | "vnd.sun.j2me.app-descriptor"
                | "x-ms-iqy"
                | "x-ms-odc"
                | "x-ms-rqy"
                | "x-ms-contact"
        ),
        Some(("application", sub)) => {
            matches!(
                sub,
                "json"
                    | "pdf"
                    | "ogg"
                    | "xml"
                    | "atom+xml"
                    | "rss+xml"
                    | "xhtml+xml"
                    | "ecmascript"
                    | "javascript"
                    | "x-ecmascript"
                    | "x-javascript"
            ) || sub.ends_with("+json")
        }
        _ => false,
    }
}

// ---- a session's view ----

struct View {
    environment: ICoreWebView2Environment,
    composition: ICoreWebView2CompositionController,
    controller: ICoreWebView2Controller,
    web: ICoreWebView2,
    /// The downloads its pages began that still run: they need the view.
    saves: Cell<usize>,
    /// The session ended: the view goes with its last download.
    closing: Cell<bool>,
}

pub struct WebApp {
    me: Weak<WebApp>,
    session: String,
    /// Whose the page's dialogs are: the App's name.
    name: String,
    /// The dialog the page waits on.
    question: Question,
    /// What the user last answered to the page's asking to read the clipboard
    /// ([`Self::asks_for_clipboard`]).
    clipboard: Cell<Option<bool>>,
    surface: RefCell<WebSurface>,
    /// The addresses refused in [`Self::navigates`] that WebView2 has not
    /// asked for yet.
    refused: RefCell<Vec<String>>,
    page: String,
    /// The sign-in's address and form.
    sign_in: (String, String),
    started: RefCell<Option<Started>>,
    /// WebView2's own folder.
    folder: RefCell<PathBuf>,
    /// The addresses asked for as files, each until its answer comes: one
    /// may be asked for twice.
    asked: RefCell<Vec<String>>,
    /// `None` until WebView2 made it, and once the session stopped.
    view: RefCell<Option<Rc<View>>>,
    stopped: Cell<bool>,
    /// The window of the surface that shows it, and that surface's place in
    /// it.
    engine: Cell<Option<HWND>>,
    ctx: RefCell<Option<ComponentContext>>,
    visual: RefCell<Option<IDCompositionVisual2>>,
    at: Cell<Option<Placement>>,
    focused: Cell<bool>,
    hovered: Cell<bool>,
    pressed: Cell<bool>,
    /// The page's.
    cursor: Cell<HCURSOR>,
}

impl WebApp {
    pub fn new(start: WebStart, started: Started) -> Rc<Self> {
        Rc::new_cyclic(|me| Self {
            me: me.clone(),
            surface: RefCell::new(WebSurface::new(&start.origin, start.scope, &start.handoff)),
            refused: RefCell::default(),
            session: start.session,
            name: start.name,
            question: Question::default(),
            clipboard: Cell::new(None),
            page: start.page,
            sign_in: (start.handoff.consume_url.clone(), start.handoff.body()),
            started: RefCell::new(Some(started)),
            folder: RefCell::default(),
            asked: RefCell::default(),
            view: RefCell::new(None),
            stopped: Cell::new(false),
            engine: Cell::new(None),
            ctx: RefCell::new(None),
            visual: RefCell::new(None),
            at: Cell::new(None),
            focused: Cell::new(false),
            hovered: Cell::new(false),
            pressed: Cell::new(false),
            cursor: Cell::new(HCURSOR::default()),
        })
    }

    /// Makes the view and signs it in; `started` hears when the App's page
    /// showed or failed.
    pub fn open(self: &Rc<Self>, folder: &Path) {
        self.folder.replace(folder.to_owned());
        let this = self.clone();
        environment(
            folder,
            Box::new(move |environment| {
                if let Err(error) = environment.and_then(|e| this.make(e)) {
                    this.failed(unavailable(format!("WebView2 did not start: {error}")));
                }
            }),
        );
    }

    fn make(self: &Rc<Self>, environment: ICoreWebView2Environment) -> WinResult<()> {
        thread_local! {
            static VIEWS: Cell<u64> = const { Cell::new(0) };
        }
        if self.stopped.get() {
            return Ok(());
        }
        let parent = match self.engine.get() {
            Some(engine) => engine,
            None => parked().ok_or(E_POINTER)?,
        };
        VIEWS.set(VIEWS.get() + 1);
        let this = self.clone();
        let made_in = environment.clone();
        let made = CreateCoreWebView2CompositionControllerCompletedHandler::create(Box::new(
            move |result, composition| {
                let made = result.and_then(|()| composition.ok_or_else(|| E_POINTER.into()));
                if let Err(error) = made.and_then(|c| this.made(made_in, c)) {
                    this.failed(unavailable(format!("The view was not made: {error}")));
                }
                Ok(())
            },
        ));
        // SAFETY: WebView2 calls on the live environment, with strings that
        // live through them.
        unsafe {
            let environment = environment.cast::<ICoreWebView2Environment10>()?;
            let options = environment.CreateCoreWebView2ControllerOptions()?;
            // Nothing it stores outlives it, or is another session's.
            options.SetIsInPrivateModeEnabled(true)?;
            options.SetProfileName(&HSTRING::from(format!("app-{}", VIEWS.get())))?;
            environment.CreateCoreWebView2CompositionControllerWithOptions(parent, &options, &made)
        }
    }

    fn made(
        self: &Rc<Self>,
        environment: ICoreWebView2Environment,
        composition: ICoreWebView2CompositionController,
    ) -> WinResult<()> {
        let controller = composition.cast::<ICoreWebView2Controller>()?;
        // SAFETY: WebView2 calls on the live controller and web view.
        let web = unsafe { controller.CoreWebView2()? };
        let view = Rc::new(View {
            environment,
            composition,
            controller,
            web,
            saves: Cell::new(0),
            closing: Cell::new(false),
        });
        if self.stopped.get() {
            view.close();
            return Ok(());
        }
        let is_page = self.surface.borrow().scope == Scope::Pages;
        view.configure(&self.folder.borrow(), is_page)?;
        self.listen(&view)?;
        self.view.replace(Some(view.clone()));
        if let Some(engine) = self.engine.get() {
            view.join(engine)?;
        }
        let visual = self.visual.borrow().clone();
        self.draw_in(visual.as_ref())?;
        self.arrange();
        let (address, form) = &self.sign_in;
        view.post(address, form)
    }

    pub fn stop(&self) {
        self.stopped.set(true);
        self.question.stop();
        self.started.take();
        self.ctx.take();
        let view = self.view.take();
        if let Some(view) = view {
            view.close();
        }
    }

    // ---- where it shows ----

    pub fn enter(&self, slot: &Slot) {
        self.engine.set(Some(slot.engine));
        self.ctx.replace(Some(slot.ctx.clone()));
        if let Some(view) = self.view()
            && let Err(error) = view.join(slot.engine)
        {
            log::error!("hatch: a web App did not join the platform UI's window: {error}");
        }
    }

    pub fn leave(&self, engine: HWND) {
        self.yield_focus(engine);
        self.mouse_left();
        self.engine.set(None);
        self.ctx.take();
        self.at.set(None);
        self.arrange();
        if let Err(error) = self.draw_in(None) {
            log::warn!("hatch: a web App's view did not leave: {error}");
        }
        if let (Some(view), Some(parked)) = (self.view(), parked())
            && let Err(error) = view.join(parked)
        {
            log::error!("hatch: a web App's view did not leave: {error}");
        }
    }

    /// Draws in `visual` from now on, or nowhere.
    pub fn draw_in(&self, visual: Option<&IDCompositionVisual2>) -> WinResult<()> {
        self.visual.replace(visual.cloned());
        let Some(view) = self.view() else {
            return Ok(());
        };
        let target = visual.map(|v| v.cast::<IUnknown>()).transpose()?;
        // SAFETY: a WebView2 call on the live controller.
        unsafe { view.composition.SetRootVisualTarget(target.as_ref()) }
    }

    pub fn place(&self, engine: HWND, at: Option<&Placement>) {
        if at.is_none() {
            self.yield_focus(engine);
        }
        self.at.set(at.copied());
        self.arrange();
    }

    /// Gives the view the size and place of the surface, or hides it.
    fn arrange(&self) {
        let Some(view) = self.view() else { return };
        let shown = self.engine.get().zip(self.at.get());
        // SAFETY: WebView2 calls on the live controller, and a query of a
        // window of this thread.
        let done = unsafe {
            match shown {
                None => view.controller.SetIsVisible(false),
                Some((engine, at)) => {
                    let corner = origin(&at);
                    let scale = f64::from(GetDpiForWindow(engine).max(96)) / 96.0;
                    view.controller
                        .cast::<ICoreWebView2Controller3>()
                        .and_then(|c| c.SetRasterizationScale(scale))
                        .and_then(|()| {
                            view.controller.SetBounds(RECT {
                                left: corner.x,
                                top: corner.y,
                                right: corner.x + at.size.0,
                                bottom: corner.y + at.size.1,
                            })
                        })
                        .and_then(|()| view.controller.SetIsVisible(true))
                }
            }
        };
        if let Err(error) = done {
            log::warn!("hatch: a web App's view was not placed: {error}");
        }
    }

    /// Answers `WM_GETOBJECT`, asked of the window `reader`, for the page.
    pub fn read(&self, reader: HWND, wparam: WPARAM, lparam: LPARAM) -> Option<LRESULT> {
        if lparam.0 as i32 != UiaRootObjectId {
            return None;
        }
        let view = self.view()?;
        // SAFETY: a WebView2 call on the live view, and the answer to a
        // message of a window of this thread.
        unsafe {
            let page = view
                .composition
                .cast::<ICoreWebView2CompositionController2>()
                .and_then(|view| view.AutomationProvider())
                .and_then(|page| page.cast::<IRawElementProviderSimple>())
                .inspect_err(|error| log::warn!("hatch: a page is not read out: {error}"))
                .ok()?;
            Some(UiaReturnRawElementProvider(reader, wparam, lparam, &page))
        }
    }

    /// The page's `prefers-color-scheme` is the window's.
    pub fn follow_ground(&self) {
        if let Some(view) = self.view()
            && let Err(error) = view.follow_ground()
        {
            log::warn!("hatch: a web App does not follow the theme: {error}");
        }
    }

    pub fn window_moved(&self) {
        if let Some(view) = self.view() {
            // SAFETY: a WebView2 call on the live controller.
            let _ = unsafe { view.controller.NotifyParentWindowPositionChanged() };
        }
    }

    /// Drawn in a surface now.
    pub fn placed(&self) -> bool {
        self.at.get().is_some()
    }

    fn view(&self) -> Option<Rc<View>> {
        self.view.borrow().clone()
    }

    // ---- input ----

    pub fn focus(&self, direction: FocusDirection) -> bool {
        self.take_focus(match direction {
            FocusDirection::Forward => COREWEBVIEW2_MOVE_FOCUS_REASON_NEXT,
            FocusDirection::Backward => COREWEBVIEW2_MOVE_FOCUS_REASON_PREVIOUS,
            _ => COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC,
        })
    }

    fn take_focus(&self, reason: COREWEBVIEW2_MOVE_FOCUS_REASON) -> bool {
        // SAFETY: a WebView2 call on the live controller.
        self.view()
            .is_some_and(|view| unsafe { view.controller.MoveFocus(reason) }.is_ok())
    }

    pub fn has_focus(&self) -> bool {
        self.focused.get()
    }

    /// Gives the keyboard back to the platform UI when the page has it.
    pub fn yield_focus(&self, engine: HWND) {
        // NSH takes the keyboard from the view on each press, which changes
        // nothing for an App: `LostFocus` tells when it goes to another.
        if !super::win_apps::app_is_pressed(engine) && self.focused.replace(false) {
            // SAFETY: a window of this thread.
            let _ = unsafe { SetFocus(Some(engine)) };
        }
    }

    pub fn pressed(&self) -> bool {
        self.pressed.get()
    }

    /// The press ends without its release: something else took the mouse.
    pub fn press_lost(&self) {
        if self.pressed.replace(false) {
            self.mouse_left();
        }
    }

    /// A mouse message at `point` in the engine's window: WebView2 names
    /// its events, buttons and keys by the same numbers.
    pub fn mouse(&self, msg: u32, wparam: WPARAM, point: POINT) {
        let buttons = wparam.0 & super::win_apps::MOUSE_BUTTONS;
        let began = buttons != 0 && !self.pressed.replace(buttons != 0);
        self.pressed.set(buttons != 0);
        self.hovered.set(true);
        if began {
            self.touched();
        }
        // The high word says which of the extra buttons it is.
        self.send_mouse(msg, wparam, (wparam.0 >> 16) as u32 & 0xffff, point);
    }

    /// The user pressed the page: it takes the keyboard, and may ask again
    /// for what they refused.
    fn touched(&self) {
        if !self.focused.get() {
            self.take_focus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
        }
        if self.clipboard.get() == Some(false) {
            self.clipboard.set(None);
        }
    }

    pub fn mouse_left(&self) {
        self.pressed.set(false);
        if self.hovered.replace(false) {
            self.send_mouse(WM_MOUSELEAVE, WPARAM(0), 0, POINT::default());
        }
    }

    fn send_mouse(&self, event: u32, wparam: WPARAM, data: u32, point: POINT) {
        let (Some(view), Some(at)) = (self.view(), self.at.get()) else {
            return;
        };
        let corner = origin(&at);
        let point = if event == WM_MOUSELEAVE {
            point
        } else {
            POINT {
                x: point.x - corner.x,
                y: point.y - corner.y,
            }
        };
        // SAFETY: a WebView2 call on the live controller.
        let sent = unsafe {
            view.composition.SendMouseInput(
                COREWEBVIEW2_MOUSE_EVENT_KIND(event as i32),
                COREWEBVIEW2_MOUSE_EVENT_VIRTUAL_KEYS(wparam.0 as i32 & 0xffff),
                data,
                point,
            )
        };
        if let Err(error) = sent {
            log::debug!("hatch: a web App did not get the mouse: {error}");
        }
    }

    /// A message whose position is on the screen, or in the system's record
    /// of a touch.
    pub fn pass_on(&self, engine: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) {
        match msg {
            WM_SETCURSOR => {
                let cursor = self.cursor.get();
                if !cursor.is_invalid() {
                    // SAFETY: the cursor WebView2 last gave.
                    unsafe { SetCursor(Some(cursor)) };
                }
            }
            WM_MOUSEWHEEL | WM_MOUSEHWHEEL => {
                let mut point = POINT {
                    x: i32::from(lparam.0 as i16),
                    y: i32::from((lparam.0 >> 16) as i16),
                };
                // SAFETY: a window of this thread and a local point.
                let _ = unsafe { ScreenToClient(engine, &mut point) };
                let turned = i32::from((wparam.0 >> 16) as i16);
                self.send_mouse(msg, wparam, turned as u32, point);
            }
            _ => {
                if msg == WM_POINTERDOWN {
                    self.touched();
                }
                let id = wparam.0 as u32 & 0xffff;
                if let Err(error) = self.touch(engine, msg, id) {
                    log::debug!("hatch: a web App did not get a touch: {error}");
                }
            }
        }
    }

    /// A touch or a pen: what the system says of it, from the window's place
    /// to the page's.
    fn touch(&self, engine: HWND, msg: u32, id: u32) -> WinResult<()> {
        let (Some(view), Some(at)) = (self.view(), self.at.get()) else {
            return Ok(());
        };
        let kind = match msg {
            WM_POINTERCAPTURECHANGED => COREWEBVIEW2_POINTER_EVENT_KIND_LEAVE,
            _ => COREWEBVIEW2_POINTER_EVENT_KIND(msg as i32),
        };
        // SAFETY: plain queries into locals, then WebView2 calls on live
        // objects of this thread.
        unsafe {
            let mut info = POINTER_INFO::default();
            GetPointerInfo(id, &mut info)?;
            let mut corner = origin(&at);
            let _ = windows::Win32::Graphics::Gdi::ClientToScreen(engine, &mut corner);
            let mut device = RECT::default();
            let mut display = RECT::default();
            GetPointerDeviceRects(info.sourceDevice, &mut device, &mut display)?;
            // A himetric position moves by the same distance.
            let ratio = |device: i32, display: i32| match display {
                0 => 0.0,
                _ => f64::from(device) / f64::from(display),
            };
            let (rx, ry) = (
                ratio(device.right - device.left, display.right - display.left),
                ratio(device.bottom - device.top, display.bottom - display.top),
            );
            let pixels = |p: POINT| POINT {
                x: p.x - corner.x,
                y: p.y - corner.y,
            };
            let himetric = |p: POINT| POINT {
                x: p.x - (f64::from(corner.x) * rx) as i32,
                y: p.y - (f64::from(corner.y) * ry) as i32,
            };
            let p = view
                .environment
                .cast::<ICoreWebView2Environment3>()?
                .CreateCoreWebView2PointerInfo()?;
            p.SetPointerKind(info.pointerType.0 as u32)?;
            p.SetPointerId(info.pointerId)?;
            p.SetFrameId(info.frameId)?;
            p.SetPointerFlags(info.pointerFlags.0)?;
            p.SetPointerDeviceRect(device)?;
            p.SetDisplayRect(display)?;
            p.SetPixelLocation(pixels(info.ptPixelLocation))?;
            p.SetHimetricLocation(himetric(info.ptHimetricLocation))?;
            p.SetPixelLocationRaw(pixels(info.ptPixelLocationRaw))?;
            p.SetHimetricLocationRaw(himetric(info.ptHimetricLocationRaw))?;
            p.SetTime(info.dwTime)?;
            p.SetHistoryCount(info.historyCount)?;
            p.SetInputData(info.InputData)?;
            p.SetKeyStates(info.dwKeyStates)?;
            p.SetPerformanceCount(info.PerformanceCount)?;
            p.SetButtonChangeKind(info.ButtonChangeType.0)?;
            if info.pointerType == PT_TOUCH {
                let mut touch = POINTER_TOUCH_INFO::default();
                GetPointerTouchInfo(id, &mut touch)?;
                let contact = |r: RECT| RECT {
                    left: r.left - corner.x,
                    top: r.top - corner.y,
                    right: r.right - corner.x,
                    bottom: r.bottom - corner.y,
                };
                p.SetTouchFlags(touch.touchFlags)?;
                p.SetTouchMask(touch.touchMask)?;
                p.SetTouchContact(contact(touch.rcContact))?;
                p.SetTouchContactRaw(contact(touch.rcContactRaw))?;
                p.SetTouchOrientation(touch.orientation)?;
                p.SetTouchPressure(touch.pressure)?;
            } else if info.pointerType == PT_PEN {
                let mut pen = POINTER_PEN_INFO::default();
                GetPointerPenInfo(id, &mut pen)?;
                p.SetPenFlags(pen.penFlags)?;
                p.SetPenMask(pen.penMask)?;
                p.SetPenPressure(pen.pressure)?;
                p.SetPenRotation(pen.rotation)?;
                p.SetPenTiltX(pen.tiltX)?;
                p.SetPenTiltY(pen.tiltY)?;
            }
            view.composition.SendPointerInput(kind, &p)
        }
    }

    // ---- what the page does ----

    /// Hears what the page asks for. The handlers hold the session weakly:
    /// a view that is closing calls none of them on a stopped one.
    fn listen(&self, view: &View) -> WinResult<()> {
        macro_rules! hear {
            ($handler:ident, |$this:ident, $sender:ident, $args:ident| $body:expr) => {{
                let me = self.me.clone();
                $handler::create(Box::new(move |$sender, $args| {
                    if let Some($this) = me.upgrade().filter(|this| !this.stopped.get()) {
                        $body
                    }
                    Ok(())
                }))
            }};
        }
        let top = hear!(NavigationStartingEventHandler, |this, _s, args| {
            if let Some(args) = args {
                this.navigates(&args, true)?;
            }
        });
        let frame = hear!(NavigationStartingEventHandler, |this, _s, args| {
            if let Some(args) = args {
                this.navigates(&args, false)?;
            }
        });
        let environment = view.environment.clone();
        let requests = hear!(WebResourceRequestedEventHandler, |this, _s, args| {
            if let Some(args) = args {
                this.requests(&environment, &args)?;
            }
        });
        let frames = hear!(FrameCreatedEventHandler, |this, _s, args| {
            if let Some(args) = args {
                // SAFETY: a WebView2 call on the event's live arguments.
                this.follow(unsafe { args.Frame()? })?;
            }
        });
        let completed = hear!(NavigationCompletedEventHandler, |this, web, args| {
            if let (Some(web), Some(args)) = (web, args) {
                this.navigated(&web, &args)?;
            }
        });
        let shows = hear!(ContentLoadingEventHandler, |this, web, args| {
            if let (Some(web), Some(args)) = (web, args) {
                // SAFETY: WebView2 calls on the event's live arguments.
                let (own, url) = unsafe {
                    let own = !flag(|out| args.IsErrorPage(out));
                    (own, text(|out| web.Source(out))?)
                };
                if own {
                    this.surface.borrow_mut().committed(&url);
                }
            }
        });
        let moved = hear!(SourceChangedEventHandler, |this, web, _args| {
            if let Some(web) = web {
                this.landed(&web)?;
            }
        });
        let window = hear!(NewWindowRequestedEventHandler, |this, web, args| {
            if let (Some(web), Some(args)) = (web, args) {
                // SAFETY: WebView2 calls on the event's live arguments.
                unsafe {
                    args.SetHandled(true)?;
                    let url = text(|out| args.Uri(out))?;
                    // Only a click opens a window.
                    if flag(|out| args.IsUserInitiated(out)) {
                        let decision = this.surface.borrow().decide_new_window(&url);
                        if this.act(decision) {
                            web.Navigate(&HSTRING::from(url))?;
                        }
                    }
                }
            }
        });
        let me = self.me.clone();
        let dialog = ScriptDialogOpeningEventHandler::create(Box::new(move |web, args| {
            let (Some(web), Some(args)) = (web, args) else {
                return Ok(());
            };
            match me.upgrade().filter(|app| !app.stopped.get()) {
                Some(app) => app.asks_dialog(&web, args),
                // The page may go; anything else it asks is dismissed.
                // SAFETY: WebView2 calls on the event's live arguments.
                None => unsafe {
                    let mut kind = COREWEBVIEW2_SCRIPT_DIALOG_KIND::default();
                    args.Kind(&mut kind)?;
                    match kind {
                        COREWEBVIEW2_SCRIPT_DIALOG_KIND_BEFOREUNLOAD => args.Accept(),
                        _ => Ok(()),
                    }
                },
            }
        }));
        let permission = hear!(PermissionRequestedEventHandler, |this, _s, args| {
            if let Some(args) = args {
                let mut kind = COREWEBVIEW2_PERMISSION_KIND_UNKNOWN_PERMISSION;
                // SAFETY: WebView2 calls on the event's live arguments.
                unsafe {
                    args.PermissionKind(&mut kind)?;
                    match kind {
                        COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ => {
                            this.asks_for_clipboard(args)?;
                        }
                        // The host decides on each download.
                        COREWEBVIEW2_PERMISSION_KIND_MULTIPLE_AUTOMATIC_DOWNLOADS => {
                            args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW)?;
                        }
                        // The app offers Apps nothing else.
                        _ => args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?,
                    }
                }
            }
        });
        let (me, environment) = (self.me.clone(), view.environment.clone());
        let failed = ProcessFailedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            // SAFETY: a WebView2 call on the event's live arguments.
            unsafe { args.ProcessFailedKind(&mut kind)? };
            let browser = kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED;
            // Also from the view of an App that closed, which waits for its
            // download.
            if browser {
                browser_stopped(&environment);
            }
            // The other processes come back by themselves.
            if (browser || kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED)
                && let Some(this) = me.upgrade().filter(|this| !this.stopped.get())
            {
                this.crashed();
            }
            Ok(())
        }));
        let external = hear!(LaunchingExternalUriSchemeEventHandler, |_t, _s, args| {
            // What may leave the app does as its navigation is decided.
            if let Some(args) = args {
                // SAFETY: a WebView2 call on the event's live arguments.
                unsafe { args.SetCancel(true)? };
            }
        });
        let me = self.me.clone();
        let download = DownloadStartingEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let app = me.upgrade().filter(|app| !app.stopped.get());
            let saved = match app {
                Some(app) => app.saves(&args),
                None => Ok(false),
            };
            // SAFETY: WebView2 calls on the event's live arguments.
            unsafe {
                // WebView2 shows nothing of its own.
                args.SetHandled(true)?;
                if !matches!(saved, Ok(true)) {
                    args.SetCancel(true)?;
                }
            }
            saved.map(drop)
        }));
        let cursor = hear!(CursorChangedEventHandler, |this, sender, _args| {
            if let Some(sender) = sender {
                let mut cursor = HCURSOR::default();
                // SAFETY: a WebView2 call on the event's live sender, and
                // the cursor it gave.
                unsafe {
                    sender.Cursor(&mut cursor)?;
                    this.cursor.set(cursor);
                    if this.hovered.get() && !cursor.is_invalid() {
                        // The window asks for it only as the mouse moves.
                        SetCursor(Some(cursor));
                    }
                }
            }
        });
        let got = hear!(FocusChangedEventHandler, |this, _s, _args| this
            .focused
            .set(true));
        let lost = hear!(FocusChangedEventHandler, |this, _s, _args| {
            #[cfg(test)]
            super::win_apps::LOST.set(super::win_apps::LOST.get() + 1);
            this.focused.set(false);
        });
        let tab_out = hear!(MoveFocusRequestedEventHandler, |this, _s, args| {
            if let Some(args) = args {
                let mut reason = COREWEBVIEW2_MOVE_FOCUS_REASON::default();
                // SAFETY: WebView2 calls on the event's live arguments.
                unsafe {
                    args.Reason(&mut reason)?;
                    args.SetHandled(true)?;
                }
                this.tab_out(reason);
            }
        });
        let mut token = 0i64;
        let web = &view.web;
        // SAFETY: WebView2 calls on the live view.
        unsafe {
            web.cast::<ICoreWebView2_22>()?
                .AddWebResourceRequestedFilterWithRequestSourceKinds(
                    w!("*"),
                    COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT,
                    COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
                )?;
            web.add_WebResourceRequested(&requests, &mut token)?;
            web.add_NavigationStarting(&top, &mut token)?;
            web.add_FrameNavigationStarting(&frame, &mut token)?;
            web.add_ContentLoading(&shows, &mut token)?;
            web.add_NavigationCompleted(&completed, &mut token)?;
            web.add_SourceChanged(&moved, &mut token)?;
            web.add_NewWindowRequested(&window, &mut token)?;
            web.add_ScriptDialogOpening(&dialog, &mut token)?;
            web.add_PermissionRequested(&permission, &mut token)?;
            web.add_ProcessFailed(&failed, &mut token)?;
            web.cast::<ICoreWebView2_18>()?
                .add_LaunchingExternalUriScheme(&external, &mut token)?;
            let web4 = web.cast::<ICoreWebView2_4>()?;
            web4.add_DownloadStarting(&download, &mut token)?;
            web4.add_FrameCreated(&frames, &mut token)?;
            view.composition.add_CursorChanged(&cursor, &mut token)?;
            view.controller.add_GotFocus(&got, &mut token)?;
            view.controller.add_LostFocus(&lost, &mut token)?;
            view.controller.add_MoveFocusRequested(&tab_out, &mut token)
        }
    }

    /// Tab went past the page's last control, or back past its first.
    fn tab_out(&self, reason: COREWEBVIEW2_MOVE_FOCUS_REASON) {
        if let Some(engine) = self.engine.get() {
            self.yield_focus(engine);
        }
        let ctx = self.ctx.borrow().clone();
        if let Some(ctx) = ctx {
            if reason == COREWEBVIEW2_MOVE_FOCUS_REASON_PREVIOUS {
                ctx.focus_previous();
            } else {
                ctx.focus_next();
            }
        }
    }

    /// Links followed in a frame of the page leave the app. For seconds after
    /// a click WebView2 says of any load that the user began it, so those of
    /// a frame that shows nothing yet are its own. The frames in a frame are
    /// followed too, where the WebView2 runtime tells of them.
    fn follow(&self, frame: ICoreWebView2Frame) -> WinResult<()> {
        let shows = Rc::new(Cell::new(false));
        let shown = shows.clone();
        let loading = FrameContentLoadingEventHandler::create(Box::new(move |_, _| {
            shown.set(true);
            Ok(())
        }));
        let me = self.me.clone();
        let starts = FrameNavigationStartingEventHandler::create(Box::new(move |_, args| {
            let app = me.upgrade().filter(|app| !app.stopped.get());
            let (Some(app), Some(args)) = (app, args) else {
                return Ok(());
            };
            if shows.get() && navigation_type(&args) == NavigationType::Click {
                // SAFETY: a WebView2 call on the event's live arguments.
                let url = text(|out| unsafe { args.Uri(out) })?;
                // `navigates` hears of the same load, and refuses it.
                let decision = app
                    .surface
                    .borrow()
                    .decide_load(&url, false, NavigationType::Click);
                app.act(decision);
            }
            Ok(())
        }));
        let me = self.me.clone();
        let inner = FrameChildFrameCreatedEventHandler::create(Box::new(move |_, args| {
            match (me.upgrade(), args) {
                // SAFETY: a WebView2 call on the event's live arguments.
                (Some(app), Some(args)) => app.follow(unsafe { args.Frame()? }),
                _ => Ok(()),
            }
        }));
        let mut token = 0i64;
        // SAFETY: WebView2 calls on the live frame.
        unsafe {
            if let Ok(frame) = frame.cast::<ICoreWebView2Frame7>() {
                frame.add_FrameCreated(&inner, &mut token)?;
            }
            let frame = frame.cast::<ICoreWebView2Frame2>()?;
            frame.add_ContentLoading(&loading, &mut token)?;
            frame.add_NavigationStarting(&starts, &mut token)
        }
    }

    /// The page, or a frame in it, is about to load an address. Cancelling
    /// it is not enough: WebView2 asks for the address all the same, and a
    /// frame whose load is cancelled then is emptied. [`Self::requests`]
    /// keeps both from happening.
    fn navigates(
        &self,
        args: &ICoreWebView2NavigationStartingEventArgs,
        top: bool,
    ) -> WinResult<()> {
        // SAFETY: WebView2 calls on the event's live arguments.
        let (url, kind, redirected) = unsafe {
            (
                text(|out| args.Uri(out))?,
                match top {
                    true => navigation_type(args),
                    // [`WebApp::follow`] has the links.
                    false => NavigationType::Other,
                },
                flag(|out| args.IsRedirected(out)),
            )
        };
        let (decision, ends) = {
            let surface = self.surface.borrow();
            let decision = surface.decide_load(&url, top, kind);
            let ends =
                surface.refusal_ends_open(&decision, top, redirected, on_screen(&self.session));
            // An address of the instance that may be a file: WebView2 shows
            // what it answers before anyone can look at it, and the App's
            // page gives way to nothing else. So it is asked for as a file.
            let stays = top
                && decision == Decision::Load
                && surface.answer(&url, true, 200, false, true) == Loaded::Drop;
            (if stays { Decision::Download } else { decision }, ends)
        };
        if decision == Decision::Download {
            // SAFETY: WebView2 calls on the event's live arguments, with a
            // string that lives through them. What a form sends is not in
            // them, so its address is not asked again without it.
            let sends =
                flag(|out| unsafe { args.RequestHeaders()?.Contains(w!("Content-Type"), out) });
            if !sends {
                self.ask_for_file(url.clone());
            }
        }
        if self.act(decision) {
            // One refused earlier may never have been asked for.
            self.refused
                .borrow_mut()
                .retain(|refused| document(refused) != document(&url));
            return Ok(());
        }
        // Once for each load: two frames may go to one address.
        self.refused.borrow_mut().push(url);
        // SAFETY: as above.
        unsafe { args.SetCancel(true)? };
        if ends {
            self.failed(OpenFailure::page_refused());
        }
        Ok(())
    }

    /// WebView2 is about to ask for a document. One that was refused gets
    /// the answer that leaves a page as it is, and no one is asked.
    fn requests(
        &self,
        environment: &ICoreWebView2Environment,
        args: &ICoreWebView2WebResourceRequestedEventArgs,
    ) -> WinResult<()> {
        // SAFETY: WebView2 calls on the event's live arguments.
        let url = unsafe {
            let request = args.Request()?;
            text(|out| request.Uri(out))?
        };
        let mut refused = self.refused.borrow_mut();
        // The part after `#` is not asked for.
        let same = |refused: &String| document(refused) == document(&url);
        let Some(at) = refused.iter().position(same) else {
            return Ok(());
        };
        refused.swap_remove(at);
        // SAFETY: as above, with strings that live through the calls.
        unsafe {
            let nothing =
                environment.CreateWebResourceResponse(None, 204, w!("No Content"), w!(""))?;
            args.SetResponse(&nothing)
        }
    }

    /// Has the page fetch `url` as a file: its answer comes to
    /// [`Self::saves`] and the page stays.
    fn ask_for_file(&self, url: String) {
        let Some(view) = self.view() else { return };
        let address = serde_json::to_string(&url).expect("a string");
        let script = format!(
            "(()=>{{const a=document.createElement('a');a.href={address};a.download='';a.click()}})()"
        );
        self.asked.borrow_mut().push(url);
        // SAFETY: a WebView2 call on the live view, with a string that lives
        // through it.
        if let Err(error) = unsafe { view.web.ExecuteScript(&HSTRING::from(script), None) } {
            log::warn!("hatch: a file was not asked for: {error}");
        }
    }

    /// A download begins; whether the host saves it.
    fn saves(&self, args: &ICoreWebView2DownloadStartingEventArgs) -> WinResult<bool> {
        // SAFETY: WebView2 calls on the event's live arguments.
        let (url, header, kind, why) = unsafe {
            let operation = args.DownloadOperation()?;
            let mut why = COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON::default();
            operation.InterruptReason(&mut why)?;
            (
                text(|out| operation.Uri(out))?,
                text(|out| operation.ContentDisposition(out))?,
                text(|out| operation.MimeType(out))?,
                why,
            )
        };
        let (asked, again) = {
            let mut asked = self.asked.borrow_mut();
            let same = |asked: &String| document(asked) == document(&url);
            let at = asked.iter().position(same);
            let one = at.map(|at| asked.swap_remove(at)).is_some();
            (one, asked.iter().any(same))
        };
        // WebView2 tells no status, only why it does not save the answer: the
        // user hears that. It has one reason for a 404 and for a 204, which
        // would need no word.
        let refused = why != COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_NONE;
        let decision = {
            let surface = self.surface.borrow();
            // A page, not a file: it would have taken the App's place.
            let saves = || {
                let status = if refused { 404 } else { 200 };
                let (attachment, shows) = (is_attachment(&header), shows(&kind));
                surface.answer(&url, true, status, attachment, shows) == Loaded::Save
            };
            // Of two loads at once the first is never asked for, and what
            // [`Self::requests`] has for it goes to one of the files.
            if asked && (!saves() || refused && again) {
                Decision::Block
            } else {
                surface.decide_download(&url)
            }
        };
        if decision != Decision::Download {
            self.act(decision);
            return Ok(false);
        }
        let (Some(host), Some(view)) = (host(), self.view()) else {
            return Ok(false);
        };
        let origin = self.surface.borrow().origin.clone();
        view.saves.set(view.saves.get() + 1);
        let holds = view.clone();
        let saved = win_downloads::take(&host, &origin, args, Box::new(move || holds.saved()));
        if matches!(saved, Ok(false)) {
            view.saves.set(view.saves.get() - 1);
        }
        saved
    }

    /// A load of the page ended.
    fn navigated(
        &self,
        web: &ICoreWebView2,
        args: &ICoreWebView2NavigationCompletedEventArgs,
    ) -> WinResult<()> {
        let mut status = 0;
        let mut error = COREWEBVIEW2_WEB_ERROR_STATUS::default();
        // SAFETY: WebView2 calls on the event's live arguments and sender.
        let (done, url) = unsafe {
            args.cast::<ICoreWebView2NavigationCompletedEventArgs2>()?
                .HttpStatusCode(&mut status)?;
            args.WebErrorStatus(&mut error)?;
            (
                flag(|out| args.IsSuccess(out)),
                text(|out| web.Source(out))?,
            )
        };
        let refused = self.surface.borrow().refused(true, i64::from(status));
        if let Some(why) = refused {
            self.failed(why);
            return Ok(());
        }
        if !done {
            // Cancelled: refused in `navigates`, or a newer load replaced it.
            if error != COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED {
                self.failed(unavailable(format!(
                    "The page did not load (error {}).",
                    error.0
                )));
            }
            return Ok(());
        }
        let signing_in = {
            let mut surface = self.surface.borrow_mut();
            // The exact completion page: the session cookie is stored, and
            // the App's page loads.
            let now = !surface.signed_in && url == surface.completion_url;
            surface.signed_in |= now;
            now
        };
        if signing_in {
            // In its place: going back never leads to the sign-in.
            let script = HSTRING::from(replace_with(&self.page));
            // SAFETY: a WebView2 call with a string that lives through it.
            return unsafe { web.ExecuteScript(&script, None) };
        }
        let decision = self.surface.borrow().decide_landed(&url);
        if decision != Decision::Load {
            self.act(decision);
            return Ok(());
        }
        let ready = {
            let mut surface = self.surface.borrow_mut();
            let ready = surface.signed_in && !surface.ready;
            surface.ready |= surface.signed_in;
            ready
        };
        if ready {
            let started = self.started.take();
            if let Some(started) = started {
                started(Ok(()));
            }
        }
        Ok(())
    }

    /// The instance's pages move by their own routing, without a load to
    /// decide: one the platform UI has a screen for opens there, the sign-in
    /// page means the session ended, and any other the view may not show is
    /// left again.
    fn landed(&self, web: &ICoreWebView2) -> WinResult<()> {
        // SAFETY: a WebView2 call on the event's live sender.
        let url = text(|out| unsafe { web.Source(out) })?;
        let decision = {
            let surface = self.surface.borrow();
            if surface.scope != Scope::Pages {
                return Ok(());
            }
            surface.decide_landed(&url)
        };
        if matches!(decision, Decision::Load)
            && let Some(host) = host()
        {
            host.page_at(&self.session, &url);
        }
        let leaves = matches!(decision, Decision::Link(_) | Decision::Block);
        self.act(decision);
        if leaves {
            // SAFETY: WebView2 calls on the event's live sender.
            unsafe {
                if flag(|out| web.CanGoBack(out)) {
                    return web.GoBack();
                }
            }
            self.close();
        }
        Ok(())
    }

    /// The view's browser session ended, and so does the App's or the
    /// page's, or its open: from now on the page leads nowhere.
    fn close(&self) {
        self.surface.borrow_mut().signed_in = false;
        if !self.failed(unavailable("The view could not sign in.")) {
            ended(&self.session, Ended::Closed);
        }
    }

    /// Does what `decision` says beyond loading; whether the view loads.
    fn act(&self, decision: Decision) -> bool {
        match decision {
            Decision::Load => true,
            Decision::Block | Decision::Download => false,
            Decision::External(_) | Decision::Link(_)
                if !self.surface.borrow().leads_away(on_screen(&self.session)) =>
            {
                false
            }
            Decision::External(url) => {
                leave_app(&url);
                false
            }
            Decision::Link(link) => {
                open_link(&link);
                false
            }
            Decision::Expired => {
                self.close();
                false
            }
        }
    }

    /// A load failed: before the view's page showed, the open fails; whether
    /// it was still opening.
    fn failed(&self, why: OpenFailure) -> bool {
        let started = self.started.take();
        let Some(started) = started else {
            return false;
        };
        started(Err(why));
        true
    }

    fn crashed(&self) {
        if !self.failed(unavailable("the page crashed as it loaded")) {
            ended(&self.session, Ended::Crashed);
        }
    }

    // ---- the page's dialogs ----

    pub fn asks(&self) -> bool {
        self.question.waits()
    }

    pub fn dismiss_question(&self) {
        self.question.dismiss();
    }

    /// Whether a dialog of the page may show: the App is on show in the
    /// window (other apps may cover it: the dialog waits there), and
    /// nothing else asks there.
    fn may_show(&self) -> bool {
        self.placed() && win_dialog::free()
    }

    /// The user decides whether the page may read the clipboard. To allow it
    /// holds until the App closes. To refuse holds until the user presses the
    /// page: one that reads as it gets the keyboard, which it does as the
    /// question closes, would ask without end.
    ///
    /// What they allow is kept in the profile, which is this view's alone and
    /// goes with it: without a kept permission, a page reads an empty text
    /// from 5 seconds after the user's last click or key in it.
    ///
    /// WebView2's own prompt leaves the page without the keyboard, and a page
    /// without it may not read the clipboard, allowed or not.
    fn asks_for_clipboard(
        self: &Rc<Self>,
        args: ICoreWebView2PermissionRequestedEventArgs,
    ) -> WinResult<()> {
        // SAFETY: WebView2 calls on the event's live arguments.
        let (url, saves, waits) = unsafe {
            let saves = args.cast::<ICoreWebView2PermissionRequestedEventArgs3>()?;
            saves.SetSavesInProfile(false)?;
            (text(|out| args.Uri(out))?, saves, args.GetDeferral()?)
        };
        // Of a frame, WebView2 tells the origin.
        let can = self.may_show() && self.surface.borrow().may_ask(&url, true);
        let me = self.me.clone();
        let answer = Box::new(move |agreed: bool| {
            let state = if agreed {
                COREWEBVIEW2_PERMISSION_STATE_ALLOW
            } else {
                COREWEBVIEW2_PERMISSION_STATE_DENY
            };
            if agreed && let Some(this) = me.upgrade() {
                this.take_focus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
            }
            // SAFETY: WebView2 calls on the event's arguments, which its
            // deferral keeps, and completed once.
            let told = unsafe {
                saves
                    .SetSavesInProfile(agreed)
                    .and(args.SetState(state))
                    .and(waits.Complete())
            };
            if let Err(error) = told {
                log::warn!("hatch: a page did not hear whether it may read: {error}");
            }
        });
        if let Some(allowed) = self.clipboard.get() {
            answer(allowed && can);
            return Ok(());
        }
        self.question.ask(can, answer, || {
            let this = self.clone();
            win_dialog::show(Dialog {
                title: self.name.clone(),
                text: format!("Allow {} to read the clipboard?", self.name),
                field: None,
                agree: "Allow",
                cancels: true,
                guards: true,
                done: Box::new(move |answer| {
                    let agreed = matches!(answer, Answer::Agreed(_));
                    if answer != Answer::Unseen {
                        this.clipboard.set(Some(agreed));
                    }
                    this.question.answered(agreed);
                }),
            })
        });
        Ok(())
    }

    /// `alert`, `confirm` and `prompt`: the page waits until its dialog is
    /// answered.
    fn asks_dialog(
        self: &Rc<Self>,
        web: &ICoreWebView2,
        args: ICoreWebView2ScriptDialogOpeningEventArgs,
    ) -> WinResult<()> {
        let mut kind = COREWEBVIEW2_SCRIPT_DIALOG_KIND::default();
        // SAFETY: WebView2 calls on the event's live arguments and sender.
        let (url, page, message, preset, waits) = unsafe {
            args.Kind(&mut kind)?;
            if kind == COREWEBVIEW2_SCRIPT_DIALOG_KIND_BEFOREUNLOAD {
                // A page does not hold up where its view goes.
                return args.Accept();
            }
            (
                text(|out| args.Uri(out))?,
                text(|out| web.Source(out))?,
                text(|out| args.Message(out))?,
                text(|out| args.DefaultText(out))?,
                args.GetDeferral()?,
            )
        };
        // WebView2 does not say which frame asks. One that shows the page's own
        // address is that page again.
        let top = document(&url) == document(&page);
        let can = self.may_show() && self.surface.borrow().may_ask(&url, top);
        let typed = Rc::new(RefCell::new(String::new()));
        let answer = {
            let typed = typed.clone();
            Box::new(move |agreed: bool| {
                // SAFETY: WebView2 calls on the event's arguments, which its
                // deferral keeps, and completed once.
                let done = unsafe {
                    let said = if agreed {
                        args.SetResultText(&HSTRING::from(&*typed.borrow()))
                            .and_then(|()| args.Accept())
                    } else {
                        Ok(())
                    };
                    said.and(waits.Complete())
                };
                if let Err(error) = done {
                    log::warn!("hatch: a page did not hear its dialog's answer: {error}");
                }
            })
        };
        self.question.ask(can, answer, || {
            let this = self.clone();
            win_dialog::show(Dialog {
                title: self.name.clone(),
                text: dialog_text(&message).to_owned(),
                field: (kind == COREWEBVIEW2_SCRIPT_DIALOG_KIND_PROMPT).then_some(preset),
                agree: "OK",
                cancels: kind != COREWEBVIEW2_SCRIPT_DIALOG_KIND_ALERT,
                guards: false,
                done: Box::new(move |answer| {
                    let agreed = matches!(answer, Answer::Agreed(_));
                    if let Answer::Agreed(text) = answer {
                        typed.replace(text);
                    }
                    this.question.answered(agreed);
                }),
            })
        });
        Ok(())
    }
}

fn unavailable(why: impl Into<String>) -> OpenFailure {
    OpenFailure::new(OpenFailure::PACKAGE_UNAVAILABLE, why)
}

impl View {
    /// The page's `prefers-color-scheme` is the window's. A recent WebView2
    /// (seen in 158 and 159) takes the profile's scheme, but the pages of an
    /// InPrivate one follow the system all the same. So the page is told
    /// directly too, which holds for what it loads later and for its frames.
    fn follow_ground(&self) -> WinResult<()> {
        let (scheme, name) = match super::win::appearance(super::win::content()) {
            Appearance::Dark => (COREWEBVIEW2_PREFERRED_COLOR_SCHEME_DARK, "dark"),
            _ => (COREWEBVIEW2_PREFERRED_COLOR_SCHEME_LIGHT, "light"),
        };
        let media =
            format!(r#"{{"features":[{{"name":"prefers-color-scheme","value":"{name}"}}]}}"#);
        let told = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|told, _| {
            if let Err(error) = told {
                log::warn!("hatch: a page does not follow the theme: {error}");
            }
            Ok(())
        }));
        // SAFETY: WebView2 calls on the live view, with strings that live
        // through them.
        unsafe {
            self.web
                .cast::<ICoreWebView2_13>()?
                .Profile()?
                .SetPreferredColorScheme(scheme)?;
            self.web.CallDevToolsProtocolMethod(
                w!("Emulation.setEmulatedMedia"),
                &HSTRING::from(media),
                &told,
            )
        }
    }

    /// Nothing of a browser around the page; the web draws a page of the
    /// instance (`is_page`) alone.
    fn configure(&self, folder: &Path, is_page: bool) -> WinResult<()> {
        // One in the wrong colours is still the App.
        if let Err(error) = self.follow_ground() {
            log::warn!("hatch: a page does not follow the theme: {error}");
        }
        // SAFETY: WebView2 calls on the live view.
        unsafe {
            self.controller.SetIsVisible(false)?;
            self.controller
                .cast::<ICoreWebView2Controller3>()?
                .SetShouldDetectMonitorScaleChanges(false)?;
            // Nothing is saved there: it names a download, and only where a
            // file of the name is does WebView2 number it.
            self.web
                .cast::<ICoreWebView2_13>()?
                .Profile()?
                .SetDefaultDownloadFolderPath(&HSTRING::from(folder.join("downloads").as_path()))?;
            let settings = self.web.Settings()?;
            if is_page {
                // The view shows for a moment before the page's first frame
                // is there: the theme's background behind it shows then, not
                // white. The Web UI always draws a background; a web App may
                // count on the white one, so its view keeps that.
                self.controller
                    .cast::<ICoreWebView2Controller2>()?
                    .SetDefaultBackgroundColor(COREWEBVIEW2_COLOR::default())?;
                let settings = settings.cast::<ICoreWebView2Settings2>()?;
                let agent = text(|out| settings.UserAgent(out))?;
                let agent = format!("{agent} {}", pages::USER_AGENT_TOKEN);
                settings.SetUserAgent(&HSTRING::from(agent))?;
            }
            settings.SetAreDefaultScriptDialogsEnabled(false)?;
            settings.SetAreDevToolsEnabled(false)?;
            settings.SetIsStatusBarEnabled(false)?;
            settings.SetIsZoomControlEnabled(false)?;
            settings.SetAreHostObjectsAllowed(false)?;
            settings.SetIsWebMessageEnabled(false)?;
            settings
                .cast::<ICoreWebView2Settings3>()?
                .SetAreBrowserAcceleratorKeysEnabled(false)?;
            let fills = settings.cast::<ICoreWebView2Settings4>()?;
            fills.SetIsPasswordAutosaveEnabled(false)?;
            fills.SetIsGeneralAutofillEnabled(false)?;
            settings
                .cast::<ICoreWebView2Settings6>()?
                .SetIsSwipeNavigationEnabled(false)
        }
    }

    fn join(&self, window: HWND) -> WinResult<()> {
        // SAFETY: a WebView2 call on the live controller, with a window of
        // this thread.
        unsafe { self.controller.SetParentWindow(window) }
    }

    /// Loads `address` with a POST of `form`: the handoff's ticket goes in
    /// the body, never in an address.
    fn post(&self, address: &str, form: &str) -> WinResult<()> {
        // SAFETY: WebView2 calls on live objects, with strings that live
        // through them; the stream copies the form.
        unsafe {
            let body = SHCreateMemStream(Some(form.as_bytes())).ok_or(E_POINTER)?;
            let request = self
                .environment
                .cast::<ICoreWebView2Environment2>()?
                .CreateWebResourceRequest(
                    &HSTRING::from(address),
                    w!("POST"),
                    &body,
                    w!("Content-Type: application/x-www-form-urlencoded"),
                )?;
            self.web
                .cast::<ICoreWebView2_2>()?
                .NavigateWithWebResourceRequest(&request)
        }
    }

    /// The session ended. What its page downloads goes on without the page.
    fn close(&self) {
        if self.saves.get() == 0 {
            return self.shut();
        }
        self.closing.set(true);
        // SAFETY: WebView2 calls on the live view.
        unsafe {
            let _ = self.controller.SetIsVisible(false);
            let _ = self.web.Navigate(w!("about:blank"));
        }
    }

    /// One of its downloads ended.
    fn saved(&self) {
        self.saves.set(self.saves.get() - 1);
        if self.closing.get() && self.saves.get() == 0 {
            self.shut();
        }
    }

    /// Ends the view, and deletes what its profile left on disk.
    fn shut(&self) {
        // SAFETY: WebView2 calls on the live view, not used afterwards.
        unsafe {
            let deleted = self
                .web
                .cast::<ICoreWebView2_13>()
                .and_then(|web| web.Profile())
                .and_then(|profile| profile.cast::<ICoreWebView2Profile8>())
                .and_then(|profile| profile.Delete());
            if let Err(error) = deleted {
                log::info!("hatch: a web App's profile goes at a later start: {error}");
            }
            // Deleting it closed the view already, where it did.
            let _ = self.controller.Close();
        }
    }
}

/// What started a load.
fn navigation_type(args: &ICoreWebView2NavigationStartingEventArgs) -> NavigationType {
    let mut kind = COREWEBVIEW2_NAVIGATION_KIND_NEW_DOCUMENT;
    // SAFETY: WebView2 calls on the event's live arguments.
    let (sends, clicked) = unsafe {
        if let Ok(args) = args.cast::<ICoreWebView2NavigationStartingEventArgs3>() {
            let _ = args.NavigationKind(&mut kind);
        }
        // Only a form's POST says what it sends.
        let sends = args
            .RequestHeaders()
            .is_ok_and(|headers| flag(|out| headers.Contains(w!("Content-Type"), out)));
        (sends, flag(|out| args.IsUserInitiated(out)))
    };
    match kind {
        COREWEBVIEW2_NAVIGATION_KIND_RELOAD => NavigationType::Reload,
        COREWEBVIEW2_NAVIGATION_KIND_BACK_OR_FORWARD => NavigationType::BackForward,
        _ if sends => NavigationType::FormSubmit,
        _ if clicked => NavigationType::Click,
        _ => NavigationType::Other,
    }
}

#[cfg(test)]
pub(super) mod tests;
