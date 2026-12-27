//! Drives the real window code in tests: the main window on the desktop
//! with a small platform UI in it ([`Desk`]), the mouse and keyboard, and
//! pictures of the screen. All of it runs on one thread, one test at a
//! time, as the app has one UI thread and the machine one mouse and one
//! clipboard.

use super::{on_main, win, win_apps, win_menu};
use nsh_engine::{Bundle, HostChannel};
use nsh_platform_windows::{AppOptions, AppView};
use serde_json::Value;
use std::cell::RefCell;
use std::panic::{AssertUnwindSafe, catch_unwind, set_hook, take_hook};
use std::rc::Rc;
use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use windows::Win32::Foundation::{HANDLE, HWND, LPARAM, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{
    BITMAPINFO, BITMAPINFOHEADER, BitBlt, CAPTUREBLT, ClientToScreen, CreateCompatibleBitmap,
    CreateCompatibleDC, DIB_RGB_COLORS, DeleteDC, DeleteObject, GetDC, GetDIBits, ReleaseDC,
    SRCCOPY, SelectObject,
};
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
};
use windows::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData,
};
use windows::Win32::System::Memory::{GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalUnlock};
use windows::Win32::System::Ole::{CF_UNICODETEXT, OleInitialize};
use windows::Win32::System::Variant::VARIANT;
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, TreeScope_Descendants, UIA_NamePropertyId,
};
use windows::Win32::UI::HiDpi::{
    DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, SetProcessDpiAwarenessContext,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBD_EVENT_FLAGS, KEYBDINPUT, KEYEVENTF_KEYUP,
    MOUSE_EVENT_FLAGS, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEEVENTF_WHEEL, MOUSEINPUT,
    SendInput, VIRTUAL_KEY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DestroyWindow, GetClientRect, HWND_TOPMOST, IsWindow, MSG,
    MsgWaitForMultipleObjects, PM_REMOVE, PeekMessageW, QS_ALLINPUT, SW_SHOW, SetCursorPos,
    SetForegroundWindow, SetWindowPos, ShowWindow, WS_EX_TOPMOST, WS_POPUP, WS_VISIBLE,
};
use windows::core::w;

pub const INNER: &str = include_str!("inner.js");
const OUTER: &str = include_str!("outer.js");

/// A test that takes longer blocks the UI thread.
const TEST_LIMIT: Duration = Duration::from_secs(180);

type Job = Box<dyn FnOnce() + Send>;

thread_local! {
    /// What failed on this thread. A panic there prints to the test that
    /// started the thread, whichever failed.
    static FAILED: RefCell<String> = const { RefCell::new(String::new()) };
}

/// Runs a test on the UI thread.
pub fn on_ui(test: impl FnOnce() + Send + 'static) {
    static UI: OnceLock<Mutex<Sender<Job>>> = OnceLock::new();
    let ui = UI.get_or_init(|| {
        let print = take_hook();
        set_hook(Box::new(move |why| {
            FAILED.set(why.to_string());
            print(why);
        }));
        let (tx, rx) = channel::<Job>();
        std::thread::spawn(move || {
            // SAFETY: process and thread setup, before any window.
            unsafe {
                let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
                OleInitialize(None).unwrap();
            }
            let _ = env_logger::builder().is_test(true).try_init();
            super::host_profile();
            for job in rx {
                job();
            }
        });
        Mutex::new(tx)
    });
    let (starts, started) = channel();
    let (tx, rx) = channel();
    ui.lock()
        .unwrap()
        .send(Box::new(move || {
            let _ = starts.send(());
            let _ = tx.send(catch_unwind(AssertUnwindSafe(test)).map_err(|_| FAILED.take()));
        }))
        .unwrap();
    started
        .recv_timeout(TEST_LIMIT * 3)
        .expect("another test hangs");
    if let Err(why) = rx.recv_timeout(TEST_LIMIT).expect("the UI thread hangs") {
        panic!("{why}");
    }
}

/// Runs the message loop until `done`; whether it was in time.
pub fn wait(limit: Duration, mut done: impl FnMut() -> bool) -> bool {
    let end = Instant::now() + limit;
    let mut msg = MSG::default();
    loop {
        // SAFETY: the message loop of this thread.
        unsafe {
            while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                win_menu::dispatch(&msg);
            }
        }
        if done() {
            return true;
        }
        if Instant::now() >= end {
            return false;
        }
        // SAFETY: waits for the next message, 10 ms at most.
        unsafe { MsgWaitForMultipleObjects(None, false, 10, QS_ALLINPUT) };
    }
}

pub fn pump(ms: u64) {
    wait(Duration::from_millis(ms), || false);
}

