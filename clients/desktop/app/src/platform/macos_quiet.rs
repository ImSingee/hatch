//! A Hatch started for a shortcut ([`Host::start_quietly`]): no icon in the
//! Dock, no menu bar, no window and no question of the Keychain's, until the
//! user brings it out. It ends by itself once it was not used for a while.
//!
//! [`Host::start_quietly`]: hatch_desktop_core::host::Host::start_quietly

use super::macos_media::{self, Activity, keep};
use super::on_main;
use crate::shell::DesktopHost;
use nsh_platform_macos::objc2::MainThreadMarker;
use nsh_platform_macos::objc2_app_kit::{NSApplication, NSApplicationActivationPolicy};
use nsh_platform_macos::objc2_foundation::{NSActivityOptions, ns_string};
use security_framework::os::macos::keychain::{KeychainUserInteractionLock, SecKeychain};
use std::cell::RefCell;
use std::sync::Arc;

struct Quiet {
    /// The Keychain asks nothing as long as this is there.
    silence: KeychainUserInteractionLock,
    /// Once it runs.
    host: Option<Arc<DesktopHost>>,
}

thread_local! {
    static QUIET: RefCell<Option<Quiet>> = const { RefCell::new(None) };
    /// The system lets the process run while a shortcut uses it.
    static USED: Activity = const { RefCell::new(None) };
}

/// The Keychain refuses what it would ask the user about, in the whole
/// process, until what this returns is dropped.
pub(super) fn silence_keychain() -> Result<KeychainUserInteractionLock, String> {
    SecKeychain::disable_user_interaction().map_err(|e| format!("Keychain: {e}"))
}

/// This run is a quiet one. On the main thread, before anything asks the
/// Keychain.
pub fn begin_quietly() -> Result<(), String> {
    let silence = silence_keychain()?;
    QUIET.set(Some(Quiet {
        silence,
        host: None,
    }));
    Ok(())
}

/// Whether the user has yet to see this Hatch. On the main thread.
pub fn is_quiet() -> bool {
    QUIET.with_borrow(Option::is_some)
}

/// In place of the first window and the launch.
pub(super) fn start(host: &Arc<DesktopHost>) {
    QUIET.with_borrow_mut(|quiet| {
        if let Some(quiet) = quiet {
            quiet.host = Some(host.clone());
        }
    });
    host.start_quietly();
}

/// The user brings Hatch out: a quiet one becomes as they start it. Called
/// before the window shows, whatever shows it.
pub(super) fn appear() {
    let Some(Quiet { silence, host }) = QUIET.take() else {
        return;
    };
    drop(silence);
    let mtm = MainThreadMarker::new().expect("on the main thread");
    let app = NSApplication::sharedApplication(mtm);
    app.setActivationPolicy(NSApplicationActivationPolicy::Regular);
    // A test keeps out of the user's way.
    #[cfg(not(test))]
    #[allow(deprecated)]
    app.activateIgnoringOtherApps(true);
    if let Some(host) = host {
        host.appear();
        super::spawn_launch(&host);
    }
}

/// A shortcut uses the app, or no longer does. Any thread.
pub fn in_use(used: bool) {
    on_main(Box::new(move || {
        // The Mac still sleeps when it would.
        let how = NSActivityOptions::UserInitiatedAllowingIdleSystemSleep;
        let why = ns_string!("A shortcut uses an App");
        USED.with(|activity| keep(activity, used, how, why));
    }));
}

/// Nobody used the quiet Hatch for a while: it ends, unless that changed
/// meanwhile. Any thread.
pub fn unused(host: Arc<DesktopHost>) {
    on_main(Box::new(move || {
        if macos_media::plays() {
            // An action started that: another while.
            drop(host.begin_use());
        } else if host.may_end() {
            // Another start is to wait for the end, not be taken by this one.
            super::macos_links::leave();
            super::macos::stop();
        }
    }));
}

#[cfg(test)]
pub(super) mod tests {
    use super::super::macos::{self, run, show_window, stop, window};
    use super::super::macos_fullscreen::tests::host;
    use super::*;
    use dispatch2::{DispatchQueue, DispatchTime};
    use nsh_platform_apple::headless;
    use std::process::ExitCode;
    use std::time::{Duration, Instant};

    fn later(then: impl FnOnce() + Send + 'static) {
        let time = DispatchTime::try_from(Duration::from_millis(500)).unwrap();
        DispatchQueue::main().after(time, then).unwrap();
    }

    /// Ends the run once the platform UI is there.
    fn launched(since: Instant) {
        later(move || {
            if !macos::tests::has_engine() {
                assert!(since.elapsed() < Duration::from_secs(20), "no launch");
                return launched(since);
            }
            assert!(USED.with_borrow(Option::is_none));
            stop();
        });
    }

    /// The whole run of the app, but for what `main` makes it with.
    pub fn a_quiet_hatch_appears(mtm: MainThreadMarker) {
        headless::enable(mtm);
        macos::host_profile();
        let dir = tempfile::tempdir().unwrap();
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let host = host(dir.path(), &runtime);
        begin_quietly().unwrap();
        let asks = || SecKeychain::user_interaction_allowed().unwrap();
        let used = host.begin_use();
        later(move || {
            let mtm = MainThreadMarker::new().unwrap();
            let app = NSApplication::sharedApplication(mtm);
            let policy = app.activationPolicy();
            assert_eq!(policy, NSApplicationActivationPolicy::Prohibited);
            assert!(is_quiet() && !asks());
            assert!(app.windows().iter().all(|it| !it.isVisible()));
            assert!(USED.with_borrow(Option::is_some));
            // What it shows needs an engine: none was made.
            assert!(!macos::tests::has_engine());
            show_window();
            assert!(!is_quiet() && asks());
            assert!(window().unwrap().isVisible());
            drop(used);
            launched(Instant::now());
        });
        let app = super::super::macos_fullscreen::application(mtm);
        let code = run(host, None, Box::new(|| {}));
        assert_eq!(format!("{code:?}"), format!("{:?}", ExitCode::SUCCESS));
        assert_eq!(
            app.activationPolicy(),
            NSApplicationActivationPolicy::Regular
        );
        macos::tests::forget();
    }

    #[test]
    fn nothing_shows_until_the_user_brings_it_out() {
        super::super::macos_main_thread::run("a quiet Hatch appears");
    }
}
