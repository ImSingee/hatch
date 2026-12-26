//! The dialog a native App has the user pick files in, and the clipboard an
//! App writes.

use super::{main_hwnd, on_main};
use hatch_desktop_core::apps::device::{Pick, Picked, Unpicked};
use hatch_desktop_core::apps::web::Question;
use std::cell::RefCell;
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use windows::Win32::Foundation::{ERROR_CANCELLED, GlobalFree, HANDLE, HWND, LPARAM, WPARAM};
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoCreateInstance,
    CoInitializeEx, CoTaskMemFree, CoUninitialize,
};
use windows::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData,
};
use windows::Win32::System::Memory::{GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalUnlock};
use windows::Win32::System::Ole::CF_UNICODETEXT;
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::Shell::Common::COMDLG_FILTERSPEC;
use windows::Win32::UI::Shell::{
    FOS_ALLOWMULTISELECT, FOS_FILEMUSTEXIST, FOS_FORCEFILESYSTEM, FOS_NOCHANGEDIR, FileOpenDialog,
    IFileOpenDialog, SIGDN_FILESYSPATH,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumThreadWindows, IsWindowVisible, PostMessageW, WM_CLOSE,
};
use windows::core::{BOOL, HRESULT, HSTRING, PCWSTR, Result as WinResult, w};

/// The dialog that shows, or is about to.
struct Open {
    question: Rc<Question>,
    picked: Rc<RefCell<Picked>>,
}

thread_local! {
    static OPEN: RefCell<Option<Open>> = const { RefCell::new(None) };
}

/// Whether the dialog shows.
pub fn shows() -> bool {
    OPEN.with_borrow(Option::is_some)
}

/// Has the user pick files over the main window, as `question` of the App
/// that asks. The dialog runs on a thread of its own: what other programs
/// put into it, and the disks it lists, may keep it waiting.
pub fn pick(question: Rc<Question>, pick: &Pick, reply: Box<dyn FnOnce(Picked) + Send>) {
    let picked = Rc::new(RefCell::new(Ok(Vec::new())));
    let heard = picked.clone();
    let answer = Box::new(move |_| reply(heard.replace(Ok(Vec::new()))));
    let several = pick.multiple;
    let endings = pick.endings();
    let asks = question.clone();
    question.ask(true, answer, move || {
        OPEN.set(Some(Open {
            question: asks,
            picked,
        }));
        let closed = Arc::new(AtomicBool::new(false));
        let (tell, thread) = std::sync::mpsc::channel();
        let owner = main_hwnd().map(|window| window.0 as isize);
        let ends = closed.clone();
        std::thread::spawn(move || {
            // SAFETY: a plain query.
            let _ = tell.send(unsafe { GetCurrentThreadId() });
            let owner = owner.map(|raw| HWND(raw as *mut _));
            let files = ask(owner, several, &endings).map_err(|error| {
                log::error!("hatch: the dialog for files did not show: {error}");
                Unpicked::Failed
            });
            ends.store(true, Ordering::SeqCst);
            on_main(Box::new(move || {
                if let Some(open) = OPEN.take() {
                    *open.picked.borrow_mut() = files;
                    open.question.answered(true);
                }
            }));
        });
        Box::new(move || {
            std::thread::spawn(move || {
                let Ok(thread) = thread.recv() else { return };
                // It may be about to show, or to ask something of its own.
                while !closed.load(Ordering::SeqCst) {
                    close_windows(thread);
                    std::thread::sleep(Duration::from_millis(50));
                }
            });
        })
    });
}

/// Shows the dialog until the user is done with it.
fn ask(owner: Option<HWND>, several: bool, endings: &[String]) -> WinResult<Vec<PathBuf>> {
    // SAFETY: COM calls on objects this thread makes, which are gone before
    // it leaves COM; the strings live through the calls.
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE).ok()?;
        let files = show(owner, several, endings);
        CoUninitialize();
        files
    }
}

