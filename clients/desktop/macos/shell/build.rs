//! Names the library as an app has it, not by the path it was built at, and
//! links the Swift part into it (`scripts/build-intents-macos.sh`).

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-env-changed=HATCH_INTENTS_LIB");
    if std::env::var("CARGO_CFG_TARGET_OS").is_ok_and(|os| os != "macos") {
        return;
    }
    println!("cargo:rustc-cdylib-link-arg=-Wl,-install_name,@rpath/libhatch_desktop_shell.dylib");
    if std::env::var_os("CARGO_FEATURE_INTENTS").is_none() {
        return;
    }
    let library = std::env::var("HATCH_INTENTS_LIB")
        .expect("HATCH_INTENTS_LIB names what scripts/build-intents-macos.sh made");
    println!("cargo:rerun-if-changed={library}");
    let sdk = std::process::Command::new("xcrun")
        .args(["--sdk", "macosx", "--show-sdk-path"])
        .output()
        .expect("xcrun runs");
    let sdk = String::from_utf8(sdk.stdout).expect("a path");
    // All of it: nothing here names the types the system looks for.
    println!("cargo:rustc-cdylib-link-arg=-Wl,-force_load,{library}");
    // Swift's own libraries, which are the system's.
    println!("cargo:rustc-cdylib-link-arg=-L{}/usr/lib/swift", sdk.trim());
    // Rust links for a macOS without Swift's concurrency, which the linker then
    // names by @rpath. As Xcode does.
    println!("cargo:rustc-cdylib-link-arg=-Wl,-rpath,/usr/lib/swift");
}
