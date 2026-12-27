//! Files, links, the clipboard and the share sheet for a native App
//! (`docs/app-native-runtime.md`, "Files, links, the clipboard and sharing"):
//! the calls of `device` in `@hatch/app/native`.
//!
//! The host does the work and the App sees no more than it needs: an id for
//! a file the user picked, never its path; no way to name an address outside
//! its own webhook; and nothing of what is on the clipboard or of what the
//! user does with a share sheet. What an App
//! holds and moves is its session's, and goes with it.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use reqwest::header::{CONTENT_DISPOSITION, CONTENT_LENGTH, CONTENT_TYPE};
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::task::{Context, Poll};
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, oneshot, watch};
use url::Url;

use super::addresses;
use super::bridge::{Bridge, Refusal};
use crate::downloads;
use crate::instance::{Body, body_up_to};
use crate::media;

/// The calls every App's own session may make, and no widget and no engine
/// without a window: the platform's list (`NATIVE_DEVICE_CALLS` in
/// `src/server/apps/native/nsh-config.ts`), the same on every shell.
pub const DEVICE_CALLS: [&str; 9] = [
    "hatch.files.pick",
    "hatch.files.read",
    "hatch.files.upload",
    "hatch.files.save",
    "hatch.files.cancel",
    "hatch.files.release",
    "hatch.links.open",
    "hatch.clipboard.write",
    "hatch.share.open",
];

/// What `hatch.native.supports` says of them, the last where the system has
/// a share sheet.
pub const DEVICE_FEATURES: [&str; 4] = ["files", "links", "clipboard", "share"];

/// Whether what the user sees at that moment decides over call `name`.
fn needs_screen(name: &str) -> bool {
    matches!(
        name,
        "hatch.nav.open"
            | "hatch.files.pick"
            | "hatch.files.save"
            | "hatch.links.open"
            | "hatch.clipboard.write"
            | "hatch.share.open"
    )
}

/// How long a file stays for those the user shares it with.
const SHARED: Duration = Duration::from_millis(if cfg!(test) { 200 } else { 60 * 60 * 1000 });

/// How far an upload is: `{ transfer, sent, total }`.
pub const PROGRESS_EVENT: &str = "hatch.files.progress";
const PROGRESS_EVERY: Duration = Duration::from_millis(250);

const MAX_CONTENT: usize = 8 * 1024 * 1024;
const MAX_PICKED: usize = 50;
const MAX_HELD: usize = 100;
const MAX_TRANSFERS: usize = 4;
const MAX_TYPES: usize = 20;
const MAX_ANSWER: usize = 1024 * 1024;
/// In UTF-16 units.
const MAX_TEXT: usize = 262_144;
const MAX_ID: usize = 64;
const MAX_NAME: usize = 1024;
/// The platform gives up on a silent backend after five minutes.
const SILENCE: Duration = Duration::from_secs(6 * 60);
/// How long the network may take nothing more of a file. The platform takes
/// all of it, also of one that is refused, and may need 20 seconds to start
/// the backend first.
const STANDSTILL: Duration = Duration::from_secs(2 * 60);
/// While something moves it may take its time.
const TRANSFER_TIMEOUT: Duration = Duration::from_secs(24 * 60 * 60);
const CHUNK: usize = 64 * 1024;
const OCTETS: &str = "application/octet-stream";

/// What the user may pick.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pick {
    /// `text/csv`, `image/*` or `.csv`; none is any file.
    pub types: Vec<String>,
    pub multiple: bool,
}

impl Pick {
    /// The file name endings of [`Self::types`], without the dot; none is
    /// any file, as when one of them has no ending anybody knows.
    pub fn endings(&self) -> Vec<String> {
        let mut endings: Vec<String> = Vec::new();
        for kind in &self.types {
            let known: Vec<String> = match kind.strip_prefix('.') {
                Some(ending) => vec![ending.to_owned()],
                None => mime_guess::get_mime_extensions_str(kind)
                    .unwrap_or_default()
                    .iter()
                    .map(|ending| (*ending).to_owned())
                    .collect(),
            };
            if known.is_empty() {
                return Vec::new();
            }
            for ending in known {
                if !endings.contains(&ending) {
                    endings.push(ending);
                }
            }
        }
        endings
    }
}

/// What the user is offered to share.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Share {
    /// A text, a link or both.
    Words {
        text: Option<String>,
        url: Option<String>,
    },
    File(PathBuf),
}

/// Why no picker, or no share sheet, came up.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unpicked {
    NotInFront,
    /// The window waits on another dialog.
    Busy,
    Failed,
}

/// What the user picked: nothing when they changed their mind.
pub type Picked = Result<Vec<PathBuf>, Unpicked>;

