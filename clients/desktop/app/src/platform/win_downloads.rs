//! What a web App's page downloads, on Windows: WebView2 fetches it, the
//! host names it and moves it to the Downloads folder
//! ([`hatch_desktop_core::host::Host::end_download`]). It goes on when the
//! App's session ends, as in a browser whose tab closed.

use super::on_main;
use crate::shell::DesktopHost;
use hatch_desktop_core::host::Download;
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::ffi::OsString;
use std::os::windows::ffi::OsStringExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Weak};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::StateChangedEventHandler;
use windows::Win32::System::Com::CoTaskMemFree;
use windows::Win32::UI::Shell::{FOLDERID_Downloads, KF_FLAG_DEFAULT, SHGetKnownFolderPath};
use windows::core::{HSTRING, Result as WinResult};

/// A download under way.
struct Running {
    operation: ICoreWebView2DownloadOperation,
    download: Download,
    host: Weak<DesktopHost>,
    name: Option<String>,
    /// Called once it ended: its view may close.
    ended: Box<dyn FnOnce()>,
}

thread_local! {
    static RUNNING: RefCell<HashMap<u64, Running>> = RefCell::default();
    static NEXT: Cell<u64> = const { Cell::new(0) };
}

/// The user's Downloads folder.
pub fn downloads_folder() -> Option<PathBuf> {
    // SAFETY: the path the call gives is read and freed here.
    unsafe {
        let path = SHGetKnownFolderPath(&FOLDERID_Downloads, KF_FLAG_DEFAULT, None).ok()?;
        let folder = PathBuf::from(OsString::from_wide(path.as_wide()));
        CoTaskMemFree(Some(path.0.cast()));
        Some(folder)
    }
}

/// Marks a file as one from the network (its `Zone.Identifier` stream, zone
/// 3: the Internet), so the system checks what it opens. Any thread.
pub fn mark_download(file: &Path) {
    let mut stream = file.as_os_str().to_owned();
    stream.push(":Zone.Identifier");
    if let Err(e) = std::fs::write(PathBuf::from(stream), "[ZoneTransfer]\r\nZoneId=3\r\n") {
        log::warn!("hatch: a download was not marked as one: {e}");
    }
}

/// Explorer sees a new file by itself.
pub fn downloaded(_file: &Path) {}

/// Saves what `args` begins, on a page signed in to `origin`; `ended` runs
/// once it is over. False when the host saves none: then it is cancelled.
pub(super) fn take(
    host: &Arc<DesktopHost>,
    origin: &str,
    args: &ICoreWebView2DownloadStartingEventArgs,
    ended: Box<dyn FnOnce()>,
) -> WinResult<bool> {
    let key = NEXT.replace(NEXT.get() + 1);
    let stop = Box::new(move || {
        on_main(Box::new(move || {
            // The host deletes what was written so far, once WebView2 is
            // done with the file.
            if let Some(running) = RUNNING.with_borrow_mut(|all| all.remove(&key)) {
                running.end(Err("It was stopped.".into()));
            }
        }));
    });
    // SAFETY: a WebView2 call on the event's live arguments.
    let operation = unsafe { args.DownloadOperation()? };
    let Some(download) = host.begin_download(origin, stop) else {
        return Ok(false);
    };
    // SAFETY: WebView2 calls on the event's live arguments, with a string
    // that lives through them.
    let (name, set) = unsafe {
        // WebView2's own name for it, in the folder it would use.
        let name = super::win_web::text(|out| args.ResultFilePath(out)).ok();
        let name = name.and_then(|path| {
            let name = Path::new(&path).file_name()?;
            Some(name.to_string_lossy().into_owned())
        });
        let changed = StateChangedEventHandler::create(Box::new(move |_, _| {
            changed(key);
            Ok(())
        }));
        let mut token = 0i64;
        let set = operation
            .add_StateChanged(&changed, &mut token)
            .and_then(|()| args.SetResultFilePath(&HSTRING::from(download.staged.as_path())));
        (name, set)
    };
    let running = Running {
        operation,
        download,
        host: Arc::downgrade(host),
        name,
        ended,
    };
    if let Err(error) = set {
        running.end(Err(format!("WebView2: {}.", error.message())));
        return Err(error);
    }
    RUNNING.with_borrow_mut(|all| all.insert(key, running));
    Ok(true)
}

fn changed(key: u64) {
    let how = RUNNING.with_borrow(|all| {
        let operation = &all.get(&key)?.operation;
        let mut state = COREWEBVIEW2_DOWNLOAD_STATE::default();
        let mut why = COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON::default();
        // SAFETY: WebView2 calls on the live operation.
        unsafe {
            operation.State(&mut state).ok()?;
            if state == COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED {
                return Some(Ok(()));
            }
            if state == COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS {
                return None;
            }
            let _ = operation.InterruptReason(&mut why);
        }
        Some(Err(reason(why)))
    });
    let Some(how) = how else { return };
    // Not from inside WebView2's call.
    on_main(Box::new(move || {
        if let Some(running) = RUNNING.with_borrow_mut(|all| all.remove(&key)) {
            running.end(how);
        }
    }));
}

impl Running {
    fn end(self, how: Result<(), String>) {
        if how.is_err() {
            // It may be one WebView2 would go on with: it lets the file go.
            // SAFETY: a WebView2 call on the live operation.
            let _ = unsafe { self.operation.Cancel() };
        }
        if let Some(host) = self.host.upgrade() {
            host.end_download(self.download, self.name, how);
        }
        (self.ended)();
    }
}

/// Why a download ended early, for the user.
fn reason(why: COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON) -> String {
    match why {
        COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_FILE_NO_SPACE => "The disk is full.".into(),
        COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_FILE_MALICIOUS
        | COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_FILE_BLOCKED_BY_POLICY
        | COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_FILE_SECURITY_CHECK_FAILED => {
            "Windows blocked the file.".into()
        }
        COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_SERVER_FORBIDDEN
        | COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_SERVER_UNAUTHORIZED => {
            "The server does not allow it.".into()
        }
        COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_SERVER_BAD_CONTENT => {
            "The server has no file there.".into()
        }
        COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_SERVER_FAILED => {
            "The server answered with an error.".into()
        }
        COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_NETWORK_FAILED
        | COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_NETWORK_TIMEOUT
        | COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_NETWORK_DISCONNECTED
        | COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_NETWORK_SERVER_DOWN => {
            "The network connection was lost.".into()
        }
        COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_SERVER_CONTENT_LENGTH_MISMATCH => {
            "The connection ended before the whole file came.".into()
        }
        other => {
            log::warn!(
                "hatch: a download ended early: WebView2's reason {}",
                other.0
            );
            "It ended before the whole file came.".into()
        }
    }
}

/// WebView2's browser process is gone, and every download with it.
pub(super) fn browser_stopped() {
    for running in RUNNING.take().into_values() {
        running.end(Err("The browser that fetched it stopped.".into()));
    }
}
