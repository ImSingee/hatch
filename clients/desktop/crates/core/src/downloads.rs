//! What the user downloads, as files: their names, and the way into the
//! Downloads folder. A download is written to a staging directory of the
//! host's first, so the folder never holds half a file, and moves out of it
//! under a name nothing else has.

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
}

/// The name a file called `suggested` is saved under: its last component,
/// without what would hide the file or its real ending, or `download`.
pub fn file_name(suggested: &str) -> String {
    let last = suggested.rsplit(['/', '\\']).next().unwrap_or_default();
    let name: String = last.chars().filter(|c| !unseen(*c)).collect();
    let name = name.trim();
    if name.is_empty() || name.starts_with('.') {
        return "download".into();
    }
    shortened(name)
}

/// Control characters, and those that change the order the others show in
/// (`photo<RLO>gpj.exe` would read as `photoexe.jpg`).
fn unseen(c: char) -> bool {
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

/// A name's stem and its ending, dot included.
fn split(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(at) if at > 0 => name.split_at(at),
        _ => (name, ""),
    }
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
/// appears meanwhile.
pub fn place(staged: &Path, folder: &Path, name: &str) -> io::Result<PathBuf> {
    fs::create_dir_all(folder)?;
    for n in 1..=COPIES {
        let to = folder.join(numbered(name, n));
        match fs::hard_link(staged, &to) {
            Ok(()) => {}
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            // Another volume, or one without links.
            Err(_) => match copy(staged, &to) {
                Ok(()) => {}
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e),
            },
        }
        if let Err(e) = fs::remove_file(staged) {
            log::warn!("hatch: a downloaded file's staged copy stays: {e}");
        }
        return Ok(to);
    }
    Err(io::Error::new(
        io::ErrorKind::AlreadyExists,
        "too many files have this name",
    ))
}

/// Copies `from` to `to`, which must not exist; nothing is left of a copy
/// that failed.
fn copy(from: &Path, to: &Path) -> io::Result<()> {
    let mut source = fs::File::open(from)?;
    let mut target = fs::File::create_new(to)?;
    let copied = io::copy(&mut source, &mut target).and_then(|_| target.sync_all());
    drop(target);
    if copied.is_err() {
        let _ = fs::remove_file(to);
    }
    copied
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

fn percent_decoded(value: &str) -> String {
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
    fn a_file_already_there_is_never_replaced() {
        let root = tempfile::tempdir().unwrap();
        let folder = root.path().join("Downloads");
        let place_one = |text: &str| {
            let staged = root.path().join("staged");
            fs::write(&staged, text).unwrap();
            let placed = place(&staged, &folder, "report.pdf").unwrap();
            assert!(!staged.exists());
            placed
        };
        assert_eq!(place_one("one"), folder.join("report.pdf"));
        assert_eq!(place_one("two"), folder.join("report (2).pdf"));
        assert_eq!(place_one("three"), folder.join("report (3).pdf"));
        assert_eq!(fs::read(folder.join("report.pdf")).unwrap(), b"one");
        assert_eq!(fs::read(folder.join("report (2).pdf")).unwrap(), b"two");
        // Also where the volume takes no link.
        let staged = root.path().join("staged");
        fs::write(&staged, "four").unwrap();
        let taken = copy(&staged, &folder.join("report.pdf")).unwrap_err();
        assert_eq!(taken.kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(fs::read(folder.join("report.pdf")).unwrap(), b"one");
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
