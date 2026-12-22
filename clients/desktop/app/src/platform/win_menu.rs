//! What the macOS menu bar offers, in the window's own menu (its icon in
//! the title bar, or Alt+Space), and its shortcuts. An App that has the
//! keyboard does not get them.

use hatch_desktop_core::host::MenuCommand;
use std::cell::{Cell, RefCell};
use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetKeyState, VIRTUAL_KEY, VK_1, VK_2, VK_3, VK_4, VK_CONTROL, VK_MENU, VK_OEM_COMMA, VK_SHIFT,
};
use windows::Win32::UI::WindowsAndMessaging::{
    ACCEL, AppendMenuW, CreateAcceleratorTableW, DispatchMessageW, EnableMenuItem, FCONTROL,
    FVIRTKEY, GetSystemMenu, HACCEL, MF_BYCOMMAND, MF_ENABLED, MF_GRAYED, MF_SEPARATOR, MF_STRING,
    MSG, PostMessageW, TranslateAcceleratorW, TranslateMessage, WM_SYSCOMMAND,
};
use windows::core::{HSTRING, PCWSTR};

/// Each command, what the menu calls it, and the key that does it with Ctrl.
const ITEMS: [(MenuCommand, &str, Option<VIRTUAL_KEY>); 8] = [
    (MenuCommand::Desk, "Desk\tCtrl+1", Some(VK_1)),
    (MenuCommand::Agent, "Agent\tCtrl+2", Some(VK_2)),
    (MenuCommand::Apps, "All Apps\tCtrl+3", Some(VK_3)),
    (
        MenuCommand::Notifications,
        "Notifications\tCtrl+4",
        Some(VK_4),
    ),
    (
        MenuCommand::Settings,
        "Settings\u{2026}\tCtrl+,",
        Some(VK_OEM_COMMA),
    ),
    (MenuCommand::OpenOnWeb, "Open Hatch on the Web", None),
    (MenuCommand::ChooseInstance, "Switch Instance\u{2026}", None),
    (MenuCommand::SignOut, "Sign Out\u{2026}", None),
];

/// What the commands are for.
struct Serves {
    does: Box<dyn Fn(MenuCommand)>,
    /// Whether an instance shows that takes them.
    takes: Box<dyn Fn() -> bool>,
}

thread_local! {
    static SERVES: RefCell<Option<Serves>> = const { RefCell::new(None) };
    static KEYS: Cell<Option<(HWND, HACCEL)>> = const { Cell::new(None) };
}

/// The number the window hears for the item at `index`: the system uses the
/// low four bits itself, and has its own from 0xF000.
fn number(index: usize) -> usize {
    (index + 1) << 4
}

/// Adds the items to the window's menu.
pub(super) fn serve(
    window: HWND,
    does: impl Fn(MenuCommand) + 'static,
    takes: impl Fn() -> bool + 'static,
) {
    SERVES.set(Some(Serves {
        does: Box::new(does),
        takes: Box::new(takes),
    }));
    let keys: Vec<ACCEL> = ITEMS
        .iter()
        .enumerate()
        .filter_map(|(index, (_, _, key))| {
            Some(ACCEL {
                fVirt: FVIRTKEY | FCONTROL,
                key: (*key)?.0,
                cmd: number(index) as u16,
            })
        })
        .collect();
    // SAFETY: plain calls on our own window and its menu, with strings the
    // calls copy.
    unsafe {
        let menu = GetSystemMenu(window, false);
        let _ = AppendMenuW(menu, MF_SEPARATOR, 0, PCWSTR::null());
        for (index, (_, title, _)) in ITEMS.iter().enumerate() {
            let _ = AppendMenuW(menu, MF_STRING, number(index), &HSTRING::from(*title));
        }
        match CreateAcceleratorTableW(&keys) {
            Ok(table) => KEYS.set(Some((window, table))),
            Err(error) => log::warn!("hatch: the shortcuts do not work: {error}"),
        }
    }
}

