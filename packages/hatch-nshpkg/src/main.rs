//! `hatch-nshpkg`: the platform's signing tool for native App packages.
//!
//! A build (the Builder or `hatch app deploy --local`) signs its `.nshpkg`
//! with a throwaway key of its own; the platform never trusts that key. When
//! the platform accepts the build it extracts the package's files into an
//! unsigned *package input* (`extract`), with the capabilities the platform
//! derived itself. Each time a deployment becomes live the platform builds a
//! new package from that input with the activation's build number and signs
//! it with its release key (`pack`). The code is the same bytes every time:
//! a rollback ships the older code under a newer build, which shells accept.
//!
//! The root key certifies release keys (`keygen` for the first one,
//! `certify` for each one that replaces it) and signs revocation lists
//! (`revoke`), which shells apply in sequence order.
//!
//! Every command prints one JSON object to stdout. A refused input exits 3
//! with `{"error":{"code","message"}}`, a usage error exits 2, anything else
//! exits 1. Secret keys are read from files and never printed.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::Write as _;
use std::os::unix::fs::{OpenOptionsExt as _, PermissionsExt as _};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use nsh_package::{
    App, Certificate, Contents, NshmRequirement, PublicKey, Revocations, SecretKey, TrustStore,
    build, certify, revoke, verify_signature,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest as _, Sha256};

/// The QuickJS bytecode format of the NSH 0.10.1 runtime (that release's
/// `nsh_js::BYTECODE_VERSION`). Packages carry bytecode only for this
/// version; the version of `nsh-package` pins it.
const BYTECODE_VERSION: &str = "quickjs-ng-0.18.0+d7215b0/bc29/le";
const NSH_PACKAGE_VERSION: &str = nsh_package::RUNTIME_VERSION;
/// The format of the package input directory (`package-input.json`).
const INPUT_FORMAT: &str = "hatch-nsh-package-input-v1";
const INPUT_FILE: &str = "package-input.json";
const FILES_DIR: &str = "files";
/// Every command, so the platform can tell a binary built before one.
const COMMANDS: [&str; 6] = ["keygen", "certify", "revoke", "extract", "pack", "verify"];

enum Failure {
    /// Bad command line.
    Usage(String),
    /// The input is not acceptable (a package, a mismatch).
    Refused(&'static str, String),
    /// Anything else.
    Internal(String),
}

type Result<T> = std::result::Result<T, Failure>;

fn refused(code: &'static str, message: impl Into<String>) -> Failure {
    Failure::Refused(code, message.into())
}

fn internal(message: impl std::fmt::Display) -> Failure {
    Failure::Internal(message.to_string())
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let result = match args.first().map(String::as_str) {
        Some("version") => Ok(json!({
            "nshPackage": NSH_PACKAGE_VERSION,
            "bytecodeVersion": BYTECODE_VERSION,
            "inputFormat": INPUT_FORMAT,
            "commands": COMMANDS,
        })),
        Some("keygen") => Flags::parse(&args[1..]).and_then(|f| keygen(&f)),
        Some("certify") => Flags::parse(&args[1..]).and_then(|f| certify_release(&f)),
        Some("revoke") => Flags::parse(&args[1..]).and_then(|f| revoke_keys(&f)),
        Some("extract") => Flags::parse(&args[1..]).and_then(|f| extract(&f)),
        Some("pack") => Flags::parse(&args[1..]).and_then(|f| pack(&f)),
        Some("verify") => Flags::parse(&args[1..]).and_then(|f| verify(&f)),
        _ => Err(Failure::Usage(
            "usage: hatch-nshpkg version | keygen | certify | revoke | extract | pack | verify"
                .into(),
        )),
    };
    match result {
        Ok(value) => {
            println!("{value}");
            ExitCode::SUCCESS
        }
        Err(failure) => {
            let (code, message, exit) = match failure {
                Failure::Usage(m) => ("usage", m, 2),
                Failure::Refused(c, m) => (c, m, 3),
                Failure::Internal(m) => ("internal", m, 1),
            };
            println!(
                "{}",
                json!({ "error": { "code": code, "message": message } })
            );
            ExitCode::from(exit)
        }
    }
}

/// `--name value` pairs and positional arguments.
struct Flags {
    values: Vec<(String, String)>,
    positional: Vec<String>,
}

impl Flags {
    fn parse(args: &[String]) -> Result<Flags> {
        let mut flags = Flags {
            values: Vec::new(),
            positional: Vec::new(),
        };
        let mut iter = args.iter();
        while let Some(arg) = iter.next() {
            if let Some(name) = arg.strip_prefix("--") {
                let value = iter
                    .next()
                    .ok_or_else(|| Failure::Usage(format!("--{name} needs a value")))?;
                if flags.values.iter().any(|(n, _)| n == name) {
                    return Err(Failure::Usage(format!("--{name} is given twice")));
                }
                flags.values.push((name.to_owned(), value.clone()));
            } else {
                flags.positional.push(arg.clone());
            }
        }
        Ok(flags)
    }

    fn get(&self, name: &str) -> Option<&str> {
        self.values
            .iter()
            .find(|(n, _)| n == name)
            .map(|(_, v)| v.as_str())
    }

    fn required(&self, name: &str) -> Result<&str> {
        self.get(name)
            .ok_or_else(|| Failure::Usage(format!("--{name} is required")))
    }

