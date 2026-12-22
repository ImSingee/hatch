//! The installed app on Windows: a directory of its own that holds what
//! `scripts/bundle-windows.ps1` puts there, the program and a file that
//! names the app. An update replaces everything in it.

use hatch_desktop_core::updates::App;
use nsh_core::restart::{WAIT_FOR_ENV, WAIT_LIMIT, wait_for_pid};
use std::ffi::OsStr;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use windows::Win32::Foundation::CloseHandle;
use windows::Win32::System::Threading::{OpenProcess, PROCESS_SYNCHRONIZE, WaitForSingleObject};

/// What macOS has in the bundle's `Info.plist`: `{"id": "<bundle id>"}`.
const NAMES: &str = "hatch.json";

/// Waits for the process this one takes the place of, whose program is
/// still in use until it ended.
pub fn begin() {
    let Some(process) = wait_for_pid() else {
        return;
    };
    // SAFETY: no other thread runs yet; the handle is closed here.
    unsafe {
        std::env::remove_var(WAIT_FOR_ENV);
        if let Ok(process) = OpenProcess(PROCESS_SYNCHRONIZE, false, process) {
            WaitForSingleObject(process, WAIT_LIMIT.as_millis() as u32);
            let _ = CloseHandle(process);
        }
    }
}

/// The id of the app in `directory`.
fn id_in(directory: &Path) -> Option<String> {
    let text = std::fs::read(directory.join(NAMES)).ok()?;
    let names: serde_json::Value = serde_json::from_slice(&text).ok()?;
    Some(names.get("id")?.as_str()?.to_owned())
}

/// Whether `name` is of the app in its directory: its own files, those of
/// its uninstaller, and what an update left.
fn is_ours(name: &OsStr, program: &OsStr) -> bool {
    let name = name.to_string_lossy().to_ascii_lowercase();
    name == NAMES
        || name == program.to_string_lossy().to_ascii_lowercase()
        || name.starts_with(".nsh-updater-")
        || name.starts_with("unins")
}

/// The app whose program is `program`. `None` where anything else is in its
/// directory (one unpacked into Downloads, say): that would go with it.
fn installed(program: &Path) -> Option<App> {
    let (root, name) = (program.parent()?, program.file_name()?);
    id_in(root)?;
    // The directory needs one beside it, for the new app.
    root.parent()?;
    for entry in std::fs::read_dir(root).ok()? {
        let entry = entry.ok()?.file_name();
        if !is_ours(&entry, name) {
            log::warn!("hatch: the app has no updates: {entry:?} is in its folder too");
            return None;
        }
    }
    Some(App {
        root: root.to_owned(),
        executable: program.to_owned(),
    })
}

/// `None` for a program outside an app's directory (`cargo run`).
pub fn bundle_id() -> Option<String> {
    static ID: OnceLock<Option<String>> = OnceLock::new();
    ID.get_or_init(|| id_in(std::env::current_exe().ok()?.parent()?))
        .clone()
}

pub fn installation() -> Option<App> {
    installed(&std::env::current_exe().ok()?)
}

/// The released app always names itself.
pub fn development_run() -> bool {
    bundle_id().is_none()
}

/// Without this run's argument, a link that is open already.
pub fn start_again(executable: &Path) -> std::io::Result<()> {
    Command::new(executable)
        .env(WAIT_FOR_ENV, std::process::id().to_string())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(drop)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    /// An update replaces the whole directory, so it must be the app's.
    #[test]
    fn only_an_app_alone_in_its_folder_is_replaced() {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().join("Hatch");
        fs::create_dir(&root).unwrap();
        let program = root.join("hatch-desktop.exe");
        fs::write(&program, "").unwrap();
        assert!(installed(&program).is_none(), "a program of a build");
        fs::write(root.join(NAMES), r#"{"id":"app.hatch.desktop"}"#).unwrap();
        fs::write(root.join("unins000.dat"), "").unwrap();
        let app = installed(&program).unwrap();
        assert_eq!((app.root, app.executable), (root.clone(), program.clone()));
        assert_eq!(id_in(&root).as_deref(), Some("app.hatch.desktop"));
        fs::write(root.join("holiday.jpg"), "").unwrap();
        assert!(installed(&program).is_none(), "a photo would go too");
    }
}