/// A checked call.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DeviceCall {
    Pick(Pick),
    Read {
        id: String,
    },
    Upload {
        transfer: String,
        id: String,
        path: String,
        method: &'static str,
    },
    Save {
        transfer: String,
        from: Source,
        name: Option<String>,
    },
    Cancel {
        transfer: String,
    },
    Release {
        ids: Vec<String>,
    },
    OpenLink {
        url: String,
    },
    Copy {
        text: String,
    },
    Share(Share),
    ShareFile {
        transfer: String,
        file: Outgoing,
    },
}

/// A file on its way to a share sheet.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outgoing {
    /// One the user picked, by its id.
    Held(String),
    /// One that comes from there, under this name.
    New(Source, Option<String>),
}

/// What a saved file is made of.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Source {
    /// A path of the App's webhook.
    Backend(String),
    /// What the App made.
    Content(Vec<u8>),
}

fn invalid(name: &str, shape: &str) -> Refusal {
    Refusal::new("invalid_argument", format!("{name} needs {shape}."))
}

/// Whether `text` is more than an App hands over.
fn is_long(text: &str) -> bool {
    text.encode_utf16().count() > MAX_TEXT
}

/// `text/csv`, `image/*` or `.csv`.
fn is_type(value: &str) -> bool {
    let word = |text: &str, longest: usize| {
        (1..=longest).contains(&text.len())
            && text
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_.+-".contains(&b))
    };
    match value.strip_prefix('.') {
        Some(ending) => word(ending, 31) && !ending.starts_with('.'),
        None => value
            .split_once('/')
            .is_some_and(|(kind, sub)| word(kind, 60) && (sub == "*" || word(sub, 80))),
    }
}

