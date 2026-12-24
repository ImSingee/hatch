//! Makes the applications of one App ([`hatch_desktop_core::applications`]):
//! a bundle with the launcher this app itself starts with, signed for this
//! Mac alone, in the user's Applications folder. Nothing lists them: an
//! application is found by its bundle id, there and wherever else the system
//! knows it, so the user may rename and move it.

use super::macos::bundle_id;
use super::macos_icon;
use crate::END_SESSION;
use crate::paths::Paths;
use hatch_desktop_core::applications::{
    APP_NAME, Applications, EXECUTABLE, ICON, OWNER, Trouble, info_plist, name_of,
};
use hatch_desktop_core::standalone::{self, StandaloneApp};
use nsh_platform_macos::objc2::msg_send;
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2_app_kit::{NSRunningApplication, NSWorkspace};
use nsh_platform_macos::objc2_foundation::{NSBundle, NSDictionary, NSString, NSURL};
use std::fs;
use std::io::{self, Read};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitStatus, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// This app's code, which its launcher and theirs load.
const LIBRARY: &str = "Contents/Frameworks/libhatch_desktop_shell.dylib";
/// How long an application has to quit, and then to end its session (its
/// instance has five seconds of that).
const QUIT: Duration = Duration::from_secs(10);
const ENDING: Duration = Duration::from_secs(20);
/// How long `codesign` and `defaults` have.
const TOOL: Duration = Duration::from_secs(60);
/// The start of the name of the directory an application is put together in,
/// beside its place.
const STAGING: &str = ".hatch-making-";

/// `None` for a copy without a launcher of this kind, or that no
/// application would find again: one the system runs from a place of its own
/// (App Translocation), or with another profile's data.
pub fn applications(paths: &Paths) -> Option<Arc<dyn Applications>> {
    let owner = bundle_id().filter(|id| *id == paths.id())?;
    let bundle = NSBundle::mainBundle();
    let place = PathBuf::from(bundle.bundlePath().to_string());
    if !place.join(LIBRARY).is_file() || place.to_string_lossy().contains("/AppTranslocation/") {
        return None;
    }
    let home = std::env::home_dir()?;
    Some(Arc::new(Maker {
        owner,
        launcher: PathBuf::from(bundle.executablePath()?.to_string()),
        folder: home.join("Applications"),
        library: home.join("Library"),
    }))
}

struct Maker {
    /// This Hatch's bundle id.
    owner: String,
    launcher: PathBuf,
    /// Where new applications go.
    folder: PathBuf,
    /// The user's Library, where the system keeps what an application saves.
    library: PathBuf,
}

impl Applications for Maker {
    fn made(&self, origin: &str, id: &str) -> bool {
        !self.found(&self.id(origin, id)).is_empty()
    }

    fn make(&self, app: &StandaloneApp, icon: Option<&[u8]>) -> Result<(), Trouble> {
        let id = self.id(&app.origin, &app.id);
        let plist = info_plist(app, &self.owner);
        let icon = macos_icon::icon(app, icon)?;
        let before = self.found(&id).into_iter().next();
        if let Some(before) = &before
            && holds(before, "Info.plist", plist.as_bytes())
            && holds(before, &format!("Resources/{ICON}"), &icon)
            && kind(&before.join("Contents/MacOS").join(EXECUTABLE)) == kind(&self.launcher)
            && verified(before)
        {
            // Made again it would be another application to the system, with
            // the launcher of another Hatch: signed out, for nothing.
            return Ok(());
        }
        let folder = match before.as_deref().and_then(Path::parent) {
            Some(folder) => folder.to_owned(),
            None => {
                fs::create_dir_all(&self.folder)?;
                self.folder.clone()
            }
        };
        let staging = tempfile::Builder::new()
            .prefix(STAGING)
            .tempdir_in(&folder)?;
        let made = staging.path().join("made.app");
        self.put_together(&made, &plist, &icon)?;
        if let Some(before) = &before {
            quit(&id)?;
            if !end_session(before) {
                log::warn!("hatch: {} keeps its session", before.display());
            }
        }
        let place = match &before {
            // The user may have given it another name.
            Some(before) if text(before, APP_NAME).as_deref() == Some(&app.name) => before.clone(),
            _ => free_place(&folder, &name_of(app), before.as_deref()),
        };
        let aside = staging.path().join("before.app");
        if let Some(before) = &before {
            fs::rename(before, &aside)?;
        }
        if let Err(why) = fs::rename(&made, &place) {
            if let Some(before) = &before {
                let _ = fs::rename(&aside, before);
            }
            return Err(why.into());
        }
        register(&place);
        log::info!("hatch: made {}", place.display());
        Ok(())
    }

