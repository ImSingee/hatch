//! Which files an engine reads, on real engines: the ones the user hands it
//! by a paste or a drop, and no other, whatever its package declares.

use std::path::{Path, PathBuf};
use std::sync::{Arc, mpsc};
use std::time::{Duration, Instant};

use hatch_desktop_core::host::{EngineId, EngineStart, Role};
use hatch_desktop_core::ui_package::PackageInfo;
use hatch_desktop_core::ui_packages::ChosenPackage;
use nsh_core::platform::{Os, clipboard::file_url};
use nsh_core::{ApproxTextEngine, EventKind, EventPayload, MountBatch, MountItem, PasteEvent};
use nsh_engine::{Bundle, Engine, EngineConfig, MountSink};
use serde_json::{Value, json};

use super::{APP_ID, engine_bundle, terms};

/// Reports what it can read and write at start and after each paste, drag
/// and drop.
const APP: &str = r#"
import { target } from 'nsh:rt';
import { bindProp, element, insert, prop, setup } from 'nsh:rt';
import { mount, signal } from 'nsh';
import fs from 'fs/promises';

target?.('0.10.1');
setup(null, null, null, null, '{"id":"dev.hatch.app.platform-ui","name":"files"}');

const shown = signal('');
let step = 0;
const check = async () => {
  step += 1;
  const read = [];
  for (const [name, path] of Object.entries(PATHS))
    if (await fs.readFile(path, 'utf8').then((text) => text === name, () => false))
      read.push(name);
  const wrote = await fs.writeFile(PATHS.pasted, 'x').then(() => ' wrote', () => '');
  shown.set(`${step}: ${read.join(' ')}${wrote}`);
};
mount(() => {
  const view = element('view');
  prop(view, 'onFileDragEnter', check);
  prop(view, 'onFileDrop', check);
  const input = element('input');
  prop(input, 'onPaste', check);
  const text = element('text');
  insert(text, () => shown());
  insert(view, input);
  insert(view, text);
  return view;
});
check();
"#;

struct Sink(mpsc::Sender<MountBatch>);

impl MountSink for Sink {
    fn submit(&self, batch: MountBatch) {
        let _ = self.0.send(batch);
    }
}

/// Files of the user's: each holds its own name.
struct Desk {
    _dir: tempfile::TempDir,
    paths: Vec<(&'static str, PathBuf)>,
    folder: PathBuf,
}

impl Desk {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        // As a file manager names it, without `\\?\` on Windows.
        let root = dir.path().to_path_buf();
        let folder = root.join("folder");
        std::fs::create_dir(&folder).unwrap();
        let paths = [
            ("pasted", root.join("pasted file.txt")),
            ("dropped", root.join("dropped.txt")),
            ("beside", root.join("beside.txt")),
            ("inside", folder.join("inside.txt")),
        ]
        .map(|(name, path)| {
            std::fs::write(&path, name).unwrap();
            (name, path)
        })
        .to_vec();
        Self {
            _dir: dir,
            paths,
            folder,
        }
    }

    fn path(&self, name: &str) -> &Path {
        &self.paths.iter().find(|(n, _)| *n == name).unwrap().1
    }

    fn code(&self) -> String {
        let paths: serde_json::Map<String, Value> = self
            .paths
            .iter()
            .map(|(name, path)| ((*name).to_owned(), json!(path.to_str().unwrap())))
            .collect();
        format!("const PATHS = {};\n{APP}", Value::Object(paths))
    }
}

/// An instance's package that got past the checks with `capabilities`.
fn served(code: String, capabilities: Value, root: &Path) -> Arc<ChosenPackage> {
    use nsh_package::{App, Contents, SecretKey, TrustStore, certify};
    let keys = [(); 2].map(|()| SecretKey::generate().unwrap());
    let certificate = certify(
        &keys[0],
        &keys[1].public(),
        &["dev.hatch.app.*".to_owned()],
        0,
        u64::MAX / 2,
    );
    let app = App {
        id: APP_ID.into(),
        name: "Files".into(),
        version: "1".into(),
        build: 1,
    };
    let contents = Contents::new(app, code).capabilities(capabilities);
    let bytes = nsh_package::build(&contents, &keys[1], &certificate).unwrap();
    let mut trust = TrustStore::new();
    trust.add_root(keys[0].public());
    let profile = crate::platform::host_profile();
    Arc::new(ChosenPackage {
        info: PackageInfo {
            nsh_app_id: APP_ID.into(),
            version: "1".into(),
            build: 1,
            host_api: (1, 0),
            nsh_version: "0.10.1".into(),
            sha256: String::new(),
            size: 0,
            key_id: String::new(),
        },
        loaded: nsh_engine::load_package(&mut trust, &bytes, root, &profile).unwrap(),
    })
}

