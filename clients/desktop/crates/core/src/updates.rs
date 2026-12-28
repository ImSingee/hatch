//! The app's own updates: what the central server offers for this app, and
//! putting a newer version in the installed one's place. What the user is
//! asked, and when, is the host's part (`host/updates.rs`).
//!
//! `nsh-updater` decides what may install: the manifest carries an Ed25519
//! signature of the key compiled in, names a newer version, and gives the
//! SHA-256 and size of each archive. So neither the server nor the network
//! can offer anything the holder of that key did not sign. Whose signature
//! the app itself has is not looked at, so one signed ad hoc updates to a
//! release's: macOS adds only that the new app is whole.

use crate::instance::{client_builder, direct_client, http_client};
use crate::origin::{instance_origin, is_loopback};
use nsh_updater::{Available, Config, Download, Error, delta, platform};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use nsh_updater::install::Installation;
pub use nsh_updater::install::Staged;

/// The manifest's place on the central server; its signature is beside it,
/// under the same name and `.sig`.
pub const MANIFEST: &str = "/v1/updates/desktop/latest.json";

/// The same for everyone: the server needs to know nothing about who asks.
const USER_AGENT: &str = "Hatch";
const MAX_MANIFEST: usize = 256 * 1024;
const MAX_SIGNATURE: usize = 1024;
const MAX_ARCHIVE: u64 = 2 * 1024 * 1024 * 1024;
/// A download as a whole, and how long it may stand still.
const ARCHIVE_TIMEOUT: Duration = Duration::from_secs(24 * 60 * 60);
const ARCHIVE_IDLE: Duration = Duration::from_secs(60);
/// The redirects an archive's address may take, to `https` alone: what
/// arrives is checked against the manifest wherever it came from.
const REDIRECTS: usize = 5;
/// A version the user put off is offered again after this long.
const PUT_OFF_MS: u64 = 24 * 60 * 60 * 1000;

/// Where the updates come from, fixed when the app is built.
#[derive(Debug, Clone, Copy)]
pub struct Source<'a> {
    /// The central server's origin; empty: the app has no updates.
    pub server: &'a str,
    /// `nsh keygen`'s `.pub`.
    pub public_key: &'a str,
    /// The id and version of the app that runs.
    pub id: &'a str,
    pub version: &'a str,
}

/// When the host looks for a new version by itself.
#[derive(Debug, Clone, Copy)]
pub struct Timing {
    /// After the launch.
    pub first: Duration,
    /// After a check that got an answer.
    pub every: Duration,
    /// How often it sees whether that time came, and tries again after a
    /// check without an answer: a sleeping computer stops the timers.
    pub tick: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            first: Duration::from_secs(10),
            every: Duration::from_secs(24 * 60 * 60),
            tick: Duration::from_secs(60 * 60),
        }
    }
}

/// A newer version the server offers for this machine.
#[derive(Debug, Clone)]
pub struct Offer {
    pub version: String,
    pub notes: Option<String>,
    /// The whole archive's size.
    pub size: u64,
    sha256: String,
    available: Available,
}

/// What one run tells the next ones.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default)]
struct Memory {
    /// The version the user put off, and when.
    put_off: Option<(String, u64)>,
    /// Why the last update did not take the app's place as it quit.
    failed: Option<String>,
}

/// The app that updates replace: its directory (macOS: its `.app`) and the
/// executable in it.
#[derive(Debug, Clone)]
pub struct App {
    pub root: PathBuf,
    pub executable: PathBuf,
    /// Whether all in `root` may go with the app, else why not. Asked right
    /// before it goes: the folder may have changed while the app ran.
    pub replaceable: fn(&App) -> Result<(), String>,
}

pub struct Updates {
    config: Config,
    app: App,
    installation: Installation,
    /// Held while the folder the app is in changes: the clean-up of an
    /// earlier run may wait there for the user to answer macOS.
    folder: Arc<Mutex<()>>,
    /// Holds [`Memory`] and, under `files`, what is being downloaded.
    root: PathBuf,
    pub timing: Timing,
    /// For the manifest: no redirects.
    remote: reqwest::Client,
    direct: reqwest::Client,
    /// For the archives.
    archives: reqwest::Client,
}

