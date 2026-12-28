//! Hatch for the desktop (macOS and Windows): one window that runs the
//! platform UI on NSH and answers its host contract
//! (`docs/platform-ui-host.md`). The built-in copy is the instance picker;
//! signed in, an engine runs the platform UI of that instance.
//!
//! Environment:
//! - `HATCH_DESKTOP_PROFILE`: keep everything in a separate copy (see
//!   `paths`), for development and acceptance runs. An app bundle made with
//!   `scripts/bundle-macos.sh --profile` runs the profile its id names.
//! - `HATCH_DESKTOP_SMOKE=1`: keep nothing (a scratch directory and
//!   credentials in memory), exit 0 once the platform UI started and its
//!   first calls were answered, exit 1 after 60 seconds.
//! - `HATCH_DESKTOP_QUIET=1`: on macOS, a development build with a profile
//!   starts as the system starts Hatch for a shortcut: nothing shows until
//!   the app is opened, and it ends by itself. Any other copy starts as ever.
//! - `HATCH_DESKTOP_LOG`: the log filter (`env_logger`), `info` by default.

mod builtin;
mod paths;
mod platform;
mod shell;

use hatch_desktop_core::announcements::{Announcements, CentralServer, Client};
#[cfg(target_os = "macos")]
use hatch_desktop_core::applications;
use hatch_desktop_core::downloads::Folders;
use hatch_desktop_core::host::{Host, HostApps, HostInfo, START_TIMEOUT, UiPackages};
use hatch_desktop_core::instance::Instances;
use hatch_desktop_core::links;
use hatch_desktop_core::store::{Credentials, InstanceStore, MemoryCredentials};
use hatch_desktop_core::ui_packages::PlatformUiPackages;
use hatch_desktop_core::updates::{Source, Updates};
use paths::{Identity, Paths};
use shell::{DesktopShell, Smoke};
use std::process::ExitCode;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// How the host names itself to people and instances.
const PRODUCT: &str = "Hatch Desktop";
/// The central server and the key its updates are signed with, given when
/// the app is built (`build.rs`, `HATCH_CENTRAL_SERVER_URL` and
/// `HATCH_UPDATE_PUBLIC_KEY`). Without them the app looks for no updates and
/// says nothing about any.
const CENTRAL_SERVER: Option<&str> = option_env!("HATCH_CENTRAL_SERVER_URL");
const UPDATE_KEY: Option<&str> = option_env!("HATCH_UPDATE_PUBLIC_KEY");
/// The keys the server signs its announcements with, and the channel it is
/// told (`HATCH_CENTRAL_SERVER_KEYS`, `HATCH_RELEASE_CHANNEL`). Without a key
/// the app asks for no announcements.
const ANNOUNCEMENT_KEYS: Option<&str> = option_env!("HATCH_CENTRAL_SERVER_KEYS");
const CHANNEL: Option<&str> = option_env!("HATCH_RELEASE_CHANNEL");
const VERSION: &str = env!("CARGO_PKG_VERSION");
const SMOKE_DEADLINE: Duration = Duration::from_secs(60);

/// Set to 1, the app only says whether it can find its updates
/// ([`check_updates`]) and shows nothing.
const CHECK_UPDATES: &str = "HATCH_DESKTOP_CHECK_UPDATES";

/// Set to 1, the application of one App only ends its session
/// ([`end_session`]) and shows nothing: Hatch asks it to, before it replaces
/// or removes it.
#[cfg(target_os = "macos")]
pub(crate) const END_SESSION: &str = "HATCH_DESKTOP_END_SESSION";
/// How long the instance has to answer that.
#[cfg(target_os = "macos")]
const REVOKE_DEADLINE: Duration = Duration::from_secs(5);

/// The whole app, on the thread the process started on.
pub fn main() -> ExitCode {
    env_logger::Builder::from_env(
        env_logger::Env::new()
            .filter_or("HATCH_DESKTOP_LOG", "info")
            .write_style("HATCH_DESKTOP_LOG_STYLE"),
    )
    .init();
    if std::env::var(CHECK_UPDATES).is_ok_and(|v| v == "1") {
        return check_updates();
    }
    #[cfg(target_os = "macos")]
    if std::env::var(END_SESSION).is_ok_and(|v| v == "1") {
        return end_session();
    }
    platform::begin();
    let smoke = std::env::var("HATCH_DESKTOP_SMOKE").is_ok_and(|v| v == "1");
    match run(smoke) {
        Ok(code) => code,
        Err(error) => {
            log::error!("hatch: {error}");
            // Nobody answers a dialog there.
            if !smoke {
                platform::fatal(&error);
            }
            ExitCode::FAILURE
        }
    }
}

