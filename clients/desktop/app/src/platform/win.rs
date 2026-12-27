//! Win32: a top-level window of the host's own whose child is the running
//! engine's view, the Credential Manager, and the session check when the
//! app is activated. Work for the UI thread is queued and the window is
//! posted a message to run it.

use super::{win_apps, win_links, win_menu, win_notices, win_place};
use crate::builtin;
use crate::paths::Paths;
use crate::shell::DesktopHost;
use hatch_desktop_core::applications::Applications;
use hatch_desktop_core::chunks;
use hatch_desktop_core::ground::Ground;
use hatch_desktop_core::host::{Agreed, EngineStart, MenuBar, Question, Role};
use hatch_desktop_core::menu_bar::MenuBarItem;
use hatch_desktop_core::standalone::StandaloneApp;
use hatch_desktop_core::store::Credentials;
use nsh_engine::HostChannel;
use nsh_platform_windows::{AppOptions, AppView, Appearance};
use std::cell::{Cell, RefCell};
use std::collections::VecDeque;
use std::ffi::c_void;
use std::path::PathBuf;
use std::process::ExitCode;
use std::rc::Rc;
use std::sync::atomic::{AtomicIsize, AtomicU8, Ordering};
use std::sync::{Arc, Mutex};
use windows::Wdk::System::SystemServices::RtlGetVersion;
use windows::Win32::Foundation::{
    ERROR_NOT_FOUND, HINSTANCE, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM,
};
use windows::Win32::Graphics::Dwm::{
    DWMWA_CAPTION_COLOR, DWMWA_USE_IMMERSIVE_DARK_MODE, DWMWINDOWATTRIBUTE, DwmSetWindowAttribute,
};
use windows::Win32::Security::Credentials::{
    CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC, CREDENTIALW, CredDeleteW, CredFree, CredReadW,
    CredWriteW,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Ole::OleInitialize;
use windows::Win32::System::SystemInformation::OSVERSIONINFOW;
use windows::Win32::UI::Controls::{
    TASKDIALOG_BUTTON, TASKDIALOGCONFIG, TDF_ALLOW_DIALOG_CANCELLATION,
    TDF_POSITION_RELATIVE_TO_WINDOW, TDF_SIZE_TO_CONTENT, TaskDialogIndirect,
};
use windows::Win32::UI::HiDpi::{
    DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, GetDpiForWindow, SetProcessDpiAwarenessContext,
};
use windows::Win32::UI::Input::KeyboardAndMouse::SetFocus;
use windows::Win32::UI::WindowsAndMessaging::{
    CS_HREDRAW, CS_VREDRAW, CW_USEDEFAULT, CreateWindowExW, DefWindowProcW, DestroyWindow,
    GetClientRect, GetForegroundWindow, GetMessageW, IDC_ARROW, IDCANCEL, IDOK, LoadCursorW,
    LoadIconW, MB_ICONERROR, MB_OK, MINMAXINFO, MSG, MessageBoxW, MoveWindow, PostMessageW,
    PostQuitMessage, RegisterClassExW, SIZE_MINIMIZED, SW_SHOW, SWP_NOACTIVATE, SWP_NOMOVE,
    SWP_NOZORDER, SendMessageW, SetForegroundWindow, SetWindowPos, ShowWindow, WINDOW_EX_STYLE,
    WM_ACTIVATE, WM_ACTIVATEAPP, WM_APP, WM_CLOSE, WM_COMMAND, WM_COPYDATA, WM_DESTROY,
    WM_DPICHANGED, WM_ENDSESSION, WM_GETMINMAXINFO, WM_INITMENU, WM_MOVE, WM_NCACTIVATE,
    WM_SETFOCUS, WM_SIZE, WM_SYSCOMMAND, WNDCLASSEXW, WS_CLIPCHILDREN, WS_OVERLAPPEDWINDOW,
};
use windows::core::{HSTRING, PCWSTR, PWSTR, w};

pub const NAME: &str = "windows";
/// The main window's class.
pub(super) const CLASS: PCWSTR = w!("HatchDesktopMain");

/// `10.0.26100`. (`GetVersionEx` names an older system to an app without a
/// manifest.)
pub fn os_version() -> String {
    let mut version = OSVERSIONINFOW {
        dwOSVersionInfoSize: size_of::<OSVERSIONINFOW>() as u32,
        ..Default::default()
    };
    // SAFETY: a structure of the size it names. It cannot fail.
    let _ = unsafe { RtlGetVersion(&mut version) };
    format!(
        "{}.{}.{}",
        version.dwMajorVersion, version.dwMinorVersion, version.dwBuildNumber
    )
}

/// Runs the queued work on the UI thread.
const WM_RUN: u32 = WM_APP + 1;
/// The window's smallest content size, in 96-DPI pixels.
const MIN_SIZE: (i32, i32) = (720, 520);
/// The most a generic credential's blob holds.
const CREDENTIAL_CAPACITY: usize = 2560;

type Work = Box<dyn FnOnce() + Send>;

static MAIN: AtomicIsize = AtomicIsize::new(0);
static QUEUE: Mutex<VecDeque<Work>> = Mutex::new(VecDeque::new());
static EXIT_CODE: AtomicU8 = AtomicU8::new(0);

struct MainWindow {
    hwnd: HWND,
    host: Arc<DesktopHost>,
    /// Where its place is kept.
    place: Option<PathBuf>,
}

thread_local! {
    static WINDOW: RefCell<Option<MainWindow>> = const { RefCell::new(None) };
    /// The running engine's view, which fills the window.
    static ENGINE: RefCell<Option<Rc<AppView>>> = const { RefCell::new(None) };
    static CONTENT: Cell<Ground> = Cell::new(Ground::default());
}

pub(super) fn main_hwnd() -> Option<HWND> {
    match MAIN.load(Ordering::SeqCst) {
        0 => None,
        raw => Some(HWND(raw as *mut c_void)),
    }
}

/// The window the queue wakes.
#[cfg(test)]
pub(super) fn set_main(window: Option<HWND>) {
    MAIN.store(window.map_or(0, |w| w.0 as isize), Ordering::SeqCst);
}

pub fn on_main(f: Work) {
    QUEUE.lock().unwrap_or_else(|e| e.into_inner()).push_back(f);
    if let Some(hwnd) = main_hwnd() {
        // SAFETY: posting to a window of this process.
        let _ = unsafe { PostMessageW(Some(hwnd), WM_RUN, WPARAM(0), LPARAM(0)) };
    }
}

fn run_queued() {
    loop {
        let next = QUEUE.lock().unwrap_or_else(|e| e.into_inner()).pop_front();
        match next {
            Some(work) => work(),
            None => break,
        }
    }
}

/// Runs `f` with the window, unless it is gone or already in use: a
/// message a Win32 call sends while the host works on the window is not
/// one it needs to act on.
fn with_window<R>(f: impl FnOnce(&mut MainWindow) -> R) -> Option<R> {
    WINDOW.with(|window| window.try_borrow_mut().ok()?.as_mut().map(f))
}

/// Fits `view` to the client area of `parent`.
pub(super) fn fit(parent: HWND, view: HWND) {
    let mut r = RECT::default();
    // SAFETY: plain calls on windows of this thread.
    unsafe {
        let _ = GetClientRect(parent, &mut r);
        let _ = MoveWindow(view, 0, 0, r.right - r.left, r.bottom - r.top, true);
    }
}

pub fn show_engine(start: EngineStart, channel: HostChannel, storage: PathBuf) {
    // No borrow is held across the Win32 calls below, which send messages
    // to the window.
    let Some(parent) = with_window(|shown| shown.hwnd) else {
        return;
    };
    if let Some(old) = ENGINE.take() {
        // Its window takes its children along: the App sessions leave it.
        win_apps::leave_engine();
        old.stop();
        // SAFETY: the old view's window is a child of ours.
        let _ = unsafe { DestroyWindow(old.hwnd()) };
    }
    let (bundle, assets) = builtin::engine_bundle(&start);
    let view = match AppView::new(
        Some(parent),
        AppOptions {
            app_id: builtin::APP_ID.into(),
            title: "Hatch".into(),
            data_dir: Some(storage),
            host: channel,
            asset_base: assets.map(nsh_core::image::loader::AssetBase::Directory),
            ..AppOptions::default()
        },
    ) {
        Ok(view) => view,
        Err(error) => {
            // The engine before is gone and the host answers only the new
            // one: no window to keep open. Say so, then quit.
            log::error!("hatch: the platform UI's view was not made: {error}");
            alert(&format!(
                "Hatch cannot show the platform UI and will quit: {error}"
            ));
            quit(1);
            return;
        }
    };
    // Only a signed-in engine shows App sessions.
    if matches!(start.role, Role::SignedIn { .. }) {
        win_apps::register_surface(&view);
    }
    view.set_appearance(appearance(content()));
    fit(parent, view.hwnd());
    view.load(bundle.into());
    // SAFETY: plain calls on windows of this thread.
    unsafe {
        let _ = ShowWindow(view.hwnd(), SW_SHOW);
        let _ = SetFocus(Some(view.hwnd()));
    }
    set_engine(Some(view));
}

pub(super) fn set_engine(view: Option<Rc<AppView>>) {
    ENGINE.set(view);
}

fn engine_hwnd() -> Option<HWND> {
    ENGINE.with_borrow(|engine| engine.as_ref().map(|view| view.hwnd()))
}

pub fn quit(code: u8) {
    EXIT_CODE.store(code, Ordering::SeqCst);
    on_main(Box::new(|| {
        if let Some(hwnd) = main_hwnd() {
            // SAFETY: our own top-level window, on its thread.
            let _ = unsafe { DestroyWindow(hwnd) };
        }
    }));
}

pub fn fatal(message: &str) {
    eprintln!("Hatch cannot start: {message}");
    alert(&format!("Hatch cannot start: {message}"));
}

/// An error dialog, modal.
fn alert(text: &str) {
    // SAFETY: a modal message box with strings that live through it.
    unsafe {
        let _ = MessageBoxW(
            None,
            &HSTRING::from(text),
            w!("Hatch"),
            MB_OK | MB_ICONERROR,
        );
    }
}

/// A dialog on the window.
pub fn ask(question: Question, answer: Agreed) {
    on_main(Box::new(move || {
        let agreed = shown(&question).unwrap_or_else(|error| {
            log::error!("hatch: a dialog did not show: {error}");
            false
        });
        answer(agreed);
    }));
}

/// Shows `question` until it is answered; whether the user agreed.
fn shown(question: &Question) -> windows::core::Result<bool> {
    let (title, message) = (
        HSTRING::from(&question.title),
        HSTRING::from(&question.message),
    );
    let name = |text: &Option<String>, other: &str| HSTRING::from(text.as_deref().unwrap_or(other));
    let (accept, decline) = (
        name(&question.accept, "OK"),
        name(&question.decline, "Cancel"),
    );
    let mut buttons = vec![TASKDIALOG_BUTTON {
        nButtonID: IDOK.0,
        pszButtonText: PCWSTR(accept.as_ptr()),
    }];
    if question.accept.is_some() {
        buttons.push(TASKDIALOG_BUTTON {
            nButtonID: IDCANCEL.0,
            pszButtonText: PCWSTR(decline.as_ptr()),
        });
    }
    let config = TASKDIALOGCONFIG {
        cbSize: size_of::<TASKDIALOGCONFIG>() as u32,
        hwndParent: main_hwnd().unwrap_or_default(),
        dwFlags: TDF_ALLOW_DIALOG_CANCELLATION
            | TDF_POSITION_RELATIVE_TO_WINDOW
            | TDF_SIZE_TO_CONTENT,
        pszWindowTitle: w!("Hatch"),
        pszMainInstruction: PCWSTR(title.as_ptr()),
        pszContent: PCWSTR(message.as_ptr()),
        cButtons: buttons.len() as u32,
        pButtons: buttons.as_ptr(),
        // Return, which presses it, may be meant for what a sudden dialog
        // covers.
        nDefaultButton: if question.sudden { IDCANCEL.0 } else { IDOK.0 },
        ..Default::default()
    };
    let mut chosen = 0;
    // SAFETY: a modal dialog of strings and buttons that live through it.
    unsafe { TaskDialogIndirect(&config, Some(&mut chosen), None, None)? };
    Ok(chosen == IDOK.0)
}

/// The Credential Manager: a token in generic credentials named
/// `<service>:<name>`, `<service>:<name>#1` and so on, because one holds at
/// most 2,560 bytes (`chunks`). A name is an origin or an origin with `|1`
/// ([`hatch_desktop_core::store::credential`]), so no record of one is
/// another's.
struct CredentialManager {
    service: String,
}

impl CredentialManager {
    fn target(&self, name: &str, record: usize) -> HSTRING {
        match record {
            0 => HSTRING::from(format!("{}:{name}", self.service)),
            n => HSTRING::from(format!("{}:{name}#{n}", self.service)),
        }
    }

    fn read(&self, name: &str, record: usize) -> Result<Option<Vec<u8>>, String> {
        let mut credential: *mut CREDENTIALW = std::ptr::null_mut();
        // SAFETY: CredReadW fills `credential`, freed with CredFree below.
        match unsafe {
            CredReadW(
                &self.target(name, record),
                CRED_TYPE_GENERIC,
                None,
                &mut credential,
            )
        } {
            Ok(()) => {
                // SAFETY: a credential CredReadW returned: its blob is
                // `CredentialBlobSize` bytes.
                let bytes = unsafe {
                    let c = &*credential;
                    let blob = if c.CredentialBlob.is_null() {
                        Vec::new()
                    } else {
                        std::slice::from_raw_parts(c.CredentialBlob, c.CredentialBlobSize as usize)
                            .to_vec()
                    };
                    CredFree(credential as *const c_void);
                    blob
                };
                Ok(Some(bytes))
            }
            Err(error) if error.code() == ERROR_NOT_FOUND.to_hresult() => Ok(None),
            Err(error) => Err(format!("Credential Manager: {error}")),
        }
    }

    fn write(&self, name: &str, record: usize, blob: &[u8]) -> Result<(), String> {
        let target = self.target(name, record);
        let mut target_name: Vec<u16> = target.iter().copied().chain([0]).collect();
        let mut user: Vec<u16> = name.encode_utf16().chain([0]).collect();
        let credential = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: PWSTR(target_name.as_mut_ptr()),
            UserName: PWSTR(user.as_mut_ptr()),
            CredentialBlobSize: blob.len() as u32,
            CredentialBlob: blob.as_ptr() as *mut u8,
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            ..Default::default()
        };
        // SAFETY: the strings and the blob outlive the call, which copies them.
        unsafe { CredWriteW(&credential, 0) }
            .map_err(|error| format!("Credential Manager: {error}"))
    }

    fn remove(&self, name: &str, record: usize) -> Result<(), String> {
        // SAFETY: plain call with a string that lives through it.
        match unsafe { CredDeleteW(&self.target(name, record), CRED_TYPE_GENERIC, None) } {
            Ok(()) => Ok(()),
            Err(error) if error.code() == ERROR_NOT_FOUND.to_hresult() => Ok(()),
            Err(error) => Err(format!("Credential Manager: {error}")),
        }
    }
}