    fn open(&self, origin: &str, id: &str) -> bool {
        let found = self.found(&self.id(origin, id));
        found
            .first()
            .is_some_and(|app| NSWorkspace::sharedWorkspace().openURL(&url(app)))
    }

    fn remove(&self, origin: &str, id: &str) -> Result<bool, Trouble> {
        let id = self.id(origin, id);
        let found = self.found(&id);
        let Some(app) = found.first() else {
            return Ok(true);
        };
        quit(&id)?;
        let ended = end_session(app);
        // The bundles last: until they are gone, the user can ask again.
        self.erase(&id)?;
        for app in &found {
            fs::remove_dir_all(app)?;
        }
        log::info!("hatch: removed the application {id}");
        Ok(ended)
    }
}

impl Maker {
    fn id(&self, origin: &str, id: &str) -> String {
        standalone::bundle_id(&self.owner, origin, id)
    }

    /// Where the application `id` is, those in the folder first; none in the
    /// Trash.
    fn found(&self, id: &str) -> Vec<PathBuf> {
        let mut places: Vec<PathBuf> = fs::read_dir(&self.folder)
            .into_iter()
            .flatten()
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| path.extension().is_some_and(|e| e == "app"))
            .collect();
        places.sort();
        let known = NSWorkspace::sharedWorkspace()
            .URLsForApplicationsWithBundleIdentifier(&NSString::from_str(id));
        for path in known.iter().filter_map(|url| url.path()) {
            let path = PathBuf::from(path.to_string());
            if !places.contains(&path) {
                places.push(path);
            }
        }
        places.retain(|path| self.is_ours(path, id));
        places
    }

    /// Whether `app` is the application `id` this Hatch made: only then is
    /// it replaced or deleted.
    fn is_ours(&self, app: &Path, id: &str) -> bool {
        let hidden = |part: &std::ffi::OsStr| {
            let part = part.to_string_lossy();
            part.starts_with(".Trash") || part.starts_with(STAGING)
        };
        // A link is not followed: what it leads to is found by itself.
        fs::symlink_metadata(app).is_ok_and(|it| it.is_dir())
            && !app.iter().any(hidden)
            && text(app, "CFBundleIdentifier").as_deref() == Some(id)
            && text(app, OWNER).as_deref() == Some(&self.owner)
    }

    fn put_together(&self, app: &Path, plist: &str, icon: &[u8]) -> Result<(), Trouble> {
        let contents = app.join("Contents");
        fs::create_dir_all(contents.join("MacOS"))?;
        fs::create_dir_all(contents.join("Resources"))?;
        fs::write(contents.join("Info.plist"), plist)?;
        fs::write(contents.join("Resources").join(ICON), icon)?;
        // Its bytes alone: a copy of the file would be quarantined as a
        // downloaded Hatch is, and the system would not open it.
        let launcher = contents.join("MacOS").join(EXECUTABLE);
        fs::write(&launcher, fs::read(&self.launcher)?)?;
        fs::set_permissions(&launcher, fs::Permissions::from_mode(0o755))?;
        let mut sign = Command::new("/usr/bin/codesign");
        sign.args(["--force", "--sign", "-", "--timestamp=none"])
            .arg(app);
        match run(&mut sign, TOOL) {
            Ok(status) if status.success() => Ok(()),
            Ok(status) => Err(format!("the application was not signed: {status}").into()),
            Err(why) => Err(format!("the application was not signed: {why}").into()),
        }
    }

    /// Deletes what the application `id`, which does not run, saved outside
    /// its Keychain items.
    fn erase(&self, id: &str) -> io::Result<()> {
        // Never a directory of Hatch's own, or of all applications.
        if standalone::owner_of(id) != Some(self.owner.as_str()) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        // The system's own copy of the preferences, or it writes them back.
        let mut defaults = Command::new("/usr/bin/defaults");
        defaults.args(["delete", id]).stderr(Stdio::null());
        let _ = run(&mut defaults, TOOL);
        for (directory, ending) in [
            ("Application Support", ""),
            ("Caches", ""),
            ("HTTPStorages", ""),
            ("HTTPStorages", ".binarycookies"),
            ("WebKit", ""),
            ("Preferences", ".plist"),
            ("Saved Application State", ".savedState"),
        ] {
            let path = self.library.join(directory).join(format!("{id}{ending}"));
            let deleted = match fs::symlink_metadata(&path) {
                Ok(it) if it.is_dir() => fs::remove_dir_all(&path),
                Ok(_) => fs::remove_file(&path),
                Err(why) => Err(why),
            };
            match deleted {
                Err(why) if why.kind() != io::ErrorKind::NotFound => return Err(why),
                _ => {}
            }
        }
        Ok(())
    }
}