/// Checks call `name`, one of [`DEVICE_CALLS`].
pub(super) fn plan(name: &str, input: &Map<String, Value>) -> Result<DeviceCall, Refusal> {
    // Absent and null are the same.
    let given = |key: &str| input.get(key).filter(|value| !value.is_null());
    let text = |key: &str| given(key).and_then(Value::as_str);
    let flag = |key: &str| given(key).map_or(Some(false), Value::as_bool);
    let own = |key: &str, shape: &str| text(key).map(str::to_owned).ok_or(invalid(name, shape));
    let transfer = |shape: &str| {
        text("transfer")
            .filter(|id| (1..=MAX_ID).contains(&id.len()))
            .map(str::to_owned)
            .ok_or(invalid(name, shape))
    };
    // A file of the backend or of the App's making, and its name.
    let outgoing = |shape: &str| {
        let file = match given("name") {
            None => None,
            Some(Value::String(name)) if (1..=MAX_NAME).contains(&name.len()) => Some(name.clone()),
            Some(_) => return Err(invalid(name, shape)),
        };
        if given("type").is_some_and(|kind| !kind.is_string()) {
            return Err(invalid(name, shape));
        }
        let from = match (given("path"), given("content"), &file) {
            (Some(Value::String(path)), None, _) => Source::Backend(path.clone()),
            (None, Some(Value::String(content)), Some(_)) => {
                let too_large = || Refusal::new("too_large", "An App hands over at most 8 MiB.");
                // Base64 has four signs for three bytes; what is far too
                // long is not decoded at all.
                if content.len() / 4 * 3 > MAX_CONTENT + 2 {
                    return Err(too_large());
                }
                let content = STANDARD.decode(content);
                let content = content.map_err(|_| invalid(name, "content as base64"))?;
                if content.len() > MAX_CONTENT {
                    return Err(too_large());
                }
                Source::Content(content)
            }
            _ => return Err(invalid(name, shape)),
        };
        Ok((from, file))
    };
    match name {
        "hatch.files.pick" => {
            let shape = "{ source, types?, videos?, multiple? }, at most 20 types such as \
                         text/csv, image/* or .csv";
            let types: Option<Vec<String>> = match given("types") {
                None => Some(Vec::new()),
                Some(types) => types.as_array().and_then(|types| {
                    let types = types.iter().map(|kind| kind.as_str().map(str::to_owned));
                    types.collect::<Option<Vec<_>>>().filter(|types| {
                        types.len() <= MAX_TYPES && types.iter().all(|kind| is_type(kind))
                    })
                }),
            };
            match (text("source"), types, flag("videos"), flag("multiple")) {
                (Some("files"), Some(types), Some(_), Some(multiple)) => {
                    Ok(DeviceCall::Pick(Pick { types, multiple }))
                }
                (Some("photos"), Some(_), Some(videos), Some(multiple)) => {
                    let mut types = vec!["image/*".to_owned()];
                    if videos {
                        types.push("video/*".into());
                    }
                    Ok(DeviceCall::Pick(Pick { types, multiple }))
                }
                _ => Err(invalid(name, shape)),
            }
        }
        "hatch.files.read" => Ok(DeviceCall::Read {
            id: own("id", "{ id }")?,
        }),
        "hatch.files.upload" => {
            let shape = "{ transfer, id, path, method }";
            let method = match text("method") {
                Some("POST") => "POST",
                Some("PUT") => "PUT",
                _ => return Err(invalid(name, shape)),
            };
            Ok(DeviceCall::Upload {
                transfer: transfer(shape)?,
                id: own("id", shape)?,
                path: own("path", shape)?,
                method,
            })
        }
        "hatch.files.save" => {
            let shape = "{ transfer, path, name? } or { transfer, name, type?, content }";
            let (from, file) = outgoing(shape)?;
            Ok(DeviceCall::Save {
                transfer: transfer(shape)?,
                from,
                name: file,
            })
        }
        "hatch.share.open" => {
            let shape = "{ text?, url? }, { transfer, id }, { transfer, path, name? } or \
                         { transfer, name, type?, content }";
            let has = |key: &str| given(key).is_some();
            match (has("text") || has("url"), has("id")) {
                (true, false) if !has("path") && !has("content") => {
                    let words = |key: &str| match given(key) {
                        None => Ok(None),
                        Some(Value::String(words)) => Ok(Some(words.clone())),
                        Some(_) => Err(invalid(name, shape)),
                    };
                    let (text, url) = (words("text")?, words("url")?);
                    if text.as_deref() == Some("") {
                        return Err(invalid(name, shape));
                    }
                    if text.as_deref().is_some_and(is_long) {
                        return Err(Refusal::new(
                            "too_large",
                            format!("At most {MAX_TEXT} characters are shared."),
                        ));
                    }
                    let web = |url: &str| {
                        let scheme = url.get(..4).unwrap_or_default();
                        addresses::is_link(url) && scheme.eq_ignore_ascii_case("http")
                    };
                    if !url.as_deref().is_none_or(web) {
                        return Err(Refusal::new(
                            "not_allowed",
                            "An App shares http(s) links only.",
                        ));
                    }
                    Ok(DeviceCall::Share(Share::Words { text, url }))
                }
                (false, true) if !has("path") && !has("content") => Ok(DeviceCall::ShareFile {
                    transfer: transfer(shape)?,
                    file: Outgoing::Held(own("id", shape)?),
                }),
                (false, false) => {
                    let (from, file) = outgoing(shape)?;
                    Ok(DeviceCall::ShareFile {
                        transfer: transfer(shape)?,
                        file: Outgoing::New(from, file),
                    })
                }
                _ => Err(invalid(name, shape)),
            }
        }
        "hatch.files.cancel" => Ok(DeviceCall::Cancel {
            transfer: transfer("{ transfer }")?,
        }),
        "hatch.files.release" => {
            let ids = given("ids").and_then(Value::as_array);
            let ids = ids.ok_or(invalid(name, "{ ids }"))?;
            Ok(DeviceCall::Release {
                ids: ids
                    .iter()
                    .filter_map(|id| id.as_str().map(str::to_owned))
                    .collect(),
            })
        }
        "hatch.links.open" => {
            let url = own("url", "{ url }")?;
            if !addresses::is_link(&url) {
                return Err(Refusal::new(
                    "not_allowed",
                    "An App opens http(s), mailto and tel links only.",
                ));
            }
            Ok(DeviceCall::OpenLink { url })
        }
        "hatch.clipboard.write" => {
            let text = own("text", "{ text }")?;
            if is_long(&text) {
                return Err(Refusal::new(
                    "too_large",
                    format!("At most {MAX_TEXT} characters go on the clipboard."),
                ));
            }
            Ok(DeviceCall::Copy { text })
        }
        _ => Err(Refusal::new(
            "unimplemented",
            format!("{name} is not a host function."),
        )),
    }
}

/// A file the user picked.
#[derive(Clone)]
struct Held {
    path: PathBuf,
    name: String,
    kind: String,
}

impl Held {
    fn gone(&self) -> Refusal {
        Refusal::new("file_gone", format!("{} can no longer be read.", self.name))
    }

    fn open(&self) -> Result<(File, u64), Refusal> {
        let opened = File::open(&self.path).and_then(|file| {
            let size = file.metadata()?.len();
            Ok((file, size))
        });
        opened.map_err(|_| self.gone())
    }
}

/// What one App session holds and moves.
#[derive(Default)]
pub(super) struct Device {
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    files: HashMap<String, Held>,
    /// What stops each transfer under way.
    transfers: HashMap<String, Option<oneshot::Sender<()>>>,
}

impl Device {
    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn file(&self, id: &str) -> Result<Held, Refusal> {
        let held = self.state().files.get(id).cloned();
        held.ok_or_else(|| Refusal::new("file_gone", "The App does not hold this file."))
    }

