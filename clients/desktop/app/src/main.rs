//! The program by itself: a development run (`cargo run`), and the app on
//! Windows. On macOS the app is a launcher (`macos/launcher`) that loads the
//! same code as a library (`macos/shell`), so an application made of one App
//! runs it too.

// A release build on Windows opens no console window.
#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

fn main() -> std::process::ExitCode {
    hatch_desktop::main()
}