/// One name's records in the Credential Manager.
struct NameRecords<'a> {
    store: &'a CredentialManager,
    name: &'a str,
}

impl chunks::Records for NameRecords<'_> {
    fn read(&self, index: usize) -> Result<Option<Vec<u8>>, String> {
        self.store.read(self.name, index)
    }
    fn write(&self, index: usize, blob: &[u8]) -> Result<(), String> {
        self.store.write(self.name, index, blob)
    }
    fn remove(&self, index: usize) -> Result<(), String> {
        self.store.remove(self.name, index)
    }
}

impl CredentialManager {
    fn records<'a>(&'a self, name: &'a str) -> NameRecords<'a> {
        NameRecords { store: self, name }
    }
}

/// The secret in records that `chunks` writes and reads: a new one commits
/// with its head, and a failed write leaves the one before.
impl Credentials for CredentialManager {
    fn get(&self, name: &str) -> Result<Option<String>, String> {
        let Some(secret) = chunks::load(&self.records(name))? else {
            return Ok(None);
        };
        String::from_utf8(secret)
            .map(Some)
            .map_err(|_| "the saved session is unreadable".to_owned())
    }

    fn set(&self, name: &str, token: &str) -> Result<(), String> {
        chunks::store(&self.records(name), token.as_bytes(), CREDENTIAL_CAPACITY)
    }