/// As long as a slow machine may need: the first web view on a new one of CI
/// took 35 s to make.
const LIMIT: Duration = Duration::from_secs(90);

#[track_caller]
pub fn until(what: &str, done: impl FnMut() -> bool) {
    assert!(wait(LIMIT, done), "{what}");
}

/// What a fixture said, in order.
#[derive(Clone, Default)]
pub struct Said(Arc<Mutex<Vec<String>>>);

impl Said {
    pub fn take(&self) -> Vec<String> {
        std::mem::take(&mut *self.0.lock().unwrap())
    }
    /// Waits for as much as `expected`, which is then all of it.
    #[track_caller]
    pub fn hears(&self, expected: &[&str]) {
        wait(LIMIT, || self.0.lock().unwrap().len() >= expected.len());
        assert_eq!(self.take(), expected);
    }
    pub fn has(&self, what: &str) -> bool {
        self.0.lock().unwrap().iter().any(|said| said == what)
    }
    fn channel(&self) -> HostChannel {
        let channel = HostChannel::new();
        let said = self.clone();
        channel.handle("said", move |call| {
            let what = call.data().as_str().unwrap_or_default().to_owned();
            said.0.lock().unwrap().push(what);
            call.resolve(Value::Null);
        });
        channel
    }
}

fn bundle(code: &str, id: &str) -> Bundle {
    may_call(&["said"], code, id)
}

fn may_call(calls: &[&str], code: &str, id: &str) -> Bundle {
    let may = serde_json::json!({ "host": calls });
    let may = nsh_core::access::Capabilities::from_json(&may).unwrap();
    let mut bundle = Bundle::source(code.to_owned()).with_app_id(Some(id));
    bundle.policy.declared = Some(may.clone());
    bundle.policy.granted = Some(may);
    bundle
}

/// The options, channel and code of an App that fills its window with a
/// color (blue; the event `color` changes it).
pub fn app(id: &str) -> (AppOptions, HostChannel, Bundle, Said) {
    let said = Said::default();
    let options = AppOptions {
        app_id: id.into(),
        ..AppOptions::default()
    };
    (options, said.channel(), bundle(INNER, id), said)
}

/// The options, channel and code of an App that shows a picture it holds as
/// bytes, a red one by a `blob:` address and a green one by a `data:` one.
pub fn pictures() -> (AppOptions, HostChannel, Bundle) {
    const ID: &str = "com.example.pictures";
    let options = AppOptions {
        app_id: ID.into(),
        ..AppOptions::default()
    };
    let code = include_str!("pictures.js");
    (options, HostChannel::new(), bundle(code, ID))
}

/// The options, channel and code of a widget built with `@hatch/ui`
/// (`scripts/build-test-widget.ts`).
pub fn widget() -> (AppOptions, HostChannel, Bundle) {
    const ID: &str = "dev.hatch.test.widget";
    let built = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../target/test-widget/bundle.js"
    );
    let code = std::fs::read_to_string(built)
        .unwrap_or_else(|e| panic!("run scripts/build-test-widget.ts first: {built}: {e}"));
    let channel = HostChannel::new();
    let params = serde_json::json!({ "surface": "widget:beds", "units": { "w": 4, "h": 3 } });
    channel.set_params(params.as_object().unwrap().clone());
    let calls = ["hatch.widget.refreshable", "hatch.widget.refreshed"];
    for call in calls {
        channel.handle(call, |call| call.resolve(serde_json::json!({ "ok": true })));
    }
    let options = AppOptions {
        app_id: ID.into(),
        ..AppOptions::default()
    };
    (options, channel, may_call(&calls, &code, ID))
}

/// The main window with the platform UI in it, in front of everything.
pub struct Desk {
    pub window: HWND,
    pub ui: Rc<AppView>,
    pub channel: HostChannel,
    pub said: Said,
}

impl Desk {
    pub fn new() -> Self {
        static WINDOW: OnceLock<isize> = OnceLock::new();
        let window = HWND(*WINDOW.get_or_init(|| win::make_window().unwrap().0 as isize) as *mut _);
        win::set_main(Some(window));
        // SAFETY: plain calls on our own window.
        unsafe {
            let _ = ShowWindow(window, SW_SHOW);
            SetWindowPos(
                window,
                Some(HWND_TOPMOST),
                0,
                0,
                816,
                639,
                Default::default(),
            )
            .unwrap();
            let _ = SetForegroundWindow(window);
        }
        let said = Said::default();
        let channel = said.channel();
        let ui = Self::ui(window, &channel);
        let desk = Self {
            window,
            ui,
            channel,
            said,
        };
        until("the platform UI shows", || desk.color(400, 30) == "#ffff00");
        desk
    }

