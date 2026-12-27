//! What the user downloads, as files: their names, and the way into the
//! Downloads folder. A download is written to a staging directory of the
//! host's first, and goes into the folder once it is whole, under a name
//! nothing else has.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use url::Url;

/// The longest file name the systems take, in bytes, with room for the
/// number of a second copy.
const LONGEST: usize = 240;
/// How many copies of one name the folder may hold.
const COPIES: u32 = 10_000;

/// Where downloads go.
#[derive(Debug, Clone)]
pub struct Folders {
    /// The user's Downloads folder.
    pub downloads: PathBuf,
    /// The host's own directory for files under way: emptied at launch.
    pub staging: PathBuf,
    /// And the one for files an App has the user share, which are deleted
    /// after a while, and at launch.
    pub shared: PathBuf,
}

/// Stops a download under way.
pub type Stop = Box<dyn FnOnce() + Send>;

/// A download under way: what fetches it writes `staged`, a file that does
/// not exist yet, and then says that it ended
/// ([`crate::host::Host::end_download`]).
#[derive(Debug)]
pub struct Download {
    pub(crate) id: u64,
    pub staged: PathBuf,
}

/// The name a file called `suggested` is saved under: its last component,
/// without what would hide the file or its real ending, or `download`.
pub fn file_name(suggested: &str) -> String {
    let last = suggested.rsplit(['/', '\\']).next().unwrap_or_default();
    let name: String = last.chars().filter(|c| !unseen(*c)).collect();
    let name = if cfg!(windows) {
        windows_name(&name)
    } else {
        name
    };
    let name = name.trim();
    if name.is_empty() || name.starts_with('.') {
        return "download".into();
    }
    shortened(name)
}

/// `name` as Windows takes it: a colon would name a stream of another file,
/// the system drops dots and spaces at the end, so the ending the user reads
/// would not be the file's, and some names are devices, whatever follows a
/// dot.
fn windows_name(name: &str) -> String {
    let name: String = name
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '|' | '?' | '*' => '_',
            c => c,
        })
        .collect();
    let name = name
        .trim_start()
        .trim_end_matches(|c: char| c == '.' || c.is_whitespace());
    let stem = name.split('.').next().unwrap_or_default().trim_end();
    let stem = stem.to_uppercase();
    let numbered = ["COM", "LPT"].iter().any(|device| {
        stem.strip_prefix(device).is_some_and(|n| {
            let mut n = n.chars();
            matches!(n.next(), Some('0'..='9' | '¹' | '²' | '³')) && n.next().is_none()
        })
    });
    if numbered || matches!(&*stem, "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$") {
        return format!("_{name}");
    }
    name.to_owned()
}

