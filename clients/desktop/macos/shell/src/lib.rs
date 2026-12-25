//! `libhatch_desktop_shell.dylib`, in the `Frameworks` of Hatch.app: the
//! whole app behind one function. Hatch's own launcher calls it, and so do
//! the launchers in the applications made of one App, which stay as they were
//! made while Hatch is updated: the function keeps its name and its meaning
//! for good. A change of either is a new function beside it.

/// Runs the app of the process's own bundle on the main thread; its exit
/// status.
#[cfg(target_os = "macos")]
#[unsafe(no_mangle)]
pub extern "C" fn hatch_desktop_main_1() -> std::ffi::c_int {
    let done = hatch_desktop::main() == std::process::ExitCode::SUCCESS;
    if done { 0 } else { 1 }
}