    fn delete(&self, name: &str) -> Result<(), String> {
        chunks::erase(&self.records(name))
    }
}

pub fn credentials(service: &str) -> Arc<dyn Credentials> {
    Arc::new(CredentialManager {
        service: service.to_owned(),
    })
}

fn scale(value: i32, dpi: u32) -> i32 {
    value * dpi as i32 / 96
}

unsafe extern "system" fn main_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_RUN => {
            run_queued();
            LRESULT(0)
        }
        WM_SIZE => {
            // A minimized window has no content area. Laid out in none, the
            // platform UI would hide the App on screen, which then loses the
            // keyboard it is to have when the window is back.
            let minimized = wparam.0 == SIZE_MINIMIZED as usize;
            if let Some(view) = engine_hwnd().filter(|_| !minimized) {
                fit(hwnd, view);
            }
            let host = with_window(|shown| shown.host.clone());
            if let Some(host) = host {
                host.window_shown(!minimized);
            }
            LRESULT(0)
        }
        WM_ACTIVATE if wparam.0 & 0xffff == 0 => {
            win_apps::keep_keyboard();
            // SAFETY: the default handling of the message.
            unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
        }
        WM_SETFOCUS => {
            // Keyboard focus belongs in the App that had it, or the
            // platform UI.
            if !win_apps::take_keyboard()
                && let Some(view) = engine_hwnd()
            {
                // SAFETY: a child window of this thread.
                let _ = unsafe { SetFocus(Some(view)) };
            }
            LRESULT(0)
        }
        WM_ACTIVATEAPP if wparam.0 != 0 => {
            // Back in the foreground: check the session ("The session").
            let host = with_window(|shown| shown.host.clone());
            if let Some(host) = host {
                host.foreground();
            }
            // SAFETY: the default handling of the message.
            unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
        }
        WM_DPICHANGED => {
            // SAFETY: `lparam` is the suggested window rectangle.
            let r = unsafe { &*(lparam.0 as *const RECT) };
            // SAFETY: plain call on our own window.
            let _ = unsafe {
                SetWindowPos(
                    hwnd,
                    None,
                    r.left,
                    r.top,
                    r.right - r.left,
                    r.bottom - r.top,
                    SWP_NOZORDER | SWP_NOACTIVATE,
                )
            };
            // The child reads its scale on its next WM_SIZE, which a move
            // to a display of the same pixel size does not send: resize it
            // by a pixel and back.
            if let Some(view) = engine_hwnd() {
                let mut c = RECT::default();
                // SAFETY: plain calls on windows of this thread.
                unsafe {
                    let _ = GetClientRect(hwnd, &mut c);
                    let _ = MoveWindow(view, 0, 0, c.right + 1, c.bottom, false);
                }
                fit(hwnd, view);
            }
            LRESULT(0)
        }
        WM_GETMINMAXINFO => {
            // SAFETY: `lparam` is the window's MINMAXINFO.
            let info = unsafe { &mut *(lparam.0 as *mut MINMAXINFO) };
            // SAFETY: plain call on our own window.
            let dpi = unsafe { GetDpiForWindow(hwnd) }.max(96);
            info.ptMinTrackSize = POINT {
                x: scale(MIN_SIZE.0, dpi),
                y: scale(MIN_SIZE.1, dpi),
            };
            LRESULT(0)
        }
        WM_COPYDATA => LRESULT(win_links::received(lparam) as isize),
        WM_INITMENU => {
            win_menu::opens(hwnd);
            LRESULT(0)
        }
        WM_COMMAND | WM_SYSCOMMAND if win_menu::chosen(wparam) => LRESULT(0),
        WM_CLOSE => {
            // SAFETY: our own window, on its thread.
            let _ = unsafe { DestroyWindow(hwnd) };
            LRESULT(0)
        }
        WM_MOVE => {
            win_apps::window_moved();
            LRESULT(0)
        }
        WM_ENDSESSION if wparam.0 != 0 => {
            // The system may end the app without closing its window.
            keep_place();
            LRESULT(0)
        }
        WM_DESTROY => {
            keep_place();
            win_links::leave();
            // While the windows their views are in are still there.
            win_apps::stop_all();
            if let Some(engine) = ENGINE.take() {
                engine.stop();
            }
            MAIN.store(0, Ordering::SeqCst);
            // SAFETY: plain call on this thread.
            unsafe { PostQuitMessage(EXIT_CODE.load(Ordering::SeqCst) as i32) };
            LRESULT(0)
        }
        // SAFETY: the default handling of the message.
        _ => unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
    }
}