    /// Lists a transfer, which the receiver hears the end of.
    fn begin(&self, transfer: &str) -> Result<oneshot::Receiver<()>, Refusal> {
        let mut state = self.state();
        if state.transfers.contains_key(transfer) {
            return Err(Refusal::new(
                "invalid_argument",
                "A transfer needs an id of its own.",
            ));
        }
        if state.transfers.len() >= MAX_TRANSFERS {
            return Err(Refusal::new(
                "too_many",
                format!("At most {MAX_TRANSFERS} files at a time."),
            ));
        }
        let (stop, stopped) = oneshot::channel();
        state.transfers.insert(transfer.to_owned(), Some(stop));
        Ok(stopped)
    }

    fn cancel(&self, transfer: &str) {
        let stop = self
            .state()
            .transfers
            .get_mut(transfer)
            .and_then(Option::take);
        if let Some(stop) = stop {
            let _ = stop.send(());
        }
    }
}

type Reply = Box<dyn FnOnce(Value) + Send>;

/// Whether the App still wants a share sheet: it may have cancelled meanwhile.
pub type Wanted = Box<dyn Fn() -> bool + Send>;

/// The folder of a file on its way to a share sheet, deleted with this.
struct Unshared(Option<PathBuf>);

impl Unshared {
    /// The sheet has it. Who the file goes to reads it when it likes and
    /// tells nobody, so it stays for a while.
    fn given(mut self, runtime: &tokio::runtime::Handle) {
        let given = Self(self.0.take());
        if given.0.is_none() {
            return;
        }
        runtime.spawn(async move {
            tokio::time::sleep(SHARED).await;
            let _ = tokio::task::spawn_blocking(|| drop(given)).await;
        });
    }
}

impl Drop for Unshared {
    fn drop(&mut self) {
        if let Some(folder) = &self.0 {
            let _ = std::fs::remove_dir_all(folder);
        }
    }
}

fn unavailable() -> Refusal {
    Refusal::new("unavailable", "No answer from the instance.")
}

fn redirected() -> Refusal {
    Refusal::new("not_allowed", "The backend answered with a redirect.")
}

fn failed(why: impl std::fmt::Display) -> Refusal {
    Refusal::new("failed", format!("{why}"))
}

impl Bridge {
    /// Answers call `name` of an App's engine as [`Bridge::call`] does. Where
    /// what the user sees decides, `on_ui` first has the platform layer look
    /// again, on its UI thread. A cancel waits its turn there too: it would
    /// find nothing if it came before the call it ends. So do the player's
    /// calls, of which `play` alone needs the screen.
    pub fn call_from_app(
        self: &Arc<Self>,
        name: &str,
        args: Value,
        reply: Reply,
        on_ui: impl FnOnce(Box<dyn FnOnce() + Send>),
    ) {
        let waits = name == "hatch.files.cancel" || media::CALLS.contains(&name);
        if !needs_screen(name) && !waits {
            return self.call(name, &args, reply);
        }
        let (bridge, name) = (self.clone(), name.to_owned());
        on_ui(Box::new(move || bridge.call(&name, &args, reply)));
    }

    /// Answers a call of [`DEVICE_CALLS`]. Those that [`needs_screen`] come
    /// on the platform layer's UI thread.
    pub(super) fn device_call(self: &Arc<Self>, call: DeviceCall, reply: Reply) {
        if let Err(refusal) = self.device_begin(call, reply) {
            let (refusal, reply) = *refusal;
            reply(refusal.envelope());
        }
    }

