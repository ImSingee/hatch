//! Makes the applications of one App ([`hatch_desktop_core::applications`]):
//! a bundle with the launcher this app itself starts with, signed for this
//! Mac alone, in the user's Applications folder. Nothing lists them: an
//! application is found by its bundle id, there and wherever else the system
//! knows it, so the user may rename and move it.

use super::macos::own_bundle;
use super::macos_icon;
use crate::END_SESSION;
use crate::paths::Paths;
use hatch_desktop_core::applications::{
    APP_NAME, Applications, EXECUTABLE, ICON, OWNER, Trouble, info_plist, name_of,
};
use hatch_desktop_core::menu_bar::claimed;
use hatch_desktop_core::standalone::{self, StandaloneApp};
use nsh_platform_macos::objc2::msg_send;
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2_app_kit::{NSRunningApplication, NSWorkspace};
use nsh_platform_macos::objc2_foundation::{NSBundle, NSDictionary, NSString, NSURL};
use std::fs;
use std::io::{self, Read};
use std::os::unix::fs::{MetadataExt, PermissionsExt};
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
/// In it, the application whose place the new one takes, under its own name.
const ASIDE: &str = "before";

/// `None` for a copy without a launcher of this kind, or that no
/// application would find again: one the system runs from a place of its own
/// (App Translocation), or with another profile's data.
pub fn applications(paths: &Paths) -> Option<Arc<dyn Applications>> {
    if !own_bundle(paths)?.join(LIBRARY).is_file() {
        return None;
    }
    let home = std::env::home_dir()?;
    Some(Arc::new(Maker {
        owner: paths.id(),
        launcher: PathBuf::from(NSBundle::mainBundle().executablePath()?.to_string()),
        folder: home.join("Applications"),
        library: home.join("Library"),
        system: System { known, register },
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
    system: System,
}

/// The system's list of applications, which is one for the whole Mac: a test
/// has its own.
struct System {
    /// Where the applications with a bundle id are.
    known: fn(&str) -> Vec<PathBuf>,
    register: fn(&Path),
}

impl Applications for Maker {
    fn made(&self, origin: &str, id: &str) -> bool {
        !self.found(&self.id(origin, id)).is_empty()
    }

    fn make(&self, app: &StandaloneApp, icon: Option<&[u8]>) -> Result<(), Trouble> {
        let id = self.id(&app.origin, &app.id);
        let plist = info_plist(app, &self.owner);
        let icon = macos_icon::icon(app, icon)?;
        self.sweep(&id);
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
        // Held until it is gone: what nobody holds was left behind.
        let _held = hold(staging.path())?;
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
        let mut aside = None;
        if let Some((before, name)) = before
            .as_deref()
            .and_then(|it| it.file_name().map(|n| (it, n)))
        {
            // Under its own name, by which a later sweep puts it back.
            let there = staging.path().join(ASIDE);
            fs::create_dir(&there)?;
            fs::rename(before, there.join(name))?;
            aside = Some((there.join(name), before));
        }
        if let Err(why) = fs::rename(&made, &place) {
            if let Some((aside, before)) = aside {
                let _ = fs::rename(aside, before);
            }
            return Err(why.into());
        }
        (self.system.register)(&place);
        log::info!("hatch: made {}", place.display());
        Ok(())
    }

    fn has_menu_bar_item(&self, origin: &str, id: &str) -> bool {
        // Its data directory (`Paths::of`), made or not.
        let data = self.library.join("Application Support");
        claimed(&data.join(self.id(origin, id)))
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
        let mut left = None;
        let mut deleted = false;
        for app in &found {
            match fs::remove_dir_all(app) {
                Err(why) if why.kind() != io::ErrorKind::NotFound => {
                    log::warn!("hatch: {} was not deleted: {why}", app.display());
                    left = Some(why);
                }
                _ => deleted = true,
            }
        }
        match left {
            // Another copy that stays does not undo what was done: the user
            // still hears of the session.
            Some(why) if !deleted => Err(why.into()),
            _ => {
                log::info!("hatch: removed the application {id}");
                Ok(ended)
            }
        }
    }
}

impl Maker {
    fn id(&self, origin: &str, id: &str) -> String {
        standalone::bundle_id(&self.owner, origin, id)
    }

    /// Clears away what a Hatch that ended while it made an application left
    /// behind: an application that was aside goes back where nothing took
    /// its place. What another Hatch works on now stays.
    fn sweep(&self, id: &str) {
        let staging = |path: &Path| {
            path.file_name()
                .is_some_and(|name| name.to_string_lossy().starts_with(STAGING))
        };
        let mut left: Vec<PathBuf> = entries(&self.folder).filter(|path| staging(path)).collect();
        // The user may have moved the application elsewhere.
        for app in (self.system.known)(id) {
            let folder = app.parent().into_iter().flat_map(entries);
            left.extend(folder.filter(|path| staging(path)));
            left.extend(
                app.ancestors()
                    .find(|path| staging(path))
                    .map(Path::to_owned),
            );
        }
        left.sort();
        left.dedup();
        for staging in left {
            let Ok(_held) = hold(&staging) else { continue };
            if let Err(why) = self.clear(&staging) {
                log::warn!("hatch: {} stays: {why}", staging.display());
            }
        }
    }

    fn clear(&self, staging: &Path) -> io::Result<()> {
        for aside in entries(&staging.join(ASIDE)) {
            // Another Hatch puts back its own.
            let id = text(&aside, "CFBundleIdentifier").unwrap_or_default();
            if standalone::owner_of(&id) != Some(self.owner.as_str()) {
                return Ok(());
            }
            if !self.found(&id).is_empty() {
                continue;
            }
            let (Some(folder), Some(name)) = (staging.parent(), aside.file_stem()) else {
                return Ok(());
            };
            let place = free_place(folder, &name.to_string_lossy(), None);
            fs::rename(&aside, &place)?;
            (self.system.register)(&place);
            log::info!("hatch: put {} back", place.display());
        }
        fs::remove_dir_all(staging)
    }

    /// Where the application `id` is, those in the folder first, each once;
    /// none in the Trash.
    fn found(&self, id: &str) -> Vec<PathBuf> {
        let mut places: Vec<PathBuf> = entries(&self.folder)
            .filter(|path| path.extension().is_some_and(|e| e == "app"))
            .collect();
        places.sort();
        places.extend((self.system.known)(id));
        // The system may write a path otherwise than the folder does: with
        // its accents apart, or past a link.
        let mut seen = Vec::new();
        places.retain(|path| {
            let Some(file) = file_of(path) else {
                return false;
            };
            if seen.contains(&file) || !self.is_ours(path, id) {
                return false;
            }
            seen.push(file);
            true
        });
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
            Ok(status) => Err(Trouble::Unsigned(status.to_string())),
            Err(why) => Err(Trouble::Unsigned(why.to_string())),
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
    // The same file under another case is `before` too.
    let before = before.and_then(file_of);
    let free = |path: &Path| match file_of(path) {
        None => true,
        there => there == before,
    };
    let first = folder.join(format!("{name}.app"));
    if free(&first) {
        return first;
    }
    (2..)
        .map(|n: u32| folder.join(format!("{name} {n}.app")))
        .find(|path| free(path))
        .expect("numbers do not end")
}

/// What is in `folder`; nothing when it cannot be read.
fn entries(folder: &Path) -> impl Iterator<Item = PathBuf> + use<> {
    let entries = fs::read_dir(folder).into_iter().flatten().flatten();
    entries.map(|entry| entry.path())
}

/// Which file is at `path`, however the path is written; a link is itself.
fn file_of(path: &Path) -> Option<(u64, u64)> {
    let file = fs::symlink_metadata(path).ok()?;
    Some((file.dev(), file.ino()))
}

/// Holds a staging directory until it is dropped; an error while another
/// process does.
fn hold(staging: &Path) -> io::Result<fs::File> {
    let directory = fs::File::open(staging)?;
    directory.try_lock()?;
    Ok(directory)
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

/// Whether `app` is as it was signed. A color or a hidden ending the user
/// gave it in the Finder, which `--strict` alone refuses, changes nothing in
/// it.
fn verified(app: &Path) -> bool {
    let mut verify = Command::new("/usr/bin/codesign");
    verify.args(["--verify", "--strict=symlinks"]).arg(app);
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
    let program = app.join("Contents/MacOS").join(EXECUTABLE);
    if !written_here(app, &program) {
        log::warn!("hatch: {} came from elsewhere", app.display());
        return false;
    }
    let mut end = Command::new(program);
    end.env(END_SESSION, "1");
    match run(&mut end, ENDING) {
        Ok(status) => status.success(),
        Err(why) => {
            log::warn!("hatch: {} did not run: {why}", app.display());
            false
        }
    }
}

/// Whether `app` and its `program` were written on this Mac, not downloaded:
/// anything may name itself an application of this Hatch. The system would
/// stop most such programs, with a warning about something the user only
/// wants to remove.
fn written_here(app: &Path, program: &Path) -> bool {
    let quarantined = |path: &Path| {
        let mut read = Command::new("/usr/bin/xattr");
        read.args(["-p", "com.apple.quarantine"])
            .arg(path)
            .stderr(Stdio::null());
        // Also when it cannot tell.
        !run(&mut read, TOOL).is_ok_and(|status| status.code() == Some(1))
    };
    fs::symlink_metadata(program).is_ok_and(|it| it.is_file())
        && !quarantined(app)
        && !quarantined(program)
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

/// Where the system knows applications with the bundle id `id`.
fn known(id: &str) -> Vec<PathBuf> {
    NSWorkspace::sharedWorkspace()
        .URLsForApplicationsWithBundleIdentifier(&NSString::from_str(id))
        .iter()
        .filter_map(|url| url.path())
        .map(|path| PathBuf::from(path.to_string()))
        .collect()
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

    thread_local! {
        /// What the system answers the next time it is asked.
        static KNOWN: std::cell::Cell<Vec<PathBuf>> = const { std::cell::Cell::new(Vec::new()) };
    }

    struct Mac {
        maker: Maker,
        dir: tempfile::TempDir,
    }

    /// A Mac of its own, whose Hatch starts with a script that notes each
    /// session it is asked to end.
    fn mac() -> Mac {
        let dir = tempfile::tempdir().unwrap();
        let mac = Mac {
            maker: Maker {
                owner: "app.hatch.desktop.next.test".into(),
                launcher: dir.path().join("launcher"),
                folder: dir.path().join("Applications"),
                library: dir.path().join("Library"),
                system: System {
                    known: |_| KNOWN.take(),
                    register: |_| {},
                },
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

        // Nor for a color the user gave it in the Finder.
        let mut color = Command::new("/usr/bin/xattr");
        color
            .args(["-wx", "com.apple.FinderInfo"])
            .arg(format!("{:0>20}{:0<44}", "4", ""))
            .arg(&place);
        assert!(run(&mut color, TOOL).unwrap().success());
        mac.maker.make(&app("app1", "Todo"), None).unwrap();
        assert_eq!(modified(&place), first);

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
        mac.maker
            .make(&app("app1", "tasks"), Some(&picture))
            .unwrap();
        assert_eq!(mac.names(), ["tasks.app"]);
        mac.maker
            .make(&app("app1", "Tasks"), Some(&picture))
            .unwrap();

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

    /// The system writes a name with its accents apart, and knows a folder
    /// past a link: that is the same application still.
    #[test]
    fn one_known_by_another_path_is_removed_once() {
        let mac = mac();
        let folder = mac.maker.folder.clone();
        let real = mac.dir.path().join("Real");
        fs::create_dir(&real).unwrap();
        std::os::unix::fs::symlink(&real, &folder).unwrap();
        let known = || KNOWN.set(vec![folder.join("Cafe\u{301}.app"), real.join("Café.app")]);
        mac.maker.make(&app("app1", "Café"), None).unwrap();
        known();
        assert_eq!(mac.maker.found(&mac.maker.id(ORIGIN, "app1")).len(), 1);
        // Its session cannot end: that is what the user hears.
        let place = folder.join("Café.app");
        fs::write(place.join("Contents/MacOS/launcher"), "#!/bin/sh\nexit 1\n").unwrap();
        known();
        assert_eq!(mac.maker.remove(ORIGIN, "app1"), Ok(false));
        assert!(mac.names().is_empty());
    }

    #[test]
    fn a_copy_that_stays_hides_nothing_of_what_was_done() {
        let mac = mac();
        mac.maker.make(&app("app1", "Todo"), None).unwrap();
        let place = mac.maker.folder.join("Todo.app");
        let elsewhere = mac.dir.path().join("Elsewhere");
        let copy = elsewhere.join("Todo.app");
        fs::create_dir(&elsewhere).unwrap();
        let mut copying = Command::new("/bin/cp");
        copying.arg("-R").arg(&place).arg(&copy);
        assert!(run(&mut copying, TOOL).unwrap().success());
        let may_write = |mode| {
            fs::set_permissions(&elsewhere, fs::Permissions::from_mode(mode)).unwrap();
        };
        may_write(0o555);
        KNOWN.set(vec![copy.clone()]);
        assert_eq!(mac.maker.remove(ORIGIN, "app1"), Ok(true));
        assert!(!place.exists());
        may_write(0o755);
        assert!(copy.exists());
    }

    /// Hatch ended while it made one again: at the worst moment, with the
    /// one before in the hidden directory.
    #[test]
    fn what_an_unfinished_making_left_is_put_back_or_goes() {
        let mac = mac();
        mac.maker.make(&app("app1", "Todo"), None).unwrap();
        let folder = &mac.maker.folder;
        let left = folder.join(format!("{STAGING}left"));
        fs::create_dir_all(left.join(ASIDE)).unwrap();
        fs::create_dir(left.join("made.app")).unwrap();
        fs::rename(folder.join("Todo.app"), left.join(ASIDE).join("Mine.app")).unwrap();
        let under_way = folder.join(format!("{STAGING}now"));
        fs::create_dir(&under_way).unwrap();
        let held = hold(&under_way).unwrap();
        assert!(!mac.maker.made(ORIGIN, "app1"));

        mac.maker.make(&app("app1", "Todo"), None).unwrap();
        let now = under_way.file_name().unwrap().to_str().unwrap();
        assert_eq!(mac.names(), [now, "Mine.app"]);
        assert_eq!(mac.sessions_ended(), 0);
        drop(held);
        mac.maker.make(&app("app2", "Other"), None).unwrap();
        assert_eq!(mac.names(), ["Mine.app", "Other.app"]);
    }

    /// Asked of the check alone: running one shows the system's warning on
    /// the screen.
    #[test]
    fn a_downloaded_program_was_not_written_here() {
        let mac = mac();
        mac.maker.make(&app("app1", "Todo"), None).unwrap();
        let place = mac.maker.folder.join("Todo.app");
        let program = place.join("Contents/MacOS").join(EXECUTABLE);
        let mark = |path: &Path, how: &[&str]| {
            let mut mark = Command::new("/usr/bin/xattr");
            mark.args(how).arg(path);
            assert!(run(&mut mark, TOOL).unwrap().success());
        };
        assert!(written_here(&place, &program));
        for path in [&place, &program] {
            mark(path, &["-w", "com.apple.quarantine", "0083;0;Test;"]);
            assert!(!written_here(&place, &program));
            mark(path, &["-d", "com.apple.quarantine"]);
        }
        assert!(written_here(&place, &program));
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
        // Its data is where it says that it has its App's menu bar item.
        assert!(!mac.maker.has_menu_bar_item(ORIGIN, "app1"));
        let data = library.join("Application Support").join(&id);
        let held = hatch_desktop_core::menu_bar::claim(&data).unwrap();
        assert!(mac.maker.has_menu_bar_item(ORIGIN, "app1"));
        assert!(!mac.maker.has_menu_bar_item(ORIGIN, "app2"));
        drop(held);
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