/// The window's menu is about to show.
pub(super) fn opens(window: HWND) {
    let takes = SERVES.with_borrow(|serves| serves.as_ref().is_some_and(|s| (s.takes)()));
    let how = if takes { MF_ENABLED } else { MF_GRAYED };
    for index in 0..ITEMS.len() {
        // SAFETY: plain calls on our own window's menu.
        unsafe {
            let menu = GetSystemMenu(window, false);
            let _ = EnableMenuItem(menu, number(index) as u32, MF_BYCOMMAND | how);
        }
    }
}

/// An item was chosen or its keys pressed; whether it is one of ours.
pub(super) fn chosen(wparam: WPARAM) -> bool {
    let chosen = wparam.0 & 0xfff0;
    let item = ITEMS
        .iter()
        .enumerate()
        .find(|(index, _)| number(*index) == chosen);
    let Some((_, (command, ..))) = item else {
        return false;
    };
    SERVES.with_borrow(|serves| {
        if let Some(serves) = serves {
            (serves.does)(*command);
        }
    });
    true
}

/// A key a web App's page got; whether it is one of ours. Most reach
/// [`dispatch`] first, but WebView2 promises only to tell of them.
pub(super) fn pressed(key: u32) -> bool {
    // SAFETY: plain queries of the keyboard.
    let down = |key: VIRTUAL_KEY| unsafe { GetKeyState(key.0.into()) } < 0;
    if !down(VK_CONTROL) || down(VK_MENU) || down(VK_SHIFT) {
        return false;
    }
    let item = ITEMS
        .iter()
        .position(|(_, _, own)| own.is_some_and(|own| u32::from(own.0) == key));
    let (Some(index), Some((window, _))) = (item, KEYS.get()) else {
        return false;
    };
    // SAFETY: a message of plain values to our own window.
    let _ = unsafe {
        PostMessageW(
            Some(window),
            WM_SYSCOMMAND,
            WPARAM(number(index)),
            LPARAM(0),
        )
    };
    true
}

/// Hands a message of this thread's queue on, unless it is a shortcut.
pub(super) fn dispatch(msg: &MSG) {
    // SAFETY: the message loop of this thread.
    unsafe {
        if let Some((window, table)) = KEYS.get()
            && TranslateAcceleratorW(window, table, msg) != 0
        {
            return;
        }
        let _ = TranslateMessage(msg);
        DispatchMessageW(msg);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::platform::win_bench::{Desk, chord, on_ui, send, until};
    use crate::platform::{win_apps, win_web};
    use std::rc::Rc;
    use windows::Win32::UI::WindowsAndMessaging::{GetMenuState, WM_INITMENU};

    /// The shortcuts work wherever the keyboard is, the platform UI or a
    /// web App, and the items are off while no instance shows.
    #[test]
    fn the_shortcuts_work_in_the_platform_ui_and_in_apps() {
        on_ui(|| {
            let desk = Desk::new();
            let done = Rc::new(RefCell::new(Vec::new()));
            let shows = Rc::new(Cell::new(true));
            let (does, takes) = (done.clone(), shows.clone());
            serve(
                desk.window,
                move |command| does.borrow_mut().push(command),
                move || takes.get(),
            );
            let state = || {
                send(desk.window, WM_INITMENU, 0, 0);
                // SAFETY: a plain query of our own window's menu.
                unsafe {
                    let menu = GetSystemMenu(desk.window, false);
                    GetMenuState(menu, number(0) as u32, MF_BYCOMMAND) & MF_GRAYED.0
                }
            };
            assert_eq!(state(), 0);
            shows.set(false);
            assert_ne!(state(), 0);
            shows.set(true);

            desk.click(400, 30);
            chord(VK_CONTROL, VK_2);
            assert_eq!(done.take(), [MenuCommand::Agent]);
            let instance = win_web::tests::Instance::new();
            let (app, _) = win_web::tests::open(instance.start("?platform=windows"));
            win_apps::attach("web", "v1");
            desk.shows(400, 330, "#00ff00");
            desk.click(160, 132);
            until("the page has the keyboard", || app.has_focus());
            chord(VK_CONTROL, VK_OEM_COMMA);
            until("the shortcut works", || !done.borrow().is_empty());
            assert_eq!(done.take(), [MenuCommand::Settings]);
            // SAFETY: puts the window's own menu back.
            let _ = unsafe { GetSystemMenu(desk.window, true) };
            KEYS.set(None);
        });
    }
}