    fn device_begin(
        self: &Arc<Self>,
        call: DeviceCall,
        reply: Reply,
    ) -> Result<(), Box<(Refusal, Reply)>> {
        macro_rules! check {
            ($result:expr) => {
                match $result {
                    Ok(value) => value,
                    Err(refusal) => return Err(Box::new((refusal, reply))),
                }
            };
        }
        let shown = || match self.shell.on_screen() {
            true => Ok(()),
            false => Err(Refusal::new("not_in_front", "The App is not on screen.")),
        };
        let ok = json!({ "ok": true });
        match call {
            DeviceCall::Pick(pick) => {
                check!(shown());
                let bridge = self.clone();
                self.shell.pick(
                    pick,
                    Box::new(move |picked| {
                        // The disk may take its time.
                        bridge.runtime.clone().spawn_blocking(move || {
                            reply(match bridge.hold(picked) {
                                Ok(files) => json!({ "ok": true, "files": files }),
                                Err(refusal) => refusal.envelope(),
                            });
                        });
                    }),
                );
            }
            DeviceCall::Read { id } => {
                let held = check!(self.device.file(&id));
                self.runtime.spawn_blocking(move || {
                    reply(match read(&held) {
                        Ok(content) => json!({ "ok": true, "content": content }),
                        Err(refusal) => refusal.envelope(),
                    });
                });
            }
            DeviceCall::Upload {
                transfer,
                id,
                path,
                method,
            } => {
                let url = check!(self.webhook(&path));
                let held = check!(self.device.file(&id));
                let mut stopped = check!(self.device.begin(&transfer));
                let bridge = self.clone();
                self.runtime.spawn(async move {
                    let sends = bridge.upload(&transfer, held, url, method);
                    let sent = bridge.until(&mut stopped, sends).await;
                    bridge.device.state().transfers.remove(&transfer);
                    reply(sent.unwrap_or_else(|refusal| refusal.envelope()));
                });
            }
            DeviceCall::Save {
                transfer,
                from,
                name,
            } => {
                let from = check!(self.source(from));
                check!(shown());
                let stopped = check!(self.device.begin(&transfer));
                let bridge = self.clone();
                self.runtime.spawn(async move {
                    let saved = bridge.save(&transfer, stopped, from, name).await;
                    bridge.device.state().transfers.remove(&transfer);
                    reply(saved.unwrap_or_else(|refusal| refusal.envelope()));
                });
            }
            DeviceCall::Cancel { transfer } => {
                self.device.cancel(&transfer);
                reply(ok);
            }
            DeviceCall::Release { ids } => {
                let mut state = self.device.state();
                state.files.retain(|id, _| !ids.contains(id));
                drop(state);
                reply(ok);
            }
            DeviceCall::OpenLink { url } => {
                check!(shown());
                if !self.shell.open_link(&url) {
                    let none = "No app on this computer opens this link.";
                    check!(Err(Refusal::new("no_handler", none)));
                }
                reply(ok);
            }
            DeviceCall::Copy { text } => {
                check!(shown());
                if !self.shell.copy(&text) {
                    check!(Err(failed("The text could not be copied.")));
                }
                reply(ok);
            }
            DeviceCall::Share(share) => {
                check!(self.shares());
                check!(shown());
                let answer =
                    |shown| reply(sheet_answer(shown).unwrap_or_else(|refusal| refusal.envelope()));
                self.shell.share(share, Box::new(|| true), Box::new(answer));
            }
            DeviceCall::ShareFile { transfer, file } => {
                check!(self.shares());
                let from = match file {
                    Outgoing::Held(id) => Err(check!(self.device.file(&id))),
                    Outgoing::New(from, name) => Ok((check!(self.source(from)), name)),
                };
                check!(shown());
                let mut stopped = check!(self.device.begin(&transfer));
                let bridge = self.clone();
                self.runtime.spawn(async move {
                    let shared = bridge
                        .until(&mut stopped, bridge.share_file(&transfer, from))
                        .await;
                    bridge.device.state().transfers.remove(&transfer);
                    reply(shared.unwrap_or_else(|refusal| refusal.envelope()));
                });
            }
        }
        Ok(())
    }

    fn shares(&self) -> Result<(), Refusal> {
        match self.scope.shares {
            true => Ok(()),
            false => Err(Refusal::new(
                "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM",
                "This computer has no share sheet.",
            )),
        }
    }

    fn source(&self, from: Source) -> Result<Checked, Refusal> {
        Ok(match from {
            Source::Backend(path) => Checked::Backend(self.webhook(&path)?),
            Source::Content(content) => Checked::Content(content),
        })
    }

    fn webhook(&self, path: &str) -> Result<Url, Refusal> {
        addresses::webhook(&self.origin, &self.scope.app_id, path).ok_or_else(|| {
            let path: String = path.chars().take(200).collect();
            Refusal::new(
                "not_allowed",
                format!(
                    "A file goes to and comes from a path of the App's own webhook only, \
                     such as /photos. Refused: {path}"
                ),
            )
        })
    }

    /// The App holds what the user picked, by ids.
    fn hold(&self, picked: Picked) -> Result<Vec<Value>, Refusal> {
        let picked = picked.map_err(|why| why.refusal("The picker did not open."))?;
        let mut files = Vec::with_capacity(picked.len());
        for path in picked {
            let name = path.file_name().unwrap_or_default().to_string_lossy();
            let ending = path.extension().unwrap_or_default().to_string_lossy();
            let kind = mime_guess::from_ext(&ending).first_raw().unwrap_or("");
            let held = Held {
                name: name.into_owned(),
                kind: kind.to_owned(),
                path,
            };
            let about = std::fs::metadata(&held.path).map_err(|_| held.gone())?;
            // What macOS shows as one document may be a folder.
            if !about.is_file() {
                return Err(failed(format!("{} is a folder, not a file.", held.name)));
            }
            files.push((held, about.len()));
        }
        let mut state = self.device.state();
        if self.session.has_changed().is_err() {
            return Err(super::bridge::session_ended());
        }
        if files.len() > MAX_PICKED || state.files.len() + files.len() > MAX_HELD {
            return Err(Refusal::new(
                "too_many",
                format!(
                    "At most {MAX_PICKED} files at once and {MAX_HELD} held: release() those \
                     that are done."
                ),
            ));
        }
        let listed = files.into_iter().map(|(held, size)| {
            let id = crate::host::random_id();
            let file = json!({ "id": id, "name": held.name, "size": size, "type": held.kind });
            state.files.insert(id, held);
            file
        });
        Ok(listed.collect())
    }

