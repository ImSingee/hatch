//! What the macOS menu bar offers, in the window's own menu (its icon in
//! the title bar, or Alt+Space), and its shortcuts. An App that has the
//! keyboard does not get them.

use hatch_desktop_core::host::{MenuCommand, UpdateItem};
use std::cell::{Cell, RefCell};
use windows::Win32::Foundation::{HWND, WPARAM};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    VIRTUAL_KEY, VK_1, VK_2, VK_3, VK_4, VK_LEFT, VK_N, VK_O, VK_OEM_COMMA,
};
use windows::Win32::UI::WindowsAndMessaging::{
    ACCEL, ACCEL_VIRT_FLAGS, AppendMenuW, CreateAcceleratorTableW, DispatchMessageW,
    EnableMenuItem, FALT, FCONTROL, FSHIFT, FVIRTKEY, GetSystemMenu, HACCEL, MF_BYCOMMAND,
    MF_ENABLED, MF_GRAYED, MF_SEPARATOR, MF_STRING, MSG, ModifyMenuW, TranslateAcceleratorW,
    TranslateMessage,
};
use windows::core::{HSTRING, PCWSTR};

/// Each command, what the menu calls it, and the keys that do it.
const ITEMS: [(MenuCommand, &str, Option<Keys>); 11] = [
    (MenuCommand::NewChat, "New Chat\u{2026}\tCtrl+N", ctrl(VK_N)),
    (MenuCommand::Back, "Back\tAlt+Left", Some((FALT, VK_LEFT))),
    (
        MenuCommand::OpenInBrowser,
        "Open in Browser\tCtrl+Shift+O",
        Some((ACCEL_VIRT_FLAGS(FCONTROL.0 | FSHIFT.0), VK_O)),
    ),
    (MenuCommand::Desk, "Desk\tCtrl+1", ctrl(VK_1)),
    (MenuCommand::Agent, "Agent\tCtrl+2", ctrl(VK_2)),
    (MenuCommand::Apps, "All Apps\tCtrl+3", ctrl(VK_3)),
    (
        MenuCommand::Notifications,
        "Notifications\tCtrl+4",
        ctrl(VK_4),
    ),
    (
        MenuCommand::Settings,
        "Settings\u{2026}\tCtrl+,",
        ctrl(VK_OEM_COMMA),
    ),
    (MenuCommand::OpenOnWeb, "Open Hatch on the Web", None),
    (MenuCommand::ChooseInstance, "Switch Instance\u{2026}", None),
    (MenuCommand::SignOut, "Sign Out\u{2026}", None),
];

/// A key and those held with it.
type Keys = (ACCEL_VIRT_FLAGS, VIRTUAL_KEY);

const fn ctrl(key: VIRTUAL_KEY) -> Option<Keys> {
    Some((FCONTROL, key))
}

/// The number of the item about updates, after the commands'.
const UPDATE: usize = ITEMS.len();

