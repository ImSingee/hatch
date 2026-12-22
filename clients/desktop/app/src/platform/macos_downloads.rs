//! What a web App's page downloads, on macOS: WebKit fetches it
//! (`WKDownload`), the host names it and moves it to the Downloads folder
//! ([`hatch_desktop_core::host::Host::end_download`]). It goes on when the
//! App's session ends, as in a browser whose tab closed.

use crate::shell::DesktopHost;
use block2::{Block, RcBlock};
use hatch_desktop_core::host::Download;
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::{AnyClass, AnyObject, NSObject, NSObjectProtocol};
use nsh_platform_macos::objc2::{
    DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send,
};
use nsh_platform_macos::objc2_foundation::{
    NSArray, NSData, NSDictionary, NSDistributedNotificationCenter, NSError, NSHTTPURLResponse,
    NSString, NSURL, NSURLResponse,
};
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Weak};

/// A `WKDownload` under way, with what it needs to go on: the delegate
/// (which WebKit does not keep) and the store its page's session lives in.
struct Running {
    download: Retained<AnyObject>,
    delegate: Retained<DownloadDelegate>,
    store: Option<Retained<AnyObject>>,
}

thread_local! {
    static RUNNING: RefCell<HashMap<u64, Running>> = RefCell::default();
    static NEXT: Cell<u64> = const { Cell::new(0) };
}

struct Ivars {
    host: Weak<DesktopHost>,
    key: u64,
    /// The host's side of it, until it ended.
    download: RefCell<Option<Download>>,
    name: RefCell<Option<String>>,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Ivars]
    #[name = "HatchDownloadDelegate"]
    struct DownloadDelegate;

    unsafe impl NSObjectProtocol for DownloadDelegate {}

    impl DownloadDelegate {
        #[unsafe(method(download:decideDestinationUsingResponse:suggestedFilename:completionHandler:))]
        fn decide_destination(
            &self,
            _download: &AnyObject,
            response: &NSURLResponse,
            name: &NSString,
            done: &Block<dyn Fn(*mut NSURL)>,
        ) {
            *self.ivars().name.borrow_mut() = Some(name.to_string());
            let status = response
                .downcast_ref::<NSHTTPURLResponse>()
                .map_or(0, |http| http.statusCode());
            if status >= 400 {
                done.call((std::ptr::null_mut(),));
                self.ended(Err(format!("The server answered {status}.")));
                return;
            }
            let staged = self
                .ivars()
                .download
                .borrow()
                .as_ref()
                .map(|download| file_url(&download.staged));
            done.call((staged
                .as_deref()
                .map_or(std::ptr::null_mut(), |url| {
                    std::ptr::from_ref(url).cast_mut()
                }),));
        }

        #[unsafe(method(downloadDidFinish:))]
        fn did_finish(&self, _download: &AnyObject) {
            self.ended(Ok(()));
        }

        #[unsafe(method(download:didFailWithError:resumeData:))]
        fn did_fail(&self, _download: &AnyObject, error: &NSError, _resume: Option<&NSData>) {
            self.ended(Err(error.localizedDescription().to_string()));
        }
    }
);

impl DownloadDelegate {
    /// It ended, once, whatever WebKit says after that.
    fn ended(&self, how: Result<(), String>) {
        let ivars = self.ivars();
        let Some(download) = ivars.download.take() else {
            return;
        };
        let key = ivars.key;
        // Not from inside WebKit's call to this delegate.
        super::on_main(Box::new(move || {
            RUNNING.with_borrow_mut(|running| running.remove(&key));
        }));
        if let Some(host) = ivars.host.upgrade() {
            host.end_download(download, ivars.name.take(), how);
        }
    }
}