    /// `work`, unless the App cancels it or its session ends first.
    async fn until<T>(
        &self,
        stopped: &mut oneshot::Receiver<()>,
        work: impl Future<Output = Result<T, Refusal>>,
    ) -> Result<T, Refusal> {
        let mut session = self.session.clone();
        let over = async { while session.changed().await.is_ok() {} };
        tokio::select! {
            biased;
            Ok(()) = stopped => Err(Refusal::new("cancelled", "The App cancelled this.")),
            () = over => Err(super::bridge::session_ended()),
            done = work => done,
        }
    }

    async fn upload(
        &self,
        transfer: &str,
        held: Held,
        url: Url,
        method: &str,
    ) -> Result<Value, Refusal> {
        let (moved, moves) = watch::channel(());
        let (file, size) = held.open()?;
        let changed = Arc::new(AtomicBool::new(false));
        let reads = Arc::new(AtomicBool::new(true));
        let told = Arc::new(AtomicBool::new(false));
        let tell = {
            let (shell, told) = (self.shell.clone(), told.clone());
            let transfer = transfer.to_owned();
            let mut last: Option<Instant> = None;
            move |sent: u64| {
                moved.send_replace(());
                let now = Instant::now();
                let soon = last.is_some_and(|last| now - last < PROGRESS_EVERY);
                if sent == size {
                    if told.swap(true, Ordering::SeqCst) {
                        return;
                    }
                } else if soon {
                    return;
                }
                last = Some(now);
                shell.send(
                    PROGRESS_EVENT,
                    json!({ "transfer": transfer, "sent": sent, "total": size }),
                );
            }
        };
        let body = Streamed {
            chunks: chunks(file, size, changed.clone()),
            reads: reads.clone(),
            left: size,
            size,
            tell: Box::new(tell),
        };
        let kind = if held.kind.is_empty() {
            OCTETS
        } else {
            &held.kind
        };
        let request = match method {
            "PUT" => self.http.put(url),
            _ => self.http.post(url),
        }
        .bearer_auth(&self.token)
        .timeout(TRANSFER_TIMEOUT)
        .header("x-hatch-body", "streamed")
        .header(CONTENT_TYPE, kind)
        // Else an empty file would go without.
        .header(CONTENT_LENGTH, size)
        .body(reqwest::Body::wrap(body));
        let response = tokio::select! {
            response = request.send() => response.map_err(|error| {
                log::warn!("hatch: a file of an App was not sent: {error}");
                match changed.load(Ordering::SeqCst) {
                    true => held.gone(),
                    false => unavailable(),
                }
            })?,
            () = silent(moves, &reads) => return Err(unavailable()),
        };
        self.answered(response).await
    }

    /// What the backend said, for the App to judge.
    async fn answered(&self, response: reqwest::Response) -> Result<Value, Refusal> {
        let status = response.status().as_u16();
        if (300..400).contains(&status) {
            return Err(redirected());
        }
        if status == 401 {
            self.shell.unauthorized();
        }
        let kind = response.headers().get(CONTENT_TYPE);
        let kind = kind.and_then(|kind| kind.to_str().ok()).unwrap_or("");
        let kind = kind.to_owned();
        let body = tokio::time::timeout(SILENCE, body_up_to(response, MAX_ANSWER)).await;
        let body = body.map_err(|_| unavailable())?.map_err(|why| match why {
            Body::TooLarge => failed("The backend answered with more than 1 MiB."),
            Body::Failed(_) => unavailable(),
        })?;
        Ok(json!({
            "ok": true,
            "status": status,
            "type": kind,
            "body": String::from_utf8_lossy(&body),
        }))
    }

    /// Puts a file of the backend, or what the App made, into the Downloads
    /// folder.
    async fn save(
        self: &Arc<Self>,
        transfer: &str,
        mut stopped: oneshot::Receiver<()>,
        from: Checked,
        name: Option<String>,
    ) -> Result<Value, Refusal> {
        let stop = {
            let (bridge, transfer) = (Arc::downgrade(self), transfer.to_owned());
            Box::new(move || {
                if let Some(bridge) = bridge.upgrade() {
                    bridge.device.cancel(&transfer);
                }
            })
        };
        let Some(download) = self.shell.begin_save(stop) else {
            return Err(Refusal::new(
                "unavailable",
                "Nothing can be saved: nobody is signed in.",
            ));
        };
        let staged = download.staged.clone();
        let written = self.until(&mut stopped, self.write(from, staged)).await;
        let (named, ended) = match &written {
            Ok(Fetched::Whole(named)) => (named.clone(), Ok(())),
            _ => (None, Err("It was stopped.".to_owned())),
        };
        let (heard, mut hears) = oneshot::channel();
        let heard = Box::new(move |placed| {
            let _ = heard.send(placed);
        });
        let id = download.id;
        self.shell.end_save(download, name.or(named), ended, heard);
        let placed = match &written {
            Ok(Fetched::Whole(_)) => {
                let placing = async { Ok((&mut hears).await) };
                match self.until(&mut stopped, placing).await {
                    Ok(placed) => placed,
                    Err(why) => {
                        self.shell.stop_save(id);
                        match hears.await {
                            // It was in the folder by then.
                            Ok(Ok(())) => Ok(Ok(())),
                            _ => return Err(why),
                        }
                    }
                }
            }
            _ => hears.await,
        };
        match written? {
            Fetched::Refused(answer) => Ok(answer),
            Fetched::Whole(_) => match placed {
                Ok(Ok(())) => Ok(json!({ "ok": true, "result": "saved" })),
                Ok(Err(why)) => Err(failed(why)),
                Err(_) => Err(super::bridge::session_ended()),
            },
        }
    }

