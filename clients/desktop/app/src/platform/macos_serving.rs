//! What the Apps' servers on this device need of macOS
//! (`docs/device-http.md`): the question whether an App may have one, and
//! that the system does not put the app to sleep while one listens.

use super::macos::{self, on_main};
use block2::RcBlock;
use dispatch2::{DispatchQueue, DispatchTime};
use hatch_desktop_core::apps::consent::{Answer, Answered};
use hatch_desktop_core::host::ConsentQuestion;
use nsh_platform_macos::objc2::MainThreadMarker;
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::ProtocolObject;
use nsh_platform_macos::objc2_app_kit::{
    NSAlert, NSAlertFirstButtonReturn, NSAlertSecondButtonReturn, NSButton, NSModalResponse,
};
use nsh_platform_macos::objc2_foundation::{
    NSActivityOptions, NSLocale, NSObjectProtocol, NSProcessInfo, NSString,
};
use std::cell::{Cell, RefCell};
use std::time::{Duration, Instant};

/// How long the user has the question before them until an answer counts:
/// the App says when it appears, and they may be typing or clicking.
const STEADY: Duration = Duration::from_secs(1);
const CHECK: Duration = Duration::from_millis(100);

struct Shown {
    id: u64,
    alert: Retained<NSAlert>,
    /// Allow, and the one that does not.
    buttons: [Retained<NSButton>; 2],
    /// Since when it has the keyboard without a break.
    since: Option<Instant>,
}

thread_local! {
    static SHOWN: RefCell<Option<Shown>> = const { RefCell::new(None) };
    /// Held while a server listens.
    static ACTIVITY: RefCell<Option<Retained<ProtocolObject<dyn NSObjectProtocol>>>> =
        const { RefCell::new(None) };
}

/// A sheet on the window. It shows only over nothing else: what is on the
/// window already stays.
pub fn ask_consent(id: u64, question: ConsentQuestion, answer: Answered) {
    on_main(Box::new(move || {
        let mtm = MainThreadMarker::new().expect("on the main thread");
        let free = |window: &Retained<_>| macos::is_free(window);
        let Some(window) = macos::window().filter(free) else {
            return answer(Answer::Unanswered);
        };
        let alert = NSAlert::new(mtm);
        alert.setMessageText(&NSString::from_str(&question.title));
        alert.setInformativeText(&NSString::from_str(&question.message));
        let allow = alert.addButtonWithTitle(&NSString::from_str(question.allow));
        // Not even once it is steady: Return may be meant for the App.
        allow.setKeyEquivalent(&NSString::from_str(""));
        let decline = alert.addButtonWithTitle(&NSString::from_str(question.decline));
        decline.setKeyEquivalent(&NSString::from_str("\u{1b}"));
        let sheet = alert.window();
        // It never keeps Hatch from quitting.
        sheet.setPreventsApplicationTerminationWhenModal(false);
        // Where the keyboard presses buttons, Space presses this one.
        sheet.setInitialFirstResponder(Some(&decline));
        let buttons = [allow, decline];
        for button in &buttons {
            button.setEnabled(false);
        }
        let answer = Cell::new(Some(answer));
        let ended = RcBlock::new(move |response: NSModalResponse| {
            macos::asked(None);
            SHOWN.take();
            if let Some(answer) = answer.take() {
                answer(if response == NSAlertFirstButtonReturn {
                    Answer::Yes
                } else if response == NSAlertSecondButtonReturn {
                    Answer::No
                } else {
                    Answer::Unanswered
                });
            }
        });
        macos::asked(Some(sheet));
        alert.beginSheetModalForWindow_completionHandler(&window, Some(&ended));
        SHOWN.set(Some(Shown {
            id,
            alert,
            buttons,
            since: None,
        }));
        watch();
    }));
}

/// The languages in System Settings, best first.
pub fn languages() -> Vec<String> {
    let languages = NSLocale::preferredLanguages();
    languages.iter().map(|tag| tag.to_string()).collect()
}

/// Takes the question `id` away, if it still shows: it goes unanswered.
/// Another one may show since the user answered it.
pub fn unask_consent(id: u64) {
    on_main(Box::new(move || {
        let sheet = SHOWN.with_borrow(|shown| {
            let shown = shown.as_ref().filter(|shown| shown.id == id);
            shown.map(|shown| shown.alert.window())
        });
        if let Some(sheet) = sheet
            && let Some(window) = sheet.sheetParent()
        {
            window.endSheet(&sheet);
        }
    }));
}

/// Lets the user answer once they can have seen the question, and no longer
/// while they are elsewhere.
fn watch() {
    let shows = SHOWN.with_borrow_mut(|shown| {
        let Some(shown) = shown else { return false };
        let now = Instant::now();
        let since = shown.alert.window().isKeyWindow().then(|| {
            // Its first moment, or the one it has had since.
            shown.since.unwrap_or(now)
        });
        shown.since = since;
        let steady = since.is_some_and(|since| now - since >= STEADY);
        for button in &shown.buttons {
            button.setEnabled(steady);
        }
        true
    });
    if shows && let Ok(next) = DispatchTime::try_from(CHECK) {
        let _ = DispatchQueue::main().after(next, watch);
    }
}

/// A server listens, or no longer does: meanwhile the system neither slows
/// the app down in the background (App Nap) nor ends it to save memory. The
/// Mac still sleeps when it would.
pub fn serves(serves: bool) {
    on_main(Box::new(move || {
        let process = NSProcessInfo::processInfo();
        let begun = serves.then(|| {
            process.beginActivityWithOptions_reason(
                NSActivityOptions::UserInitiatedAllowingIdleSystemSleep,
                &NSString::from_str("An App answers requests from the network"),
            )
        });
        if let Some(before) = ACTIVITY.replace(begun) {
            // SAFETY: the activity `beginActivityWithOptions` gave.
            unsafe { process.endActivity(&before) };
        }
    }));
}
