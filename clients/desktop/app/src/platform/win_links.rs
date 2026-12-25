//! The `hatch:` links Windows hands the app. It opens a link by starting
//! the program its scheme names with the link as the argument ([`register`];
//! for a development build, `scripts/register-links-windows.ps1`), so a second process hands the
//! link, or only the wish to see the window, to the one that already runs
//! with the same data, and ends.

use hatch_desktop_core::links;
use serde::{Deserialize, Serialize};
use std::cell::RefCell;
use std::path::Path;
use std::time::Duration;
use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
use windows::Win32::System::DataExchange::COPYDATASTRUCT;
use windows::Win32::UI::WindowsAndMessaging::{
    AllowSetForegroundWindow, FindWindowExW, GetLastActivePopup, GetWindowThreadProcessId,
    IsIconic, SMTO_ABORTIFHUNG, SW_RESTORE, SendMessageTimeoutW, SetForegroundWindow, ShowWindow,
    WM_COPYDATA,
};
use windows_registry::CURRENT_USER;

/// How long a start waits for the copy that runs: it may not have its
/// window yet, or be on its way out.
pub const HAND_OVER: Duration = Duration::from_secs(10);
/// Marks the message as ours.
const WHAT: usize = 0x4861_7463;
/// A link is at most 4,096 characters, a path 32,767.
const MAX_BYTES: u32 = 256 * 1024;

#[derive(Serialize, Deserialize)]
struct Handed {
    /// The data directory of the copy it is for.
    data: String,
    link: Option<String>,
}

type Opens = Box<dyn Fn(&str)>;

thread_local! {
    /// The data directory of the copy the window is of, and what opens a
    /// link there.
    static SERVES: RefCell<Option<(String, Opens)>> = const { RefCell::new(None) };
}

/// Has Windows open `hatch:` links with this program, for this user. At each
/// start: the app may have been unpacked without its installer, or moved.
pub(super) fn register() {
    let registered = std::env::current_exe()
        .map_err(|e| e.to_string())
        .and_then(|program| register_scheme("hatch", &program).map_err(|e| e.to_string()));
    if let Err(error) = registered {
        log::warn!("hatch: links do not open with this app: {error}");
    }
}

fn register_scheme(scheme: &str, program: &Path) -> windows_registry::Result<()> {
    let program = program.display();
    let key = CURRENT_USER.create(format!(r"Software\Classes\{scheme}"))?;
    key.set_string("", "URL:Hatch links")?;
    key.set_string("URL Protocol", "")?;
    key.create("DefaultIcon")?
        .set_string("", format!("\"{program}\",0"))?;
    key.create(r"shell\open\command")?
        .set_string("", format!("\"{program}\" \"%1\""))
}

/// The link the system started the app with.
pub fn launch_link() -> Option<String> {
    std::env::args_os()
        .nth(1)
        .and_then(|link| link.into_string().ok())
        .filter(|link| links::is_link(&links::from_system(link)))
}

/// Has the copy that runs with `data` show its window and open `link`;
/// `false` when none took it.
pub fn hand_over(data: &Path, link: &mut Option<String>) -> bool {
    let handed = Handed {
        data: data.to_string_lossy().into_owned(),
        link: link.clone(),
    };
    let bytes = serde_json::to_vec(&handed).expect("two strings");
    let message = COPYDATASTRUCT {
        dwData: WHAT,
        cbData: bytes.len() as u32,
        lpData: bytes.as_ptr().cast_mut().cast(),
    };
    let mut after = None;
    // Every copy's window has the class: only the one asked for says yes.
    // SAFETY: a query with a class name that lives through it.
    while let Ok(window) = unsafe { FindWindowExW(None, after, super::win::CLASS, None) } {
        let mut taken = 0;
        // SAFETY: plain calls; the message and its bytes live through the
        // call, which waits for the answer.
        unsafe {
            let mut process = 0;
            GetWindowThreadProcessId(window, Some(&mut process));
            // This process was started by the user, so it may say who comes
            // to the front.
            let _ = AllowSetForegroundWindow(process);
            SendMessageTimeoutW(
                window,
                WM_COPYDATA,
                WPARAM(0),
                LPARAM((&raw const message) as isize),
                SMTO_ABORTIFHUNG,
                5_000,
                Some(&mut taken),
            );
        }
        if taken == 1 {
            return true;
        }
        after = Some(window);
    }
    false
}

/// From here on the window takes what is for `data`, on the UI thread.
pub(super) fn serve(data: &Path, opens: Opens) {
    SERVES.set(Some((data.to_string_lossy().into_owned(), opens)));
}