    /// Has the user share a file they picked, or one that comes from there.
    async fn share_file(
        self: &Arc<Self>,
        transfer: &str,
        from: Result<(Checked, Option<String>), Held>,
    ) -> Result<Value, Refusal> {
        let (from, name) = match from {
            Ok(new) => new,
            Err(held) => {
                held.open()?;
                return self.sheet(transfer, held.path, Unshared(None)).await;
            }
        };
        let folder = self.shell.begin_share().ok_or(Refusal::new(
            "unavailable",
            "Nothing can be shared: nobody is signed in.",
        ))?;
        // Deleted however this ends, also as the App cancels it.
        let unshared = Unshared(Some(folder.clone()));
        let staged = folder.join("part");
        let named = match self.write(from, staged.clone()).await? {
            Fetched::Whole(named) => name.or(named).unwrap_or_default(),
            Fetched::Refused(answer) => return Ok(answer),
        };
        let file = folder.join(downloads::file_name(&named));
        std::fs::rename(&staged, &file).map_err(unsaved)?;
        self.sheet(transfer, file, unshared).await
    }

    /// Shows the share sheet for `file`, whose folder `unshared` is with who
    /// shows it: the App may cancel while that takes its time.
    async fn sheet(
        self: &Arc<Self>,
        transfer: &str,
        file: PathBuf,
        unshared: Unshared,
    ) -> Result<Value, Refusal> {
        let (tell, told) = oneshot::channel();
        let runtime = self.runtime.clone();
        let hears = Box::new(move |shown: Result<_, _>| {
            match shown {
                Ok(()) => unshared.given(&runtime),
                Err(_) => drop(unshared),
            }
            let _ = tell.send(shown);
        });
        let (bridge, transfer) = (self.clone(), transfer.to_owned());
        let wanted = Box::new(move || {
            // A cancel takes what stops it.
            let state = bridge.device.state();
            matches!(state.transfers.get(&transfer), Some(Some(_)))
        });
        self.shell.share(Share::File(file), wanted, hears);
        let shown = told.await.map_err(|_| super::bridge::session_ended())?;
        sheet_answer(shown)
    }

    /// Writes the file of `from` to `to`, a new file.
    async fn write(&self, from: Checked, to: PathBuf) -> Result<Fetched, Refusal> {
        let content = match from {
            Checked::Backend(url) => return self.fetch(url, &to).await,
            Checked::Content(content) => content,
        };
        let wrote = self.runtime.spawn_blocking(move || {
            let mut file = File::create_new(&to)?;
            file.write_all(&content)
        });
        match wrote.await {
            Ok(Ok(())) => Ok(Fetched::Whole(None)),
            Ok(Err(why)) => Err(unsaved(why)),
            Err(why) => Err(failed(why)),
        }
    }

    /// Writes the backend's file at `url` to `to`, a new file.
    async fn fetch(&self, url: Url, to: &Path) -> Result<Fetched, Refusal> {
        let last = url.path_segments().and_then(|mut of| of.next_back());
        let last = last.map(downloads::percent_decoded);
        let request = self.http.get(url).bearer_auth(&self.token);
        let request = request.timeout(TRANSFER_TIMEOUT).send();
        let mut response = match tokio::time::timeout(SILENCE, request).await {
            Ok(Ok(response)) => response,
            _ => return Err(unavailable()),
        };
        if !response.status().is_success() {
            return self.answered(response).await.map(Fetched::Refused);
        }
        let named = response.headers().get(CONTENT_DISPOSITION);
        let named = named.and_then(|value| value.to_str().ok());
        let named = named.and_then(downloads::disposition_name).or(last);
        let mut file = File::create_new(to).map_err(unsaved)?;
        loop {
            match tokio::time::timeout(SILENCE, response.chunk()).await {
                Ok(Ok(Some(chunk))) => file.write_all(&chunk).map_err(unsaved)?,
                Ok(Ok(None)) => return Ok(Fetched::Whole(named)),
                _ => {
                    return Err(Refusal::new(
                        "unavailable",
                        "The connection to the instance broke off.",
                    ));
                }
            }
        }
    }
}

