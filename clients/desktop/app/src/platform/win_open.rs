//! Addresses the host hands to Windows. `ShellExecuteW` opens far more than
//! links: files, programs and the shell's own places. What asks may be a web
//! App's page, so only an address another app registered to take goes there.

use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
use windows::core::{HSTRING, PCWSTR, w};
use windows_registry::CLASSES_ROOT;

/// Schemes no page may use though something takes them: the system's own,
/// with those Chromium refuses (`kDeniedSchemes`). Every `ms-` one is too.
const DENIED: [&str; 20] = [
    "afp",
    "applescript",
    "data",
    "disk",
    "disks",
    "file",
    "hcp",
    "ie.http",
    "javascript",
    "mk",
    "nntp",
    "res",
    "search",
    "search-ms",
    "shell",
    "vbscript",
    "view-source",
    "vnd.ms.radio",
    "about",
    "blob",
];

/// Hands `url` to the app that takes it; whether one started.
pub fn open_url(url: &str) -> bool {
    let Some(url) = openable(url) else {
        log::warn!("hatch: an address was not opened: Windows has no app for its scheme");
        return false;
    };
    // SAFETY: plain call with strings that live through it.
    let result = unsafe {
        ShellExecuteW(
            None,
            w!("open"),
            &HSTRING::from(url),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    // Above 32: it started.
    result.0 as isize > 32
}

/// `url` as the system may have it, or `None` when it must not.
pub(super) fn openable(url: &str) -> Option<String> {
    let scheme = url.split_once(':')?.0.to_ascii_lowercase();
    match scheme.as_str() {
        "http" | "https" => return Some(url.to_owned()),
        "mailto" | "tel" => {}
        other if is_apps(other) => {}
        _ => return None,
    }
    Some(escaped(url))
}

/// Whether another app registered `scheme` for its links.
fn is_apps(scheme: &str) -> bool {
    // One letter is a drive's.
    scheme.len() > 1
        && scheme
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"+-.".contains(&b))
        && !scheme.starts_with("ms-")
        && !DENIED.contains(&scheme)
        && CLASSES_ROOT
            .open(scheme)
            .and_then(|class| class.get_type("URL Protocol"))
            .is_ok()
}

/// The address becomes a part of the other app's command line: what could
/// end the argument there is escaped, as Chromium does.
fn escaped(url: &str) -> String {
    let bytes = url.as_bytes();
    let mut out = String::with_capacity(url.len());
    for (at, &b) in bytes.iter().enumerate() {
        let escape = |b: Option<&u8>| b.is_some_and(u8::is_ascii_hexdigit);
        let stays = b.is_ascii_alphanumeric()
            || b"-_.!~*'();/?:@&=+$,#[]".contains(&b)
            || b == b'%' && escape(bytes.get(at + 1)) && escape(bytes.get(at + 2));
        if stays {
            out.push(char::from(b));
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use windows_registry::CURRENT_USER;

    /// A scheme an app registered for this user, until it is dropped.
    pub struct Scheme(pub String);

    impl Scheme {
        pub fn new(name: &str) -> Self {
            let scheme = Self(format!("hatch-test-{name}-{}", std::process::id()));
            let class = CURRENT_USER.create(scheme.key()).unwrap();
            class.set_string("URL Protocol", "").unwrap();
            scheme
        }
        fn key(&self) -> String {
            format!(r"Software\Classes\{}", self.0)
        }
    }

    impl Drop for Scheme {
        fn drop(&mut self) {
            let _ = CURRENT_USER.remove_tree(self.key());
        }
    }

    #[test]
    fn only_links_another_app_takes_go_to_the_system() {
        for url in [
            r"shell:System\calc.exe",
            r"SHELL:AppsFolder\x",
            "search-ms:query=x",
            "ms-msdt:/id",
            "ms-settings:",
            r"c:\windows\system32\calc.exe",
            "file:///C:/Windows/System32/calc.exe",
            // A class of files, no scheme.
            "txtfile:x",
            "hatch-test-unknown:x",
            r"\\server\share\x.exe",
            "calc.exe",
        ] {
            assert_eq!(openable(url), None, "{url}");
        }
        let taken = Scheme::new("open");
        let link = format!("{}:a?b=%20c\" --run \u{fc}%", taken.0);
        let safe = format!("{}:a?b=%20c%22%20--run%20%C3%BC%25", taken.0);
        assert_eq!(openable(&link), Some(safe));
        for url in ["https://a.example.com/?q=x#y", "mailto:a@example.com"] {
            assert_eq!(openable(url).as_deref(), Some(url));
        }
    }
}
