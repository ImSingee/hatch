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
    #[cfg(feature = "intents")]
    // SAFETY: it takes nothing.
    hatch_desktop::offer_shortcuts(|| unsafe { hatch_intents_changed() });
    let done = hatch_desktop::main() == std::process::ExitCode::SUCCESS;
    if done { 0 } else { 1 }
}

#[cfg(all(target_os = "macos", feature = "intents"))]
unsafe extern "C" {
    /// `macos/intents/Intents.swift`.
    fn hatch_intents_changed();
}

/// The Swift part's one call: `answer` gets `context` and an answer to
/// `request`, once, on any thread.
///
/// # Safety
/// `request` is `count` bytes, or null.
#[cfg(all(target_os = "macos", feature = "intents"))]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hatch_desktop_shortcuts(
    request: *const u8,
    count: usize,
    context: *mut std::ffi::c_void,
    answer: hatch_desktop::Answer,
) {
    let request = match request.is_null() {
        true => &[][..],
        // SAFETY: the caller's word.
        false => unsafe { std::slice::from_raw_parts(request, count) },
    };
    hatch_desktop::shortcuts(request, context, answer);
}