/// The app's updates, for an app that has a server for them and can be
/// replaced.
fn updates(root: std::path::PathBuf) -> Result<Option<Updates>, String> {
    let server = CENTRAL_SERVER.unwrap_or_default();
    let (Some(id), Some(app)) = (platform::bundle_id(), platform::installation()) else {
        return Ok(None);
    };
    let source = Source {
        server,
        public_key: UPDATE_KEY.unwrap_or_default(),
        id: &id,
        version: VERSION,
    };
    Updates::new(source, app, root)
}

/// The central server for the announcements, if the app was built with one
/// and a key. Plain `http:` to this computer is a development build's.
fn announcing_server() -> Result<Option<CentralServer>, String> {
    CentralServer::new(
        CENTRAL_SERVER.unwrap_or_default(),
        ANNOUNCEMENT_KEYS.unwrap_or_default(),
        cfg!(debug_assertions),
    )
}

fn announcements(file: std::path::PathBuf) -> Result<Option<Announcements>, String> {
    let client = Client {
        name: platform::NAME,
        version: VERSION,
        // The app has no other build number (`CFBundleVersion`).
        build: VERSION,
        channel: CHANNEL.filter(|c| !c.is_empty()).unwrap_or("stable"),
        os_version: &platform::os_version(),
    };
    let server = announcing_server()?;
    Ok(server.map(|server| Announcements::new(server, &client, file)))
}

/// For `scripts/package-update-macos.sh` and `scripts/bundle-windows.ps1`: an
/// app released with a mistyped address or key would never find an update
/// again, not even the one that corrects it. On success it prints the address
/// and the key, a line each, as they were given to the build: the first of
/// those scripts compares them with the ones it publishes for.
fn check_updates() -> ExitCode {
    match announcing_server() {
        Ok(Some(_)) => {}
        Ok(None) => eprintln!("this app shows no announcements: it was built without a key"),
        Err(why) => {
            eprintln!("this app would show no announcements: {why}");
            return ExitCode::FAILURE;
        }
    }
    // Nothing is written there: only a download would be.
    match updates(std::env::temp_dir()) {
        Ok(Some(_)) => {
            for given in [CENTRAL_SERVER, UPDATE_KEY] {
                println!("{}", given.unwrap_or_default());
            }
            return ExitCode::SUCCESS;
        }
        Ok(None) => eprintln!("this app has no updates"),
        Err(why) => eprintln!("this app would find no updates: {why}"),
    }
    ExitCode::FAILURE
}

/// Ends the session of the application this process is, without a window and
/// without a question of the system's: 0 once it is gone from here.
#[cfg(target_os = "macos")]
fn end_session() -> ExitCode {
    let end = || -> Result<(), String> {
        let identity = paths::identity_for(
            platform::bundle_id().as_deref(),
            Err(std::env::VarError::NotPresent),
            false,
        )?;
        if !matches!(identity, Identity::App(_)) {
            return Err("only the application of an App ends its session so".into());
        }
        let origin = platform::own_app()?.origin;
        let paths = Paths::of(identity)?;
        let Some(_lock) = paths.lock()? else {
            return Err("it is still open".into());
        };
        let credentials = platform::silent_credentials(&paths.credentials_service())?;
        let mut store = InstanceStore::open(Some(paths.instances_file()), credentials);
        let instances = Instances::new(&format!("{PRODUCT}/{VERSION} ({})", platform::NAME));
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|e| e.to_string())?;
        runtime.block_on(applications::end_session(
            &mut store,
            &instances,
            &origin,
            REVOKE_DEADLINE,
        ))
    };
    match end() {
        Ok(()) => ExitCode::SUCCESS,
        Err(why) => {
            log::error!("hatch: the session was not ended: {why}");
            ExitCode::FAILURE
        }
    }
}

/// Whether this run shows nothing until the user brings the app out: the
/// system started it `for_shortcut`, or `HATCH_DESKTOP_QUIET` says to, which
/// the released app does not read, whatever profile it runs. An application
/// of one App has no shortcuts.
#[cfg(target_os = "macos")]
fn starts_quietly(
    identity: &Identity,
    bundle_id: Option<&str>,
    variable: Option<&str>,
    for_shortcut: bool,
) -> bool {
    let told = matches!(identity, Identity::Profile(_))
        && bundle_id != Some(paths::BUNDLE_ID)
        && variable == Some("1");
    !matches!(identity, Identity::App(_)) && (for_shortcut || told)
}

