//! The installed app on Windows: a directory of its own that holds what
//! `scripts/bundle-windows.ps1` puts there, the program and a file that
//! names the app. An update replaces everything in it.

use hatch_desktop_core::updates::App;
use nsh_core::restart::{WAIT_FOR_ENV, WAIT_LIMIT, wait_for_pid};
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

/// Whether `name` is what an uninstaller put beside the app (`unins000.exe`):
/// the names `nsh-updater` leaves in place.
fn is_uninstaller(name: &str) -> bool {
    let Some((stem, extension)) = name.rsplit_once('.') else {
        return false;
    };
    matches!(extension, "exe" | "dat" | "msg")
        && stem
            .strip_prefix("unins")
            .is_some_and(|number| number.len() == 3 && number.bytes().all(|b| b.is_ascii_digit()))
}

/// An update deletes everything in the app's directory but the
/// uninstaller's files, so nothing else may be there (where the app was
/// unpacked into Downloads, say).
fn holds_only_the_app(app: &App) -> Result<(), String> {
    let unread = |e: std::io::Error| format!("The folder Hatch is in could not be read: {e}.");
    let program = app.executable.file_name().unwrap_or_default();
    let program = program.to_string_lossy().to_ascii_lowercase();
    for entry in std::fs::read_dir(&app.root).map_err(unread)? {
        let entry = entry.map_err(unread)?.file_name();
        let shown = entry.to_string_lossy();
        let name = shown.to_ascii_lowercase();
        // What an earlier update left goes in any case. The updater knows it
        // by these letters, not by capitals.
        let ours = name == NAMES
            || name == program
            || shown.contains(".nsh-updater-old-")
            || is_uninstaller(&name);
        if !ours {
            return Err(format!(
                "\u{201c}{shown}\u{201d} is in the folder Hatch is in ({}), and an update would delete it. Move it to another folder first.",
                app.root.display()
            ));
        }
    }
    Ok(())
}

/// The app whose program is `program`.
fn installed(program: &Path) -> Option<App> {
    let root = program.parent()?;
    id_in(root)?;
    // The directory needs one beside it, for the new app.
    root.parent()?;
    Some(App {
        root: root.to_owned(),
        executable: program.to_owned(),
        replaceable: holds_only_the_app,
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
        let app = installed(&program).unwrap();
        assert_eq!((&app.root, &app.executable), (&root, &program));
        assert_eq!(id_in(&root).as_deref(), Some("app.hatch.desktop"));
        for name in [
            "unins000.dat",
            "UNINS001.EXE",
            ".nsh-updater-old-7-hatch-desktop.exe",
        ] {
            fs::write(root.join(name), "").unwrap();
        }
        assert_eq!((app.replaceable)(&app), Ok(()));
        // The updater deletes these.
        for name in [
            "holiday.jpg",
            "holiday.NSH-UPDATER-OLD-7.jpg",
            "uninstall-notes.txt",
            "unins000.txt",
            "unins1.exe",
        ] {
            fs::write(root.join(name), "").unwrap();
            let why = (app.replaceable)(&app).unwrap_err();
            assert!(why.contains(name), "{why}");
            fs::remove_file(root.join(name)).unwrap();
        }
    }
}
