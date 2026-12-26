//! A second start with the same data: it has the copy that runs show its
//! window and open the link the start was for, and ends, as on Windows
//! (`win_links`). macOS itself starts no second copy of an app; `open -n`, a
//! copy of the bundle and its program started by hand do.
//!
//! The copy that runs answers on a message port named after its data, so the
//! right one of two profiles of one bundle does. Any process of the user's
//! may send to it, and says no more than a link the system could.

use super::macos::{bundle_id, show_window, stop};
use hatch_desktop_core::links;
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::{NSObject, ProtocolObject};
use nsh_platform_macos::objc2::{
    DefinedClass, MainThreadMarker, MainThreadOnly, class, define_class, msg_send,
};
use nsh_platform_macos::objc2_app_kit::{
    NSApplication, NSApplicationActivationOptions, NSApplicationDelegate, NSRunningApplication,
};
use nsh_platform_macos::objc2_foundation::{NSArray, NSNotification, NSObjectProtocol, NSURL};
use sha2::{Digest, Sha256};
use std::cell::{Cell, RefCell};
use std::ffi::{c_long, c_void};
use std::os::unix::ffi::OsStrExt;
use std::path::Path;
use std::time::Duration;

/// How long a start waits for the copy that runs: it may not answer yet, or
/// be on its way out.
pub const HAND_OVER: Duration = Duration::from_secs(10);
/// How long that copy has to answer.
const ANSWER: f64 = 5.0;
/// A link is at most 4,096 characters.
const MAX_BYTES: isize = 64 * 1024;

type Opens = Box<dyn Fn(Option<&str>)>;

thread_local! {
    /// The port, and what shows the window and opens a link.
    static SERVES: RefCell<Option<(Port, Opens)>> = const { RefCell::new(None) };
    /// Whether the system was asked what this process was started for: it
    /// says so once, and a second question would wait for ever.
    static ASKED: Cell<bool> = const { Cell::new(false) };
}

/// Has the copy that runs with `data` show its window and open the link this
/// process was started for; `false` when none answers. The system hands a
/// started app its link as it finishes launching, so this process does that
/// first, without a window, and puts the link in `link`.
pub fn hand_over(data: &Path, link: &mut Option<String>) -> bool {
    let Some(process) = hand(&Text::new(&port_name(data)), link, launched_with) else {
        return false;
    };
    // SAFETY: a class method that takes a `pid_t`, which is an `int`.
    let app: Option<Retained<NSRunningApplication>> = unsafe {
        msg_send![class!(NSRunningApplication), runningApplicationWithProcessIdentifier: process]
    };
    if let Some(app) = app {
        app.activateWithOptions(NSApplicationActivationOptions::ActivateAllWindows);
    }
    true
}

/// The process that took what this one was started for, which `launched`
/// says. With none, `link` keeps it for the next try, or for this process.
fn hand(
    name: &Text,
    link: &mut Option<String>,
    launched: impl FnOnce() -> Option<String>,
) -> Option<i32> {
    if !answers(name) {
        return None;
    }
    if !ASKED.replace(true)
        && let Some(launched) = launched()
    {
        *link = Some(launched);
    }
    send(name, link.as_deref())
}

/// From here on this process takes what is for `data`, on this thread's run
/// loop, the UI's.
pub(super) fn serve(data: &Path, opens: impl Fn(&str) + 'static) {
    let opens: Opens = Box::new(move |link| {
        show_window();
        if let Some(link) = link {
            opens(&links::from_system(link));
        }
    });
    match Port::listen(&Text::new(&port_name(data))) {
        Some(port) => SERVES.set(Some((port, opens))),
        None => log::warn!("hatch: a second start will not find this one"),
    }
}

/// The app ends. Nothing is taken any more: a start that comes now waits for
/// this copy's end and takes its place.
pub(super) fn leave() {
    SERVES.take();
}

fn port_name(data: &Path) -> String {
    let digest = Sha256::digest(data.as_os_str().as_bytes());
    let digits: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
    format!("app.hatch.desktop.start.{}", &digits[..40])
}

// ---- what this process was started for ----

struct Launched {
    link: RefCell<Option<String>>,
}

define_class!(
    // SAFETY: a plain object with no superclass invariants.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "HatchSecondStart"]
    #[ivars = Launched]
    struct SecondStart;

    unsafe impl NSObjectProtocol for SecondStart {}

    unsafe impl NSApplicationDelegate for SecondStart {
        #[unsafe(method(application:openURLs:))]
        fn open_urls(&self, _app: &NSApplication, urls: &NSArray<NSURL>) {
            if let Some(url) = urls.lastObject().and_then(|url| url.absoluteString()) {
                self.ivars().link.replace(Some(url.to_string()));
            }
        }

        /// After the link, if there is one.
        #[unsafe(method(applicationDidFinishLaunching:))]
        fn launched(&self, _: &NSNotification) {
            stop();
        }
    }
);