    fn path(&self, name: &str) -> Result<PathBuf> {
        self.required(name).map(PathBuf::from)
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn sha256(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

fn read(path: &Path) -> Result<Vec<u8>> {
    fs::read(path).map_err(|e| internal(format!("{}: {e}", path.display())))
}

fn read_text(path: &Path) -> Result<String> {
    fs::read_to_string(path).map_err(|e| internal(format!("{}: {e}", path.display())))
}

/// Writes a new file (never replaces one) with `mode`.
fn write_new(path: &Path, bytes: &[u8], mode: u32) -> Result<()> {
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(mode)
        .open(path)
        .map_err(|e| internal(format!("{}: {e}", path.display())))?;
    file.write_all(bytes)
        .and_then(|()| file.sync_all())
        .map_err(|e| internal(format!("{}: {e}", path.display())))
}

/// Creates `dir`, which must not exist yet, private to its owner.
fn create_private_dir(dir: &Path) -> Result<()> {
    fs::create_dir(dir).map_err(|e| internal(format!("{}: {e}", dir.display())))?;
    fs::set_permissions(dir, fs::Permissions::from_mode(0o700))
        .map_err(|e| internal(format!("{}: {e}", dir.display())))
}

/// The same rule `nsh-package` applies to asset paths: relative, `/`
/// separated, no empty, `.` or `..` segment, no `\`, `:` or NUL.
fn safe_relative(path: &str) -> bool {
    !path.is_empty()
        && !path.starts_with('/')
        && !path.contains(['\\', ':', '\0'])
        && path
            .split('/')
            .all(|p| !p.is_empty() && p != "." && p != "..")
}

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

// ---------------------------------------------------------------- keygen

/// Creates a key set in `--out` (a new directory): a root key, a release
/// key the root certifies for `--apps` for `--days`, and the root's first
/// revocation list (sequence 1, empty). The caller moves the directory into
/// place in one rename, so a set is never half written.
fn keygen(flags: &Flags) -> Result<Value> {
    let out = flags.path("out")?;
    let apps = flags.required("apps")?.to_owned();
    let days = signing_days(flags)?;
    let root = SecretKey::generate().map_err(internal)?;
    let release = SecretKey::generate().map_err(internal)?;
    let not_before = now().saturating_sub(300);
    let not_after = now() + days * 86_400;
    let certificate = certify(
        &root,
        &release.public(),
        std::slice::from_ref(&apps),
        not_before,
        not_after,
    );
    let revocations = revoke(&root, 1, &[], &[]);
    let release_id = release.public().id();

    create_private_dir(&out)?;
    let releases = out.join("release");
    create_private_dir(&releases)?;
    write_new(&out.join("root.secret"), root.to_base64().as_bytes(), 0o600)?;
    write_new(
        &out.join("root.pub"),
        root.public().to_base64().as_bytes(),
        0o644,
    )?;
    write_new(
        &releases.join(format!("{release_id}.secret")),
        release.to_base64().as_bytes(),
        0o600,
    )?;
    write_new(
        &releases.join(format!("{release_id}.pub")),
        release.public().to_base64().as_bytes(),
        0o644,
    )?;
    write_new(
        &releases.join(format!("{release_id}.cert")),
        certificate.to_json().as_bytes(),
        0o644,
    )?;
    write_new(
        &out.join("revocations.json"),
        revocations.to_json().as_bytes(),
        0o644,
    )?;
    let state = json!({
        "format": 1,
        "rootKeyId": root.public().id(),
        "activeReleaseKeyId": release_id,
        "releaseKeys": [{
            "id": release_id,
            "apps": [apps],
            "notBefore": not_before,
            "notAfter": not_after,
            "createdAt": now(),
        }],
        "revocationSequence": 1,
    });
    write_new(
        &out.join("state.json"),
        serde_json::to_vec_pretty(&state).expect("json").as_slice(),
        0o644,
    )?;
    Ok(state)
}

/// `--days`: how long a release key may sign.
fn signing_days(flags: &Flags) -> Result<u64> {
    let days: u64 = flags
        .required("days")?
        .parse()
        .map_err(|_| Failure::Usage("--days must be a number".into()))?;
    if days == 0 || days > 36_500 {
        return Err(Failure::Usage("--days must be 1 to 36500".into()));
    }
    Ok(days)
}

fn read_secret(path: &Path, what: &str) -> Result<SecretKey> {
    SecretKey::from_base64(read_text(path)?.trim()).map_err(|e| internal(format!("{what}: {e}")))
}

/// A release key id: 16 lowercase hex digits.
fn key_id(value: &str) -> bool {
    value.len() == 16
        && value
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

// ---------------------------------------------------------------- certify

/// Creates a release key in `--out-dir` (an existing directory, the key
/// set's `release/`): `<id>.secret`, `<id>.pub` and the certificate the root
/// key `--root-key` signs for `--apps` for `--days`, `<id>.cert`. No file is
/// ever replaced. Prints the key's id, apps and validity; the caller records
/// it in the key set's state.
fn certify_release(flags: &Flags) -> Result<Value> {
    let root = read_secret(&flags.path("root-key")?, "root key")?;
    let apps = flags.required("apps")?.to_owned();
    let days = signing_days(flags)?;
    let out = flags.path("out-dir")?;
    if !out.is_dir() {
        return Err(Failure::Usage(format!(
            "--out-dir {} is not a directory",
            out.display()
        )));
    }
    let release = SecretKey::generate().map_err(internal)?;
    let not_before = now().saturating_sub(300);
    let not_after = now() + days * 86_400;
    let certificate = certify(
        &root,
        &release.public(),
        std::slice::from_ref(&apps),
        not_before,
        not_after,
    );
    let id = release.public().id();
    // The public files first: a key whose secret exists is complete.
    write_new(
        &out.join(format!("{id}.pub")),
        release.public().to_base64().as_bytes(),
        0o644,
    )?;
    write_new(
        &out.join(format!("{id}.cert")),
        certificate.to_json().as_bytes(),
        0o644,
    )?;
    write_new(
        &out.join(format!("{id}.secret")),
        release.to_base64().as_bytes(),
        0o600,
    )?;
    Ok(json!({
        "id": id,
        "apps": [apps],
        "notBefore": not_before,
        "notAfter": not_after,
        "createdAt": now(),
    }))
}

// ---------------------------------------------------------------- revoke

/// Signs the revocation list that follows `--previous` (the newest list,
/// which the root key `--root-key` must have signed): its sequence is one
/// higher and it revokes everything the previous one did plus the release
/// key ids given as arguments. A shell keeps only the newest list, so an
/// entry left out would load again. Writes it to `--out` (a new file).
fn revoke_keys(flags: &Flags) -> Result<Value> {
    let root = read_secret(&flags.path("root-key")?, "root key")?;
    let previous = Revocations::from_json(&read_text(&flags.path("previous")?)?)
        .map_err(|e| refused("invalid_revocations", e.to_string()))?;
    let out = flags.path("out")?;
    if flags.positional.is_empty() {
        return Err(Failure::Usage("name at least one release key id".into()));
    }
    if let Some(bad) = flags.positional.iter().find(|id| !key_id(id)) {
        return Err(Failure::Usage(format!("`{bad}` is not a release key id")));
    }
    // The previous list must be this root's: its entries are carried over.
    let mut store = TrustStore::new();
    store.add_root(root.public());
    store.update_revocations(previous.clone()).map_err(|e| {
        refused(
            "invalid_revocations",
            format!("the previous list is not this root's: {e}"),
        )
    })?;
    let (sequence, mut keys, packages) = previous
        .contents()
        .map_err(|e| refused("invalid_revocations", e.to_string()))?;
    keys.extend(flags.positional.iter().cloned());
    keys.sort();
    keys.dedup();
    let sequence = sequence + 1;
    let list = revoke(&root, sequence, &keys, &packages);
    write_new(&out, list.to_json().as_bytes(), 0o644)?;
    Ok(json!({
        "sequence": sequence,
        "keys": keys,
        "packages": packages,
    }))
}

// ---------------------------------------------------------------- extract

/// One file of a package input.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct InputFile {
    path: String,
    /// `source`, `bytecode`, `sourceMap` or `asset`.
    kind: String,
    size: u64,
    sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct InputApp {
    id: String,
    name: String,
    version: String,
}

/// `package-input.json`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Input {
    format: String,
    nsh_package: String,
    app: InputApp,
    min_runtime: String,
    /// The capabilities the platform derived; never the build's.
    capabilities: Value,
    /// Present with a `bytecode` file.
    bytecode_version: Option<String>,
    /// The Rust nshm the build calls into, by crate name: hosts that link
    /// none or an incompatible version do not run the package. Absent when
    /// none, as in inputs extracted before NSH 0.10.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    requires: BTreeMap<String, NshmRequirement>,
    /// The optional runtime parts the build does not load without (`plot`).
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    parts: BTreeSet<String>,
    files: Vec<InputFile>,
}

/// Reads the header JSON without trusting it (for fields `nsh-package`
/// keeps private, the bytecode version): `NSHP`, format, flags, length.
fn raw_header(bytes: &[u8]) -> Result<Value> {
    if bytes.len() < 12 || &bytes[..4] != b"NSHP" {
        return Err(refused("invalid_package", "not an nsh package"));
    }
    let len = u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]) as usize;
    let header = bytes
        .get(12..12usize.saturating_add(len))
        .ok_or_else(|| refused("invalid_package", "the header length is out of range"))?;
    serde_json::from_slice(header)
        .map_err(|e| refused("invalid_package", format!("the header is not JSON: {e}")))
}

fn mismatch(field: &str, expected: &str, got: &str) -> Failure {
    refused(
        "mismatch",
        format!("the package's {field} is {got}, the platform expects {expected}"),
    )
}

/// Opens a build's package (signed by the build's own throwaway root,
/// `--root`), checks it is exactly the App the platform expects and writes
/// its files as a package input to `--out` (a new directory), with the
/// capabilities from `--capabilities` (which the package must declare
/// exactly). Its bytecode is kept: shells load it as trusted input, and the
/// platform trusts whoever may deploy the App with it.
fn extract(flags: &Flags) -> Result<Value> {
    let bytes = read(&flags.path("package")?)?;
    let root = PublicKey::from_base64(read_text(&flags.path("root")?)?.trim())
        .map_err(|e| refused("invalid_package", format!("the build's root key: {e}")))?;
    let expected_capabilities: Value =
        serde_json::from_str(&read_text(&flags.path("capabilities")?)?)
            .map_err(|e| Failure::Usage(format!("--capabilities is not JSON: {e}")))?;
    if !expected_capabilities.is_object() {
        return Err(Failure::Usage(
            "--capabilities must be a JSON object".into(),
        ));
    }
    let id = flags.required("id")?;
    let name = flags.required("name")?;
    let version = flags.required("app-version")?;
    let min_runtime = flags.required("min-runtime")?;
    let out = flags.path("out")?;

    let header = raw_header(&bytes)?;
    // The signature against its own certificate first: the bytes arrived
    // intact and the file table is the one that was signed.
    let signed = verify_signature(&bytes).map_err(|e| {
        refused(
            "invalid_package",
            format!("the package does not verify: {e}"),
        )
    })?;
    let mut store = TrustStore::new();
    store.add_root(root);
    let package = store.verify(&bytes, BYTECODE_VERSION).map_err(|e| {
        refused(
            "invalid_package",
            format!("the package does not verify: {e}"),
        )
    })?;
    if !package.ignored.is_empty() {
        return Err(refused(
            "invalid_package",
            format!(
                "the package has fields this platform does not know: {}",
                package.ignored.join(", ")
            ),
        ));
    }
    if package.extension.is_some() {
        return Err(refused(
            "invalid_package",
            "the package is an extension, not an app",
        ));
    }
    if package.app.id != id {
        return Err(mismatch("app id", id, &package.app.id));
    }
    if package.app.name != name {
        return Err(mismatch("app name", name, &package.app.name));
    }
    if package.app.version != version {
        return Err(mismatch("app version", version, &package.app.version));
    }
    if signed.min_runtime() != min_runtime {
        return Err(mismatch(
            "minimum runtime",
            min_runtime,
            signed.min_runtime(),
        ));
    }
    // A package that declares nothing may do anything: the declaration must
    // be present and exactly the platform's.
    match &package.capabilities {
        Some(declared) if *declared == expected_capabilities => {}
        Some(declared) => {
            return Err(refused(
                "mismatch",
                format!(
                    "the package declares capabilities {declared}, the platform derived \
                     {expected_capabilities} from the committed manifest"
                ),
            ));
        }
        None => {
            return Err(refused(
                "mismatch",
                "the package declares no capabilities (which would allow everything)",
            ));
        }
    }
    let header_bytecode = header
        .get("bytecodeVersion")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let has_bytecode_file = header
        .get("files")
        .and_then(Value::as_array)
        .is_some_and(|files| {
            files
                .iter()
                .any(|f| f.get("kind").and_then(Value::as_str) == Some("bytecode"))
        });
    if has_bytecode_file && package.bytecode().is_none() {
        return Err(refused(
            "mismatch",
            format!(
                "the package's bytecode is for {header_bytecode}, this platform runs \
                 {BYTECODE_VERSION}"
            ),
        ));
    }
    for (path, _) in &package.assets {
        if !safe_relative(path) {
            return Err(refused(
                "invalid_package",
                format!("invalid asset path `{path}`"),
            ));
        }
    }

    // Written to a new directory, files first and the description last.
    create_private_dir(&out)?;
    let files_dir = out.join(FILES_DIR);
    create_private_dir(&files_dir)?;
    let mut files = Vec::new();
    let mut put = |path: &str, kind: &str, data: &[u8]| -> Result<()> {
        let target = files_dir.join(path);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(internal)?;
        }
        write_new(&target, data, 0o644)?;
        files.push(InputFile {
            path: path.to_owned(),
            kind: kind.to_owned(),
            size: data.len() as u64,
            sha256: sha256(data),
        });
        Ok(())
    };
    put("bundle.js", "source", package.source.as_bytes())?;
    let bytecode = package.bytecode();
    if let Some(bytecode) = bytecode {
        put("bundle.nshc", "bytecode", bytecode)?;
    }
    if let Some(map) = &package.source_map {
        put("bundle.js.map", "sourceMap", map.as_bytes())?;
    }
    for (path, data) in &package.assets {
        put(&format!("assets/{path}"), "asset", data)?;
    }
    let input = Input {
        format: INPUT_FORMAT.to_owned(),
        nsh_package: NSH_PACKAGE_VERSION.to_owned(),
        app: InputApp {
            id: id.to_owned(),
            name: name.to_owned(),
            version: version.to_owned(),
        },
        min_runtime: min_runtime.to_owned(),
        capabilities: expected_capabilities,
        bytecode_version: bytecode.map(|_| BYTECODE_VERSION.to_owned()),
        // What the build needs of its host, so the package keeps it: a host
        // without it refuses the package instead of failing while running it.
        requires: package.requirements.requires.clone(),
        parts: package.requirements.parts.clone(),
        files,
    };
    write_new(
        &out.join(INPUT_FILE),
        serde_json::to_vec_pretty(&input).expect("json").as_slice(),
        0o644,
    )?;
    Ok(serde_json::to_value(&input).expect("json"))
}

// ---------------------------------------------------------------- pack

/// A runtime version as `nsh-package` reads one: MAJOR.MINOR.PATCH, with an
/// optional pre-release or build suffix.
fn runtime_version(version: &str) -> bool {
    let core = version.split(['-', '+']).next().unwrap_or_default();
    let parts: Vec<&str> = core.split('.').collect();
    parts.len() == 3
        && parts
            .iter()
            .all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
}

/// Reads a file of a package input: a missing one is a broken input
/// (`invalid_input`), any other failure to read it an internal error.
fn read_input_file(path: &Path) -> Result<Vec<u8>> {
    fs::read(path).map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            refused("invalid_input", format!("{} is missing", path.display()))
        } else {
            internal(format!("{}: {e}", path.display()))
        }
    })
}

