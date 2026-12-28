//! What Hatch makes an application of one App from ([`crate::standalone`]):
//! its name, its `Info.plist` and its icon file. The platform layer puts them
//! together ([`Applications`]).
//!
//! macOS knows an application without a developer's signature by the digest
//! of what is in it: Keychain access and the permission to notify hold for
//! that one. So nothing here changes from one making to the next unless the
//! App did: no time, no version of Hatch or of the App.

use crate::downloads::unseen;
use crate::instance::Instances;
use crate::standalone::StandaloneApp;
use crate::store::InstanceStore;
use std::time::{Duration, Instant};

/// Raised when what Hatch makes changes, so that making an application again
/// replaces one of the form before.
const FORM: u32 = 1;
/// The longest name an application's file gets, in bytes.
const LONGEST: usize = 120;

/// The names inside an application.
pub const EXECUTABLE: &str = "launcher";
pub const ICON: &str = "App.icns";

/// The `Info.plist` keys that say what an application is of; the launcher
/// (`macos/launcher`) reads the first.
pub const OWNER: &str = "HatchOwner";
pub const ORIGIN: &str = "HatchOrigin";
pub const APP_ID: &str = "HatchAppId";
pub const APP_SLUG: &str = "HatchAppSlug";
pub const APP_NAME: &str = "HatchAppName";

/// Why the platform did not do what was asked of an application.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Trouble {
    /// It runs, and did not quit when asked.
    Running,
    /// The user may not write where it goes.
    NotWritable(String),
    /// The system did not sign it.
    Unsigned(String),
    Failed(String),
}

impl From<String> for Trouble {
    fn from(why: String) -> Self {
        Self::Failed(why)
    }
}

impl From<std::io::Error> for Trouble {
    fn from(why: std::io::Error) -> Self {
        use std::io::ErrorKind::{PermissionDenied, ReadOnlyFilesystem};
        match why.kind() {
            PermissionDenied | ReadOnlyFilesystem => Self::NotWritable(why.to_string()),
            _ => Self::Failed(why.to_string()),
        }
    }
}

/// The applications on this computer that belong to this Hatch. The host asks
/// one thing at a time, on a thread that may wait.
pub trait Applications: Send + Sync + 'static {
    /// Whether App `id` of `origin` has one.
    fn made(&self, origin: &str, id: &str) -> bool;
    /// Makes `app`'s, in the place of the one it has, with `icon` (PNG, JPEG
    /// or WebP) or, without one, its monogram.
    fn make(&self, app: &StandaloneApp, icon: Option<&[u8]>) -> Result<(), Trouble>;
    /// Opens it; whether there is one that opens.
    fn open(&self, origin: &str, id: &str) -> bool;
    /// Ends its session, and deletes it with its data. Whether the session
    /// is gone from this computer: where it is not, the instance still
    /// takes it.
    fn remove(&self, origin: &str, id: &str) -> Result<bool, Trouble>;
    /// Whether it runs and has the App's item in the menu bar
    /// ([`crate::menu_bar::claimed`]).
    fn has_menu_bar_item(&self, origin: &str, id: &str) -> bool;
}

/// Ends the session an application has with `origin`, in that application's
/// own process: nobody else reads its Keychain items, and revoking the session
/// takes its token. As when the instance ended it, what the App saved stays
/// for the next sign-in of the same user. An error where a token may be left in the credential
/// store; nothing changed when that is the session, which could not be read.
/// `deadline` is for all the instance is asked.
pub async fn end_session(
    store: &mut InstanceStore,
    instances: &Instances,
    origin: &str,
    deadline: Duration,
) -> Result<(), String> {
    let until = Instant::now() + deadline;
    let left = || until.saturating_duration_since(Instant::now());
    if let Some(token) = store.any_token(origin) {
        if !instances.revoke(origin, &token, left()).await {
            log::warn!("hatch: {origin} did not revoke the session");
        }
        store.expire(origin, &token);
    } else if store.session_read(origin).is_some() {
        return Err("the credential store did not give the session".into());
    }
    // The user signed out, and the application stopped before the instance
    // was asked.
    for (unrevoked, read) in store.unrevoked() {
        if let Some(token) = read.run()
            && !instances.revoke(unrevoked.origin(), &token, left()).await
        {
            log::warn!("hatch: {origin} did not revoke the session signed out of");
        }
        store.finish_revoke(&unrevoked);
    }
    // Also what an earlier sign-in or its end left there.
    if store.delete_all_unused() {
        Ok(())
    } else {
        Err("the credential store may still have a token".into())
    }
}

/// The name of `app`'s application, as a file (without `.app`) and to the
/// user.
pub fn name_of(app: &StandaloneApp) -> String {
    let clean = |name: &str| {
        let name: String = name
            .chars()
            .filter(|c| !unseen(*c))
            // A path's separator, and the one the Finder shows as such.
            .map(|c| if matches!(c, '/' | ':') { '-' } else { c })
            .collect();
        let mut name = name.trim().trim_start_matches('.').trim_start();
        while name.len() > LONGEST {
            let last = name.char_indices().next_back().map_or(0, |(at, _)| at);
            name = name[..last].trim_end();
        }
        name.to_owned()
    };
    match clean(&app.name) {
        name if name.is_empty() => app.slug.clone(),
        name => name,
    }
}