/// Where a new file comes from, its address checked.
enum Checked {
    Backend(Url),
    Content(Vec<u8>),
}

/// The answer once a share sheet shows, or does not.
fn sheet_answer(shown: Result<(), Unpicked>) -> Result<Value, Refusal> {
    let shown = shown.map(|()| json!({ "ok": true }));
    shown.map_err(|why| why.refusal("The share sheet did not open."))
}

impl Unpicked {
    fn refusal(self, unopened: &str) -> Refusal {
        match self {
            Self::NotInFront => Refusal::new("not_in_front", "The App is not on screen."),
            Self::Busy => Refusal::new("busy", "The window waits on another dialog."),
            Self::Failed => failed(unopened),
        }
    }
}

/// What came of a request for a file.
enum Fetched {
    /// The file, and the name the backend gives it.
    Whole(Option<String>),
    /// Another answer, for the App.
    Refused(Value),
}

fn unsaved(why: std::io::Error) -> Refusal {
    failed(format!("The file could not be saved: {why}."))
}

fn read(held: &Held) -> Result<String, Refusal> {
    let (file, size) = held.open()?;
    let mut content = Vec::with_capacity(size.min(MAX_CONTENT as u64) as usize);
    let limit = MAX_CONTENT as u64 + 1;
    file.take(limit)
        .read_to_end(&mut content)
        .map_err(|_| held.gone())?;
    if content.len() > MAX_CONTENT {
        return Err(Refusal::new(
            "too_large",
            "An App reads at most 8 MiB of a file. Larger ones go to its backend with upload().",
        ));
    }
    Ok(STANDARD.encode(content))
}

/// Returns once nothing of a file moved for too long: [`STANDSTILL`] where
/// the network takes no more, [`SILENCE`] where the disk gives none
/// (`reads`), as for one that iCloud has to fetch first.
async fn silent(mut moves: watch::Receiver<()>, reads: &AtomicBool) {
    loop {
        let begun = tokio::time::Instant::now();
        loop {
            match tokio::time::timeout(STANDSTILL, moves.changed()).await {
                Ok(Ok(())) => break,
                // All of it is sent: the answer may take as long.
                Ok(Err(_)) => return tokio::time::sleep(SILENCE).await,
                Err(_) if !reads.load(Ordering::SeqCst) => return,
                Err(_) if begun.elapsed() >= SILENCE => return,
                Err(_) => {}
            }
        }
    }
}

type Chunk = std::io::Result<bytes::Bytes>;

/// Reads the `size` bytes of `file` on a thread that may wait for the disk;
/// `changed` when it has fewer by now.
fn chunks(file: File, size: u64, changed: Arc<AtomicBool>) -> mpsc::Receiver<Chunk> {
    let (tx, rx) = mpsc::channel(2);
    tokio::task::spawn_blocking(move || {
        let mut file = file.take(size);
        let mut left = size;
        while left > 0 {
            let mut chunk = vec![0; CHUNK.min(left as usize)];
            let read = match file.read(&mut chunk) {
                Ok(0) => Err(std::io::ErrorKind::UnexpectedEof.into()),
                read => read,
            };
            if read.is_err() {
                changed.store(true, Ordering::SeqCst);
            }
            let read = read.map(|length| {
                left -= length as u64;
                chunk.truncate(length);
                chunk.into()
            });
            let ends = read.is_err();
            // Nobody listens: the request ended.
            if tx.blocking_send(read).is_err() || ends {
                return;
            }
        }
    });
    rx
}

/// A file on its way, with its length up front.
struct Streamed {
    chunks: mpsc::Receiver<Chunk>,
    /// It waits for the disk now, not for the network.
    reads: Arc<AtomicBool>,
    left: u64,
    size: u64,
    tell: Box<dyn FnMut(u64) + Send + Sync>,
}

impl http_body::Body for Streamed {
    type Data = bytes::Bytes;
    type Error = std::io::Error;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
    ) -> Poll<Option<Result<http_body::Frame<bytes::Bytes>, std::io::Error>>> {
        let chunk = self.chunks.poll_recv(context);
        self.reads.store(chunk.is_pending(), Ordering::SeqCst);
        chunk.map(|chunk| {
            Some(chunk?.map(|chunk| {
                self.left -= chunk.len() as u64;
                let sent = self.size - self.left;
                (self.tell)(sent);
                http_body::Frame::data(chunk)
            }))
        })
    }

    fn is_end_stream(&self) -> bool {
        self.left == 0
    }

    fn size_hint(&self) -> http_body::SizeHint {
        http_body::SizeHint::with_exact(self.left)
    }
}

#[cfg(test)]
mod tests;