/// The window goes, which may take a moment. Nothing is taken any more: a
/// start that comes now waits for this copy's end and takes its place.
pub(super) fn leave() {
    SERVES.take();
}

/// A `WM_COPYDATA` of the window; whether it was for this copy.
pub(super) fn received(lparam: LPARAM) -> bool {
    // SAFETY: the message's own structure, whose bytes the system copied
    // into this process for as long as it is handled.
    let handed = unsafe {
        let Some(message) = (lparam.0 as *const COPYDATASTRUCT).as_ref() else {
            return false;
        };
        if message.dwData != WHAT || message.lpData.is_null() || message.cbData > MAX_BYTES {
            return false;
        }
        let bytes =
            std::slice::from_raw_parts(message.lpData.cast::<u8>(), message.cbData as usize);
        serde_json::from_slice::<Handed>(bytes)
    };
    let Ok(Handed { data, link }) = handed else {
        return false;
    };
    let ours = SERVES.with_borrow(|serves| serves.as_ref().is_some_and(|(own, _)| *own == data));
    if ours {
        // The sender waits for the answer: what it asks for comes after.
        super::on_main(Box::new(move || {
            show_window();
            if let Some(link) = link {
                SERVES.with_borrow(|serves| {
                    if let Some((_, opens)) = serves {
                        opens(&links::from_system(&link));
                    }
                });
            }
        }));
    }
    ours
}

pub(super) fn show_window() {
    let Some(window) = super::main_hwnd() else {
        return;
    };
    // SAFETY: plain calls on our own windows, on their thread.
    unsafe {
        if IsIconic(window).as_bool() {
            let _ = ShowWindow(window, SW_RESTORE);
        }
        // A dialog of the window's, if one shows.
        let front: HWND = GetLastActivePopup(window);
        let _ = SetForegroundWindow(front);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::platform::win_bench::{Desk, on_ui, until};
    use std::sync::mpsc::channel;
    use windows::Win32::UI::Shell::{ASSOCF_NONE, ASSOCSTR_COMMAND, AssocQueryStringW};
    use windows::Win32::UI::WindowsAndMessaging::SW_MINIMIZE;
    use windows::core::{HSTRING, PWSTR};

    /// The system names the program it would open a link with.
    #[test]
    fn windows_opens_links_with_the_program_registered_last() {
        let scheme = format!("hatch-test-{}", std::process::id());
        for program in [r"C:\old\hatch.exe", r"C:\Program Files\é\hatch.exe"] {
            register_scheme(&scheme, Path::new(program)).unwrap();
            let mut text = [0u16; 512];
            let mut length = text.len() as u32;
            // SAFETY: a query with a buffer of the length it names.
            let found = unsafe {
                AssocQueryStringW(
                    ASSOCF_NONE,
                    ASSOCSTR_COMMAND,
                    &HSTRING::from(&scheme),
                    None,
                    Some(PWSTR(text.as_mut_ptr())),
                    &mut length,
                )
            };
            assert!(found.is_ok(), "{found:?}");
            let command = String::from_utf16_lossy(&text[..length as usize - 1]);
            assert_eq!(command, format!("\"{program}\" \"%1\""));
        }
        CURRENT_USER
            .remove_tree(format!(r"Software\Classes\{scheme}"))
            .unwrap();
    }

    /// A second start hands its link to the copy that runs with its data,
    /// whose window comes back, and to no other.
    #[test]
    fn a_second_start_hands_its_link_to_the_running_copy() {
        on_ui(|| {
            let desk = Desk::new();
            let (own, other) = (Path::new("C:\\é\\one"), Path::new("C:\\é\\two"));
            let (tx, opened) = channel();
            serve(own, Box::new(move |link| tx.send(link.to_owned()).unwrap()));
            // SAFETY: a plain call on our own window.
            let _ = unsafe { ShowWindow(desk.window, SW_MINIMIZE) };
            let ask = |data: &'static Path, link: Option<&'static str>| {
                let asking =
                    std::thread::spawn(move || hand_over(data, &mut link.map(str::to_owned)));
                until("the answer comes", || asking.is_finished());
                asking.join().unwrap()
            };
            assert!(!ask(other, Some("hatch://agent")));
            // SAFETY: a plain query.
            let minimized = || unsafe { IsIconic(desk.window) }.as_bool();
            assert!(minimized());
            assert!(ask(own, None));
            until("the window comes back", || !minimized());
            assert!(ask(own, Some("hatch-next-dev://agent?q=ü")));
            until("the link opens", || {
                opened
                    .try_recv()
                    .is_ok_and(|link| link == "hatch://agent?q=ü")
            });
            assert!(opened.try_recv().is_err());
            leave();
            assert!(!ask(own, None), "a window on its way out");
        });
    }
}