/// # Safety
///
/// On a thread of COM's.
unsafe fn show(owner: Option<HWND>, several: bool, endings: &[String]) -> WinResult<Vec<PathBuf>> {
    // SAFETY: as above.
    unsafe {
        let dialog: IFileOpenDialog =
            CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
        let mut options = dialog.GetOptions()?;
        options |= FOS_FORCEFILESYSTEM | FOS_FILEMUSTEXIST | FOS_NOCHANGEDIR;
        if several {
            options |= FOS_ALLOWMULTISELECT;
        }
        dialog.SetOptions(options)?;
        let spec: Vec<String> = endings.iter().map(|ending| format!("*.{ending}")).collect();
        let name = match spec.len() {
            1..=4 => spec.join("; "),
            _ => "Supported files".to_owned(),
        };
        let (name, spec) = (HSTRING::from(name), HSTRING::from(spec.join(";")));
        if !endings.is_empty() {
            dialog.SetFileTypes(&[
                COMDLG_FILTERSPEC {
                    pszName: PCWSTR(name.as_ptr()),
                    pszSpec: PCWSTR(spec.as_ptr()),
                },
                COMDLG_FILTERSPEC {
                    pszName: w!("All files"),
                    pszSpec: w!("*.*"),
                },
            ])?;
        }
        match dialog.Show(owner) {
            Err(error) if error.code() == HRESULT::from_win32(ERROR_CANCELLED.0) => {
                return Ok(Vec::new());
            }
            shown => shown?,
        }
        let items = dialog.GetResults()?;
        let mut files = Vec::new();
        for at in 0..items.GetCount()? {
            let path = items.GetItemAt(at)?.GetDisplayName(SIGDN_FILESYSPATH)?;
            files.push(PathBuf::from(path.to_hstring().to_os_string()));
            CoTaskMemFree(Some(path.0.cast()));
        }
        Ok(files)
    }
}

/// Asks the windows of `thread` to close.
fn close_windows(thread: u32) {
    unsafe extern "system" fn close(window: HWND, _: LPARAM) -> BOOL {
        // SAFETY: plain calls on a window the system just named.
        unsafe {
            if IsWindowVisible(window).as_bool() {
                let _ = PostMessageW(Some(window), WM_CLOSE, WPARAM(0), LPARAM(0));
            }
        }
        true.into()
    }
    // SAFETY: the callback takes no state.
    let _ = unsafe { EnumThreadWindows(thread, Some(close), LPARAM(0)) };
}

/// Puts `text` on the clipboard; whether it is there now.
pub fn copy(text: &str) -> bool {
    let done = write(text);
    if let Err(error) = &done {
        log::warn!("hatch: a text was not copied: {error}");
    }
    done.is_ok()
}

fn write(text: &str) -> WinResult<()> {
    // Other programs here expect their own line ends.
    let text = text.replace("\r\n", "\n").replace('\n', "\r\n");
    let units: Vec<u16> = text.encode_utf16().chain([0]).collect();
    // SAFETY: the memory is written within its size while it is locked, and
    // the clipboard has it once `SetClipboardData` took it.
    unsafe {
        open_clipboard()?;
        let put = || {
            EmptyClipboard()?;
            let memory = GlobalAlloc(GMEM_MOVEABLE, size_of_val(&units[..]))?;
            let at = GlobalLock(memory).cast::<u16>();
            if at.is_null() {
                let error = windows::core::Error::from_thread();
                let _ = GlobalFree(Some(memory));
                return Err(error);
            }
            at.copy_from_nonoverlapping(units.as_ptr(), units.len());
            // It fails when nothing locks the memory any more, as here.
            let _ = GlobalUnlock(memory);
            let format = CF_UNICODETEXT.0.into();
            if let Err(error) = SetClipboardData(format, Some(HANDLE(memory.0))) {
                let _ = GlobalFree(Some(memory));
                return Err(error);
            }
            Ok(())
        };
        let put = put();
        let _ = CloseClipboard();
        put
    }
}