/// Reads a package input and checks every file against its hash, with the
/// SHA-256 of the `package-input.json` it read: the files are the ones it
/// names, so that hash names the whole input.
fn read_input(dir: &Path) -> Result<(Input, Contents, String)> {
    let raw = read_input_file(&dir.join(INPUT_FILE))?;
    let input: Input = serde_json::from_slice(&raw)
        .map_err(|e| refused("invalid_input", format!("{INPUT_FILE}: {e}")))?;
    if input.format != INPUT_FORMAT {
        return Err(refused(
            "invalid_input",
            format!("{INPUT_FILE} is {}, not {INPUT_FORMAT}", input.format),
        ));
    }
    // Any NSH release may have extracted the input: its format is this
    // tool's, and the package records the input's own minimum runtime, so
    // the deployments built before an NSH upgrade (or after one that was
    // undone) keep their packages for rollbacks and re-signing. Bytecode is
    // tied to one runtime: it is kept only for this tool's, and a shell
    // runs the source otherwise.
    let mut source = None;
    let mut bytecode = None;
    let mut seen_bytecode = false;
    let mut source_map = None;
    let mut assets = Vec::new();
    for file in &input.files {
        if !safe_relative(&file.path) {
            return Err(refused(
                "invalid_input",
                format!("invalid path `{}`", file.path),
            ));
        }
        let data = read_input_file(&dir.join(FILES_DIR).join(&file.path))?;
        if data.len() as u64 != file.size || sha256(&data) != file.sha256 {
            return Err(refused(
                "invalid_input",
                format!("`{}` does not match its hash", file.path),
            ));
        }
        let twice = || refused("invalid_input", format!("two {} files", file.kind));
        match file.kind.as_str() {
            "source" => {
                if source.is_some() {
                    return Err(twice());
                }
                source = Some(
                    String::from_utf8(data)
                        .map_err(|_| refused("invalid_input", "the source is not UTF-8"))?,
                );
            }
            "bytecode" => {
                if seen_bytecode {
                    return Err(twice());
                }
                seen_bytecode = true;
                let version = input.bytecode_version.clone().ok_or_else(|| {
                    refused("invalid_input", "bytecode without a bytecode version")
                })?;
                if version == BYTECODE_VERSION {
                    bytecode = Some((data, version));
                }
            }
            "sourceMap" => {
                if source_map.is_some() {
                    return Err(twice());
                }
                source_map = Some(
                    String::from_utf8(data)
                        .map_err(|_| refused("invalid_input", "the source map is not UTF-8"))?,
                );
            }
            "asset" => {
                let path = file
                    .path
                    .strip_prefix("assets/")
                    .filter(|p| safe_relative(p))
                    .ok_or_else(|| {
                        refused(
                            "invalid_input",
                            format!("asset outside assets/: {}", file.path),
                        )
                    })?;
                assets.push((path.to_owned(), data));
            }
            other => {
                return Err(refused(
                    "invalid_input",
                    format!("unknown file kind `{other}`"),
                ));
            }
        }
    }
    let source = source.ok_or_else(|| refused("invalid_input", "the input has no source"))?;
    // A minimum runtime that is not a version is not one a newer NSH wrote.
    if !runtime_version(&input.min_runtime) {
        return Err(refused(
            "invalid_input",
            format!(
                "the input's minimum runtime `{}` is not a version (MAJOR.MINOR.PATCH)",
                input.min_runtime
            ),
        ));
    }
    // An input a newer NSH release extracted (after a downgrade) needs that
    // runtime; this tool cannot sign for it.
    nsh_package::check_min_runtime(&input.min_runtime)
        .map_err(|e| refused("input_too_new", format!("{e}: upgrade the platform's NSH")))?;
    if !input.capabilities.is_object() {
        return Err(refused(
            "invalid_input",
            "the input declares no capabilities",
        ));
    }
    let mut contents = Contents::new(
        App {
            id: input.app.id.clone(),
            name: input.app.name.clone(),
            version: input.app.version.clone(),
            build: 0,
        },
        source,
    )
    .capabilities(input.capabilities.clone())
    .min_runtime(input.min_runtime.clone());
    contents.bytecode = bytecode;
    contents.source_map = source_map;
    contents.assets = assets;
    contents.requires = input.requires.clone();
    contents.parts = input.parts.clone();
    Ok((input, contents, sha256(&raw)))
}