fn launched_with() -> Option<String> {
    bundle_id()?;
    let mtm = MainThreadMarker::new()?;
    let this = SecondStart::alloc(mtm).set_ivars(Launched {
        link: RefCell::new(None),
    });
    // SAFETY: `NSObject`'s `init`.
    let delegate: Retained<SecondStart> = unsafe { msg_send![super(this), init] };
    // The first to make the app when a link starts it: the class stays.
    let app = super::macos_fullscreen::application(mtm);
    app.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
    app.run();
    app.setDelegate(None);
    delegate.ivars().link.take()
}

// ---- the port ----

fn answers(name: &Text) -> bool {
    // SAFETY: a query; the port is this function's to release.
    unsafe {
        let port = CFMessagePortCreateRemote(std::ptr::null(), name.0);
        if port.is_null() {
            return false;
        }
        CFRelease(port);
        true
    }
}

/// The process that took `link`, or only the wish to see its window.
fn send(name: &Text, link: Option<&str>) -> Option<i32> {
    let none = std::ptr::null();
    let link = link.unwrap_or_default().as_bytes();
    // SAFETY: what is made here is released here, and the answer is read
    // while it lives.
    unsafe {
        let port = CFMessagePortCreateRemote(none, name.0);
        if port.is_null() {
            return None;
        }
        let data = CFDataCreate(none, link.as_ptr(), link.len() as isize);
        let mut answer = none;
        let sent = CFMessagePortSendRequest(
            port,
            0,
            data,
            ANSWER,
            ANSWER,
            kCFRunLoopDefaultMode,
            &mut answer,
        );
        CFRelease(data);
        CFRelease(port);
        if answer.is_null() {
            return None;
        }
        let process = std::str::from_utf8(bytes(answer))
            .ok()
            .and_then(|process| process.parse().ok());
        CFRelease(answer);
        process.filter(|_| sent == 0)
    }
}

extern "C" fn received(_: Ref, _: i32, data: Ref, _: *mut c_void) -> Ref {
    // SAFETY: the message, which lives through the call.
    let link = unsafe {
        if !data.is_null() && CFDataGetLength(data) <= MAX_BYTES {
            std::str::from_utf8(bytes(data)).ok().map(str::to_owned)
        } else {
            None
        }
    };
    let taken = SERVES.with_borrow(|serves| match (serves, &link) {
        (Some((_, opens)), Some(link)) => {
            opens(Some(link.as_str()).filter(|link| !link.is_empty()));
            true
        }
        _ => false,
    });
    if !taken {
        return std::ptr::null();
    }
    let process = std::process::id().to_string();
    // SAFETY: a copy of the bytes, which the system releases.
    unsafe { CFDataCreate(std::ptr::null(), process.as_ptr(), process.len() as isize) }
}

/// # Safety
/// `data` is a CFData that outlives what is returned.
unsafe fn bytes<'a>(data: Ref) -> &'a [u8] {
    // SAFETY: as above; an empty one may have no bytes at all.
    unsafe {
        let (at, length) = (CFDataGetBytePtr(data), CFDataGetLength(data));
        if at.is_null() || length <= 0 {
            return &[];
        }
        std::slice::from_raw_parts(at, length as usize)
    }
}

/// A port of this process, heard on the run loop of its thread.
struct Port(Ref);

impl Port {
    fn listen(name: &Text) -> Option<Self> {
        let none = std::ptr::null();
        // SAFETY: the callback needs no context; the run loop keeps the
        // source until the port is invalidated.
        unsafe {
            let port = CFMessagePortCreateLocal(
                none,
                name.0,
                received,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            );
            if port.is_null() {
                return None;
            }
            let port = Self(port);
            let source = CFMessagePortCreateRunLoopSource(none, port.0, 0);
            if source.is_null() {
                return None;
            }
            // Also while a dialog or a menu is open.
            CFRunLoopAddSource(CFRunLoopGetCurrent(), source, kCFRunLoopCommonModes);
            CFRelease(source);
            Some(port)
        }
    }
}

impl Drop for Port {
    fn drop(&mut self) {
        // SAFETY: made in `listen`, released once.
        unsafe {
            CFMessagePortInvalidate(self.0);
            CFRelease(self.0);
        }
    }
}

/// A CFString of ours.
struct Text(Ref);

impl Text {
    fn new(text: &str) -> Self {
        const UTF8: u32 = 0x0800_0100;
        // SAFETY: it copies the bytes, which are UTF-8.
        let made = unsafe {
            CFStringCreateWithBytes(
                std::ptr::null(),
                text.as_ptr(),
                text.len() as isize,
                UTF8,
                0,
            )
        };
        assert!(!made.is_null(), "a CFString of UTF-8");
        Self(made)
    }
}