/// Another program may have the clipboard for a moment.
fn open_clipboard() -> WinResult<()> {
    let mut tries = 0;
    loop {
        // SAFETY: a plain call with a window of this thread.
        match unsafe { OpenClipboard(main_hwnd()) } {
            Err(_) if tries < 10 => {
                tries += 1;
                std::thread::sleep(Duration::from_millis(10));
            }
            opened => return opened,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::platform::win_bench::{Desk, on_ui, until};
    use windows::Win32::System::DataExchange::GetClipboardData;
    use windows::Win32::UI::Input::KeyboardAndMouse::IsWindowEnabled;
    use windows::Win32::UI::WindowsAndMessaging::{
        FindWindowExW, GW_OWNER, GetDlgItem, GetWindow, IDOK, SendMessageW, WM_COMMAND, WM_SETTEXT,
    };

    /// The field for the name of the file (`cmb13` of the common dialogs).
    const NAME: i32 = 0x047c;

    /// The dialog over the main window, once it shows.
    fn dialog() -> Option<HWND> {
        let mut last = None;
        loop {
            // SAFETY: plain queries.
            unsafe {
                let next = FindWindowExW(None, last, w!("#32770"), None).ok()?;
                let owned = GetWindow(next, GW_OWNER).ok() == main_hwnd();
                if owned && IsWindowVisible(next).as_bool() {
                    return Some(next);
                }
                last = Some(next);
            }
        }
    }

    fn asked(types: &[&str]) -> (Rc<Question>, std::sync::mpsc::Receiver<Picked>) {
        let question = Rc::new(Question::default());
        let (tx, rx) = std::sync::mpsc::channel();
        let pick = Pick {
            types: types.iter().map(|&kind| kind.to_owned()).collect(),
            multiple: true,
        };
        let reply = Box::new(move |picked| tx.send(picked).unwrap());
        super::pick(question.clone(), &pick, reply);
        (question, rx)
    }

    /// The user picks a file or none, and an App that goes takes its dialog
    /// along; the window answers again each time.
    #[test]
    fn the_user_picks_files_in_the_systems_dialog() {
        on_ui(|| {
            let _desk = Desk::new();
            let folder = tempfile::tempdir().unwrap();
            let file = folder.path().join("r\u{e9}sum\u{e9} 1.csv");
            std::fs::write(&file, "a").unwrap();
            let name = HSTRING::from(file.as_os_str());
            let whole = |path: &PathBuf| std::fs::canonicalize(path).unwrap();
            for ends in ["picks", "closes", "app goes"] {
                let (question, rx) = asked(&["text/csv", ".tsv"]);
                assert!(shows());
                let mut found = None;
                until("the dialog shows", || {
                    // Its fields come after it.
                    // SAFETY: plain queries on windows of this process.
                    let ready = |one: &HWND| unsafe { GetDlgItem(Some(*one), NAME) }.is_ok();
                    found = dialog().filter(ready);
                    found.is_some()
                });
                let window = found.unwrap();
                // SAFETY: a plain query.
                assert!(!unsafe { IsWindowEnabled(main_hwnd().unwrap()) }.as_bool());
                // SAFETY: messages to the dialog, with a string that lives
                // through the call.
                unsafe {
                    match ends {
                        "picks" => {
                            let field = GetDlgItem(Some(window), NAME).unwrap();
                            let text = LPARAM(name.as_ptr() as isize);
                            SendMessageW(field, WM_SETTEXT, None, Some(text));
                            let ok = WPARAM(IDOK.0 as usize);
                            PostMessageW(Some(window), WM_COMMAND, ok, LPARAM(0)).unwrap();
                        }
                        "closes" => {
                            PostMessageW(Some(window), WM_CLOSE, WPARAM(0), LPARAM(0)).unwrap();
                        }
                        _ => question.stop(),
                    }
                }
                let mut picked = None;
                until(&format!("it answers: {ends}"), || {
                    picked = picked.take().or_else(|| rx.try_recv().ok());
                    picked.is_some() && !shows()
                });
                let picked = picked.unwrap().unwrap();
                match ends {
                    // The dialog spells out what the temporary folder's
                    // path may have in its short form (`RUNNER~1`).
                    "picks" => {
                        assert_eq!(picked.iter().map(whole).collect::<Vec<_>>(), [whole(&file)])
                    }
                    _ => assert!(picked.is_empty(), "{ends}: {picked:?}"),
                }
                // SAFETY: a plain query.
                assert!(unsafe { IsWindowEnabled(main_hwnd().unwrap()) }.as_bool());
            }
        });
    }

    #[test]
    fn a_text_is_on_the_clipboard_as_other_programs_read_it() {
        on_ui(|| {
            let _desk = Desk::new();
            assert!(copy("before"));
            assert!(copy("a\u{1f600}\nb\r\nc"));
            // SAFETY: the clipboard's memory, read while it is open.
            let text = unsafe {
                open_clipboard().unwrap();
                let memory = GetClipboardData(CF_UNICODETEXT.0.into()).unwrap();
                let memory = windows::Win32::Foundation::HGLOBAL(memory.0);
                let text = PCWSTR(GlobalLock(memory).cast()).to_string().unwrap();
                let _ = GlobalUnlock(memory);
                CloseClipboard().unwrap();
                text
            };
            assert_eq!(text, "a\u{1f600}\r\nb\r\nc");
        });
    }
}