    fn ui(window: HWND, channel: &HostChannel) -> Rc<AppView> {
        let ui = AppView::new(
            Some(window),
            AppOptions {
                app_id: "com.example.outer".into(),
                host: channel.clone(),
                ..AppOptions::default()
            },
        )
        .unwrap();
        win_apps::register_surface(&ui);
        win::set_engine(Some(ui.clone()));
        win::fit(window, ui.hwnd());
        ui.load(bundle(OUTER, "com.example.outer").into());
        // SAFETY: a window of this thread.
        let _ = unsafe { ShowWindow(ui.hwnd(), SW_SHOW) };
        ui
    }

    /// Whether a screen reader finds something called `name` in the window.
    pub fn reads_out(&self, name: &'static str) -> bool {
        let window = self.window.0 as isize;
        let (tx, rx) = channel();
        // Asked from another thread, as another program would.
        std::thread::spawn(move || {
            let find = || {
                // SAFETY: COM calls on objects this thread made.
                unsafe {
                    let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
                    let reader: IUIAutomation =
                        CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)?;
                    let named =
                        reader.CreatePropertyCondition(UIA_NamePropertyId, &VARIANT::from(name))?;
                    reader
                        .ElementFromHandle(HWND(window as *mut _))?
                        .FindFirst(TreeScope_Descendants, &named)
                }
            };
            let end = Instant::now() + Duration::from_secs(5);
            let mut found = find();
            while found.is_err() && Instant::now() < end {
                std::thread::sleep(Duration::from_millis(100));
                found = find();
            }
            let _ = tx.send(found.is_ok());
        });
        let mut found = None;
        until("the window is searched", || {
            found = rx.try_recv().ok();
            found.is_some()
        });
        found.unwrap()
    }

    /// Another engine takes the window, as when the user signs in again.
    pub fn next_engine(&mut self) {
        win_apps::leave_engine();
        self.ui.stop();
        // SAFETY: a window of this thread.
        unsafe { DestroyWindow(self.ui.hwnd()).unwrap() };
        self.ui = Self::ui(self.window, &self.channel);
    }

    /// A point of the window's content, on the screen.
    fn at(&self, x: i32, y: i32) -> POINT {
        let mut point = POINT { x, y };
        // SAFETY: plain call on our own window.
        let _ = unsafe { ClientToScreen(self.window, &mut point) };
        point
    }

    /// What the screen shows at a point of the window's content.
    pub fn color(&self, x: i32, y: i32) -> String {
        let point = self.at(x, y);
        // SAFETY: plain GDI calls; what is made here is freed here.
        unsafe {
            let screen = GetDC(None);
            let memory = CreateCompatibleDC(Some(screen));
            let bitmap = CreateCompatibleBitmap(screen, 1, 1);
            let before = SelectObject(memory, bitmap.into());
            let how = SRCCOPY | CAPTUREBLT;
            BitBlt(memory, 0, 0, 1, 1, Some(screen), point.x, point.y, how).unwrap();
            SelectObject(memory, before);
            let mut info = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: 1,
                    biHeight: -1,
                    biPlanes: 1,
                    biBitCount: 32,
                    ..Default::default()
                },
                ..Default::default()
            };
            let mut p = [0u8; 4];
            let out = p.as_mut_ptr().cast();
            GetDIBits(memory, bitmap, 0, 1, Some(out), &mut info, DIB_RGB_COLORS);
            let _ = DeleteObject(bitmap.into());
            let _ = DeleteDC(memory);
            ReleaseDC(None, screen);
            format!("#{:02x}{:02x}{:02x}", p[2], p[1], p[0])
        }
    }

    #[track_caller]
    pub fn shows(&self, x: i32, y: i32, color: &str) {
        let mut seen = String::new();
        let found = wait(Duration::from_secs(20), || {
            seen = self.color(x, y);
            seen == color
        });
        assert!(found, "{x},{y} is {seen}, not {color}");
    }

    pub fn point_at(&self, x: i32, y: i32) {
        let point = self.at(x, y);
        // SAFETY: moves the mouse of the test's desktop.
        unsafe { SetCursorPos(point.x, point.y).unwrap() };
        pump(150);
    }

    pub fn click(&self, x: i32, y: i32) {
        self.point_at(x, y);
        mouse(MOUSEEVENTF_LEFTDOWN, 0);
        mouse(MOUSEEVENTF_LEFTUP, 0);
        pump(200);
    }

    pub fn wheel(&self, x: i32, y: i32) {
        self.point_at(x, y);
        mouse(MOUSEEVENTF_WHEEL, -120);
        pump(200);
    }

    /// Puts `text` in the clipboard. While another program has it open, which
    /// any may for a moment, it cannot be opened here.
    #[track_caller]
    pub fn copies(&self, text: &str) {
        // SAFETY: plain call on our own window.
        let opens = || unsafe { OpenClipboard(Some(self.window)) }.is_ok();
        until("no other program has the clipboard open", opens);
        let text: Vec<u16> = text.encode_utf16().chain([0]).collect();
        // SAFETY: the memory is as long as the text, and the clipboard's once
        // it has it. The clipboard is open, and closed here.
        unsafe {
            EmptyClipboard().unwrap();
            let memory = GlobalAlloc(GMEM_MOVEABLE, size_of_val(&text[..])).unwrap();
            let to = GlobalLock(memory).cast::<u16>();
            to.copy_from_nonoverlapping(text.as_ptr(), text.len());
            let _ = GlobalUnlock(memory);
            SetClipboardData(CF_UNICODETEXT.0.into(), Some(HANDLE(memory.0))).unwrap();
            CloseClipboard().unwrap();
        }
    }

    pub fn resize(&self, width: i32, height: i32) {
        // SAFETY: plain calls on our own windows.
        unsafe {
            SetWindowPos(self.window, None, 0, 0, width, height, Default::default()).unwrap();
        }
        pump(200);
    }

    /// Another window, in front of this one.
    pub fn other_window(&self) -> HWND {
        // SAFETY: a window of a system class, which the test destroys.
        unsafe {
            CreateWindowExW(
                WS_EX_TOPMOST,
                w!("STATIC"),
                w!(""),
                WS_POPUP | WS_VISIBLE,
                0,
                0,
                50,
                50,
                None,
                None,
                None,
                None,
            )
            .unwrap()
        }
    }

    pub fn size(&self) -> (i32, i32) {
        let mut r = RECT::default();
        // SAFETY: plain call on our own window.
        unsafe { GetClientRect(self.window, &mut r).unwrap() };
        (r.right, r.bottom)
    }
}

