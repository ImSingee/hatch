//! The window, the run loop and the system services of each platform. Each
//! module offers the same functions:
//!
//! - `NAME`: the platform `hello` names.
//! - `begin()`: what a run does before anything else.
//! - `os_version()`: the system's version, as the central server is told it.
//! - `run(host, app, ended)`: makes the window, starts the first engine once it
//!   shows ([`spawn_launch`]) and runs the UI thread until the app quits.
//!   Then stops every engine and calls `ended`, once. macOS may end the
//!   process there, so `run` need not return. With `app` the window and the
//!   menu are that App's.
//! - `own_app()`: the App this process is the application of (an error where
//!   the platform makes none).
//! - `open_in_hatch(link)`: from such an application, opens a `hatch:` link
//!   in the Hatch it belongs to; whether there is one.
//! - `applications(paths)`: what makes the applications of one App (`None`:
//!   this copy makes none, and the host lists no `standalone`).
//! - `come_forward()`: on the UI thread, brings the window to the front.
//! - `launch_link()`: the `hatch:` link the system started this process with
//!   as its argument. macOS hands an app its links once it launched.
//! - `hand_over(data, link)`: has the copy that runs with `data` show its
//!   window and open `link`, which stays with this start when none does;
//!   `HAND_OVER` is how long a start tries.
//! - `on_main(f)`: runs `f` on the UI thread, from any thread.
//! - `show_engine(start, channel, storage)`: on the UI thread, stops the
//!   engine the window shows and shows a new one.
//! - `show_ground(ground)`: on the UI thread, draws the title bar in the
//!   colour the window's content is drawn on.
//! - `bundle_id()`: the id of the app the binary runs from, if it is laid out
//!   as one (macOS: a bundle).
//! - `installation()`: what an update of the app replaces (`None`: the app
//!   cannot be updated).
//! - `start_again(executable)`: opens the app `executable` is in once this
//!   process exited: the last call of a run.
//! - `development_run()`: whether this is a development run (`cargo run`),
//!   which never takes the released app's data and credentials.
//! - `open_url(url)`: hands a URL to the system.
//! - `copy(text)`: on the UI thread, puts `text` on the clipboard; whether it
//!   is there now.
//! - `ask(question, answer)`: shows a dialog on the window, from any thread,
//!   and answers whether the user agreed.
//! - `ask_consent(id, question, answer)`, `unask_consent(id)`: asks whether an
//!   App may do something, and takes that question away unanswered, from any
//!   thread (macOS alone, where Apps can have a server).
//! - `languages()`: the languages the user prefers, best first, for that
//!   question (macOS alone).
//! - `downloads_folder()`: the user's Downloads folder, where the platform
//!   saves downloads (`None`: the host lists no `downloads`).
//! - `mark_download(file)`: marks a file as one from the network, from any
//!   thread.
//! - `downloaded(file)`: tells the system of a download there, from any
//!   thread.
//! - `notifications()`: whether the system shows this app's notifications
//!   (`false`: the host follows none).
//! - `notify(notice)`, `withdraw(which)`: shows one, and takes some away,
//!   from any thread and in the order called.
//! - `menu_bar(paths, app)`: what the host needs to have items in the
//!   system's menu bar (`None`: the platform has none, and the host lists no
//!   `menuBar`). `app` is the App this is the application of.
//! - `show_menu_bar(host, items)`: draws these and no others, from any thread.
//! - `serve_media(host, user_agent, runtime)`: on the UI thread, has the host
//!   play the Apps' sound and video, where the platform does (macOS).
//! - `credentials(service)`: the system's credential store.
//! - `quit(code)`: ends the run loop; `run` returns `code`.
//! - `fatal(message)`: tells the person the app cannot start.
//! - `begin_quietly()`, `is_quiet()`: this run shows nothing until the user
//!   brings the app out ([`hatch_desktop_core::host::Host::start_quietly`]),
//!   and whether that is yet to come; both on the UI thread. `in_use(used)`,
//!   `unused(host)`: the core's calls of these names, from any thread (macOS
//!   alone, whose Shortcuts start apps).
//! - `offer_shortcuts(changed)`, `started_for_shortcut()`,
//!   `serve_shortcuts(host, runtime)`, `ask_shortcuts(…)`,
//!   `shortcuts_changed()`: the Apps' actions in the system's Shortcuts (macOS
//!   alone).
//! - `apps_runner(host)`: what runs App sessions, where the platform shows
//!   them (`None`: the host lists no App capability).

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub use macos::*;
#[cfg(target_os = "macos")]
mod macos_applications;
#[cfg(target_os = "macos")]
mod macos_apps;
#[cfg(target_os = "macos")]
mod macos_downloads;
#[cfg(target_os = "macos")]
mod macos_fullscreen;
#[cfg(target_os = "macos")]
mod macos_icon;
#[cfg(target_os = "macos")]
mod macos_links;
#[cfg(target_os = "macos")]
mod macos_login;
#[cfg(all(target_os = "macos", test))]
mod macos_main_thread;
#[cfg(target_os = "macos")]
mod macos_media;
#[cfg(target_os = "macos")]
mod macos_menu_bar;
#[cfg(target_os = "macos")]
mod macos_notices;
#[cfg(target_os = "macos")]
mod macos_quiet;
#[cfg(target_os = "macos")]
mod macos_serving;
#[cfg(target_os = "macos")]
mod macos_shortcuts;
#[cfg(target_os = "macos")]
mod macos_standalone;
#[cfg(target_os = "macos")]
pub use macos_applications::applications;
#[cfg(target_os = "macos")]
pub use macos_apps::apps_runner;
#[cfg(target_os = "macos")]
pub use macos_downloads::{downloaded, downloads_folder, mark_download};
#[cfg(target_os = "macos")]
pub use macos_links::{HAND_OVER, hand_over};
#[cfg(target_os = "macos")]
pub use macos_media::serve_media;
#[cfg(target_os = "macos")]
pub use macos_menu_bar::{menu_bar, show_menu_bar};
#[cfg(target_os = "macos")]
pub use macos_notices::{notifications, notify, withdraw};
#[cfg(target_os = "macos")]
pub use macos_quiet::{begin_quietly, in_use, is_quiet, unused};
#[cfg(target_os = "macos")]
pub use macos_serving::{ask_consent, languages, unask_consent};
#[cfg(target_os = "macos")]
pub use macos_shortcuts::{
    Answer, ask as ask_shortcuts, changed as shortcuts_changed, offer as offer_shortcuts,
    serve as serve_shortcuts, started_for_one as started_for_shortcut,
};
#[cfg(target_os = "macos")]
pub use macos_standalone::{open_in_hatch, own_app, say_where};