fn keep_place() {
    if let Some((hwnd, Some(file))) = with_window(|shown| (shown.hwnd, shown.place.clone())) {
        win_place::keep(hwnd, &file);
    }
}

/// The title bar goes with the ground of the App that fills the window; the
/// platform UI in it, and the web Apps, with the platform UI's own.
pub fn show_ground(window: Ground, content: Ground) {
    let before = CONTENT.replace(content);
    if let Some(hwnd) = main_hwnd() {
        draw_on(hwnd, window);
    }
    if before == content {
        return;
    }
    let engine = ENGINE.with_borrow(Clone::clone);
    if let Some(engine) = engine {
        engine.set_appearance(appearance(content));
    }
    win_apps::follow_ground();
}

/// The ground of the platform UI.
pub(super) fn content() -> Ground {
    CONTENT.get()
}

/// What a view on `ground` is told the system is set to.
pub(super) fn appearance(ground: Ground) -> Appearance {
    if ground.dark {
        Appearance::Dark
    } else {
        Appearance::Light
    }
}

/// The caption takes the ground's colour, which Windows 10 cannot do: there it
/// is only dark or light with it.
fn draw_on(hwnd: HWND, ground: Ground) {
    let [red, green, blue] = ground.color.map(u32::from);
    let set = |attribute: DWMWINDOWATTRIBUTE, value: u32| {
        // SAFETY: attributes of 32 bits, on our own window.
        let _ = unsafe {
            DwmSetWindowAttribute(
                hwnd,
                attribute,
                std::ptr::from_ref(&value).cast(),
                size_of::<u32>() as u32,
            )
        };
    };
    set(DWMWA_USE_IMMERSIVE_DARK_MODE, ground.dark.into());
    set(DWMWA_CAPTION_COLOR, blue << 16 | green << 8 | red);
    // Windows 10 paints the caption again only as the window comes to the
    // front or leaves it: it is told so, and then what is true.
    // SAFETY: messages of plain values to our own window.
    unsafe {
        let active = GetForegroundWindow() == hwnd;
        for active in [!active, active] {
            SendMessageW(hwnd, WM_NCACTIVATE, Some(WPARAM(active.into())), None);
        }
    }
}

