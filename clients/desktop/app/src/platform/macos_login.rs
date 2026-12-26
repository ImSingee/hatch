//! Opening Hatch when the user logs in: `SMAppService.mainApp`, which System
//! Settings lists under Login Items. The system keeps the entry for the
//! bundle id, so only the app that is it, never the application of one App,
//! asks for it ([`super::macos_menu_bar::menu_bar`]), and only when the user
//! does.
//!
//! ServiceManagement is loaded when it is first used: it is not among what
//! NSH links.

use hatch_desktop_core::menu_bar::{LoginItem, LoginItems};
use nsh_platform_macos::objc2::msg_send;
use nsh_platform_macos::objc2::rc::{Retained, autoreleasepool};
use nsh_platform_macos::objc2::runtime::{AnyClass, AnyObject};
use nsh_platform_macos::objc2_foundation::{
    NSBundle, NSError, NSNumber, NSString, NSURL, NSURLVolumeIsReadOnlyKey,
};
use std::path::Path;
use std::sync::Arc;

/// `SMAppServiceStatus` (`SMAppService.h`).
#[cfg(test)]
const NOT_REGISTERED: isize = 0;
const ENABLED: isize = 1;
const REQUIRES_APPROVAL: isize = 2;

/// For the app at `bundle`; `None` on a volume that is not there at the next
/// login, as a disk image.
pub(super) fn login_item(bundle: &Path) -> Option<Arc<dyn LoginItems>> {
    (!on_read_only_volume(bundle)).then(|| Arc::new(MainApp) as Arc<dyn LoginItems>)
}

fn on_read_only_volume(path: &Path) -> bool {
    let url = NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
    let mut value = None;
    // SAFETY: a key of the framework's, whose value is a number.
    let read = unsafe { url.getResourceValue_forKey_error(&mut value, NSURLVolumeIsReadOnlyKey) };
    let value = value.and_then(|it| it.downcast::<NSNumber>().ok());
    read.is_ok() && value.is_some_and(|it| it.boolValue())
}

struct MainApp;

impl LoginItems for MainApp {
    fn get(&self) -> Result<LoginItem, String> {
        autoreleasepool(|_| Ok(state(status(&*service()?))))
    }

    fn set(&self, opens: bool) -> Result<LoginItem, String> {
        autoreleasepool(|_| {
            let service = service()?;
            // SAFETY: `SMAppService`'s documented methods (macOS 13).
            let done: Result<(), Retained<NSError>> = unsafe {
                match opens {
                    true => msg_send![&*service, registerAndReturnError: _],
                    false => msg_send![&*service, unregisterAndReturnError: _],
                }
            };
            let status = status(&service);
            let said = done.err().map(|why| why.localizedDescription().to_string());
            settled(opens, status, said)
        })
    }
}

/// What a change came to, by the status it left: the system also calls it an
/// error to register what is registered or waits for the user, and to remove
/// what is not there.
fn settled(opens: bool, status: isize, error: Option<String>) -> Result<LoginItem, String> {
    let listed = matches!(status, ENABLED | REQUIRES_APPROVAL);
    match error {
        Some(why) if listed != opens => Err(why),
        _ => Ok(state(status)),
    }
}

fn state(status: isize) -> LoginItem {
    match status {
        ENABLED => LoginItem::On,
        REQUIRES_APPROVAL => LoginItem::NeedsApproval,
        // Also `notFound`: a bundle that was never registered.
        _ => LoginItem::Off,
    }
}

fn status(service: &AnyObject) -> isize {
    // SAFETY: `SMAppService`'s documented property.
    unsafe { msg_send![service, status] }
}

/// `SMAppService.mainApp`.
fn service() -> Result<Retained<AnyObject>, String> {
    let missing = || "ServiceManagement is not there".to_owned();
    let class = c"SMAppService";
    if AnyClass::get(class).is_none() {
        let path = "/System/Library/Frameworks/ServiceManagement.framework";
        let framework = NSBundle::bundleWithPath(&NSString::from_str(path));
        // SAFETY: loads a framework of the system.
        if !framework.is_some_and(|it| unsafe { it.load() }) {
            return Err(missing());
        }
    }
    let class = AnyClass::get(class).ok_or_else(missing)?;
    // SAFETY: the documented class property (macOS 13).
    let service: Option<Retained<AnyObject>> = unsafe { msg_send![class, mainAppService] };
    service.ok_or_else(missing)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Not the system's own list, which a test must never change: what its
    /// answers are taken for.
    #[test]
    fn a_change_is_judged_by_the_status_it_left() {
        let refused = || Some("refused".to_owned());
        assert_eq!(settled(true, ENABLED, None), Ok(LoginItem::On));
        // Registered already, or turned off in System Settings.
        assert_eq!(settled(true, ENABLED, refused()), Ok(LoginItem::On));
        let waits = settled(true, REQUIRES_APPROVAL, refused());
        assert_eq!(waits, Ok(LoginItem::NeedsApproval));
        assert!(settled(true, NOT_REGISTERED, refused()).is_err());
        assert_eq!(
            settled(false, NOT_REGISTERED, refused()),
            Ok(LoginItem::Off)
        );
        // Said to be off, it would go on opening Hatch.
        assert!(settled(false, ENABLED, refused()).is_err());
        assert!(settled(false, REQUIRES_APPROVAL, refused()).is_err());
    }
}