#[cfg(windows)]
mod win;
#[cfg(windows)]
pub use win::*;
#[cfg(windows)]
mod win_access;
#[cfg(windows)]
mod win_apps;
#[cfg(all(windows, test))]
mod win_bench;
#[cfg(windows)]
mod win_cover;
#[cfg(windows)]
mod win_dialog;
#[cfg(windows)]
mod win_downloads;
#[cfg(windows)]
mod win_install;
#[cfg(windows)]
mod win_links;
#[cfg(windows)]
mod win_menu;
#[cfg(windows)]
mod win_notices;
#[cfg(windows)]
mod win_open;
#[cfg(windows)]
mod win_pick;
#[cfg(windows)]
mod win_place;
#[cfg(windows)]
mod win_share;
#[cfg(windows)]
mod win_web;
#[cfg(windows)]
pub use win_apps::apps_runner;
#[cfg(windows)]
pub use win_downloads::{downloaded, downloads_folder, mark_download};
#[cfg(windows)]
pub use win_install::{begin, bundle_id, development_run, installation, start_again};
#[cfg(windows)]
pub use win_links::{HAND_OVER, hand_over, launch_link};
#[cfg(windows)]
pub use win_notices::{notifications, notify, withdraw};
#[cfg(windows)]
pub use win_open::open_url;
#[cfg(windows)]
pub use win_pick::copy;

/// Starts the first engine off the UI thread ([`hatch_desktop_core::host::Host::launch`]):
/// it reads the credential store, which may wait on the user.
fn spawn_launch(host: &std::sync::Arc<crate::shell::DesktopHost>) {
    let host = host.clone();
    std::thread::Builder::new()
        .name("hatch-launch".into())
        .spawn(move || host.launch())
        .expect("the launch thread starts");
}