pub(super) fn make_window() -> Result<HWND, String> {
    // SAFETY: registering a class and creating a window of this process.
    unsafe {
        let instance = GetModuleHandleW(None).map_err(|e| format!("the module handle: {e}"))?;
        let class = WNDCLASSEXW {
            cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
            style: CS_HREDRAW | CS_VREDRAW,
            lpfnWndProc: Some(main_proc),
            hInstance: HINSTANCE(instance.0),
            hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(),
            // `app.rc`; the small one is taken from the same icon. A test's
            // program has none.
            hIcon: LoadIconW(Some(instance.into()), PCWSTR(1 as _)).unwrap_or_default(),
            lpszClassName: CLASS,
            ..Default::default()
        };
        if RegisterClassExW(&class) == 0 {
            return Err("the window class was not registered".into());
        }
        let hwnd = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            CLASS,
            w!("Hatch"),
            WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN,
            CW_USEDEFAULT,
            CW_USEDEFAULT,
            CW_USEDEFAULT,
            CW_USEDEFAULT,
            None,
            None,
            Some(HINSTANCE(instance.0)),
            None,
        )
        .map_err(|e| format!("the window was not made: {e}"))?;
        // A first size for the content: 1200 by 800 at the window's scale.
        let dpi = GetDpiForWindow(hwnd).max(96);
        let _ = SetWindowPos(
            hwnd,
            None,
            0,
            0,
            scale(1200, dpi),
            scale(800, dpi),
            SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOMOVE,
        );
        Ok(hwnd)
    }
}

