//! The dialog a web App's page asks for (`alert`, `confirm`, `prompt`): the
//! App's name, what the page says, and a field for a prompt, modal on the
//! main window. One shows at a time.

use super::{main_hwnd, on_main, win_pick};
use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::time::{Duration, Instant};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{
    DRAW_TEXT_FORMAT, DT_CALCRECT, DT_EDITCONTROL, DT_EXPANDTABS, DT_NOPREFIX, DT_WORDBREAK,
    DrawTextW, GetDC, GetMonitorInfoW, HFONT, HGDIOBJ, MONITOR_DEFAULTTONEAREST, MONITORINFO,
    MonitorFromWindow, ReleaseDC, SelectObject,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::SystemServices::SS_NOPREFIX;
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::Controls::EM_SETSEL;
use windows::Win32::UI::Input::KeyboardAndMouse::{IsWindowEnabled, SetFocus};
use windows::Win32::UI::WindowsAndMessaging::{
    BS_DEFPUSHBUTTON, CallNextHookEx, DLGITEMTEMPLATE, DLGTEMPLATE, DS_MODALFRAME, DS_SETFONT,
    DialogBoxIndirectParamW, ES_AUTOHSCROLL, ES_MULTILINE, ES_READONLY, EndDialog, GWLP_USERDATA,
    GetDlgItem, GetMessageExtraInfo, GetWindowLongPtrW, GetWindowRect, GetWindowTextLengthW,
    GetWindowTextW, HHOOK, IDCANCEL, IDOK, IsIconic, IsWindowVisible, MSG, MSGF_DIALOGBOX,
    MapDialogRect, SW_HIDE, SWP_NOACTIVATE, SWP_NOZORDER, SendMessageW, SetWindowLongPtrW,
    SetWindowPos, SetWindowTextW, SetWindowsHookExW, ShowWindow, UnhookWindowsHookEx, WH_MSGFILTER,
    WM_COMMAND, WM_GETFONT, WM_INITDIALOG, WM_KEYDOWN, WM_LBUTTONDBLCLK, WM_LBUTTONDOWN,
    WM_SYSKEYDOWN, WS_BORDER, WS_CAPTION, WS_CHILD, WS_POPUP, WS_SYSMENU, WS_TABSTOP, WS_VISIBLE,
    WS_VSCROLL,
};
use windows::core::HSTRING;

pub struct Dialog {
    pub title: String,
    pub text: String,
    /// A field for the answer, with what it starts with.
    pub field: Option<String>,
    /// What agrees to it ("OK").
    pub agree: &'static str,
    /// Whether it offers Cancel beside that.
    pub cancels: bool,
    /// The page picks its moment, and agreeing gives the page something: no
    /// key or press that was meant for the page may agree. Cancel has the
    /// keyboard, and what is typed or pressed as the dialog comes
    /// ([`IgnoresHaste`]) goes nowhere.
    pub guards: bool,
    /// Not called once the dialog was taken down.
    pub done: Box<dyn FnOnce(Answer)>,
}

/// How a dialog ended.
#[derive(Debug, PartialEq, Eq)]
pub enum Answer {
    /// The user agreed, with what was typed (nothing without a field).
    Agreed(String),
    Refused,
    /// It did not show.
    Unseen,
}

struct Open {
    dialog: RefCell<Option<Dialog>>,
    /// Its window while it shows.
    window: Cell<Option<HWND>>,
    typed: RefCell<String>,
    taken_down: Cell<bool>,
}

thread_local! {
    static OPEN: RefCell<Option<Rc<Open>>> = const { RefCell::new(None) };
}

/// Whether a dialog may show: the user can see the window, which answers no
/// other question.
pub fn free() -> bool {
    OPEN.with_borrow(Option::is_none) && !win_pick::shows() && takes_one()
}

/// Over a minimized window a dialog is off the screen, and the window that
/// comes back does not answer.
fn takes_one() -> bool {
    // SAFETY: plain queries.
    main_hwnd().is_some_and(|window| unsafe {
        IsWindowEnabled(window).as_bool()
            && IsWindowVisible(window).as_bool()
            && !IsIconic(window).as_bool()
    })
}

/// Shows `dialog` once the caller is back in the message loop (a page's
/// event must return first), when [`free`]. What it returns takes the
/// dialog down.
pub fn show(dialog: Dialog) -> Box<dyn FnOnce()> {
    let open = Rc::new(Open {
        dialog: RefCell::new(Some(dialog)),
        window: Cell::new(None),
        typed: RefCell::default(),
        taken_down: Cell::new(false),
    });
    OPEN.set(Some(open.clone()));
    on_main(Box::new(run));
    Box::new(move || {
        open.taken_down.set(true);
        if let Some(window) = open.window.get() {
            // SAFETY: the dialog's own window, on its thread.
            let _ = unsafe { EndDialog(window, IDCANCEL.0 as isize) };
        }
    })
}

/// Runs the dialog that waits, until it is answered.
fn run() {
    let Some(open) = OPEN.with_borrow(Clone::clone) else {
        return;
    };
    if open.window.get().is_some() {
        return;
    }
    let mut answer = Answer::Unseen;
    let guards = open.dialog.borrow().as_ref().is_some_and(|d| d.guards);
    let haste = guards.then(IgnoresHaste::new).transpose();
    if let Err(error) = &haste {
        log::error!("hatch: a page's question does not show, as typing could answer it: {error}");
    }
    // It may have been minimized since.
    if !open.taken_down.get() && takes_one() && haste.is_ok() {
        let template = {
            let dialog = open.dialog.borrow();
            let Some(dialog) = &*dialog else { return };
            template(dialog)
        };
        // SAFETY: a modal dialog from a template that lives through the
        // call, with a pointer to `open`, which does too.
        let ended = unsafe {
            DialogBoxIndirectParamW(
                GetModuleHandleW(None).ok().map(Into::into),
                template.as_ptr().cast::<DLGTEMPLATE>(),
                main_hwnd(),
                Some(dialog_proc),
                LPARAM(Rc::as_ptr(&open) as isize),
            )
        };
        if ended == -1 {
            let error = windows::core::Error::from_thread();
            log::error!("hatch: a page's dialog did not show: {error}");
        } else if ended == IDOK.0 as isize {
            answer = Answer::Agreed(open.typed.take());
        } else {
            answer = Answer::Refused;
        }
        open.window.set(None);
    }
    drop(haste);
    // The window is free before the page goes on to its next dialog.
    OPEN.set(None);
    let dialog = open.dialog.take();
    if let Some(dialog) = dialog.filter(|_| !open.taken_down.get()) {
        (dialog.done)(answer);
    }
}

/// While it lives, the dialogs of this thread hear no key and no press at
/// first: Tab or an arrow would go to the other button and the next key press
/// it, and the second press of a double click may be where a button comes up.
/// After that they hear a key's own press, not what holding it repeats.
struct IgnoresHaste(HHOOK);

/// Long enough for what was on its way.
const AT_FIRST: Duration = Duration::from_millis(500);

/// A finger or a pen presses only as it lifts, and one held for longer than
/// this makes a right click.
const LONGEST_TAP: Duration = Duration::from_millis(500);

thread_local! {
    /// When the dialog that ignores haste came.
    static CAME: Cell<Option<Instant>> = const { Cell::new(None) };
}

impl IgnoresHaste {
    fn new() -> windows::core::Result<Self> {
        CAME.set(None);
        // SAFETY: a hook of this thread, with a procedure of this program,
        // taken away again as this goes.
        unsafe { SetWindowsHookExW(WH_MSGFILTER, Some(hasty), None, GetCurrentThreadId()) }
            .map(Self)
    }
}

impl Drop for IgnoresHaste {
    fn drop(&mut self) {
        // SAFETY: undoes `new`.
        let _ = unsafe { UnhookWindowsHookEx(self.0) };
    }
}

/// Whether the mouse message being handled is one Windows made of a finger's
/// or a pen's.
fn taps() -> bool {
    // SAFETY: a plain query.
    let from = unsafe { GetMessageExtraInfo() }.0 as u32;
    from & 0xffff_ff00 == 0xff51_5700
}

unsafe extern "system" fn hasty(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    // SAFETY: a dialog's message loop gives the message it is about to handle.
    if code == MSGF_DIALOGBOX as i32
        && let Some(msg) = unsafe { (lparam.0 as *const MSG).as_ref() }
    {
        let within = |first| CAME.get().is_none_or(|came| came.elapsed() < first);
        let ignored = match msg.message {
            // The key may have been down before.
            WM_KEYDOWN | WM_SYSKEYDOWN => within(AT_FIRST) || msg.lParam.0 & (1 << 30) != 0,
            WM_LBUTTONDOWN | WM_LBUTTONDBLCLK if taps() => within(AT_FIRST + LONGEST_TAP),
            WM_LBUTTONDOWN | WM_LBUTTONDBLCLK => within(AT_FIRST),
            _ => false,
        };
        if ignored {
            return LRESULT(1);
        }
    }
    // SAFETY: the hook chain's own contract.
    unsafe { CallNextHookEx(None, code, wparam, lparam) }
}

const TEXT: i32 = 100;
const LONG_TEXT: i32 = 101;
pub(super) const FIELD: i32 = 102;

// Sizes in dialog units, which follow the font.
const WIDTH: i32 = 220;
const MARGIN: i32 = 8;
const GAP: i32 = 6;
const FIELD_HEIGHT: i32 = 14;
const BUTTON: (i32, i32) = (50, 14);
/// Text taller than this scrolls: the buttons stay on the screen.
const TEXT_HEIGHT: i32 = 150;

/// The dialog as `DialogBoxIndirectParamW` reads it: a header and its
/// items, each on a 4-byte boundary. [`lay_out`] places the items.
fn template(dialog: &Dialog) -> Vec<u32> {
    const BUTTON_CLASS: u16 = 0x80;
    const EDIT_CLASS: u16 = 0x81;
    const STATIC_CLASS: u16 = 0x82;
    let mut words: Vec<u16> = Vec::new();
    let dword = |words: &mut Vec<u16>, value: u32| {
        words.extend([value as u16, (value >> 16) as u16]);
    };
    let shown = WS_CHILD.0 | WS_VISIBLE.0;
    let read = shown | WS_VSCROLL.0 | WS_TABSTOP.0 | (ES_MULTILINE | ES_READONLY) as u32;
    let types = shown | WS_BORDER.0 | WS_TABSTOP.0 | ES_AUTOHSCROLL as u32;
    let press = shown | WS_TABSTOP.0;
    let mut items = vec![
        (TEXT, STATIC_CLASS, shown | SS_NOPREFIX.0, ""),
        (LONG_TEXT, EDIT_CLASS, read, ""),
    ];
    if dialog.field.is_some() {
        items.push((FIELD, EDIT_CLASS, types, ""));
    }
    let default = press | BS_DEFPUSHBUTTON as u32;
    let (agrees, cancels) = match dialog.guards {
        true => (press, default),
        false => (default, press),
    };
    items.push((IDOK.0, BUTTON_CLASS, agrees, dialog.agree));
    if dialog.cancels {
        items.push((IDCANCEL.0, BUTTON_CLASS, cancels, "Cancel"));
    }

    let frame = WS_POPUP.0 | WS_CAPTION.0 | WS_SYSMENU.0;
    dword(&mut words, frame | (DS_MODALFRAME | DS_SETFONT) as u32);
    dword(&mut words, 0);
    words.push(items.len() as u16);
    words.extend([0, 0, WIDTH as u16, 0]);
    // No menu, the dialog's own class, no title yet, and its font.
    words.extend([0, 0, 0, 9]);
    words.extend("Segoe UI".encode_utf16().chain([0]));
    for (id, class, style, title) in items {
        words.resize(words.len().next_multiple_of(2), 0);
        dword(&mut words, style);
        dword(&mut words, 0);
        words.extend([0, 0, 0, 0, id as u16, 0xffff, class]);
        words.extend(title.encode_utf16().chain([0]));
        // No data of its own.
        words.push(0);
    }
    words.resize(words.len().next_multiple_of(2), 0);
    const { assert!(size_of::<DLGTEMPLATE>() == 18 && size_of::<DLGITEMTEMPLATE>() == 18) };
    words
        .as_chunks::<2>()
        .0
        .iter()
        .map(|[low, high]| u32::from(*low) | u32::from(*high) << 16)
        .collect()
}

unsafe extern "system" fn dialog_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> isize {
    match msg {
        WM_INITDIALOG => {
            // SAFETY: the pointer `run` gave, which outlives the dialog.
            let open = unsafe { &*(lparam.0 as *const Open) };
            open.window.set(Some(hwnd));
            // SAFETY: the dialog's own slot.
            unsafe { SetWindowLongPtrW(hwnd, GWLP_USERDATA, lparam.0) };
            if let Some(dialog) = &*open.dialog.borrow() {
                fill(hwnd, dialog);
            }
            CAME.set(Some(Instant::now()));
            // The focus is where `fill` put it.
            0
        }
        WM_COMMAND => {
            let id = wparam.0 as i32 & 0xffff;
            if id != IDOK.0 && id != IDCANCEL.0 {
                return 0;
            }
            // SAFETY: the pointer WM_INITDIALOG kept, which outlives the
            // dialog, and calls on the dialog's own windows.
            unsafe {
                let open = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const Open;
                if let (Some(open), Ok(field)) = (open.as_ref(), GetDlgItem(Some(hwnd), FIELD)) {
                    let mut typed = vec![0u16; GetWindowTextLengthW(field) as usize + 1];
                    let length = GetWindowTextW(field, &mut typed) as usize;
                    open.typed
                        .replace(String::from_utf16_lossy(&typed[..length]));
                }
                let _ = EndDialog(hwnd, id as isize);
            }
            1
        }
        _ => 0,
    }
}

/// Fills the dialog in, places it over the main window, and gives the field
/// or else its default button the focus (a long text would take it, all
/// selected).
fn fill(hwnd: HWND, dialog: &Dialog) {
    // An edit control breaks lines at CR LF only.
    let text = dialog.text.replace("\r\n", "\n").replace('\n', "\r\n");
    // SAFETY: calls on the dialog's own windows, with strings that live
    // through them.
    unsafe {
        let _ = SetWindowTextW(hwnd, &HSTRING::from(&dialog.title));
        let units = |x: i32, y: i32| {
            let mut r = RECT {
                right: x,
                bottom: y,
                ..RECT::default()
            };
            let _ = MapDialogRect(hwnd, &mut r);
            (r.right, r.bottom)
        };
        let (margin_x, margin_y) = units(MARGIN, MARGIN);
        let (width, tallest) = units(WIDTH - 2 * MARGIN, TEXT_HEIGHT);
        let (_, gap) = units(0, GAP);
        let place = |id: i32, x: i32, y: i32, w: i32, h: i32| {
            if let Ok(item) = GetDlgItem(Some(hwnd), id) {
                let _ = SetWindowPos(item, None, x, y, w, h, SWP_NOZORDER | SWP_NOACTIVATE);
            }
        };

        let height = text_height(hwnd, &text, width);
        let (used, hidden) = match height > tallest {
            true => (LONG_TEXT, TEXT),
            false => (TEXT, LONG_TEXT),
        };
        let height = height.min(tallest);
        let mut y = margin_y;
        place(used, margin_x, y, width, height);
        if let Ok(item) = GetDlgItem(Some(hwnd), used) {
            let _ = SetWindowTextW(item, &HSTRING::from(&text));
        }
        if let Ok(item) = GetDlgItem(Some(hwnd), hidden) {
            let _ = ShowWindow(item, SW_HIDE);
        }
        y += height + gap;

        let mut first = if dialog.guards { IDCANCEL.0 } else { IDOK.0 };
        if let (Some(preset), Ok(field)) = (&dialog.field, GetDlgItem(Some(hwnd), FIELD)) {
            let (_, tall) = units(0, FIELD_HEIGHT);
            place(FIELD, margin_x, y, width, tall);
            let _ = SetWindowTextW(field, &HSTRING::from(preset));
            SendMessageW(field, EM_SETSEL, Some(WPARAM(0)), Some(LPARAM(-1)));
            first = FIELD;
            y += tall + gap;
        }

        let (button_x, button_y) = units(BUTTON.0, BUTTON.1);
        let mut x = margin_x + width;
        let buttons: &[_] = if dialog.cancels {
            &[IDCANCEL, IDOK]
        } else {
            &[IDOK]
        };
        for id in buttons {
            x -= button_x;
            place(id.0, x, y, button_x, button_y);
            x -= gap;
        }
        y += button_y + margin_y;
        center(hwnd, width + 2 * margin_x, y);
        if let Ok(first) = GetDlgItem(Some(hwnd), first) {
            let _ = SetFocus(Some(first));
        }
    }
}

/// How tall `text` is, broken into lines of `width`, in the dialog's font.
fn text_height(hwnd: HWND, text: &str, width: i32) -> i32 {
    let mut wide: Vec<u16> = text.encode_utf16().collect();
    let mut r = RECT {
        right: width,
        ..RECT::default()
    };
    let how: DRAW_TEXT_FORMAT =
        DT_CALCRECT | DT_WORDBREAK | DT_NOPREFIX | DT_EXPANDTABS | DT_EDITCONTROL;
    // SAFETY: the dialog's own device context and font, given back below.
    unsafe {
        let dc = GetDC(Some(hwnd));
        let font = HFONT(SendMessageW(hwnd, WM_GETFONT, None, None).0 as *mut _);
        let before = SelectObject(dc, HGDIOBJ(font.0));
        DrawTextW(dc, &mut wide, &mut r, how);
        SelectObject(dc, before);
        ReleaseDC(Some(hwnd), dc);
    }
    r.bottom
}

/// Gives the dialog a client area of `width` by `height`, in the middle of
/// the main window and on its screen.
fn center(hwnd: HWND, width: i32, height: i32) {
    use windows::Win32::UI::WindowsAndMessaging::GetClientRect;
    let (mut outer, mut inner, mut over) = (RECT::default(), RECT::default(), RECT::default());
    // SAFETY: plain calls on our own windows with local values.
    unsafe {
        let _ = GetWindowRect(hwnd, &mut outer);
        let _ = GetClientRect(hwnd, &mut inner);
        let width = width + (outer.right - outer.left) - inner.right;
        let height = height + (outer.bottom - outer.top) - inner.bottom;
        let mut screen = MONITORINFO {
            cbSize: size_of::<MONITORINFO>() as u32,
            ..MONITORINFO::default()
        };
        if let Some(window) = main_hwnd() {
            let _ = GetWindowRect(window, &mut over);
            let on = MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST);
            let _ = GetMonitorInfoW(on, &mut screen);
        }
        let area = screen.rcWork;
        let x = (over.left + over.right - width) / 2;
        let y = (over.top + over.bottom - height) / 2;
        let _ = SetWindowPos(
            hwnd,
            None,
            x.min(area.right - width).max(area.left),
            y.min(area.bottom - height).max(area.top),
            width,
            height,
            SWP_NOZORDER | SWP_NOACTIVATE,
        );
    }
}