impl App {
    /// Whether nothing is unpacked beside it (`nsh-updater`'s `STAGED`);
    /// `false` if that cannot be seen.
    fn stands_alone(&self) -> bool {
        let (Some(folder), Some(name)) = (self.root.parent(), self.root.file_name()) else {
            return false;
        };
        let app = format!("-{}", name.to_string_lossy());
        fs::read_dir(folder).is_ok_and(|entries| {
            entries.flatten().all(|entry| {
                let name = entry.file_name();
                let name = name.to_string_lossy();
                !(name.starts_with(".nsh-updater-staged-") && name.ends_with(&app))
            })
        })
    }
}

impl Updates {
    /// The updates of `app`, keeping its files under `root`; `None` for an
    /// app built without a server.
    pub fn new(source: Source, app: App, root: PathBuf) -> Result<Option<Self>, String> {
        if source.server.is_empty() {
            return Ok(None);
        }
        let server = instance_origin(source.server)
            .ok_or_else(|| format!("{:?} is not a server's address", source.server))?;
        let config = json!({
            "id": source.id,
            "name": "Hatch",
            "version": source.version,
            "url": format!("{server}{MANIFEST}"),
            "publicKey": source.public_key,
        });
        // Without a key nothing would be signed: `url` requires one.
        let config = Config::parse(config.to_string().as_bytes()).map_err(|e| e.to_string())?;
        let installation = Installation::directory(&app.root, &app.executable)
            .ok_or("the executable is not in the app")?;
        Ok(Some(Self {
            config,
            app,
            installation,
            folder: Arc::default(),
            root,
            timing: Timing::default(),
            remote: http_client(USER_AGENT),
            direct: direct_client(USER_AGENT),
            archives: archive_client().map_err(|e| e.to_string())?,
        }))
    }

    /// The version that runs.
    pub fn version(&self) -> &str {
        &self.config.version
    }

    /// Whether the app can be replaced where it is: not from a disk image,
    /// nor from the read-only copy macOS runs a downloaded app from.
    /// It writes there to find out, which macOS may ask the user about: not
    /// before they want an update.
    pub async fn can_install(&self) -> bool {
        let installation = self.installation.clone();
        let can = tokio::task::spawn_blocking(move || installation.can_install());
        can.await.unwrap_or(false)
    }

    /// Whether an update would replace nothing but the app, else why not.
    pub fn replaceable(&self) -> Result<(), String> {
        (self.app.replaceable)(&self.app)
    }

    /// Deletes what an earlier run left: part of a download, and an update
    /// it unpacked but never put in place. That one is beside the app, in a
    /// folder macOS may ask the user about (Downloads, the desktop), so the
    /// host looks there only if there is something, and does not wait. Told
    /// no, it says nothing and tries again at the next launch.
    pub fn clear(&self) {
        let _ = fs::remove_dir_all(self.files());
        let unpacked = self.unpacked();
        if !unpacked.exists() {
            return;
        }
        let (installation, folder) = (self.installation.clone(), self.folder.clone());
        let app = self.app.clone();
        std::thread::spawn(move || {
            let _folder = folder.lock();
            installation.remove_leftovers();
            if app.stands_alone() {
                let _ = fs::remove_file(unpacked);
            }
        });
    }

    /// The update took the app's place. On Windows the old executable, which
    /// still runs, is left for the next run.
    pub fn installed(&self) {
        if !cfg!(windows) {
            let _ = fs::remove_file(self.unpacked());
        }
    }

    /// Asks the server for a newer version. The request says nothing about
    /// the app, the user or their instances.
    pub async fn check(&self) -> Result<Option<Offer>, String> {
        let signature = self.config.signature_url();
        let signature = signature.ok_or("updates are not signed")?;
        let manifest = self
            .small(&self.config.manifest_url(), MAX_MANIFEST)
            .await?;
        let signature = self.small(&signature, MAX_SIGNATURE).await?;
        let found = self
            .config
            .check(&manifest, Some(&signature), &platform())
            .map_err(text)?;
        let Some(available) = found else {
            return Ok(None);
        };
        let (Some(sha256), Some(size)) = (available.sha256.clone(), available.size) else {
            return Err("The update names no download.".into());
        };
        if size > MAX_ARCHIVE {
            return Err("The update is too large.".into());
        }
        Ok(Some(Offer {
            version: available.version.clone(),
            notes: available.notes.clone(),
            size,
            sha256,
            available,
        }))
    }