/// A navigation of `web`, a view signed in to `origin`, became `download`.
pub fn take(
    mtm: MainThreadMarker,
    host: &Arc<DesktopHost>,
    origin: &str,
    web: &AnyObject,
    download: Retained<AnyObject>,
) {
    let key = NEXT.replace(NEXT.get() + 1);
    let stop = Box::new(move || {
        super::on_main(Box::new(move || {
            let running = RUNNING.with_borrow_mut(|running| running.remove(&key));
            let Some(Running {
                download,
                delegate,
                store,
            }) = running
            else {
                return;
            };
            // The host deletes what it wrote so far, once WebKit is done
            // with the file: WebKit tells the delegate of no cancelled one.
            let kept = (download.clone(), store);
            let done = RcBlock::new(move |_: *mut NSData| {
                let _ = &kept;
                log::info!("hatch: a web App's download was stopped");
                delegate.ended(Err("It was stopped.".into()));
            });
            // SAFETY: WebKit's documented WKDownload.
            unsafe {
                let _: () = msg_send![&download, cancel: &*done];
            }
        }));
    });
    let Some(begun) = host.begin_download(origin, stop) else {
        cancel(&download);
        return;
    };
    let delegate = DownloadDelegate::alloc(mtm).set_ivars(Ivars {
        host: Arc::downgrade(host),
        key,
        download: RefCell::new(Some(begun)),
        name: RefCell::new(None),
    });
    // SAFETY: NSObject's designated initializer; WebKit's documented
    // WKDownload and WKWebView properties.
    let (delegate, store): (Retained<DownloadDelegate>, _) = unsafe {
        let delegate: Retained<DownloadDelegate> = msg_send![super(delegate), init];
        let _: () = msg_send![&download, setDelegate: &*delegate];
        let config: Retained<AnyObject> = msg_send![web, configuration];
        let store: Option<Retained<AnyObject>> = msg_send![&config, websiteDataStore];
        (delegate, store)
    };
    let running = Running {
        download,
        delegate,
        store,
    };
    RUNNING.with_borrow_mut(|all| all.insert(key, running));
}

fn cancel(download: &AnyObject) {
    // SAFETY: WebKit's documented WKDownload; the handler may be nil.
    unsafe {
        let _: () = msg_send![download, cancel: None::<&Block<dyn Fn(*mut NSData)>>];
    }
}

fn file_url(path: &Path) -> Retained<NSURL> {
    NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()))
}

/// The user's Downloads folder.
pub fn downloads_folder() -> Option<PathBuf> {
    /// `NSDownloadsDirectory`, in `NSUserDomainMask`.
    const DOWNLOADS: usize = 15;
    const USER: usize = 1;
    // SAFETY: Foundation's documented NSFileManager.
    let folders: Retained<NSArray<NSURL>> = unsafe {
        let manager: Retained<AnyObject> = msg_send![
            AnyClass::get(c"NSFileManager").expect("Foundation is linked"),
            defaultManager
        ];
        msg_send![&manager, URLsForDirectory: DOWNLOADS, inDomains: USER]
    };
    let path = folders.firstObject()?.path()?;
    Some(PathBuf::from(path.to_string()))
}

/// Marks a file as one from the network (`com.apple.quarantine`), so the
/// system checks what it opens. Any thread.
pub fn mark_download(file: &Path) {
    let kind = NSString::from_str("LSQuarantineTypeOtherDownload");
    let properties = NSDictionary::<NSString, AnyObject>::from_slices(
        &[&*NSString::from_str("LSQuarantineType")],
        &[kind.as_ref()],
    );
    // SAFETY: the documented value of this resource key.
    let marked = unsafe {
        file_url(file).setResourceValue_forKey_error(
            Some(properties.as_ref()),
            &NSString::from_str("NSURLQuarantinePropertiesKey"),
        )
    };
    if let Err(e) = marked {
        log::warn!("hatch: a download was not marked as one: {e}");
    }
}

/// A download is in the Downloads folder: the Dock's Downloads stack shows
/// it arrive. Any thread.
pub fn downloaded(file: &Path) {
    // SAFETY: the notification the system's browsers post; its object is
    // the file's path.
    unsafe {
        NSDistributedNotificationCenter::defaultCenter().postNotificationName_object(
            &NSString::from_str("com.apple.DownloadFileFinished"),
            Some(&NSString::from_str(&file.to_string_lossy())),
        );
    }
}