/// Control characters, and those that change the order the others show in
/// (`photo<RLO>gpj.exe` would read as `photoexe.jpg`).
pub(crate) fn unseen(c: char) -> bool {
    c.is_control()
        || matches!(c, '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

/// `name` within [`LONGEST`], its ending kept.
fn shortened(name: &str) -> String {
    if name.len() <= LONGEST {
        return name.to_owned();
    }
    let (stem, ending) = split(name);
    let ending = if ending.len() <= 32 { ending } else { "" };
    let mut end = (LONGEST - ending.len()).min(stem.len());
    while !stem.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}{ending}", &stem[..end])
}

/// A name's stem and its ending, dot included: `.tar.gz` is one, or the
/// second `notes.tar.gz` would unpack to a file of no known kind.
fn split(name: &str) -> (&str, &str) {
    let ending = |name: &str| name.rfind('.').filter(|at| *at > 0);
    let Some(at) = ending(name) else {
        return (name, "");
    };
    let tar = ending(&name[..at]).filter(|tar| name[*tar..at].eq_ignore_ascii_case(".tar"));
    name.split_at(tar.unwrap_or(at))
}

/// The name of the `n`th file called `name`: `report (2).pdf`.
fn numbered(name: &str, n: u32) -> String {
    if n < 2 {
        return name.to_owned();
    }
    let (stem, ending) = split(name);
    format!("{stem} ({n}){ending}")
}

/// Moves `staged` into `folder` as `name`, or as the first numbered copy of
/// it that is free: a file already there is never replaced, also by one that
/// appears meanwhile. `mark` gets the file (as a download, for the system)
/// before it has that name. It ends early once `goes_on` says no.
///
/// It is written there as a new file, never linked or moved from elsewhere,
/// and the folder is never listed: macOS lets an app create files in the
/// user's Downloads folder, but asks the user before it does either.
///
/// The copy is written under a hidden name of its own and gets `name` once
/// it is whole. Nothing is left of one that failed; what a run that stopped
/// left goes with [`stopped`].
pub fn place(
    staged: &Path,
    folder: &Path,
    name: &str,
    mark: impl Fn(&Path),
    goes_on: impl Fn() -> bool,
) -> io::Result<PathBuf> {
    fs::create_dir_all(folder)?;
    let mut source = While(fs::File::open(staged)?, goes_on);
    let partial = partial(staged, folder);
    let mut target = fs::File::create_new(&partial)?;
    let written = io::copy(&mut source, &mut target).and_then(|_| target.sync_all());
    drop(target);
    let placed = written.and_then(|()| {
        mark(&partial);
        match first_free(folder, name, |to| rename_new(&partial, to)) {
            Err(e) if e.kind() != io::ErrorKind::AlreadyExists => renamed(&partial, folder, name),
            placed => placed,
        }
    });
    let _ = fs::remove_file(&partial);
    let to = placed?;
    if let Err(e) = fs::remove_file(staged) {
        log::warn!("hatch: a downloaded file's staged copy stays: {e}");
    }
    Ok(to)
}

/// The hidden name in `folder` of the copy of `staged` under way.
fn partial(staged: &Path, folder: &Path) -> PathBuf {
    let own = staged.file_name().unwrap_or_default().to_string_lossy();
    folder.join(format!(".{own}.hatch-part"))
}

/// Deletes the staged files a run that stopped left. The copies of them that
/// may be in the Downloads folder, for the caller to delete: it may wait on
/// the user, whom the system can ask about that.
pub fn stopped(folders: &Folders) -> Vec<PathBuf> {
    let left = fs::read_dir(&folders.staging).into_iter().flatten();
    left.flatten()
        .map(|staged| {
            if let Err(e) = fs::remove_file(staged.path()) {
                log::warn!("hatch: an unfinished download stays: {e}");
            }
            partial(&staged.path(), &folders.downloads)
        })
        .collect()
}

/// Renames `from` to `to`, an [`io::ErrorKind::AlreadyExists`] if something
/// is there; any other error where the volume cannot do that.
#[cfg(target_os = "macos")]
fn rename_new(from: &Path, to: &Path) -> io::Result<()> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let from = CString::new(from.as_os_str().as_bytes())?;
    let to = CString::new(to.as_os_str().as_bytes())?;
    // SAFETY: two strings that end in a zero and live through the call.
    match unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_EXCL) } {
        0 => Ok(()),
        _ => Err(io::Error::last_os_error()),
    }
}

/// See the other one: a link takes no name that is taken, and the caller
/// deletes the first name.
#[cfg(not(target_os = "macos"))]
fn rename_new(from: &Path, to: &Path) -> io::Result<()> {
    fs::hard_link(from, to)
}

/// Puts the file at `name`, or at its first numbered copy that `put` does
/// not find taken.
fn first_free(
    folder: &Path,
    name: &str,
    put: impl Fn(&Path) -> io::Result<()>,
) -> io::Result<PathBuf> {
    for n in 1..=COPIES {
        let to = folder.join(numbered(name, n));
        match put(&to) {
            Ok(()) => return Ok(to),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e),
        }
    }
    Err(io::Error::new(
        io::ErrorKind::AlreadyExists,
        "too many files have this name",
    ))
}

/// Reads from the first for as long as the second says so.
struct While<R, F>(R, F);

impl<R: io::Read, F: Fn() -> bool> io::Read for While<R, F> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        if !(self.1)() {
            return Err(io::Error::other("it was stopped"));
        }
        self.0.read(buffer)
    }
}

/// Renames `whole` in its `folder`, where [`rename_new`] cannot. A rename
/// replaces what is there, so it goes over an empty file only this call can
/// have made.
fn renamed(whole: &Path, folder: &Path, name: &str) -> io::Result<PathBuf> {
    first_free(folder, name, |to| {
        fs::File::create_new(to)?;
        fs::rename(whole, to).inspect_err(|_| {
            let _ = fs::remove_file(to);
        })
    })
}