/// `<folder>/<name>.app`, or with the first number nothing else has.
/// `before`, which goes, is in nobody's way.
fn free_place(folder: &Path, name: &str, before: Option<&Path>) -> PathBuf {
    let free = |path: &Path| Some(path) == before || fs::symlink_metadata(path).is_err();
    let first = folder.join(format!("{name}.app"));
    if free(&first) {
        return first;
    }
    (2..)
        .map(|n: u32| folder.join(format!("{name} {n}.app")))
        .find(|path| free(path))
        .expect("numbers do not end")
}

fn holds(app: &Path, file: &str, bytes: &[u8]) -> bool {
    fs::read(app.join("Contents").join(file)).is_ok_and(|now| now == bytes)
}

/// What a program is and the processors it is for, as its first bytes say: a
/// Mac moved to from one with another processor needs its own launcher.
fn kind(program: &Path) -> Option<[u8; 8]> {
    let mut first = [0; 8];
    fs::File::open(program).ok()?.read_exact(&mut first).ok()?;
    Some(first)
}

fn verified(app: &Path) -> bool {
    let mut verify = Command::new("/usr/bin/codesign");
    verify.args(["--verify", "--strict"]).arg(app);
    run(&mut verify, TOOL).is_ok_and(|status| status.success())
}

/// The text under `key` in `app`'s `Info.plist`, read from the file: the
/// system's own reader keeps what it read before.
fn text(app: &Path, key: &str) -> Option<String> {
    let file = url(&app.join("Contents/Info.plist"));
    // SAFETY: whatever the file has under the key is checked for a string.
    let plist: Retained<NSDictionary<NSString>> =
        unsafe { NSDictionary::dictionaryWithContentsOfURL_error(&file) }.ok()?;
    let value = plist.objectForKey(&NSString::from_str(key))?;
    Some(value.downcast::<NSString>().ok()?.to_string())
}

fn url(path: &Path) -> Retained<NSURL> {
    NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()))
}