/// Sets the UI sets every engine serves (all of `nsh/base`), and names
/// what they offer: an instance's package that needs more is refused.
/// Called once, before the host starts.
pub fn host_profile() -> nsh_package::HostProfile {
    nsh_platform_windows::set_ui_sets(vec![nsh_base::registry()]);
    nsh_platform_windows::host_profile()
}

/// This platform makes no application of one App yet: an app that says it is
/// one does not start.
pub fn own_app() -> Result<StandaloneApp, String> {
    Err("applications of one App run on macOS only".into())
}

pub fn open_in_hatch(_link: &str) -> bool {
    false
}

pub fn applications(_paths: &Paths) -> Option<Arc<dyn Applications>> {
    None
}

/// The notification area has no items of Apps yet.
pub fn menu_bar(_paths: &Paths, _app: Option<&StandaloneApp>) -> Option<MenuBar> {
    None
}

pub fn show_menu_bar(_host: Arc<DesktopHost>, _items: Vec<MenuBarItem>) {}

pub fn come_forward() {
    super::win_links::show_window();
}

pub fn run(
    host: Arc<DesktopHost>,
    _app: Option<StandaloneApp>,
    ended: Box<dyn FnOnce()>,
) -> ExitCode {
    let code = run_window(host);
    ended();
    code
}