/// The address of a file `origin` serves to a signed-in user (`url.open`
/// with `download`): a file of a chat, or an App's archive. No other page of
/// the instance gets the session in a download.
pub fn instance_file(origin: &str, value: &str) -> Option<Url> {
    let url = Url::parse(value).ok()?;
    if url.origin().ascii_serialization() != origin
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    let segments: Vec<&str> = url.path_segments()?.collect();
    let id = |value: &str| {
        (1..=256).contains(&value.len())
            && value
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    };
    match segments.as_slice() {
        ["api", "agent", "attachments", of] | ["api", "app", of, "download"] if id(of) => {}
        _ => return None,
    }
    Some(url)
}

/// The file name a `content-disposition` header gives, if any.
pub fn disposition_name(header: &str) -> Option<String> {
    let mut plain = None;
    for parameter in parameters(header) {
        let Some((key, value)) = parameter.split_once('=') else {
            continue;
        };
        let value = value.trim();
        match key.trim().to_ascii_lowercase().as_str() {
            // RFC 5987: it goes before the plain one.
            "filename*" => {
                let mut parts = value.splitn(3, '\'');
                if let (Some(charset), Some(_), Some(encoded)) =
                    (parts.next(), parts.next(), parts.next())
                    && charset.eq_ignore_ascii_case("utf-8")
                {
                    return Some(percent_decoded(encoded));
                }
            }
            "filename" => {
                plain = Some(
                    match value
                        .strip_prefix('"')
                        .and_then(|rest| rest.strip_suffix('"'))
                    {
                        Some(quoted) => quoted.replace("\\\"", "\"").replace("\\\\", "\\"),
                        None => value.to_owned(),
                    },
                );
            }
            _ => {}
        }
    }
    plain
}

/// The parameters of a header, split at the semicolons outside quotes.
fn parameters(header: &str) -> Vec<&str> {
    let (mut parts, mut start, mut quoted, mut escaped) = (Vec::new(), 0, false, false);
    for (at, c) in header.char_indices() {
        match c {
            _ if escaped => escaped = false,
            '\\' if quoted => escaped = true,
            '"' => quoted = !quoted,
            ';' if !quoted => {
                parts.push(&header[start..at]);
                start = at + 1;
            }
            _ => {}
        }
    }
    parts.push(&header[start..]);
    parts
}