impl Drop for Desk {
    fn drop(&mut self) {
        win_apps::stop_all();
        self.ui.stop();
        // SAFETY: a window of this thread.
        let _ = unsafe { DestroyWindow(self.ui.hwnd()) };
        // What was queued for this window runs while it is there.
        pump(50);
        win::set_engine(None);
        win::set_main(None);
    }
}

pub fn mouse(flags: MOUSE_EVENT_FLAGS, data: i32) {
    let input = INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dwFlags: flags,
                mouseData: data as u32,
                ..Default::default()
            },
        },
    };
    // SAFETY: input for the test's own desktop.
    unsafe { SendInput(&[input], size_of::<INPUT>() as i32) };
    pump(60);
}

pub fn key(key: VIRTUAL_KEY) {
    keys(&[(key, Default::default()), (key, KEYEVENTF_KEYUP)]);
}

/// Presses `key` while `held` is down.
pub fn chord(held: VIRTUAL_KEY, key: VIRTUAL_KEY) {
    keys(&[
        (held, Default::default()),
        (key, Default::default()),
        (key, KEYEVENTF_KEYUP),
        (held, KEYEVENTF_KEYUP),
    ]);
}

fn keys(strokes: &[(VIRTUAL_KEY, KEYBD_EVENT_FLAGS)]) {
    for (key, flags) in strokes {
        stroke(*key, *flags);
    }
    pump(200);
}

/// One half of a key's press, from any thread. The first half again repeats
/// the key, as holding it does.
pub fn stroke(key: VIRTUAL_KEY, flags: KEYBD_EVENT_FLAGS) {
    let input = INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: key,
                dwFlags: flags,
                ..Default::default()
            },
        },
    };
    // SAFETY: input for the test's own desktop.
    unsafe { SendInput(&[input], size_of::<INPUT>() as i32) };
}

pub fn exists(window: HWND) -> bool {
    // SAFETY: a plain query.
    unsafe { IsWindow(Some(window)) }.as_bool()
}

/// Runs what was queued for the UI thread so far.
pub fn settle() {
    let done = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let set = done.clone();
    on_main(Box::new(move || {
        set.store(true, std::sync::atomic::Ordering::SeqCst)
    }));
    until("the queue runs", || {
        done.load(std::sync::atomic::Ordering::SeqCst)
    });
}

pub fn send(window: HWND, msg: u32, wparam: usize, lparam: isize) {
    use windows::Win32::UI::WindowsAndMessaging::SendMessageW;
    // SAFETY: a message of plain values to a window of this thread.
    unsafe { SendMessageW(window, msg, Some(WPARAM(wparam)), Some(LPARAM(lparam))) };
}