    /// Downloads `offer`, telling `progress` the percentage, and unpacks it
    /// beside the app, checked: [`Staged::finish`] puts it in the app's
    /// place.
    pub async fn prepare(
        self: &Arc<Self>,
        offer: &Offer,
        progress: impl Fn(u8),
    ) -> Result<Staged, String> {
        let files = self.files();
        let _ = fs::remove_dir_all(&files);
        fs::create_dir_all(&files).map_err(unsaved)?;
        let staged = self.staged(offer, &files, progress).await;
        let _ = fs::remove_dir_all(&files);
        staged
    }

    async fn staged(
        self: &Arc<Self>,
        offer: &Offer,
        files: &Path,
        progress: impl Fn(u8),
    ) -> Result<Staged, String> {
        if offer.available.delta.is_some() {
            match self.patched(offer, files, &progress).await {
                Ok(staged) => return Ok(staged),
                // The installed files are not the ones it patches, or it
                // did not arrive: the archive needs neither.
                Err(why) => log::warn!("hatch: the update's patch was not used: {why}"),
            }
        }
        let archive = files.join("archive");
        let (url, sha256) = (&offer.available.url, &offer.sha256);
        self.fetch(url, sha256, offer.size, &archive, &progress)
            .await?;
        self.stage(archive).await
    }

    async fn patched(
        self: &Arc<Self>,
        offer: &Offer,
        files: &Path,
        progress: &impl Fn(u8),
    ) -> Result<Staged, String> {
        let delta = offer.available.delta.clone().ok_or("it has none")?;
        // More than the archive would not be worth it.
        if delta.size > offer.size {
            return Err("it is larger than the archive".into());
        }
        let (patch, archive) = (files.join("patch"), files.join("patched"));
        self.fetch(&delta.url, &delta.sha256, delta.size, &patch, progress)
            .await?;
        let installation = self.installation.clone();
        let made = archive.clone();
        blocking(move || {
            let mut base = Vec::new();
            let have = installation.delta_base(&mut base).map_err(text)?;
            if !have.eq_ignore_ascii_case(&delta.base) {
                return Err("it is for other files than the installed ones".to_owned());
            }
            let patch = fs::File::open(&patch).map_err(unsaved)?;
            let made = fs::File::create_new(&made).map_err(unsaved)?;
            delta::apply(&base, patch, made, &delta.result).map_err(text)
        })
        .await?;
        self.stage(archive).await
    }

    async fn stage(&self, archive: PathBuf) -> Result<Staged, String> {
        let (installation, folder) = (self.installation.clone(), self.folder.clone());
        let unpacked = self.unpacked();
        blocking(move || {
            let _folder = folder.lock();
            // Before the first file: this run may end at any point.
            fs::write(unpacked, "").map_err(unsaved)?;
            installation.stage(&archive).map_err(text)
        })
        .await
    }

    async fn fetch(
        &self,
        url: &str,
        sha256: &str,
        size: u64,
        to: &Path,
        progress: &impl Fn(u8),
    ) -> Result<(), String> {
        let request = self
            .client(url, &self.archives)
            .get(url)
            .timeout(ARCHIVE_TIMEOUT)
            .send();
        let mut response = answered(tokio::time::timeout(ARCHIVE_IDLE, request).await)?;
        let mut file = fs::File::create_new(to).map_err(unsaved)?;
        let mut download = Download::new(sha256, Some(size));
        let mut told = 0;
        loop {
            match tokio::time::timeout(ARCHIVE_IDLE, response.chunk()).await {
                Ok(Ok(Some(chunk))) => {
                    let received = download.update(&chunk).map_err(text)?;
                    file.write_all(&chunk).map_err(unsaved)?;
                    let percent = (received * 100 / size.max(1)) as u8;
                    if percent != told {
                        told = percent;
                        progress(percent);
                    }
                }
                Ok(Ok(None)) => break,
                _ => return Err("The connection broke off.".into()),
            }
        }
        download.finish().map_err(text)
    }