/// Builds a package from the package input in `--input` with build number
/// `--build`, signed by the release key `--key` that `--cert` certifies, and
/// writes it to `--out` (a new file). `--id` and `--app-version` must be the
/// input's. With `--root`, the result is verified against it first.
fn pack(flags: &Flags) -> Result<Value> {
    let dir = flags.path("input")?;
    let id = flags.required("id")?;
    let version = flags.required("app-version")?;
    let build_number: u64 = flags
        .required("build")?
        .parse()
        .map_err(|_| Failure::Usage("--build must be a positive integer".into()))?;
    if build_number == 0 {
        return Err(Failure::Usage("--build must be a positive integer".into()));
    }
    let key = SecretKey::from_base64(read_text(&flags.path("key")?)?.trim())
        .map_err(|e| internal(format!("release key: {e}")))?;
    let certificate = Certificate::from_json(&read_text(&flags.path("cert")?)?)
        .map_err(|e| internal(format!("certificate: {e}")))?;
    let out = flags.path("out")?;

    let (input, mut contents, input_sha256) = read_input(&dir)?;
    if input.app.id != id {
        return Err(mismatch("app id", id, &input.app.id));
    }
    if input.app.version != version {
        return Err(mismatch("app version", version, &input.app.version));
    }
    contents.app.build = build_number;
    let bytes = build(&contents, &key, &certificate).map_err(internal)?;
    if let Some(root) = flags.get("root") {
        let root = PublicKey::from_base64(read_text(Path::new(root))?.trim()).map_err(internal)?;
        let mut store = TrustStore::new();
        store.add_root(root);
        store
            .verify(&bytes, BYTECODE_VERSION)
            .map_err(|e| internal(format!("the new package does not verify: {e}")))?;
    }
    write_new(&out, &bytes, 0o644)?;
    let header = raw_header(&bytes)?;
    Ok(json!({
        "sha256": sha256(&bytes),
        "size": bytes.len(),
        "build": build_number,
        "keyId": key.public().id(),
        "createdAt": header.get("createdAt").cloned().unwrap_or(Value::Null),
        "bytecode": contents.bytecode.is_some(),
        "inputSha256": input_sha256,
    }))
}

