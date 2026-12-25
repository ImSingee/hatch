//! What screen readers and other assistive apps read of an App. Its view is
//! drawn as a visual of the platform UI's window, where the system's
//! accessibility tree does not see it: a native App's own window is cloaked,
//! and a web App has none. So each surface has a window in its place that
//! nobody sees and no mouse reaches, which answers for the App.

use std::sync::OnceLock;
use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, HTTRANSPARENT, IsWindow, LWA_ALPHA,
    RegisterClassW, SW_HIDE, SWP_NOACTIVATE, SWP_NOZORDER, SWP_SHOWWINDOW,
    SetLayeredWindowAttributes, SetWindowPos, ShowWindow, WM_GETOBJECT, WM_NCHITTEST, WNDCLASSW,
    WS_CHILD, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TRANSPARENT,
};
use windows::core::{Result as WinResult, w};

/// The window that answers for the App in one surface.
pub struct Reader(HWND);

impl Reader {
    /// One in `engine`'s window.
    pub fn new(engine: HWND) -> WinResult<Self> {
        static CLASS: OnceLock<u16> = OnceLock::new();
        // SAFETY: registers a class with a procedure of this program, and
        // makes a window of it in our own.
        unsafe {
            let module = GetModuleHandleW(None)?.into();
            CLASS.get_or_init(|| {
                RegisterClassW(&WNDCLASSW {
                    lpfnWndProc: Some(reader_proc),
                    hInstance: module,
                    lpszClassName: w!("HatchAppReader"),
                    ..Default::default()
                })
            });
            let hwnd = CreateWindowExW(
                WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE,
                w!("HatchAppReader"),
                w!(""),
                WS_CHILD,
                0,
                0,
                0,
                0,
                Some(engine),
                None,
                Some(module),
                None,
            )?;
            let reader = Self(hwnd);
            SetLayeredWindowAttributes(hwnd, COLORREF(0), 0, LWA_ALPHA)?;
            Ok(reader)
        }
    }

    pub fn is(&self, hwnd: HWND) -> bool {
        self.0 == hwnd
    }

    /// Stands at (`x`, `y`) in the engine's window, in pixels.
    pub fn place(&self, (x, y): (i32, i32), (width, height): (i32, i32)) {
        let flags = SWP_NOACTIVATE | SWP_NOZORDER | SWP_SHOWWINDOW;
        // SAFETY: a plain call on a window of this thread.
        let _ = unsafe { SetWindowPos(self.0, None, x, y, width, height, flags) };
    }

    pub fn hide(&self) {
        // SAFETY: a plain call on a window of this thread.
        let _ = unsafe { ShowWindow(self.0, SW_HIDE) };
    }
}

impl Drop for Reader {
    fn drop(&mut self) {
        // The engine's window takes it along.
        // SAFETY: a window of this thread, if it is still there.
        unsafe {
            if IsWindow(Some(self.0)).as_bool() {
                let _ = DestroyWindow(self.0);
            }
        }
    }
}

unsafe extern "system" fn reader_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_NCHITTEST => return LRESULT(HTTRANSPARENT as isize),
        WM_GETOBJECT => {
            if let Some(answer) = super::win_apps::read(hwnd, wparam, lparam) {
                return answer;
            }
        }
        _ => {}
    }
    // SAFETY: the system's own answer to a message of this window.
    unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
}