/// This build has the Swift part that offers the Apps' actions to Shortcuts
/// and Siri (`macos/shell`), which `changed` tells of a change. Before
/// [`main`].
#[cfg(target_os = "macos")]
pub fn offer_shortcuts(changed: fn()) {
    platform::offer_shortcuts(changed);
}

/// What that part asks: `answer` gets `context` and an answer to `request`,
/// once, on any thread.
#[cfg(target_os = "macos")]
pub fn shortcuts(request: &[u8], context: *mut std::ffi::c_void, answer: Answer) {
    platform::ask_shortcuts(request, context, answer);
}

#[cfg(target_os = "macos")]
pub use platform::Answer;

/// Holds this copy for this process; `None` when the process that has it
/// took over what this one was started for. What nobody took stays in
/// `link`, for this process to open.
fn hold(paths: &Paths, link: &mut Option<String>) -> Result<Option<std::fs::File>, String> {
    let end = Instant::now() + platform::HAND_OVER;
    loop {
        if let Some(lock) = paths.lock()? {
            return Ok(Some(lock));
        }
        // The Hatch that runs is not to come forward for a shortcut.
        #[cfg(target_os = "macos")]
        let hands = !platform::is_quiet();
        #[cfg(not(target_os = "macos"))]
        let hands = true;
        if hands && platform::hand_over(paths.root(), link) {
            return Ok(None);
        }
        if Instant::now() >= end {
            return Err(
                "Hatch is already running with this data; use that window, or quit it first".into(),
            );
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn run(smoke: bool) -> Result<ExitCode, String> {
    let identity = paths::identity_for(
        platform::bundle_id().as_deref(),
        std::env::var("HATCH_DESKTOP_PROFILE"),
        platform::development_run(),
    )?;
    let app = match &identity {
        Identity::App(_) => Some(platform::own_app()?),
        _ => None,
    };
    #[cfg(target_os = "macos")]
    if !smoke
        && starts_quietly(
            &identity,
            platform::bundle_id().as_deref(),
            std::env::var("HATCH_DESKTOP_QUIET").ok().as_deref(),
            platform::started_for_shortcut(),
        )
    {
        log::info!("hatch: starts without showing itself");
        platform::begin_quietly()?;
    }
    let (paths, credentials, smoke): (Paths, Arc<dyn Credentials>, _) = if smoke {
        let root = std::env::temp_dir().join(format!("hatch-desktop-smoke-{}", std::process::id()));
        // Its own thread, so it fires even when the UI thread hangs.
        let scratch = root.clone();
        std::thread::spawn(move || {
            std::thread::sleep(SMOKE_DEADLINE);
            eprintln!(
                "hatch-desktop smoke: the platform UI did not answer within {SMOKE_DEADLINE:?}"
            );
            let _ = std::fs::remove_dir_all(scratch);
            std::process::exit(1);
        });
        (
            Paths::at(root),
            Arc::new(MemoryCredentials::default()),
            Some(Arc::new(Smoke::default())),
        )
    } else {
        let paths = Paths::of(identity)?;
        let credentials = platform::credentials(&paths.credentials_service());
        (paths, credentials, None)
    };
    // One process per copy: two would each write the instance list and the
    // same credentials from what they last read, and could pair one's
    // user with the other's token. Held until the window closes.
    let mut link = platform::launch_link();
    let Some(lock) = hold(&paths, &mut link)? else {
        return Ok(ExitCode::SUCCESS);
    };
    log::info!("hatch: data in {}", paths.root().display());
    #[cfg(target_os = "macos")]
    if smoke.is_none() && app.is_none() {
        platform::say_where(&paths);
    }
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .thread_name("hatch-io")
        .enable_all()
        .build()
        .map_err(|e| format!("the I/O runtime did not start: {e}"))?;
    // The credential store is asked once the window shows (`Host::launch`).
    let mut store = InstanceStore::open(Some(paths.instances_file()), credentials);
    if let Some(settings) = paths.tauri_settings_file() {
        store.adopt(&settings);
    }
    // Only a list read whole names all the storage in use: one that could
    // not be read leaves every instance's storage as it is.
    if store.whole() {
        paths.sweep(store.storages().iter().map(String::as_str));
    } else {
        log::warn!("hatch: the saved instances were not read whole; no storage is cleaned up");
    }
    let user_agent = format!("{PRODUCT}/{VERSION} ({})", platform::NAME);
    let instances = Instances::new(&user_agent);
    let info = HostInfo {
        name: PRODUCT.into(),
        version: VERSION.into(),
        platform: platform::NAME.into(),
        links: true,
        notifications: platform::notifications(),
        app: app.clone(),
    };
    // About 5 seconds for the description and the trust material
    // ("Starting it"): the UI never waits for them.
    let packages = PlatformUiPackages::new(
        paths.packages_root(),
        paths.trust_root(),
        builtin::terms(),
        platform::host_profile(),
        VERSION,
        &builtin::build_parts(),
        Duration::from_secs(5),
    );
    let applications = smoke
        .is_none()
        .then(|| platform::applications(&paths))
        .flatten();
    let last_slug = paths.last_slug_file();
    // Smoke runs keep out of the user's menu bar.
    let menu_bar = smoke
        .is_none()
        .then(|| platform::menu_bar(&paths, app.as_ref()))
        .flatten();
    let root = paths.root().to_owned();
    let (app_data, app_packages) = (paths.app_data_root(), paths.app_packages_root());
    let (staging, shared) = (paths.downloads_root(), paths.shared_root());
    let updates_root = paths.updates_root();
    let announcements_file = paths.announcements_file();
    let host = Host::new(
        DesktopShell::new(paths, smoke.clone()),
        instances,
        runtime.handle().clone(),
        store,
        info,
        Some(UiPackages {
            cache: Arc::new(packages),
            start_timeout: START_TIMEOUT,
        }),
    );
    DesktopShell::bind(&host);
    host.keep_to_the_app(last_slug);
    if let Some(link) = link {
        host.open_link(&links::from_system(&link));
    }
    if let Some(downloads) = platform::downloads_folder() {
        host.serve_downloads(Folders {
            downloads,
            staging,
            shared,
        });
    }
    if let Some(applications) = applications {
        host.serve_applications(applications);
    }
    if let Some(menu_bar) = menu_bar {
        host.serve_menu_bar(menu_bar);
    }
    if let Some(runner) = platform::apps_runner(&host) {
        host.serve_apps(HostApps {
            runner,
            data: app_data,
            packages: app_packages,
        });
        #[cfg(target_os = "macos")]
        if smoke.is_none() {
            platform::serve_media(&host, &user_agent, runtime.handle().clone());
        }
    }
    #[cfg(target_os = "macos")]
    if smoke.is_none() && app.is_none() {
        platform::serve_shortcuts(&host, runtime.handle().clone());
    }
    // The application of an App has Hatch's code, which Hatch updates.
    if smoke.is_none() && app.is_none() {
        match updates(updates_root) {
            Ok(Some(updates)) => host.serve_updates(updates),
            Ok(None) => {}
            Err(why) => log::error!("hatch: no updates: {why}"),
        }
        match announcements(announcements_file) {
            Ok(Some(announcements)) => host.serve_announcements(announcements),
            Ok(None) => {}
            Err(why) => log::error!("hatch: no announcements: {why}"),
        }
    }
    let updated = host.clone();
    let scratch = smoke.is_some().then_some(root);
    let mut code = platform::run(
        host,
        app,
        Box::new(move || {
            // Tasks still under way may write the list: they end before the
            // lock goes, and the lock before its directory (Windows removes
            // no open file). It also keeps the next process, which clears
            // what an update left, from starting before the update is done.
            runtime.shutdown_timeout(Duration::from_secs(1));
            let program = std::env::current_exe();
            let ending = updated.finish_update();
            drop(lock);
            if ending.restart
                && let Err(e) = ending
                    .updated
                    .map_or(program, Ok)
                    .and_then(|program| platform::start_again(&program))
            {
                log::error!("hatch: the app does not start again: {e}");
            }
            if let Some(scratch) = scratch {
                let _ = std::fs::remove_dir_all(scratch);
            }
        }),
    );
    if let Some(smoke) = &smoke {
        // The window closed before the UI answered: not a passing run.
        if !smoke.passed() {
            eprintln!("hatch-desktop smoke: the window closed before the platform UI answered");
            code = ExitCode::FAILURE;
        }
    }
    Ok(code)
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn a_start_is_quiet_for_a_shortcut_or_where_a_development_build_is_told_so() {
        let profile = Identity::Profile("dev".into());
        let bundle = Some("app.hatch.desktop.next.dev");
        assert!(starts_quietly(&profile, None, Some("1"), false));
        assert!(starts_quietly(&profile, bundle, Some("1"), false));
        assert!(!starts_quietly(&profile, bundle, None, false));
        assert!(starts_quietly(&profile, bundle, None, true));
        let released = Some(paths::BUNDLE_ID);
        for of in [Identity::Released, profile] {
            assert!(!starts_quietly(&of, released, Some("1"), false));
            assert!(starts_quietly(&of, released, None, true));
        }
    }
}