fn run_window(host: Arc<DesktopHost>) -> ExitCode {
    // What `run_app` does for its process and an embedding host does itself.
    // SAFETY: process setup on the UI thread, before any window.
    unsafe {
        if let Err(error) =
            SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)
        {
            log::warn!("hatch: per-monitor DPI awareness: {error}");
        }
        if let Err(error) = OleInitialize(None) {
            log::warn!("hatch: OLE: {error}");
        }
    }
    win_notices::listen(host.clone());
    let hwnd = match make_window() {
        Ok(hwnd) => hwnd,
        Err(error) => {
            fatal(&error);
            return ExitCode::FAILURE;
        }
    };
    WINDOW.set(Some(MainWindow {
        hwnd,
        host: host.clone(),
        place: host.shell().window_file(),
    }));
    draw_on(hwnd, Ground::default());
    MAIN.store(hwnd.0 as isize, Ordering::SeqCst);
    let (does, takes, update, updates) = (host.clone(), host.clone(), host.clone(), host.clone());
    win_menu::serve(
        hwnd,
        win_menu::Serves {
            does: Box::new(move |command| does.menu(command)),
            takes: Box::new(move |command| takes.takes(command)),
            update: Box::new(move || update.update_item()),
            updates: Box::new(move || updates.update_pressed()),
        },
    );
    let opener = host.clone();
    if host.shell().takes_links() {
        win_links::register();
    }
    win_links::serve(
        host.shell().data(),
        Box::new(move |link| opener.open_link(link)),
    );
    watch_network(host.clone());
    // SAFETY: plain calls and the message loop on the UI thread.
    unsafe {
        let placed = host
            .shell()
            .window_file()
            .is_some_and(|file| win_place::show(hwnd, &file));
        if !placed {
            let _ = ShowWindow(hwnd, SW_SHOW);
        }
        let _ = SetForegroundWindow(hwnd);
        // The window first: the first engine waits on the credential store.
        super::spawn_launch(&host);
        run_queued();
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {
            win_menu::dispatch(&msg);
        }
    }
    ExitCode::from(EXIT_CODE.load(Ordering::SeqCst))
}

/// Nudges the package and trust checks when the network comes back (the
/// IP Helper's connectivity hints). The registration lives as long as the
/// app.
fn watch_network(host: Arc<DesktopHost>) {
    use windows::Win32::Foundation::{HANDLE, NO_ERROR};
    use windows::Win32::NetworkManagement::IpHelper::NotifyNetworkConnectivityHintChange;
    use windows::Win32::Networking::WinSock::{
        NL_NETWORK_CONNECTIVITY_HINT, NetworkConnectivityLevelHintInternetAccess,
        NetworkConnectivityLevelHintLocalAccess,
    };

    struct Watch {
        host: Arc<DesktopHost>,
        /// The last hint: 0 none yet, 1 no network, 2 a network.
        last: std::sync::atomic::AtomicU8,
    }

    unsafe extern "system" fn changed(context: *const c_void, hint: NL_NETWORK_CONNECTIVITY_HINT) {
        // SAFETY: the `Watch` registered below, never freed.
        let watch = unsafe { &*context.cast::<Watch>() };
        let up = hint.ConnectivityLevel == NetworkConnectivityLevelHintInternetAccess
            || hint.ConnectivityLevel == NetworkConnectivityLevelHintLocalAccess;
        let before = watch.last.swap(if up { 2 } else { 1 }, Ordering::Relaxed);
        // The first hint is the one the app started on.
        if up && before == 1 {
            watch.host.network_changed();
        }
    }

    let watch: &'static Watch = Box::leak(Box::new(Watch {
        host,
        last: std::sync::atomic::AtomicU8::new(0),
    }));
    let mut handle = HANDLE::default();
    // SAFETY: the context outlives the registration (it is never freed).
    let result = unsafe {
        NotifyNetworkConnectivityHintChange(
            Some(changed),
            Some(std::ptr::from_ref(watch).cast()),
            true,
            &mut handle,
        )
    };
    if result != NO_ERROR {
        log::warn!("hatch: network changes are not watched: {result:?}");
    }
}