    /// A small file, whole.
    async fn small(&self, url: &str, max: usize) -> Result<Vec<u8>, String> {
        let request = self.client(url, &self.remote).get(url).send();
        let mut response = answered(Ok(request.await))?;
        let mut body = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| "The connection broke off.")?
        {
            body.extend_from_slice(&chunk);
            if body.len() > max {
                return Err("The update server's answer is too long.".into());
            }
        }
        Ok(body)
    }

    fn client<'a>(&'a self, url: &str, remote: &'a reqwest::Client) -> &'a reqwest::Client {
        if is_loopback(url) {
            &self.direct
        } else {
            remote
        }
    }

    fn files(&self) -> PathBuf {
        self.root.join("files")
    }

    /// Is there while an update may be unpacked beside the app.
    fn unpacked(&self) -> PathBuf {
        self.root.join("unpacked")
    }

    // ---- What one run tells the next ----

    /// Whether to offer `version` unasked: the user did not put it off
    /// within a day.
    pub fn is_due(&self, version: &str, now_ms: u64) -> bool {
        self.memory().put_off.is_none_or(|(put_off, at)| {
            // A clock set back does not silence it.
            put_off != version || now_ms < at || now_ms - at >= PUT_OFF_MS
        })
    }

    pub fn put_off(&self, version: &str, now_ms: u64) {
        let mut memory = self.memory();
        memory.put_off = Some((version.to_owned(), now_ms));
        self.remember(memory);
    }

    /// The user wants the update after all: were this run to end before it is
    /// there, the next one offers it.
    pub fn wanted(&self) {
        let mut memory = self.memory();
        if memory.put_off.take().is_some() {
            self.remember(memory);
        }
    }

    /// Keeps why an update did not take the app's place, for the next run
    /// to tell: the app is quitting.
    pub fn failed(&self, why: String) {
        self.remember(Memory {
            put_off: None,
            failed: Some(why),
        });
    }

    /// Why the update of an earlier run failed, until
    /// [`Self::forget_failure`].
    pub fn failure(&self) -> Option<String> {
        self.memory().failed
    }

    /// The user was told.
    pub fn forget_failure(&self) {
        let mut memory = self.memory();
        memory.failed = None;
        self.remember(memory);
    }

    fn memory(&self) -> Memory {
        fs::read(self.root.join("memory.json"))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    fn remember(&self, memory: Memory) {
        let written = fs::create_dir_all(&self.root).and_then(|()| {
            fs::write(
                self.root.join("memory.json"),
                serde_json::to_vec(&memory).unwrap_or_default(),
            )
        });
        if let Err(e) = written {
            log::warn!("hatch: an answer about an update was not saved: {e}");
        }
    }
}

fn archive_client() -> reqwest::Result<reqwest::Client> {
    client_builder(USER_AGENT)
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() > REDIRECTS {
                attempt.error("too many redirects")
            } else if attempt.url().scheme() != "https" {
                attempt.error("a redirect to an address without https")
            } else {
                attempt.follow()
            }
        }))
        .build()
}

fn answered(
    answer: Result<reqwest::Result<reqwest::Response>, tokio::time::error::Elapsed>,
) -> Result<reqwest::Response, String> {
    let Ok(Ok(response)) = answer else {
        return Err("The update server did not answer.".into());
    };
    match response.status().as_u16() {
        200 => Ok(response),
        status => Err(format!("The update server answered {status}.")),
    }
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|_| "The update stopped.".to_owned())?
}

/// What the user is told of `e`; its own words, digests and the like, are
/// for the log.
pub(crate) fn text(e: Error) -> String {
    log::warn!("hatch: {e}");
    match e {
        Error::Download(_) => "The download is damaged or was changed.".into(),
        Error::Install(_) => "The new version cannot take this one's place.".into(),
        Error::Io(e) => unsaved(e),
        _ => "The update server's answer is not a genuine update of Hatch.".into(),
    }
}

fn unsaved(e: std::io::Error) -> String {
    format!("It could not be saved: {e}.")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_server::{Reply, StubInstance};

    /// What the app downloads from a server on this machine takes no
    /// redirect at all, so the client is asked itself.
    #[tokio::test]
    async fn an_archive_is_not_fetched_over_plain_http() {
        let server = StubInstance::start();
        let elsewhere = format!("{}/elsewhere", server.origin());
        server.route("GET /archive", Reply::redirect(&elsewhere));
        server.route("GET /elsewhere", Reply::bytes(200, "text/plain", vec![1]));
        let archive = format!("{}/archive", server.origin());
        let answer = archive_client().unwrap().get(archive).send().await;
        assert!(answer.unwrap_err().is_redirect());
        assert_eq!(server.requests(), ["GET /archive"]);
    }
}
