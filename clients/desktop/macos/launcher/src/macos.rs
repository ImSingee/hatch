use std::ffi::{CStr, CString, OsStr, c_char, c_int, c_void};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

/// The library, in an app that has it.
const LIBRARY: &str = "Contents/Frameworks/libhatch_desktop_shell.dylib";
/// Its function (`macos/shell`).
const ENTRY: &CStr = c"hatch_desktop_main_1";
/// The bundle id of the Hatch an application belongs to, in its
/// `Info.plist`.
const OWNER: &str = "HatchOwner";
/// Where that Hatch is, as it says itself at each start, in its data: its
/// path, and a bookmark, which follows it when it moves.
const PLACE: &str = "app-path";
const BOOKMARK: &str = "app-bookmark";

pub fn main() -> ExitCode {
    let Some(bundle) = bundle() else {
        eprintln!("hatch-launcher runs in an app bundle");
        return ExitCode::FAILURE;
    };
    let own = bundle.join(LIBRARY);
    let result = if own.is_file() {
        run(&own)
    } else {
        run_owner(&bundle)
    };
    match result {
        Ok(status) => ExitCode::from(u8::try_from(status).unwrap_or(1)),
        Err(failure) => {
            eprintln!("hatch-launcher: {}", failure.detail);
            let name = bundle.file_stem().unwrap_or(OsStr::new("Hatch"));
            alert(
                &format!("{} can\u{2019}t open", name.to_string_lossy()),
                failure.message,
            );
            ExitCode::FAILURE
        }
    }
}

struct Failure {
    message: &'static str,
    detail: String,
}

/// `<app>/Contents/MacOS/<this>`.
fn bundle() -> Option<PathBuf> {
    let program = std::env::current_exe().ok()?.canonicalize().ok()?;
    let bundle = program.ancestors().nth(3)?;
    (bundle.extension() == Some(OsStr::new("app"))).then(|| bundle.to_owned())
}

fn run_owner(bundle: &Path) -> Result<c_int, Failure> {
    let broken = |detail: String| Failure {
        message: "This application is damaged. Create it again in Hatch.",
        detail,
    };
    let owner =
        info(OWNER).ok_or_else(|| broken(format!("{} has no {OWNER}", bundle.display())))?;
    if !owner
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
    {
        return Err(broken(format!("{OWNER} is no bundle id")));
    }
    let library = recorded(&owner)
        .into_iter()
        .chain(registered(&owner))
        .filter(|app| !in_trash(app) && app != bundle)
        .map(|app| app.join(LIBRARY))
        .find(|library| library.is_file())
        .ok_or_else(|| Failure {
            message: "It runs with the Hatch app, which isn\u{2019}t on this Mac or is too old. \
                      Install Hatch again, open it once, then open this application.",
            detail: format!("no {owner} with {LIBRARY}"),
        })?;
    run(&library)
}

/// Where the owner says it is, then where that went.
fn recorded(owner: &str) -> Vec<PathBuf> {
    let Some(home) = std::env::var_os("HOME") else {
        return Vec::new();
    };
    let data = PathBuf::from(home)
        .join("Library/Application Support")
        .join(owner);
    let place = std::fs::read(data.join(PLACE))
        .ok()
        .map(|path| PathBuf::from(std::ffi::OsString::from_vec(path)))
        .filter(|path| path.is_absolute());
    let followed = std::fs::read(data.join(BOOKMARK))
        .ok()
        .and_then(|bookmark| follow(&bookmark));
    place.into_iter().chain(followed).collect()
}

/// Where the file a bookmark was made of is now. It asks the user nothing
/// and mounts no volume.
fn follow(bookmark: &[u8]) -> Option<PathBuf> {
    const WITHOUT_UI: usize = 1 << 8;
    const WITHOUT_MOUNTING: usize = 1 << 9;
    let none = std::ptr::null();
    // SAFETY: the data and the URL are this function's to release.
    unsafe {
        let data = CFDataCreate(none, bookmark.as_ptr(), bookmark.len() as isize);
        if data.is_null() {
            return None;
        }
        let mut stale = 0;
        let url = CFURLCreateByResolvingBookmarkData(
            none,
            data,
            WITHOUT_UI | WITHOUT_MOUNTING,
            none,
            none,
            &mut stale,
            std::ptr::null_mut(),
        );
        CFRelease(data);
        if url.is_null() {
            return None;
        }
        let path = path_of(url);
        CFRelease(url);
        path
    }
}

/// # Safety
/// `url` is a CFURL.
unsafe fn path_of(url: Ref) -> Option<PathBuf> {
    let mut path = [0u8; 4096];
    // SAFETY: at most the buffer's length is written, with a NUL.
    let written =
        unsafe { CFURLGetFileSystemRepresentation(url, 1, path.as_mut_ptr(), path.len() as isize) };
    if written == 0 {
        return None;
    }
    let path = CStr::from_bytes_until_nul(&path).ok()?;
    Some(PathBuf::from(OsStr::from_bytes(path.to_bytes())))
}

/// A Hatch the user is about to delete is no longer installed.
fn in_trash(app: &Path) -> bool {
    app.components()
        .any(|part| matches!(part.as_os_str().to_str(), Some(".Trash" | ".Trashes")))
}