/// The `Info.plist` of the application of `app`, for the Hatch with the
/// bundle id `owner`. It names no scheme and no kind of file: links go to
/// Hatch, which hands over what belongs here.
pub fn info_plist(app: &StandaloneApp, owner: &str) -> String {
    let name = name_of(app);
    let id = app.bundle_id(owner);
    let form = FORM.to_string();
    let texts = [
        ("CFBundleDevelopmentRegion", "en"),
        ("CFBundleDisplayName", &name),
        ("CFBundleExecutable", EXECUTABLE),
        ("CFBundleIconFile", ICON),
        ("CFBundleIdentifier", &id),
        ("CFBundleInfoDictionaryVersion", "6.0"),
        ("CFBundleName", &name),
        ("CFBundlePackageType", "APPL"),
        ("CFBundleShortVersionString", &form),
        ("CFBundleVersion", &form),
        (APP_ID, &app.id),
        (APP_NAME, &app.name),
        (APP_SLUG, &app.slug),
        (ORIGIN, &app.origin),
        (OWNER, owner),
        ("LSMinimumSystemVersion", "13.0"),
        (
            "NSDownloadsFolderUsageDescription",
            "The files you download are saved to your Downloads folder.",
        ),
        ("NSPrincipalClass", "NSApplication"),
    ];
    let mut plist = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
         <!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \
         \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n\
         <plist version=\"1.0\">\n<dict>\n",
    );
    for (key, value) in texts {
        plist.push_str(&format!(
            "  <key>{key}</key><string>{}</string>\n",
            escaped(value)
        ));
    }
    plist.push_str("  <key>NSHighResolutionCapable</key><true/>\n</dict>\n</plist>\n");
    plist
}

/// `text` inside an XML element, without the characters XML has no way to
/// write.
fn escaped(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '\u{fffe}' | '\u{ffff}' => {}
            c if c.is_control() => {}
            c => out.push(c),
        }
    }
    out
}

/// The images of an icon file: how many pixels wide, and the types they are
/// kept under (the size itself, and half of it on a Retina display).
pub const ICON_SIZES: [(u32, &[&[u8; 4]]); 7] = [
    (16, &[b"icp4"]),
    (32, &[b"icp5", b"ic11"]),
    (64, &[b"ic12"]),
    (128, &[b"ic07"]),
    (256, &[b"ic08", b"ic13"]),
    (512, &[b"ic09", b"ic14"]),
    (1024, &[b"ic10"]),
];

/// An icon file (`.icns`) of what `png` draws at each of [`ICON_SIZES`].
pub fn icns(mut png: impl FnMut(u32) -> Result<Vec<u8>, String>) -> Result<Vec<u8>, String> {
    let mut images = Vec::new();
    for (size, kinds) in ICON_SIZES {
        let image = png(size)?;
        for kind in kinds {
            images.extend_from_slice(*kind);
            images.extend_from_slice(&length(image.len() + 8)?);
            images.extend_from_slice(&image);
        }
    }
    let mut file = b"icns".to_vec();
    file.extend_from_slice(&length(images.len() + 8)?);
    file.extend_from_slice(&images);
    Ok(file)
}

fn length(bytes: usize) -> Result<[u8; 4], String> {
    u32::try_from(bytes)
        .map(u32::to_be_bytes)
        .map_err(|_| "the icon is too large".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    const OWNER_ID: &str = "app.hatch.desktop.next.acc";

    fn app(name: &str) -> StandaloneApp {
        StandaloneApp {
            origin: "https://a.example.com".into(),
            id: "app1".into(),
            slug: "todo".into(),
            name: name.into(),
        }
    }

    #[test]
    fn a_name_is_one_file_that_shows() {
        for (name, expected) in [
            ("Todo", "Todo"),
            (" 待办 & notes ", "待办 & notes"),
            ("../../Library/x", "-..-Library-x"),
            ("a/b:c", "a-b-c"),
            (".hidden", "hidden"),
            ("photo\u{202e}gpj", "photogpj"),
            ("\u{7}\n", "todo"),
            ("...", "todo"),
        ] {
            assert_eq!(name_of(&app(name)), expected, "{name:?}");
        }
        let long = name_of(&app(&"长".repeat(200)));
        assert!(long.len() <= LONGEST && long.starts_with('长'), "{long}");
    }

    /// Any change to these bytes signs the user out of every application
    /// made before, once it is made again: raise [`FORM`] with one that is
    /// meant.
    #[test]
    fn the_info_plist_says_only_what_the_app_is() {
        let plist = info_plist(&app("A <b> & \u{1}c"), OWNER_ID);
        assert_eq!(plist, info_plist(&app("A <b> & \u{1}c"), OWNER_ID));
        assert!(plist.contains("<key>HatchAppName</key><string>A &lt;b&gt; &amp; c</string>"));
        assert!(plist.contains(&format!(
            "<key>CFBundleIdentifier</key><string>{}</string>",
            app("x").bundle_id(OWNER_ID)
        )));
        // `hatch:` links and files stay Hatch's.
        assert!(!plist.contains("CFBundleURLTypes") && !plist.contains("CFBundleDocumentTypes"));
        assert!(!plist.contains(env!("CARGO_PKG_VERSION")));
    }

    #[test]
    fn an_icon_file_holds_each_size() {
        let file = icns(|size| Ok(vec![7; size as usize])).unwrap();
        assert_eq!(&file[..4], b"icns");
        let long = |at: usize| u32::from_be_bytes(file[at..at + 4].try_into().unwrap()) as usize;
        assert_eq!(long(4), file.len());
        let mut at = 8;
        let mut kinds = Vec::new();
        while at < file.len() {
            kinds.push(String::from_utf8(file[at..at + 4].to_vec()).unwrap());
            at += long(at + 4);
        }
        assert_eq!(at, file.len());
        assert_eq!(kinds.len(), 10);
        assert!(icns(|_| Err("no".into())).is_err());
    }
}