/// What the items are for.
pub(super) struct Serves {
    pub does: Box<dyn Fn(MenuCommand)>,
    /// Whether a command does anything now.
    pub takes: Box<dyn Fn(MenuCommand) -> bool>,
    /// The item about updates; `None` for an app without any.
    pub update: Box<dyn Fn() -> Option<UpdateItem>>,
    pub updates: Box<dyn Fn()>,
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
pub(super) fn serve(window: HWND, serves: Serves) {
    let update = (serves.update)();
    SERVES.set(Some(serves));
    let keys: Vec<ACCEL> = ITEMS
        .iter()
        .enumerate()
        .filter_map(|(index, (_, _, keys))| {
            let (held, key) = (*keys)?;
            Some(ACCEL {
                fVirt: FVIRTKEY | held,
                key: key.0,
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
        if let Some(update) = update {
            let _ = AppendMenuW(menu, MF_SEPARATOR, 0, PCWSTR::null());
            let title = HSTRING::from(update.title);
            let _ = AppendMenuW(menu, MF_STRING, number(UPDATE), &title);
        }
        match CreateAcceleratorTableW(&keys) {
            Ok(table) => KEYS.set(Some((window, table))),
            Err(error) => log::warn!("hatch: the shortcuts do not work: {error}"),
        }
    }
}

/// The window's menu is about to show.
pub(super) fn opens(window: HWND) {
    let (takes, update) = SERVES.with_borrow(|serves| match serves {
        Some(serves) => {
            let takes = ITEMS.map(|(command, ..)| (serves.takes)(command));
            (takes, (serves.update)())
        }
        None => ([false; ITEMS.len()], None),
    });
    let state = |on: bool| if on { MF_ENABLED } else { MF_GRAYED };
    if let Some(update) = update {
        // SAFETY: plain calls on our own window's menu, with a string they
        // copy.
        unsafe {
            let menu = GetSystemMenu(window, false);
            let _ = ModifyMenuW(
                menu,
                number(UPDATE) as u32,
                MF_BYCOMMAND | MF_STRING | state(update.enabled),
                number(UPDATE),
                &HSTRING::from(update.title),
            );
        }
    }
    for (index, takes) in takes.into_iter().enumerate() {
        // SAFETY: plain calls on our own window's menu.
        unsafe {
            let menu = GetSystemMenu(window, false);
            let _ = EnableMenuItem(menu, number(index) as u32, MF_BYCOMMAND | state(takes));
        }
    }
}

/// An item was chosen or its keys pressed; whether it is one of ours.
pub(super) fn chosen(wparam: WPARAM) -> bool {
    let chosen = wparam.0 & 0xfff0;
    if chosen == number(UPDATE) {
        SERVES.with_borrow(|serves| {
            if let Some(serves) = serves {
                (serves.updates)();
            }
        });
        return true;
    }
    let item = ITEMS
        .iter()
        .enumerate()
        .find(|(index, _)| number(*index) == chosen);
    let Some((_, (command, ..))) = item else {
        return false;
    };
    run(*command);
    true
}

pub(super) fn run(command: MenuCommand) {
    SERVES.with_borrow(|serves| {
        if let Some(serves) = serves {
            (serves.does)(command);
        }
    });
}

/// Hands a message of this thread's queue on, unless it is a shortcut. The
/// keys of a web App's page come this way too.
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
    use windows::Win32::UI::Input::KeyboardAndMouse::{VK_CONTROL, VK_MENU};
    use windows::Win32::UI::WindowsAndMessaging::{GetMenuState, WM_INITMENU, WM_SYSCOMMAND};

    /// The shortcuts work wherever the keyboard is, the platform UI or a
    /// web App, and the items are off while no instance shows.
    #[test]
    fn the_shortcuts_work_in_the_platform_ui_and_in_apps() {
        on_ui(|| {
            let desk = Desk::new();
            let done = Rc::new(RefCell::new(Vec::new()));
            let shows = Rc::new(Cell::new(true));
            let (does, takes) = (done.clone(), shows.clone());
            let updates = Rc::new(Cell::new(0));
            let checks = updates.clone();
            serve(
                desk.window,
                Serves {
                    does: Box::new(move |command| does.borrow_mut().push(command)),
                    takes: Box::new(move |_| takes.get()),
                    update: Box::new(|| {
                        Some(UpdateItem {
                            title: "Check for Updates\u{2026}".into(),
                            enabled: true,
                        })
                    }),
                    updates: Box::new(move || checks.set(checks.get() + 1)),
                },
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
            send(desk.window, WM_SYSCOMMAND, number(UPDATE), 0);
            assert_eq!((updates.get(), done.borrow().len()), (1, 0));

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
            chord(VK_MENU, VK_LEFT);
            until("the shortcut works", || !done.borrow().is_empty());
            assert_eq!(done.take(), [MenuCommand::Back]);
            // SAFETY: puts the window's own menu back.
            let _ = unsafe { GetSystemMenu(desk.window, true) };
            KEYS.set(None);
        });
    }
}
