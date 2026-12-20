//! Finds the built-in platform UI (`pnpm desktop:platform-ui`) the binary
//! embeds: `HATCH_PLATFORM_UI_DIR`, else `clients/desktop/target/platform-ui`.
//! A copy another NSH release compiled is refused, because QuickJS does not
//! check bytecode: it would load and corrupt memory.

use std::path::PathBuf;

/// The release of the `nsh-*` crates in `Cargo.toml`.
const NSH_VERSION: &str = "0.10.1";
const FILES: [&str; 3] = ["bundle.nshc", "capabilities.json", "nsh-version"];

fn main() {
    println!("cargo:rerun-if-env-changed=HATCH_PLATFORM_UI_DIR");
    let manifest = PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").expect("cargo sets it"));
    let dir = std::env::var_os("HATCH_PLATFORM_UI_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| manifest.join("../target/platform-ui"));
    // Not canonicalized: on Windows that gives a `\\?\` path, which takes
    // no `/` in the file names `include_bytes!` adds.
    let dir = std::path::absolute(&dir).expect("the directory has an absolute path");
    assert!(
        dir.is_dir(),
        "the built-in platform UI is missing at {}: run `pnpm desktop:platform-ui` first",
        dir.display()
    );
    println!("cargo:rerun-if-changed={}", dir.display());
    for file in FILES {
        let path = dir.join(file);
        assert!(
            path.is_file(),
            "{} is missing: run `pnpm desktop:platform-ui` again",
            path.display()
        );
        println!("cargo:rerun-if-changed={}", path.display());
    }
    let built = std::fs::read_to_string(dir.join("nsh-version")).unwrap_or_default();
    assert_eq!(
        built.trim(),
        NSH_VERSION,
        "the built-in platform UI was compiled by nsh {}, the host runs {NSH_VERSION}: run `pnpm desktop:platform-ui` again",
        built.trim()
    );
    println!("cargo:rustc-env=HATCH_PLATFORM_UI_DIR={}", dir.display());
}
