//! The applications made of one App, from both sides: such an application
//! reads which App it is of from its bundle and finds the Hatch it belongs
//! to; Hatch says where it is, for the launchers of its applications
//! (`macos/launcher`).

use super::macos::bundle_id;
use crate::paths::{BUNDLE_ID, Paths};
use hatch_desktop_core::links::DEVELOPMENT_SCHEME;
use hatch_desktop_core::standalone::{StandaloneApp, owner_of};
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::AnyObject;
use nsh_platform_macos::objc2_app_kit::{NSWorkspace, NSWorkspaceOpenConfiguration};
use nsh_platform_macos::objc2_foundation::{
    NSArray, NSBundle, NSString, NSURL, NSURLBookmarkCreationOptions,
};
use std::ffi::{CStr, OsStr, c_char, c_int, c_void};
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};

/// The `Info.plist` keys that say what an application is of; the launcher
/// reads the first.
pub const OWNER: &str = "HatchOwner";
pub const ORIGIN: &str = "HatchOrigin";
pub const APP_ID: &str = "HatchAppId";
pub const APP_SLUG: &str = "HatchAppSlug";
pub const APP_NAME: &str = "HatchAppName";

/// The App this application is of, held to the bundle id made of it.
pub fn own_app() -> Result<StandaloneApp, String> {
    let bundle = NSBundle::mainBundle();
    let read = |key: &str| {
        bundle
            .objectForInfoDictionaryKey(&NSString::from_str(key))
            .and_then(|value: Retained<AnyObject>| value.downcast::<NSString>().ok())
            .map(|value| value.to_string())
            .ok_or_else(|| format!("the application does not say its {key}"))
    };
    let app = StandaloneApp {
        origin: read(ORIGIN)?,
        id: read(APP_ID)?,
        slug: read(APP_SLUG)?,
        name: read(APP_NAME)?,
    };
    if !app.valid() || Some(app.bundle_id(&read(OWNER)?)) != bundle_id() {
        return Err("the application was changed after it was made; make it again in Hatch".into());
    }
    Ok(app)
}

/// Opens `link` in the Hatch this application belongs to.
pub fn open_in_hatch(link: &str) -> bool {
    let id = bundle_id();
    let Some(owner) = id.as_deref().and_then(owner_of) else {
        return false;
    };
    // A copy with a profile takes the development scheme's links.
    let link = match link.strip_prefix("hatch:") {
        Some(rest) if owner != BUNDLE_ID => format!("{DEVELOPMENT_SCHEME}:{rest}"),
        _ => link.to_owned(),
    };
    let workspace = NSWorkspace::sharedWorkspace();
    let hatch = code_owner()
        .map(|app| NSURL::fileURLWithPath(&NSString::from_str(&app.to_string_lossy())))
        // Moved since this application started.
        .or_else(|| workspace.URLForApplicationWithBundleIdentifier(&NSString::from_str(owner)));
    let (Some(hatch), Some(link)) = (hatch, NSURL::URLWithString(&NSString::from_str(&link)))
    else {
        return false;
    };
    workspace.openURLs_withApplicationAtURL_configuration_completionHandler(
        &NSArray::from_retained_slice(&[link]),
        &hatch,
        &NSWorkspaceOpenConfiguration::configuration(),
        None,
    );
    true
}

/// The Hatch whose library this process runs, while it is where it was.
fn code_owner() -> Option<PathBuf> {
    #[repr(C)]
    struct Info {
        file: *const c_char,
        base: *mut c_void,
        name: *const c_char,
        address: *mut c_void,
    }
    unsafe extern "C" {
        fn dladdr(address: *const c_void, info: *mut Info) -> c_int;
    }
    let mut info = std::mem::MaybeUninit::<Info>::zeroed();
    // SAFETY: a function of this library, whose name the loader keeps.
    let file = unsafe {
        if dladdr(code_owner as *const c_void, info.as_mut_ptr()) == 0 {
            return None;
        }
        let file = info.assume_init().file;
        if file.is_null() {
            return None;
        }
        CStr::from_ptr(file)
    };
    // <app>/Contents/Frameworks/<library>
    let library = Path::new(OsStr::from_bytes(file.to_bytes()));
    let app = library.ancestors().nth(3)?;
    (library.is_file() && app.extension() == Some(OsStr::new("app"))).then(|| app.to_owned())
}

/// Writes where this Hatch is into its data ([`Paths::location_files`]). A
/// copy the system runs from a place of its own (App Translocation) or that
/// is another profile's says nothing.
pub fn say_where(paths: &Paths) {
    if bundle_id() != Some(paths.id()) {
        return;
    }
    let bundle = NSBundle::mainBundle();
    let place = bundle.bundlePath().to_string();
    if place.contains("/AppTranslocation/") {
        return;
    }
    let bookmark = bundle
        .bundleURL()
        .bookmarkDataWithOptions_includingResourceValuesForKeys_relativeToURL_error(
            NSURLBookmarkCreationOptions(0),
            None,
            None,
        );
    let (path_file, bookmark_file) = paths.location_files();
    let bookmark = match &bookmark {
        Ok(data) => data.to_vec(),
        Err(why) => {
            log::warn!("hatch: this app's place has no bookmark: {why}");
            Vec::new()
        }
    };
    for (file, bytes) in [
        (path_file, place.as_bytes()),
        (bookmark_file, bookmark.as_slice()),
    ] {
        if std::fs::read(&file).is_ok_and(|now| now == bytes) {
            continue;
        }
        if let Err(why) = std::fs::write(&file, bytes) {
            log::warn!("hatch: {} was not written: {why}", file.display());
        }
    }
}
