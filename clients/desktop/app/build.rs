//! Finds the built-in platform UI (`pnpm desktop:platform-ui`) the binary
//! embeds: `HATCH_PLATFORM_UI_DIR`, else `clients/desktop/target/platform-ui`.
//! A copy another NSH release compiled is refused, because QuickJS does not
//! check bytecode: it would load and corrupt memory. Also checks what the
//! app is told of the central server.

use std::path::PathBuf;

/// The release of the `nsh-*` crates in `Cargo.toml`.
const NSH_VERSION: &str = "0.11.0";
const FILES: [&str; 3] = ["bundle.nshc", "capabilities.json", "nsh-version"];

/// Where the app's updates come from and who signs them: both or neither, or
/// the app would be released without the updates it was meant to have.
fn check_update_source() {
    let given = ["HATCH_CENTRAL_SERVER_URL", "HATCH_UPDATE_PUBLIC_KEY"].map(|name| {
        println!("cargo:rerun-if-env-changed={name}");
        std::env::var(name).is_ok_and(|value| !value.is_empty())
    });
    assert_eq!(
        given[0], given[1],
        "HATCH_CENTRAL_SERVER_URL and HATCH_UPDATE_PUBLIC_KEY go together"
    );
}

/// Embeds `app.manifest`, in the tests' binaries too: without it a layered
/// child window has no content.
fn embed_manifest(dir: &std::path::Path) {
    let manifest = dir.join("app.manifest");
    println!("cargo:rerun-if-changed={}", manifest.display());
    if std::env::var("CARGO_CFG_TARGET_ENV").is_ok_and(|env| env == "msvc") {
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
    }
}

/// Links `app.rc` into the program. Its compiler is Windows's own: a check of
/// the Windows code on another system goes without.
fn embed_resources(dir: &std::path::Path) {
    for file in ["app.rc", "icons/Hatch.ico"] {
        println!("cargo:rerun-if-changed={}", dir.join(file).display());
    }
    #[cfg(windows)]
    {
        let part = |name: &str| std::env::var(format!("CARGO_PKG_VERSION{name}")).unwrap();
        let (major, minor, patch) = (part("_MAJOR"), part("_MINOR"), part("_PATCH"));
        let version = [
            format!("VERSION_NUMBERS={major},{minor},{patch},0"),
            format!("VERSION_TEXT=\"{}\"", part("")),
        ];
        embed_resource::compile_for("app.rc", ["hatch-desktop"], &version)
            .manifest_required()
            .unwrap();
    }
}

/// The announcements' keys and the channel the server is told. Keys without a
/// server are a mistake; a server without keys has no announcements.
fn check_announcements() {
    let given = [
        "HATCH_CENTRAL_SERVER_URL",
        "HATCH_CENTRAL_SERVER_KEYS",
        "HATCH_RELEASE_CHANNEL",
    ]
    .map(|name| {
        println!("cargo:rerun-if-env-changed={name}");
        std::env::var(name).unwrap_or_default()
    });
    let [server, keys, channel] = given;
    assert!(
        keys.is_empty() || !server.is_empty(),
        "HATCH_CENTRAL_SERVER_KEYS needs HATCH_CENTRAL_SERVER_URL"
    );
    assert!(
        matches!(channel.as_str(), "" | "stable" | "beta"),
        "HATCH_RELEASE_CHANNEL is stable or beta"
    );
}

fn main() {
    check_update_source();
    check_announcements();
    println!("cargo:rerun-if-env-changed=HATCH_PLATFORM_UI_DIR");
    let manifest = PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").expect("cargo sets it"));
    embed_manifest(&manifest);
    embed_resources(&manifest);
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
