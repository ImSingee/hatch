//! The instance's notifications in macOS's (`UNUserNotificationCenter`).
//! NSH's own notifications stay off (`AppOptions::notifications`), so the
//! center is the host's: no App reaches it.
//!
//! The user is asked for the permission when the first one arrives. What
//! shows carries its [`Tag`], so a press or a withdrawal in a later run
//! still finds what it is about.

use super::macos::{bundle_id, on_main, show_window};
use crate::shell::DesktopHost;
use block2::{DynBlock, RcBlock};
use hatch_desktop_core::notices::{Allowed, Notice, Tag, Waiting, Withdraw};
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::{Bool, NSObject, NSObjectProtocol, ProtocolObject};
use nsh_platform_macos::objc2::{AnyThread, DefinedClass, define_class, msg_send};
use nsh_platform_macos::objc2_foundation::{NSArray, NSDictionary, NSError, NSString};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNAuthorizationStatus, UNMutableNotificationContent, UNNotification,
    UNNotificationContent, UNNotificationDefaultActionIdentifier, UNNotificationInterruptionLevel,
    UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationResponse,
    UNNotificationSettings, UNNotificationSound, UNUserNotificationCenter,
    UNUserNotificationCenterDelegate,
};
use std::cell::RefCell;
use std::collections::HashMap;
use std::ptr::NonNull;
use std::sync::Arc;

/// The key of the [`Tag`], as JSON, in a notification's `userInfo`.
const TAG: &str = "hatch";

thread_local! {
    /// Those waiting for the user to answer the permission.
    static WAITING: RefCell<Waiting> = RefCell::default();
    /// Those of this run, by identifier: the center lists one only a
    /// moment after it was added.
    static SHOWN: RefCell<HashMap<String, Tag>> = RefCell::default();
    /// The center does not keep its delegate.
    static DELEGATE: RefCell<Option<Retained<NoticeDelegate>>> = const { RefCell::new(None) };
}

/// The framework ends a process without a bundle identifier that touches
/// it (`cargo run`).
pub fn notifications() -> bool {
    bundle_id().is_some()
}

/// The center, where the app may touch it.
fn center() -> Option<Retained<UNUserNotificationCenter>> {
    notifications().then(UNUserNotificationCenter::currentNotificationCenter)
}

define_class!(
    #[unsafe(super(NSObject))]
    #[ivars = Arc<DesktopHost>]
    #[name = "HatchNoticeDelegate"]
    struct NoticeDelegate;

    unsafe impl NSObjectProtocol for NoticeDelegate {}

    unsafe impl UNUserNotificationCenterDelegate for NoticeDelegate {
        /// One that comes while the app is in front shows as otherwise: the
        /// host asked for none the user is reading.
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn will_present(
            &self,
            _center: &UNUserNotificationCenter,
            notification: &UNNotification,
            done: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
        ) {
            let content = notification.request().content();
            let quiet = content.interruptionLevel() == UNNotificationInterruptionLevel::Passive;
            done.call((if quiet {
                UNNotificationPresentationOptions::List
            } else {
                UNNotificationPresentationOptions::List
                    | UNNotificationPresentationOptions::Banner
                    | UNNotificationPresentationOptions::Sound
            },));
        }

        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn pressed(
            &self,
            _center: &UNUserNotificationCenter,
            response: &UNNotificationResponse,
            done: &DynBlock<dyn Fn()>,
        ) {
            // SAFETY: a constant of the framework.
            let default = unsafe { UNNotificationDefaultActionIdentifier };
            let request = response.notification().request();
            if *response.actionIdentifier() == *default
                && let Some(tag) = tag_of(&request.content())
            {
                let host = self.ivars().clone();
                on_main(Box::new(move || {
                    if host.notice_pressed(&tag) {
                        show_window();
                    }
                }));
            }
            done.call(());
        }
    }
);

/// Hears presses from now on.
pub(super) fn listen(host: Arc<DesktopHost>) {
    let Some(center) = center() else { return };
    let this = NoticeDelegate::alloc().set_ivars(host);
    // SAFETY: `NSObject`'s `init`.
    let delegate: Retained<NoticeDelegate> = unsafe { msg_send![super(this), init] };
    center.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
    DELEGATE.set(Some(delegate));
}

fn tag_of(content: &UNNotificationContent) -> Option<Tag> {
    let value = content.userInfo().objectForKey(&NSString::from_str(TAG))?;
    let text = value.downcast::<NSString>().ok()?;
    serde_json::from_str(&text.to_string()).ok()
}

fn identifier(tag: &Tag) -> String {
    format!("{}|{}", tag.origin, tag.position.id)
}

