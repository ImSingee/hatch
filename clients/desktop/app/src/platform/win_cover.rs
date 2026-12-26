//! What a native App shows until its first frame: the ground of its theme.
//! NSH has a view that has drawn nothing yet show a black or white of its
//! own, at each size anew, and takes no other color for it. So the surface
//! shows this window in the App's place until then.

use hatch_desktop_core::ground::Ground;
use std::sync::OnceLock;
use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::Graphics::Gdi::{
    BeginPaint, CreateSolidBrush, DeleteObject, EndPaint, FillRect, PAINTSTRUCT, RDW_INVALIDATE,
    RDW_UPDATENOW, RedrawWindow,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::{
    CS_HREDRAW, CS_VREDRAW, CreateWindowExW, DefWindowProcW, DestroyWindow, GWLP_USERDATA,
    GetWindowLongPtrW, HTTRANSPARENT, IsWindow, LWA_ALPHA, RegisterClassW,
    SetLayeredWindowAttributes, SetWindowLongPtrW, WM_ERASEBKGND, WM_NCHITTEST, WM_PAINT,
    WNDCLASSW, WS_CHILD, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TRANSPARENT,
};
use windows::core::{Result as WinResult, w};

/// A window of one color.
pub struct Cover(HWND);

impl Cover {
    /// One in `parent`, hidden.
    pub fn new(parent: HWND, ground: Ground) -> WinResult<Self> {
        static CLASS: OnceLock<u16> = OnceLock::new();
        // SAFETY: registers a class with a procedure of this program, and
        // makes a window of it in our own.
        unsafe {
            let module = GetModuleHandleW(None)?.into();
            CLASS.get_or_init(|| {
                RegisterClassW(&WNDCLASSW {
                    style: CS_HREDRAW | CS_VREDRAW,
                    lpfnWndProc: Some(cover_proc),
                    hInstance: module,
                    lpszClassName: w!("HatchAppCover"),
                    ..Default::default()
                })
            });
            let hwnd = CreateWindowExW(
                WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE,
                w!("HatchAppCover"),
                w!(""),
                WS_CHILD,
                0,
                0,
                0,
                0,
                Some(parent),
                None,
                Some(module),
                None,
            )?;
            let cover = Self(hwnd);
            SetLayeredWindowAttributes(hwnd, COLORREF(0), 255, LWA_ALPHA)?;
            cover.set_ground(ground);
            Ok(cover)
        }
    }

    pub fn hwnd(&self) -> HWND {
        self.0
    }

    pub fn set_ground(&self, ground: Ground) {
        let [red, green, blue] = ground.color.map(isize::from);
        // SAFETY: the window's own data, a plain value.
        unsafe { SetWindowLongPtrW(self.0, GWLP_USERDATA, blue << 16 | green << 8 | red) };
        self.draw();
    }

    /// Draws it now, where it shows.
    pub fn draw(&self) {
        // SAFETY: a plain call on a window of this thread.
        let _ = unsafe { RedrawWindow(Some(self.0), None, None, RDW_INVALIDATE | RDW_UPDATENOW) };
    }
}

impl Drop for Cover {
    fn drop(&mut self) {
        // The window it is in takes it along.
        // SAFETY: a window of this thread, if it is still there.
        unsafe {
            if IsWindow(Some(self.0)).as_bool() {
                let _ = DestroyWindow(self.0);
            }
        }
    }
}

unsafe extern "system" fn cover_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_NCHITTEST => return LRESULT(HTTRANSPARENT as isize),
        WM_ERASEBKGND => return LRESULT(1),
        WM_PAINT => {
            let mut paint = PAINTSTRUCT::default();
            // SAFETY: GDI calls on this window; what they take is given back
            // here.
            unsafe {
                let color = GetWindowLongPtrW(hwnd, GWLP_USERDATA);
                let dc = BeginPaint(hwnd, &mut paint);
                let brush = CreateSolidBrush(COLORREF(color as u32));
                FillRect(dc, &paint.rcPaint, brush);
                let _ = DeleteObject(brush.into());
                let _ = EndPaint(hwnd, &paint);
            }
            return LRESULT(0);
        }
        _ => {}
    }
    // SAFETY: the system's own answer to a message of this window.
    unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
}