fn run(library: &Path) -> Result<c_int, Failure> {
    let failed = |detail: String| Failure {
        message: "The Hatch app it runs with could not be loaded. Install Hatch again.",
        detail,
    };
    let path = CString::new(library.as_os_str().as_bytes())
        .map_err(|_| failed("the library's path holds a NUL".into()))?;
    // SAFETY: the library is Hatch's own; its entry takes nothing and
    // returns an int (`macos/shell`), and it stays loaded.
    unsafe {
        let handle = dlopen(path.as_ptr(), RTLD_NOW);
        if handle.is_null() {
            return Err(failed(last_error()));
        }
        let entry = dlsym(handle, ENTRY.as_ptr());
        if entry.is_null() {
            return Err(failed(last_error()));
        }
        let entry: extern "C" fn() -> c_int = std::mem::transmute(entry);
        Ok(entry())
    }
}

fn last_error() -> String {
    // SAFETY: `dlerror` answers a string of its own, or nothing.
    unsafe {
        let error = dlerror();
        if error.is_null() {
            return "unknown error".into();
        }
        CStr::from_ptr(error).to_string_lossy().into_owned()
    }
}

/// A text of the bundle's `Info.plist`.
fn info(key: &str) -> Option<String> {
    let key = Text::new(key)?;
    // SAFETY: the main bundle and its values are CoreFoundation's to keep.
    unsafe {
        let value = CFBundleGetValueForInfoDictionaryKey(CFBundleGetMainBundle(), key.0);
        if value.is_null() || CFGetTypeID(value) != CFStringGetTypeID() {
            return None;
        }
        text(value)
    }
}

/// Where the system knows apps with the bundle id `owner`, its preferred one
/// first.
fn registered(owner: &str) -> Vec<PathBuf> {
    let Some(owner) = Text::new(owner) else {
        return Vec::new();
    };
    // SAFETY: the array is this function's to release, its URLs the array's.
    unsafe {
        let urls = LSCopyApplicationURLsForBundleIdentifier(owner.0, std::ptr::null_mut());
        if urls.is_null() {
            return Vec::new();
        }
        let found = (0..CFArrayGetCount(urls))
            .filter_map(|index| path_of(CFArrayGetValueAtIndex(urls, index)))
            .collect();
        CFRelease(urls);
        found
    }
}

/// A dialog of the system's, which needs nothing of the app.
fn alert(title: &str, message: &str) {
    let (Some(title), Some(message)) = (Text::new(title), Text::new(message)) else {
        return;
    };
    let none = std::ptr::null();
    let mut response = 0usize;
    const STOP: usize = 0;
    // SAFETY: CoreFoundation keeps none of what it is given.
    unsafe {
        CFUserNotificationDisplayAlert(
            0.0,
            STOP,
            none,
            none,
            none,
            title.0,
            message.0,
            none,
            none,
            none,
            &mut response,
        );
    }
}

/// A CFString of ours.
struct Text(Ref);

impl Text {
    fn new(text: &str) -> Option<Self> {
        // SAFETY: it copies the bytes it is given.
        let made = unsafe {
            CFStringCreateWithBytes(
                std::ptr::null(),
                text.as_ptr(),
                text.len() as isize,
                UTF8,
                0,
            )
        };
        (!made.is_null()).then_some(Self(made))
    }
}

impl Drop for Text {
    fn drop(&mut self) {
        // SAFETY: made in `new`, released once.
        unsafe { CFRelease(self.0) };
    }
}

/// # Safety
/// `string` is a CFString.
unsafe fn text(string: Ref) -> Option<String> {
    let mut buffer = [0u8; 1024];
    // SAFETY: at most the buffer's length is written, with a NUL.
    let read = unsafe {
        CFStringGetCString(
            string,
            buffer.as_mut_ptr().cast(),
            buffer.len() as isize,
            UTF8,
        )
    };
    if read == 0 {
        return None;
    }
    let text = CStr::from_bytes_until_nul(&buffer).ok()?;
    text.to_str().ok().map(str::to_owned)
}

type Ref = *const c_void;
const UTF8: u32 = 0x0800_0100;
const RTLD_NOW: c_int = 2;

unsafe extern "C" {
    fn dlopen(path: *const c_char, mode: c_int) -> *mut c_void;
    fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
    fn dlerror() -> *const c_char;
}

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFRelease(object: Ref);
    fn CFGetTypeID(object: Ref) -> usize;
    fn CFBundleGetMainBundle() -> Ref;
    fn CFBundleGetValueForInfoDictionaryKey(bundle: Ref, key: Ref) -> Ref;
    fn CFStringGetTypeID() -> usize;
    fn CFStringCreateWithBytes(
        allocator: Ref,
        bytes: *const u8,
        length: isize,
        encoding: u32,
        external: u8,
    ) -> Ref;
    fn CFStringGetCString(string: Ref, buffer: *mut c_char, size: isize, encoding: u32) -> u8;
    fn CFArrayGetCount(array: Ref) -> isize;
    fn CFArrayGetValueAtIndex(array: Ref, index: isize) -> Ref;
    fn CFURLGetFileSystemRepresentation(url: Ref, resolve: u8, buffer: *mut u8, size: isize) -> u8;
    fn CFDataCreate(allocator: Ref, bytes: *const u8, length: isize) -> Ref;
    fn CFURLCreateByResolvingBookmarkData(
        allocator: Ref,
        bookmark: Ref,
        options: usize,
        relative_to: Ref,
        properties: Ref,
        stale: *mut u8,
        error: *mut Ref,
    ) -> Ref;
    fn CFUserNotificationDisplayAlert(
        timeout: f64,
        flags: usize,
        icon: Ref,
        sound: Ref,
        localization: Ref,
        header: Ref,
        message: Ref,
        default_button: Ref,
        alternate_button: Ref,
        other_button: Ref,
        response: *mut usize,
    ) -> i32;
}

#[link(name = "CoreServices", kind = "framework")]
unsafe extern "C" {
    fn LSCopyApplicationURLsForBundleIdentifier(id: Ref, error: *mut Ref) -> Ref;
}