impl Drop for Text {
    fn drop(&mut self) {
        // SAFETY: made in `new`, released once.
        unsafe { CFRelease(self.0) };
    }
}

type Ref = *const c_void;
type Callback = extern "C" fn(Ref, i32, Ref, *mut c_void) -> Ref;

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    static kCFRunLoopDefaultMode: Ref;
    static kCFRunLoopCommonModes: Ref;
    fn CFRelease(object: Ref);
    fn CFStringCreateWithBytes(
        allocator: Ref,
        bytes: *const u8,
        length: isize,
        encoding: u32,
        external: u8,
    ) -> Ref;
    fn CFDataCreate(allocator: Ref, bytes: *const u8, length: isize) -> Ref;
    fn CFDataGetBytePtr(data: Ref) -> *const u8;
    fn CFDataGetLength(data: Ref) -> isize;
    fn CFMessagePortCreateLocal(
        allocator: Ref,
        name: Ref,
        callback: Callback,
        context: *mut c_void,
        free_context: *mut u8,
    ) -> Ref;
    fn CFMessagePortCreateRemote(allocator: Ref, name: Ref) -> Ref;
    fn CFMessagePortCreateRunLoopSource(allocator: Ref, port: Ref, order: c_long) -> Ref;
    fn CFMessagePortInvalidate(port: Ref);
    fn CFMessagePortSendRequest(
        port: Ref,
        kind: i32,
        data: Ref,
        send_timeout: f64,
        receive_timeout: f64,
        reply_mode: Ref,
        reply: *mut Ref,
    ) -> i32;
    fn CFRunLoopGetCurrent() -> Ref;
    fn CFRunLoopAddSource(run_loop: Ref, source: Ref, mode: Ref);
    #[cfg(test)]
    fn CFRunLoopRunInMode(mode: Ref, seconds: f64, after_one: u8) -> i32;
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    #[test]
    fn a_second_start_reaches_the_copy_with_its_data_and_no_other() {
        let dir = tempfile::tempdir().unwrap();
        let name = |copy: &str| port_name(&dir.path().join(copy));
        let (tx, rx) = mpsc::channel();
        let (ready, listening) = mpsc::channel();
        let (end, ended) = mpsc::channel::<()>();
        let served = name("one");
        let copy = std::thread::spawn(move || {
            let port = Port::listen(&Text::new(&served)).expect("a port");
            let opens: Opens = Box::new(move |link| tx.send(link.map(str::to_owned)).unwrap());
            SERVES.set(Some((port, opens)));
            ready.send(()).unwrap();
            while ended.try_recv() == Err(mpsc::TryRecvError::Empty) {
                // SAFETY: this thread's own run loop.
                unsafe { CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.05, 0) };
            }
            leave();
        });
        listening.recv().unwrap();
        let (one, two) = (Text::new(&name("one")), Text::new(&name("two")));
        assert!(answers(&one));
        assert!(!answers(&two));
        let own = i32::try_from(std::process::id()).ok();
        assert_eq!(send(&one, Some("hatch://app/todo")), own);
        assert_eq!(rx.recv().unwrap().as_deref(), Some("hatch://app/todo"));
        assert_eq!(send(&one, None), own);
        assert_eq!(rx.recv().unwrap(), None);
        assert_eq!(send(&two, None), None);
        end.send(()).unwrap();
        copy.join().unwrap();
        // On its way out it takes nothing.
        assert!(!answers(&one));
    }

    /// The copy that runs may quit between the question and the answer: the
    /// system says only once what a process was started for.
    #[test]
    fn a_link_nobody_took_stays_with_the_start() {
        let dir = tempfile::tempdir().unwrap();
        let name = Text::new(&port_name(dir.path()));
        // Its app is on its way out: the port is there, and answers nothing.
        let (ready, listening) = mpsc::channel();
        let (end, ended) = mpsc::channel::<()>();
        let served = port_name(dir.path());
        let copy = std::thread::spawn(move || {
            let _port = Port::listen(&Text::new(&served)).expect("a port");
            ready.send(()).unwrap();
            while ended.try_recv() == Err(mpsc::TryRecvError::Empty) {
                // SAFETY: this thread's own run loop.
                unsafe { CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.05, 0) };
            }
        });
        listening.recv().unwrap();
        let link = "hatch://app/todo";
        let mut kept = None;
        assert_eq!(hand(&name, &mut kept, || Some(link.to_owned())), None);
        assert_eq!(kept.as_deref(), Some(link));
        assert_eq!(hand(&name, &mut kept, || panic!("asked twice")), None);
        assert_eq!(kept.as_deref(), Some(link));
        end.send(()).unwrap();
        copy.join().unwrap();
    }
}