/// Has the application `id` quit, as from its Dock menu.
fn quit(id: &str) -> Result<(), Trouble> {
    let end = Instant::now() + QUIT;
    let mut asked = Vec::new();
    loop {
        let running =
            NSRunningApplication::runningApplicationsWithBundleIdentifier(&NSString::from_str(id));
        if running.is_empty() {
            return Ok(());
        }
        for app in &running {
            // SAFETY: a `pid_t`, which is an `int`.
            let process: i32 = unsafe { msg_send![&*app, processIdentifier] };
            if !asked.contains(&process) {
                app.terminate();
                asked.push(process);
            }
        }
        if Instant::now() >= end {
            return Err(Trouble::Running);
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// Has `app` end its session, in a process of its own: only what is in that
/// bundle may read its Keychain items. Whether the session is gone.
fn end_session(app: &Path) -> bool {
    let mut end = Command::new(app.join("Contents/MacOS").join(EXECUTABLE));
    end.env(END_SESSION, "1");
    match run(&mut end, ENDING) {
        Ok(status) => status.success(),
        Err(why) => {
            log::warn!("hatch: {} did not run: {why}", app.display());
            false
        }
    }
}

/// Runs `command` to its end, or for `limit`.
fn run(command: &mut Command, limit: Duration) -> io::Result<ExitStatus> {
    let mut child = command.stdin(Stdio::null()).stdout(Stdio::null()).spawn()?;
    let end = Instant::now() + limit;
    loop {
        if let Some(status) = child.try_wait()? {
            return Ok(status);
        }
        if Instant::now() >= end {
            let _ = child.kill();
            let _ = child.wait();
            return Err(io::ErrorKind::TimedOut.into());
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// Tells the system of the application now, so that it shows its new name and
/// icon at once.
fn register(app: &Path) {
    #[link(name = "CoreServices", kind = "framework")]
    unsafe extern "C" {
        fn LSRegisterURL(url: *const NSURL, update: u8) -> i32;
    }
    let url = url(app);
    // SAFETY: an `NSURL` is a `CFURL`.
    let status = unsafe { LSRegisterURL(Retained::as_ptr(&url), 1) };
    if status != 0 {
        log::warn!("hatch: the system did not take {}: {status}", app.display());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Mac {
        maker: Maker,
        dir: tempfile::TempDir,
    }

    /// A Mac of its own, whose Hatch starts with a script that notes each
    /// session it is asked to end.
    fn mac() -> Mac {
        let dir = tempfile::tempdir().unwrap();
        // Another Hatch each time: the system remembers bundle ids.
        let name = dir.path().file_name().unwrap().to_string_lossy();
        let own: String = name.chars().filter(char::is_ascii_alphanumeric).collect();
        let mac = Mac {
            maker: Maker {
                owner: format!("app.hatch.desktop.next.test-{own}"),
                launcher: dir.path().join("launcher"),
                folder: dir.path().join("Applications"),
                library: dir.path().join("Library"),
            },
            dir,
        };
        mac.hatch("1");
        // As a Hatch from a browser has.
        let mut quarantine = Command::new("/usr/bin/xattr");
        quarantine
            .args(["-w", "com.apple.quarantine", "0083;0;Test;"])
            .arg(&mac.maker.launcher);
        assert!(run(&mut quarantine, TOOL).unwrap().success());
        mac
    }

    impl Mac {
        /// The launcher of release `version`.
        fn hatch(&self, version: &str) {
            let ended = self.dir.path().join("ended");
            let script = format!(
                "#!/bin/sh\n# {version}\n[ \"$HATCH_DESKTOP_END_SESSION\" = 1 ] && echo x >> '{}'\n",
                ended.display()
            );
            fs::write(&self.maker.launcher, script).unwrap();
        }

        fn sessions_ended(&self) -> usize {
            fs::read_to_string(self.dir.path().join("ended")).map_or(0, |text| text.lines().count())
        }

        fn names(&self) -> Vec<String> {
            let mut names: Vec<String> = fs::read_dir(&self.maker.folder)
                .unwrap()
                .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                .collect();
            names.sort();
            names
        }
    }

    const ORIGIN: &str = "https://a.example.com";

    fn app(id: &str, name: &str) -> StandaloneApp {
        StandaloneApp {
            origin: ORIGIN.into(),
            id: id.into(),
            slug: "todo".into(),
            name: name.into(),
        }
    }

    fn modified(app: &Path) -> std::time::SystemTime {
        let plist = fs::metadata(app.join("Contents/Info.plist")).unwrap();
        plist.modified().unwrap()
    }

    #[test]
    fn an_application_is_whole_signed_and_the_users_own() {
        let mac = mac();
        assert!(!mac.maker.made(ORIGIN, "app1"));
        mac.maker.make(&app("app1", "待办 & Co"), None).unwrap();
        assert_eq!(mac.names(), ["待办 & Co.app"]);
        let made = mac.maker.folder.join("待办 & Co.app");
        assert!(verified(&made));
        assert_eq!(text(&made, "CFBundleName").as_deref(), Some("待办 & Co"));
        assert!(mac.maker.made(ORIGIN, "app1"));
        assert!(!mac.maker.made(ORIGIN, "app2"));
        assert!(!mac.maker.made("https://b.example.com", "app1"));
        let listed = Command::new("/usr/bin/xattr")
            .arg("-r")
            .arg(&made)
            .output()
            .unwrap();
        let listed = String::from_utf8_lossy(&listed.stdout).into_owned();
        assert!(!listed.contains("com.apple.quarantine"), "{listed}");
    }

    /// Replacing it signs the user out of it, so only a change of the App
    /// does.
    #[test]
    fn made_again_it_changes_only_with_the_app() {
        let mac = mac();
        mac.maker.make(&app("app1", "Todo"), None).unwrap();
        let place = mac.maker.folder.join("Todo.app");
        let first = modified(&place);
        mac.hatch("2");
        mac.maker.make(&app("app1", "Todo"), None).unwrap();
        assert_eq!(modified(&place), first);
        assert_eq!(mac.sessions_ended(), 0);

        // The user's name for it stays while the App keeps its own.
        let mine = mac.maker.folder.join("Mine.app");
        fs::rename(&place, &mine).unwrap();
        let picture = macos_icon::icon(&app("app2", "X"), None).unwrap();
        mac.maker
            .make(&app("app1", "Todo"), Some(&picture))
            .unwrap();
        assert_eq!(mac.names(), ["Mine.app"]);
        assert_eq!(mac.sessions_ended(), 1);
        mac.maker
            .make(&app("app1", "Tasks"), Some(&picture))
            .unwrap();
        assert_eq!(mac.names(), ["Tasks.app"]);
        assert_eq!(mac.sessions_ended(), 2);
        assert!(verified(&mac.maker.folder.join("Tasks.app")));

        // Damaged, it is made again.
        let icon = mac.maker.folder.join("Tasks.app/Contents/MacOS/launcher");
        fs::write(&icon, "#!/bin/sh\n").unwrap();
        mac.maker
            .make(&app("app1", "Tasks"), Some(&picture))
            .unwrap();
        assert!(verified(&mac.maker.folder.join("Tasks.app")));
    }

    /// A launcher for the other kind of Mac says to make it again.
    #[test]
    fn an_application_for_another_processor_is_made_again() {
        let mac = mac();
        mac.maker.make(&app("app1", "Todo"), None).unwrap();
        let place = mac.maker.folder.join("Todo.app");
        let launcher = place.join("Contents/MacOS").join(EXECUTABLE);
        fs::write(&launcher, fs::read("/usr/bin/true").unwrap()).unwrap();
        let mut sign = Command::new("/usr/bin/codesign");
        sign.args(["--force", "--sign", "-"]).arg(&place);
        assert!(run(&mut sign, TOOL).unwrap().success());
        assert!(verified(&place));

        mac.maker.make(&app("app1", "Todo"), None).unwrap();
        assert_eq!(
            fs::read(&launcher).unwrap(),
            fs::read(&mac.maker.launcher).unwrap()
        );
        assert_eq!(mac.names(), ["Todo.app"]);
    }

    #[test]
    fn what_others_put_there_stays() {
        let mac = mac();
        let theirs = mac.maker.folder.join("Todo.app");
        fs::create_dir_all(theirs.join("Contents")).unwrap();
        // The same App's, of another Hatch, under this one's id.
        let id = mac.maker.id(ORIGIN, "app1");
        let plist = info_plist(&app("app1", "Todo"), "app.hatch.desktop").replace(
            &standalone::bundle_id("app.hatch.desktop", ORIGIN, "app1"),
            &id,
        );
        fs::write(theirs.join("Contents/Info.plist"), plist).unwrap();
        assert!(!mac.maker.made(ORIGIN, "app1"));

        mac.maker.make(&app("app1", "Todo"), None).unwrap();
        mac.maker.make(&app("app2", "Todo"), None).unwrap();
        assert_eq!(mac.names(), ["Todo 2.app", "Todo 3.app", "Todo.app"]);
        // A link to one is not one.
        let link = mac.maker.folder.join("A.app");
        std::os::unix::fs::symlink(mac.maker.folder.join("Todo 2.app"), &link).unwrap();

        assert_eq!(mac.maker.remove(ORIGIN, "app1"), Ok(true));
        assert_eq!(mac.names(), ["A.app", "Todo 3.app", "Todo.app"]);
        assert_eq!(mac.maker.remove(ORIGIN, "app1"), Ok(true));
        assert!(mac.maker.made(ORIGIN, "app2"));
    }

    #[test]
    fn removing_one_ends_its_session_and_deletes_what_it_saved() {
        let mac = mac();
        mac.maker.make(&app("app1", "Todo"), None).unwrap();
        let id = mac.maker.id(ORIGIN, "app1");
        let other = mac.maker.id(ORIGIN, "app2");
        let library = &mac.maker.library;
        let saved = |id: &str| {
            [
                format!("Application Support/{id}/instances.json"),
                format!("WebKit/{id}/data"),
                format!("Caches/{id}/data"),
                format!("HTTPStorages/{id}/data"),
                format!("Preferences/{id}.plist"),
            ]
            .map(|file| library.join(file))
        };
        for id in [&id, &other, &mac.maker.owner] {
            for file in saved(id) {
                fs::create_dir_all(file.parent().unwrap()).unwrap();
                fs::write(file, "x").unwrap();
            }
        }
        assert_eq!(mac.maker.remove(ORIGIN, "app1"), Ok(true));
        assert_eq!(mac.sessions_ended(), 1);
        assert!(mac.names().is_empty());
        for file in saved(&id) {
            assert!(!file.exists(), "{}", file.display());
        }
        assert!(!library.join("WebKit").join(&id).exists());
        for file in saved(&other).iter().chain(&saved(&mac.maker.owner)) {
            assert!(file.exists(), "{}", file.display());
        }
        assert!(mac.maker.erase(&mac.maker.owner).is_err());
    }
}