/// What the app could read at start, after a paste, after a drag that only
/// entered, and after a drop of a file and a folder.
fn read_by(bundle: Bundle, desk: &Desk) -> Vec<String> {
    let (tx, rx) = mpsc::channel();
    let engine = Engine::start(config(bundle), || ApproxTextEngine, Sink(tx)).unwrap();
    let control = engine.control();
    let (mut input, mut view) = (None, None);
    let mut said = |step: usize| {
        let prefix = format!("{step}: ");
        let deadline = Instant::now() + Duration::from_secs(10);
        let mut last = String::new();
        while !last.starts_with(&prefix) {
            let left = deadline.saturating_duration_since(Instant::now());
            let batch = rx
                .recv_timeout(left)
                .unwrap_or_else(|_| panic!("step {step} never came, last: {last:?}"));
            for item in &batch.items {
                match item {
                    MountItem::Events { id, events } if events.contains(EventKind::Paste) => {
                        input = Some(*id)
                    }
                    MountItem::Events { id, events } if events.contains(EventKind::FileDrop) => {
                        view = Some(*id)
                    }
                    MountItem::Text { text, .. } => last = text.text.to_string(),
                    _ => {}
                }
            }
        }
        (last[prefix.len()..].to_owned(), input, view)
    };
    let url = |path: &Path| file_url(path.to_str().unwrap());

    let (at_start, input, view) = said(1);
    let mut read = vec![at_start];
    let mut paste = PasteEvent::new("pasted file.txt");
    paste.uris = vec![url(desk.path("pasted"))];
    control.dispatch_event(
        input.unwrap(),
        EventKind::Paste,
        EventPayload::Paste(Box::new(paste)),
    );
    read.push(said(2).0);
    let dragged = || EventPayload::FileDrop(vec![url(desk.path("dropped")), url(&desk.folder)]);
    for (step, kind) in [(3, EventKind::FileDragEnter), (4, EventKind::FileDrop)] {
        control.dispatch_event(view.unwrap(), kind, dragged());
        read.push(said(step).0);
    }
    assert_eq!(
        std::fs::read_to_string(desk.path("pasted")).unwrap(),
        "pasted"
    );
    read
}

fn config(bundle: Bundle) -> EngineConfig {
    use nsh_core::{Points, Size, geometry::px};
    EngineConfig {
        app: nsh_engine::App::Js(bundle),
        viewport: Size::new(px(400.0), px(300.0)),
        trace: false,
        content_culling: false,
        network: None,
        websocket: None,
        refuse_connections: None,
        filesystem: None,
        assets: None,
        environment: nsh_engine::Environment {
            os: if cfg!(windows) {
                Os::Windows
            } else {
                Os::MacOs
            },
            ..Default::default()
        },
        header_heights: (Points(44.0), Points(96.0)),
        limits: Default::default(),
        ui_sets: Vec::new(),
        runtime: None,
        support_dir: None,
        cache: nsh_engine::CacheOptions::off(),
        storage: None,
        clock: Default::default(),
        context: Default::default(),
        pinned: Default::default(),
        clipboard: None,
        host: Default::default(),
        picker: None,
        audio: None,
        windows: None,
        login_item: None,
        data_dir: None,
    }
}

fn start(role: Role, package: Option<Arc<ChosenPackage>>) -> EngineStart {
    EngineStart {
        id: EngineId(1),
        role,
        storage: None,
        package,
    }
}

fn signed_in() -> Role {
    Role::SignedIn {
        origin: "https://hatch.example".into(),
    }
}

const HANDED: [&str; 4] = ["", "pasted", "pasted", "dropped pasted"];

#[test]
fn a_signed_in_engine_reads_only_the_files_the_user_hands_it() {
    let desk = Desk::new();
    // The built-in copy's terms, with the test's code.
    let (mut bundle, _) = engine_bundle(&start(signed_in(), None));
    bundle.code = Bundle::source(desk.code()).code;
    assert_eq!(read_by(bundle, &desk), HANDED);
}

/// Check 5 refuses a package that declares files; one that got past it
/// anyway still reads none of them.
#[test]
fn a_served_package_reads_no_file_it_declares() {
    let desk = Desk::new();
    let assets = tempfile::tempdir().unwrap();
    let declares = json!({ "fs": { "read": ["/"], "write": ["/"] } });
    let read = hatch_desktop_core::strict_json::Json::read(declares.to_string().as_bytes());
    assert!(
        hatch_desktop_core::ui_grant::grant_excess(&read.unwrap(), &terms().grant).is_some(),
        "check 5 refuses it"
    );
    let package = served(desk.code(), declares, assets.path());
    let (bundle, _) = engine_bundle(&start(signed_in(), Some(package)));
    assert_eq!(read_by(bundle, &desk), HANDED);
}

#[test]
fn the_picker_reads_no_file_at_all() {
    let desk = Desk::new();
    let (mut bundle, _) = engine_bundle(&start(Role::Picker, None));
    bundle.code = Bundle::source(desk.code()).code;
    assert_eq!(read_by(bundle, &desk), [""; 4]);
}
