//! The window, the run loop and the system services of each platform. Each
//! module offers the same functions:
//!
//! - `NAME`: the platform `hello` names.
//! - `run(host)`: makes the window, starts the first engine and runs the
//!   UI thread until the app quits.
//! - `on_main(f)`: runs `f` on the UI thread, from any thread.
//! - `show_engine(start, channel, storage)`: on the UI thread, stops the
//!   engine the window shows and shows a new one.
//! - `bundle_id()`: the id of the app bundle the binary runs from, if any.
//! - `open_url(url)`: hands a URL to the system.
//! - `credentials(service)`: the system's credential store.
//! - `quit(code)`: ends the run loop; `run` returns `code`.
//! - `fatal(message)`: tells the person the app cannot start.

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub use macos::*;

#[cfg(windows)]
mod win;
#[cfg(windows)]
pub use win::*;
