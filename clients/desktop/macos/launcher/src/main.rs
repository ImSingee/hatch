//! The executable of Hatch.app, and of each application Hatch makes of one
//! App. It loads the app's code (`macos/shell`) as a library and runs it, so
//! the process is the bundle's own (its Dock icon, menu bar name,
//! notifications and Keychain access) while the code is the installed
//! Hatch's.
//!
//! In Hatch.app the library is beside it. An application made of an App has
//! none: its `Info.plist` names the Hatch it belongs to (`HatchOwner`, a
//! bundle id), and the launcher looks for that where Hatch last said it is
//! (`app-path` and `app-bookmark` in Hatch's data), then where the system
//! knows one. Nothing in
//! the application changes when Hatch is updated or moved, so macOS keeps
//! what the user allowed it.

#[cfg(target_os = "macos")]
mod macos;

#[cfg(target_os = "macos")]
fn main() -> std::process::ExitCode {
    macos::main()
}

#[cfg(not(target_os = "macos"))]
fn main() {
    eprintln!("hatch-launcher is for macOS");
}