pub fn notify(notice: Notice) {
    on_main(Box::new(move || {
        let Some(center) = center() else { return };
        if !WAITING.with_borrow_mut(|waiting| waiting.add(notice)) {
            return;
        }
        // Asks the user only the first time ever; after that it answers at
        // once what they chose.
        let done = RcBlock::new(|granted: Bool, _: *mut NSError| {
            if granted.as_bool() {
                answered(Allowed::Yes);
            } else {
                why_not();
            }
        });
        center.requestAuthorizationWithOptions_completionHandler(
            UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound,
            &done,
        );
    }));
}

/// Tells a refusal from a question still on the screen, put by an earlier
/// run: the center says no to both.
fn why_not() {
    let settings = RcBlock::new(|settings: NonNull<UNNotificationSettings>| {
        // SAFETY: the settings the framework passes.
        let status = unsafe { settings.as_ref() }.authorizationStatus();
        answered(if status == UNAuthorizationStatus::NotDetermined {
            Allowed::Unanswered
        } else {
            Allowed::No
        });
    });
    UNUserNotificationCenter::currentNotificationCenter()
        .getNotificationSettingsWithCompletionHandler(&settings);
}

fn answered(allowed: Allowed) {
    if allowed != Allowed::Yes {
        log::info!("hatch: the system shows no notifications: {allowed:?}");
    }
    on_main(Box::new(move || {
        for notice in WAITING.with_borrow_mut(|waiting| waiting.answered(allowed)) {
            add(notice);
        }
    }));
}

fn add(notice: Notice) {
    let Some(center) = center() else { return };
    let id = identifier(&notice.tag);
    let content = UNMutableNotificationContent::new();
    content.setTitle(&NSString::from_str(&notice.title));
    content.setSubtitle(&NSString::from_str(&notice.subtitle));
    content.setBody(&NSString::from_str(&notice.body));
    content.setThreadIdentifier(&NSString::from_str(&notice.thread));
    if notice.quiet {
        content.setInterruptionLevel(UNNotificationInterruptionLevel::Passive);
    } else {
        content.setSound(Some(&UNNotificationSound::defaultSound()));
    }
    let tag = serde_json::to_string(&notice.tag).expect("a tag serializes");
    let info =
        NSDictionary::from_slices(&[&*NSString::from_str(TAG)], &[&*NSString::from_str(&tag)]);
    // SAFETY: a property list, as the property asks for.
    unsafe { content.setUserInfo(info.cast_unchecked()) };
    let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
        &NSString::from_str(&id),
        &content,
        None,
    );
    let named = notice.tag.position.id.clone();
    let done = RcBlock::new(move |error: *mut NSError| {
        // SAFETY: the error the framework passes, or nil.
        match unsafe { error.as_ref() } {
            None => log::info!("hatch: notification {named} went to the system"),
            Some(error) => log::warn!(
                "hatch: notification {named} does not show: {}",
                error.localizedDescription()
            ),
        }
    });
    center.addNotificationRequest_withCompletionHandler(&request, Some(&done));
    SHOWN.with_borrow_mut(|shown| shown.insert(id, notice.tag));
}

pub fn withdraw(which: Withdraw) {
    on_main(Box::new(move || {
        let Some(center) = center() else { return };
        WAITING.with_borrow_mut(|waiting| waiting.withdraw(&which));
        let ids: Vec<String> = SHOWN.with_borrow_mut(|shown| {
            shown
                .extract_if(|_, tag| which.takes(tag))
                .map(|(id, _)| id)
                .collect()
        });
        remove(&center, ids);
        // And those of earlier runs.
        let delivered = RcBlock::new(move |list: NonNull<NSArray<UNNotification>>| {
            // SAFETY: the list the framework passes.
            let ids = unsafe { list.as_ref() }
                .iter()
                .map(|notification| notification.request())
                .filter(|request| tag_of(&request.content()).is_some_and(|tag| which.takes(&tag)))
                .map(|request| request.identifier().to_string())
                .collect();
            remove(&UNUserNotificationCenter::currentNotificationCenter(), ids);
        });
        center.getDeliveredNotificationsWithCompletionHandler(&delivered);
    }));
}

fn remove(center: &UNUserNotificationCenter, ids: Vec<String>) {
    if ids.is_empty() {
        return;
    }
    let ids: Vec<_> = ids.iter().map(|id| NSString::from_str(id)).collect();
    let ids = NSArray::from_retained_slice(&ids);
    center.removePendingNotificationRequestsWithIdentifiers(&ids);
    center.removeDeliveredNotificationsWithIdentifiers(&ids);
}