pub(crate) fn percent_decoded(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        let escape = (bytes[at] == b'%')
            .then(|| value.get(at + 1..at + 3))
            .flatten()
            .and_then(|hex| u8::from_str_radix(hex, 16).ok());
        out.push(escape.unwrap_or(bytes[at]));
        at += if escape.is_some() { 3 } else { 1 };
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn a_file_is_saved_under_a_plain_visible_name() {
        for (suggested, name) in [
            ("report.pdf", "report.pdf"),
            ("报告 2026.pdf", "报告 2026.pdf"),
            ("../../etc/passwd", "passwd"),
            ("C:\\temp\\a.txt", "a.txt"),
            (".zshrc", "download"),
            ("..", "download"),
            ("folder/", "download"),
            ("  ", "download"),
            ("a\nb\0.txt", "ab.txt"),
            ("photo\u{202e}gpj.exe", "photogpj.exe"),
        ] {
            assert_eq!(file_name(suggested), name, "{suggested:?}");
        }
        let long = file_name(&format!("{}.pdf", "文".repeat(200)));
        assert!(long.len() <= LONGEST && long.ends_with("文.pdf"), "{long}");
    }

    #[test]
    fn a_name_on_windows_is_a_file_of_its_own() {
        for (suggested, name) in [
            ("报告.pdf", "报告.pdf"),
            ("notes.txt:hidden.exe", "notes.txt_hidden.exe"),
            ("why?.pdf", "why_.pdf"),
            ("setup.exe. . ", "setup.exe"),
            ("nul.txt", "_nul.txt"),
            (" CON.csv", "_CON.csv"),
            ("COM1", "_COM1"),
            ("com10.csv", "com10.csv"),
            ("console.log", "console.log"),
            ("...", ""),
        ] {
            assert_eq!(windows_name(suggested), name, "{suggested:?}");
        }
    }

    #[test]
    fn a_file_already_there_is_never_replaced() {
        let root = tempfile::tempdir().unwrap();
        let folder = root.path().join("Downloads");
        let place_one = |text: &str| {
            let staged = root.path().join("staged");
            fs::write(&staged, text).unwrap();
            let marked = Cell::new(false);
            let placed = place(
                &staged,
                &folder,
                "report.pdf",
                |file| {
                    assert_eq!(fs::read(file).unwrap(), text.as_bytes());
                    let hidden = file.file_name().unwrap().to_str().unwrap();
                    assert!(hidden.starts_with('.'), "marked before it is there");
                    marked.set(true);
                },
                || true,
            )
            .unwrap();
            assert!(marked.get());
            assert!(!staged.exists());
            placed
        };
        assert_eq!(place_one("one"), folder.join("report.pdf"));
        assert_eq!(place_one("two"), folder.join("report (2).pdf"));
        assert_eq!(place_one("three"), folder.join("report (3).pdf"));
        assert_eq!(fs::read(folder.join("report.pdf")).unwrap(), b"one");
        assert_eq!(fs::read(folder.join("report (2).pdf")).unwrap(), b"two");
    }

    #[test]
    fn a_numbered_archive_keeps_its_whole_ending() {
        for (name, second) in [
            ("notes-v1.tar.gz", "notes-v1 (2).tar.gz"),
            ("notes.TAR.zst", "notes (2).TAR.zst"),
            ("notes.v1.gz", "notes.v1 (2).gz"),
            (".tar.gz", ".tar (2).gz"),
            ("notes", "notes (2)"),
        ] {
            assert_eq!(numbered(name, 2), second);
        }
    }

    /// The staged file is a pipe, so that the copy waits half way.
    #[cfg(unix)]
    #[test]
    fn a_copy_gets_its_name_once_it_is_whole() {
        use std::io::Write;
        let root = tempfile::tempdir().unwrap();
        let folder = root.path().join("Downloads");
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join("report.pdf"), "one").unwrap();
        let staged = root.path().join("staged");
        let made = std::process::Command::new("mkfifo").arg(&staged).status();
        assert!(made.unwrap().success());
        let copy = std::thread::spawn({
            let (staged, folder) = (staged.clone(), folder.clone());
            move || {
                place(
                    &staged,
                    &folder,
                    "report.pdf",
                    |file| {
                        assert_eq!(fs::read(file).unwrap(), b"half and half");
                        assert_eq!(file, folder.join(".staged.hatch-part"));
                        fs::write(file, "marked").unwrap();
                    },
                    || true,
                )
            }
        });
        let mut pipe = fs::OpenOptions::new().write(true).open(&staged).unwrap();
        pipe.write_all(b"half").unwrap();
        let names = || {
            let mut names: Vec<String> = fs::read_dir(&folder)
                .unwrap()
                .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                .collect();
            names.sort();
            names
        };
        let started = std::time::Instant::now();
        while names().len() < 2 && started.elapsed().as_secs() < 10 {
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        assert_eq!(names(), [".staged.hatch-part", "report.pdf"]);
        pipe.write_all(b" and half").unwrap();
        drop(pipe);
        assert_eq!(copy.join().unwrap().unwrap(), folder.join("report (2).pdf"));
        assert_eq!(names(), ["report (2).pdf", "report.pdf"]);
        assert_eq!(fs::read(folder.join("report.pdf")).unwrap(), b"one");
        assert_eq!(fs::read(folder.join("report (2).pdf")).unwrap(), b"marked");
    }

    /// macOS asks the user before an app reads the Downloads folder, or
    /// links a file into it, and lets it create one: here the folder cannot
    /// be read, and what is there is another file than the staged one.
    #[cfg(unix)]
    #[test]
    fn a_file_goes_into_a_folder_that_is_only_written_to() {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        let root = tempfile::tempdir().unwrap();
        let folder = root.path().join("Downloads");
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join("a.txt"), "one").unwrap();
        let staged = root.path().join("staged");
        fs::write(&staged, "two").unwrap();
        fs::set_permissions(&folder, fs::Permissions::from_mode(0o300)).unwrap();
        let own = fs::metadata(&staged).unwrap().ino();
        let placed = place(&staged, &folder, "a.txt", |_| {}, || true);
        fs::set_permissions(&folder, fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(placed.unwrap(), folder.join("a (2).txt"));
        assert_ne!(fs::metadata(folder.join("a (2).txt")).unwrap().ino(), own);
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 2);
        assert_eq!(fs::read(folder.join("a (2).txt")).unwrap(), b"two");
    }

    #[test]
    fn what_a_stopped_run_left_is_known_by_name() {
        let root = tempfile::tempdir().unwrap();
        let folders = Folders {
            downloads: root.path().join("Downloads"),
            staging: root.path().join("staging"),
            shared: root.path().join("shared"),
        };
        assert_eq!(stopped(&folders), [""; 0].map(PathBuf::from));
        for dir in [&folders.downloads, &folders.staging] {
            fs::create_dir(dir).unwrap();
        }
        let staged = folders.staging.join("1-ab");
        fs::write(&staged, "whole").unwrap();
        // The run stops as it marks the copy.
        let stops = std::panic::AssertUnwindSafe(|| {
            place(&staged, &folders.downloads, "a.txt", |_| panic!(), || true)
        });
        assert!(std::panic::catch_unwind(stops).is_err());
        let left = stopped(&folders);
        assert_eq!(left, [folders.downloads.join(".1-ab.hatch-part")]);
        assert!(left[0].exists() && !staged.exists());
    }

    #[test]
    fn a_volume_without_links_keeps_what_is_there_too() {
        let root = tempfile::tempdir().unwrap();
        let whole = root.path().join("whole");
        fs::write(&whole, "new").unwrap();
        fs::write(root.path().join("a.txt"), "old").unwrap();
        let placed = renamed(&whole, root.path(), "a.txt").unwrap();
        assert_eq!(placed, root.path().join("a (2).txt"));
        assert_eq!(fs::read(placed).unwrap(), b"new");
        assert_eq!(fs::read(root.path().join("a.txt")).unwrap(), b"old");
        assert!(!whole.exists());
    }

    #[test]
    fn a_copy_that_is_stopped_leaves_nothing() {
        let root = tempfile::tempdir().unwrap();
        let folder = root.path().join("Downloads");
        fs::create_dir(&folder).unwrap();
        let staged = root.path().join("staged");
        fs::write(&staged, vec![7; 1 << 20]).unwrap();
        let reads = Cell::new(0);
        let goes_on = || reads.replace(reads.get() + 1) < 3;
        place(&staged, &folder, "a.bin", |_| {}, goes_on).unwrap_err();
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 0);
    }

    #[test]
    fn only_a_file_of_the_instance_is_downloaded_with_the_session() {
        let origin = "https://a.example.com";
        for fine in [
            "https://a.example.com/api/agent/attachments/at_1",
            "https://a.example.com/api/app/app_1/download?mode=repo",
        ] {
            assert!(instance_file(origin, fine).is_some(), "{fine}");
        }
        for not in [
            "https://b.example.com/api/agent/attachments/at_1",
            "http://a.example.com/api/agent/attachments/at_1",
            "https://u:p@a.example.com/api/agent/attachments/at_1",
            "https://a.example.com/api/auth/handoffs/x",
            "https://a.example.com/api/app/app_1/download/../../../auth/x",
            "https://a.example.com/api/app/a%2f..%2fb/download",
            "https://a.example.com/settings",
            "file:///etc/passwd",
        ] {
            assert!(instance_file(origin, not).is_none(), "{not}");
        }
    }

    #[test]
    fn the_header_names_the_file() {
        for (header, name) in [
            (
                "attachment; filename*=UTF-8''%E6%8A%A5%E5%91%8A%20a%27b.pdf",
                Some("报告 a'b.pdf"),
            ),
            ("attachment; filename=\"a; b.zip\"", Some("a; b.zip")),
            (
                "attachment; filename=\"old.txt\"; filename*=utf-8'en'new.txt",
                Some("new.txt"),
            ),
            ("attachment; FileName=plain.txt", Some("plain.txt")),
            ("attachment", None),
        ] {
            assert_eq!(disposition_name(header).as_deref(), name, "{header}");
        }
    }
}