// ---------------------------------------------------------------- verify

/// An exclusive hold on a trust state directory, released when dropped.
struct StateLock(PathBuf);

impl StateLock {
    fn take(dir: &Path) -> Result<StateLock> {
        fs::create_dir_all(dir).map_err(internal)?;
        let file = dir.join(".hatch-nshpkg.lock");
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&file)
            .map_err(|e| {
                if e.kind() == std::io::ErrorKind::AlreadyExists {
                    refused(
                        "state_in_use",
                        format!(
                            "another verify uses {} (remove {} if none runs)",
                            dir.display(),
                            file.display()
                        ),
                    )
                } else {
                    internal(format!("{}: {e}", file.display()))
                }
            })?;
        Ok(StateLock(file))
    }
}

impl Drop for StateLock {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

/// Verifies packages in order as a shell trusting `--root` would, accepting
/// each one that verifies: later packages with older builds are refused.
/// `--revocations` applies a revocation list; `--state` keeps the store's
/// accepted builds across runs. Prints one result per package, with the
/// SHA-256 of each file it holds.
fn verify(flags: &Flags) -> Result<Value> {
    let root = PublicKey::from_base64(read_text(&flags.path("root")?)?.trim())
        .map_err(|e| Failure::Usage(format!("--root: {e}")))?;
    if flags.positional.is_empty() {
        return Err(Failure::Usage("name at least one package".into()));
    }
    // One run at a time per state directory: each run reads the accepted
    // builds once and saves them whole, so two at once could lower them.
    let _lock = match flags.get("state") {
        Some(dir) => Some(StateLock::take(Path::new(dir))?),
        None => None,
    };
    let mut store = match flags.get("state") {
        Some(dir) => TrustStore::open(dir).map_err(internal)?,
        None => TrustStore::new(),
    };
    store.add_root(root);
    if let Some(list) = flags.get("revocations") {
        let list = Revocations::from_json(&read_text(Path::new(list))?)
            .map_err(|e| Failure::Usage(format!("--revocations: {e}")))?;
        match store.update_revocations(list) {
            Ok(_) => {}
            // The store already has this list or a newer one.
            Err(nsh_package::Error::StaleRevocations { .. }) => {}
            Err(error) => {
                return Err(refused(
                    "invalid_revocations",
                    format!("the revocation list cannot be applied: {error}"),
                ));
            }
        }
    }
    let mut results = Vec::new();
    for path in &flags.positional {
        let bytes = read(Path::new(path))?;
        match store.verify(&bytes, BYTECODE_VERSION) {
            Ok(package) => {
                store.accept(&package).map_err(internal)?;
                let mut files = vec![json!({
                    "path": "bundle.js", "kind": "source",
                    "sha256": sha256(package.source.as_bytes()),
                })];
                if let Some(bytecode) = package.bytecode() {
                    files.push(json!({
                        "path": "bundle.nshc", "kind": "bytecode", "sha256": sha256(bytecode),
                    }));
                }
                if let Some(map) = &package.source_map {
                    files.push(json!({
                        "path": "bundle.js.map", "kind": "sourceMap",
                        "sha256": sha256(map.as_bytes()),
                    }));
                }
                for (asset, data) in &package.assets {
                    files.push(json!({ "path": asset, "kind": "asset", "sha256": sha256(data) }));
                }
                results.push(json!({
                    "path": path,
                    "ok": true,
                    "app": package.app,
                    "capabilities": package.capabilities,
                    "sha256": package.sha256,
                    "keyId": package.key_id,
                    "createdAt": package.created_at,
                    "files": files,
                }));
            }
            Err(error) => results.push(json!({
                "path": path,
                "ok": false,
                "error": error.to_string(),
            })),
        }
    }
    Ok(json!({ "results": results }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "hatch-nshpkg-{name}-{}-{}",
            std::process::id(),
            now()
        ));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    fn flags(args: &[&str]) -> Flags {
        Flags::parse(&args.iter().map(|a| (*a).to_owned()).collect::<Vec<_>>())
            .unwrap_or_else(|_| panic!("flags"))
    }

    fn ok(result: Result<Value>) -> Value {
        match result {
            Ok(value) => value,
            Err(Failure::Usage(m) | Failure::Refused(_, m) | Failure::Internal(m)) => panic!("{m}"),
        }
    }

    fn package(dir: &Path, key: &str, build_number: u64) -> Vec<u8> {
        let key = SecretKey::from_base64(
            fs::read_to_string(dir.join(format!("release/{key}.secret")))
                .unwrap()
                .trim(),
        )
        .unwrap();
        let certificate = Certificate::from_json(
            &fs::read_to_string(dir.join(format!("release/{}.cert", key.public().id()))).unwrap(),
        )
        .unwrap();
        let contents = Contents::new(
            App {
                id: "dev.hatch.app.sample".into(),
                name: "Sample".into(),
                version: "1.0.0".into(),
                build: build_number,
            },
            "export default 1;\n",
        )
        .capabilities(json!({}))
        .min_runtime(NSH_PACKAGE_VERSION);
        build(&contents, &key, &certificate).unwrap()
    }

    /// The shells' pages tell a person to update the app when a package needs
    /// a newer runtime by reading this refusal (`runtimeOutdated` in
    /// `src/components/desktop-host/native-apps.ts` and
    /// `mobile/src/core/runtime-outdated.ts`): its wording must not change
    /// unnoticed with an NSH upgrade.
    #[test]
    fn a_package_for_a_newer_runtime_is_refused_in_the_words_shells_read() {
        let refusal = nsh_package::Error::RuntimeTooOld {
            needs: "0.9.0".into(),
            runtime: NSH_PACKAGE_VERSION.into(),
        };
        assert_eq!(
            refusal.to_string(),
            format!(
                "the package needs runtime 0.9.0 or newer; this runtime is {NSH_PACKAGE_VERSION}"
            )
        );
    }

    /// Writes a package input as `extract` would, as an `nsh_package`
    /// release extracted it, with bytecode compiled for `bytecode_version`.
    fn input_dir(dir: &Path, nsh_package: &str, min_runtime: &str, bytecode_version: &str) {
        let files_dir = dir.join(FILES_DIR);
        fs::create_dir_all(&files_dir).unwrap();
        let mut files = Vec::new();
        for (path, kind, data) in [
            ("bundle.js", "source", &b"export default 1;\n"[..]),
            ("bundle.nshc", "bytecode", &b"not really bytecode"[..]),
        ] {
            fs::write(files_dir.join(path), data).unwrap();
            files.push(InputFile {
                path: path.into(),
                kind: kind.into(),
                size: data.len() as u64,
                sha256: sha256(data),
            });
        }
        let input = Input {
            format: INPUT_FORMAT.into(),
            nsh_package: nsh_package.into(),
            app: InputApp {
                id: "dev.hatch.app.sample".into(),
                name: "Sample".into(),
                version: "1.0.0".into(),
            },
            min_runtime: min_runtime.into(),
            capabilities: json!({}),
            bytecode_version: Some(bytecode_version.into()),
            requires: BTreeMap::new(),
            parts: BTreeSet::new(),
            files,
        };
        fs::write(dir.join(INPUT_FILE), serde_json::to_vec(&input).unwrap()).unwrap();
    }

    /// What a build needs of its host (Rust nshm, runtime parts) survives
    /// extract and pack, so a host without it refuses the package rather
    /// than failing while running it. An extension is not an App's build.
    #[test]
    fn keeps_a_builds_host_requirements_and_refuses_an_extension() {
        let base = temp_dir("requirements");
        fs::create_dir_all(&base).unwrap();
        let keys = base.join("keys");
        let state = ok(keygen(&flags(&[
            "--out",
            keys.to_str().unwrap(),
            "--apps",
            "dev.hatch.app.*",
            "--days",
            "3650",
        ])));
        let key_id = state["activeReleaseKeyId"].as_str().unwrap().to_owned();
        let secret = keys.join(format!("release/{key_id}.secret"));
        let cert = keys.join(format!("release/{key_id}.cert"));
        let root = keys.join("root.pub");
        let key = SecretKey::from_base64(fs::read_to_string(&secret).unwrap().trim()).unwrap();
        let certificate = Certificate::from_json(&fs::read_to_string(&cert).unwrap()).unwrap();
        let capabilities = base.join("capabilities.json");
        fs::write(&capabilities, "{}").unwrap();
        let contents = Contents::new(
            App {
                id: "dev.hatch.app.sample".into(),
                name: "Sample".into(),
                version: "1.0.0".into(),
                build: 1,
            },
            "export default 1;\n",
        )
        .capabilities(json!({}))
        .min_runtime(NSH_PACKAGE_VERSION)
        .require("hatch_probe", NshmRequirement::new("0.3.0").optional(true))
        .part("plot");
        let extract_from = |name: &str, contents: &Contents| {
            let file = base.join(format!("{name}.nshpkg"));
            fs::write(&file, build(contents, &key, &certificate).unwrap()).unwrap();
            let out = base.join(name);
            let result = extract(&flags(&[
                "--package",
                file.to_str().unwrap(),
                "--root",
                root.to_str().unwrap(),
                "--out",
                out.to_str().unwrap(),
                "--id",
                "dev.hatch.app.sample",
                "--name",
                "Sample",
                "--app-version",
                "1.0.0",
                "--min-runtime",
                NSH_PACKAGE_VERSION,
                "--capabilities",
                capabilities.to_str().unwrap(),
            ]));
            (result, out)
        };

        let (result, input) = extract_from("app", &contents);
        ok(result);
        let packed = base.join("packed.nshpkg");
        ok(pack(&flags(&[
            "--input",
            input.to_str().unwrap(),
            "--id",
            "dev.hatch.app.sample",
            "--app-version",
            "1.0.0",
            "--build",
            "2",
            "--key",
            secret.to_str().unwrap(),
            "--cert",
            cert.to_str().unwrap(),
            "--root",
            root.to_str().unwrap(),
            "--out",
            packed.to_str().unwrap(),
        ])));
        let mut store = TrustStore::new();
        store.add_root(PublicKey::from_base64(fs::read_to_string(&root).unwrap().trim()).unwrap());
        let package = store
            .verify(&fs::read(&packed).unwrap(), BYTECODE_VERSION)
            .unwrap();
        assert_eq!(package.requirements.requires, contents.requires);
        assert_eq!(package.requirements.parts, contents.parts);

        let extension = contents.clone().extension(nsh_package::Extension::new(
            "dev.hatch.app.host",
            nsh_package::ApiVersion::new(1, 0),
        ));
        match extract_from("extension", &extension).0 {
            Err(Failure::Refused(code, _)) => assert_eq!(code, "invalid_package"),
            Err(_) => panic!("an extension was refused for another reason"),
            Ok(input) => panic!("an extension was extracted: {input}"),
        }
        let _ = fs::remove_dir_all(&base);
    }

    /// The inputs of deployments made before an NSH upgrade still pack, so
    /// their rollbacks and re-signing keep working: the package keeps the
    /// input's minimum runtime, and bytecode only when this runtime runs
    /// it. An input that needs a newer runtime than this tool's is refused.
    #[test]
    fn packs_inputs_other_nsh_releases_extracted() {
        let base = temp_dir("inputs");
        fs::create_dir_all(&base).unwrap();
        let keys = base.join("keys");
        let state = ok(keygen(&flags(&[
            "--out",
            keys.to_str().unwrap(),
            "--apps",
            "dev.hatch.app.*",
            "--days",
            "3650",
        ])));
        let key_id = state["activeReleaseKeyId"].as_str().unwrap().to_owned();
        let pack_input = |name: &str, nsh: &str, min: &str, bytecode: &str| {
            let dir = base.join(name);
            input_dir(&dir, nsh, min, bytecode);
            let out = base.join(format!("{name}.nshpkg"));
            let result = pack(&flags(&[
                "--input",
                dir.to_str().unwrap(),
                "--id",
                "dev.hatch.app.sample",
                "--app-version",
                "1.0.0",
                "--build",
                "7",
                "--key",
                keys.join(format!("release/{key_id}.secret"))
                    .to_str()
                    .unwrap(),
                "--cert",
                keys.join(format!("release/{key_id}.cert"))
                    .to_str()
                    .unwrap(),
                "--root",
                keys.join("root.pub").to_str().unwrap(),
                "--out",
                out.to_str().unwrap(),
            ]));
            (result, out)
        };

        let (older, file) = pack_input("older", "0.6.1", "0.6.1", BYTECODE_VERSION);
        let older = ok(older);
        assert_eq!(older["bytecode"], true);
        // The input it packed, named by its description's hash: the platform
        // ties the package to the input it described with it.
        assert_eq!(
            older["inputSha256"],
            sha256(&fs::read(base.join("older").join(INPUT_FILE)).unwrap())
        );
        let bytes = fs::read(&file).unwrap();
        assert_eq!(verify_signature(&bytes).unwrap().min_runtime(), "0.6.1");
        let root =
            PublicKey::from_base64(fs::read_to_string(keys.join("root.pub")).unwrap().trim())
                .unwrap();
        let mut store = TrustStore::new();
        store.add_root(root);
        let package = store.verify(&bytes, BYTECODE_VERSION).unwrap();
        assert!(package.bytecode().is_some());

        let (other, file) = pack_input(
            "other-bytecode",
            "0.6.1",
            "0.6.1",
            "quickjs-ng-0.0.0/bc1/le",
        );
        assert_eq!(ok(other)["bytecode"], false);
        let package = store
            .verify(&fs::read(&file).unwrap(), BYTECODE_VERSION)
            .unwrap();
        assert!(package.bytecode().is_none());
        assert_eq!(package.source, "export default 1;\n");

        let (newer, _) = pack_input("newer", "999.0.0", "999.0.0", BYTECODE_VERSION);
        assert!(matches!(newer, Err(Failure::Refused("input_too_new", _))));

        // A minimum runtime that is not a version is a broken input, not one
        // a newer NSH made.
        let (malformed, _) = pack_input("malformed", "0.6.1", "latest", BYTECODE_VERSION);
        assert!(matches!(
            malformed,
            Err(Failure::Refused("invalid_input", _))
        ));

        // So is an input missing a file its description lists, or the
        // description itself.
        input_dir(&base.join("short"), "0.6.1", "0.6.1", BYTECODE_VERSION);
        fs::remove_file(base.join("short").join(FILES_DIR).join("bundle.js")).unwrap();
        assert!(matches!(
            read_input(&base.join("short")),
            Err(Failure::Refused("invalid_input", _))
        ));
        fs::remove_file(base.join("short").join(INPUT_FILE)).unwrap();
        assert!(matches!(
            read_input(&base.join("short")),
            Err(Failure::Refused("invalid_input", _))
        ));
        fs::remove_dir_all(&base).unwrap();
    }

    /// A rotated-in key signs packages shells accept, at the same build the
    /// old key signed; revoking the old key refuses its packages and every
    /// later list keeps what the earlier ones revoked.
    #[test]
    fn certifies_a_new_release_key_and_revokes_the_old_one() {
        let base = temp_dir("rotate");
        fs::create_dir_all(&base).unwrap();
        let keys = base.join("keys");
        let dir = keys.to_str().unwrap();
        let state = ok(keygen(&flags(&[
            "--out",
            dir,
            "--apps",
            "dev.hatch.app.*",
            "--days",
            "3650",
        ])));
        let old = state["activeReleaseKeyId"].as_str().unwrap().to_owned();
        let root_key = format!("{dir}/root.secret");
        let release_dir = format!("{dir}/release");
        let new = ok(certify_release(&flags(&[
            "--root-key",
            &root_key,
            "--apps",
            "dev.hatch.app.*",
            "--days",
            "3650",
            "--out-dir",
            &release_dir,
        ])))["id"]
            .as_str()
            .unwrap()
            .to_owned();
        assert_ne!(new, old);
        assert_eq!(
            fs::metadata(keys.join(format!("release/{new}.secret")))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o600
        );

        let root =
            PublicKey::from_base64(fs::read_to_string(keys.join("root.pub")).unwrap().trim())
                .unwrap();
        let mut store = TrustStore::new();
        store.add_root(root);
        store
            .update_revocations(
                Revocations::from_json(&fs::read_to_string(keys.join("revocations.json")).unwrap())
                    .unwrap(),
            )
            .unwrap();
        let signed_old = package(&keys, &old, 4);
        let accepted = store.verify(&signed_old, BYTECODE_VERSION).unwrap();
        store.accept(&accepted).unwrap();
        // Re-signed with the new key at the same build: accepted.
        let signed_new = package(&keys, &new, 4);
        store.verify(&signed_new, BYTECODE_VERSION).unwrap();

        let second = base.join("revocations-2.json");
        let listed = ok(revoke_keys(&flags(&[
            "--root-key",
            &root_key,
            "--previous",
            keys.join("revocations.json").to_str().unwrap(),
            "--out",
            second.to_str().unwrap(),
            &old,
        ])));
        assert_eq!(listed["sequence"], 2);
        store
            .update_revocations(
                Revocations::from_json(&fs::read_to_string(&second).unwrap()).unwrap(),
            )
            .unwrap();
        assert!(matches!(
            store.verify(&signed_old, BYTECODE_VERSION),
            Err(nsh_package::Error::Revoked(_))
        ));
        store.verify(&signed_new, BYTECODE_VERSION).unwrap();

        // The next list keeps the old key revoked.
        let third = base.join("revocations-3.json");
        let next = ok(revoke_keys(&flags(&[
            "--root-key",
            &root_key,
            "--previous",
            second.to_str().unwrap(),
            "--out",
            third.to_str().unwrap(),
            &new,
        ])));
        assert_eq!(next["sequence"], 3);
        let mut expected = vec![old.clone(), new.clone()];
        expected.sort();
        assert_eq!(next["keys"], json!(expected));

        // A list another root signed is not extended.
        let other = base.join("other");
        ok(keygen(&flags(&[
            "--out",
            other.to_str().unwrap(),
            "--apps",
            "dev.hatch.app.*",
            "--days",
            "1",
        ])));
        let foreign = revoke_keys(&flags(&[
            "--root-key",
            &root_key,
            "--previous",
            other.join("revocations.json").to_str().unwrap(),
            "--out",
            base.join("revocations-x.json").to_str().unwrap(),
            &old,
        ]));
        assert!(matches!(
            foreign,
            Err(Failure::Refused("invalid_revocations", _))
        ));
        assert!(matches!(
            revoke_keys(&flags(&[
                "--root-key",
                &root_key,
                "--previous",
                third.to_str().unwrap(),
                "--out",
                base.join("revocations-y.json").to_str().unwrap(),
                "not-a-key",
            ])),
            Err(Failure::Usage(_))
        ));
        fs::remove_dir_all(&base).unwrap();
    }
}
