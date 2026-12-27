//! Downloads (`docs/platform-ui-host.md`, "Downloads"): the instance's files
//! the platform UI asks for, which the host fetches itself, and those a web
//! App's page starts, which the platform layer's web view fetches. Both end
//! in the user's Downloads folder, or with a dialog that says why not.

use super::{Agreed, Cancel, Host, Question, Reply, Shell, State};
use crate::downloads::{self, Folders};
pub use crate::downloads::{Download, Stop};
use crate::instance::FileError;
use crate::store::Session;
use serde_json::json;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

/// Hears how a download an App asked for ended, in place of the user.
pub type Heard = Box<dyn FnOnce(Result<(), String>) + Send>;

/// How long a file stays for those the user shares it with.
const SHARED: Duration = Duration::from_secs(60 * 60);

struct Failed {
    /// The instance it was of.
    origin: String,
    name: Option<String>,
    why: String,
}

#[derive(Default)]
pub(super) struct Running {
    next: u64,
    /// What each one downloads from, and how it stops.
    running: HashMap<u64, (String, Stop)>,
    /// Failures the user has not been told of yet.
    failed: Vec<Failed>,
    /// A dialog about failures shows: the next ones wait for it, and are
    /// told together.
    pub(super) telling: bool,
    /// The window is closed, in the Dock or covered whole. A dialog would
    /// bring it back over what the user does, so failures wait for it.
    pub(super) hidden: bool,
}

#[cfg(test)]
impl Running {
    pub(super) fn failures(&self) -> usize {
        self.failed.len()
    }
}

/// The failures as one dialog.
fn question(failed: &[Failed]) -> Question {
    let (title, message) = match failed {
        [Failed { name, why, .. }] => (
            match name {
                Some(name) => format!("Could not download \u{201c}{name}\u{201d}"),
                None => "Could not download the file".into(),
            },
            why.clone(),
        ),
        many => {
            const SHOWN: usize = 5;
            let mut lines: Vec<String> = many
                .iter()
                .take(SHOWN)
                .map(|f| format!("{}: {}", f.name.as_deref().unwrap_or("A file"), f.why))
                .collect();
            if many.len() > SHOWN {
                lines.push("\u{2026}".into());
            }
            (
                format!("Could not download {} files", many.len()),
                lines.join("\n"),
            )
        }
    };
    Question::tell(title, message)
}

impl<S: Shell> Host<S> {
    /// Saves downloads to `folders` from now on: set once, before
    /// [`Self::launch`]. What a run that stopped left under way is deleted.
    pub fn serve_downloads(&self, folders: Folders) {
        let stopped = downloads::stopped(&folders);
        let shared = folders.shared.clone();
        self.runtime.spawn_blocking(move || {
            let _ = std::fs::remove_dir_all(shared);
            for copy in stopped {
                let _ = std::fs::remove_file(copy);
            }
        });
        let _ = self.downloads.set(folders);
    }

    /// Begins a download from `origin`, which `stop` ends early; `None`
    /// when the host saves none, or the user is not signed in there (any
    /// more).
    pub fn begin_download(&self, origin: &str, stop: Stop) -> Option<Download> {
        let folders = self.downloads.get()?;
        if let Err(e) = std::fs::create_dir_all(&folders.staging) {
            log::warn!("hatch: downloads have no staging directory: {e}");
        }
        let mut state = self.state();
        if !signed_in(&state, origin) {
            return None;
        }
        state.files.next += 1;
        let id = state.files.next;
        state.files.running.insert(id, (origin.to_owned(), stop));
        let staged = folders.staging.join(format!("{id}-{}", super::random_id()));
        Some(Download { id, staged })
    }

    /// A new directory for a file of an App from `origin` that the user
    /// shares; `None` as for [`Self::begin_download`]. Who the file goes to
    /// reads it when it likes and tells nobody, so it stays for a while.
    pub(super) fn begin_share(&self, origin: &str) -> Option<PathBuf> {
        let folders = self.downloads.get()?;
        if !signed_in(&self.state(), origin) {
            return None;
        }
        let folder = folders.shared.join(super::random_id());
        if let Err(e) = std::fs::create_dir_all(&folder) {
            log::warn!("hatch: a file to share has no directory: {e}");
            return None;
        }
        let shared = folder.clone();
        self.runtime.spawn(async move {
            tokio::time::sleep(SHARED).await;
            let removed = tokio::task::spawn_blocking(|| std::fs::remove_dir_all(shared));
            let _ = removed.await;
        });
        Some(folder)
    }

    /// A download ended: whole, it moves to the Downloads folder under
    /// `name` (as the page or the instance suggests it); failed, the user
    /// hears `why`. One that was stopped leaves nothing. Any thread.
    pub fn end_download(
        self: &Arc<Self>,
        download: Download,
        name: Option<String>,
        ended: Result<(), String>,
    ) {
        self.end_download_for(download, name, ended, None);
    }

    /// [`Self::end_download`], where `heard` hears how it ended, if it is
    /// given, and the user nothing.
    pub(super) fn end_download_for(
        self: &Arc<Self>,
        download: Download,
        name: Option<String>,
        ended: Result<(), String>,
        heard: Option<Heard>,
    ) {
        let host = self.clone();
        self.runtime.spawn_blocking(move || {
            // It can be stopped until the file has its name: the copy into
            // the folder may take long.
            let goes_on = || host.state().files.running.contains_key(&download.id);
            let name = name.map(|name| downloads::file_name(&name));
            let placed = ended.and_then(|()| {
                let folders = host.downloads.get().filter(|_| goes_on());
                let folders = folders.ok_or("It was stopped.")?;
                downloads::place(
                    &download.staged,
                    &folders.downloads,
                    name.as_deref().unwrap_or("download"),
                    |file| host.shell.mark_download(file),
                    goes_on,
                )
                .map_err(|e| format!("It could not be saved to the Downloads folder: {e}."))
            });
            let ran = host.state().files.running.remove(&download.id);
            // `None`: it was stopped.
            let origin = ran.map(|(origin, _)| origin);
            let heard = heard.map(|heard| {
                let ended = placed.as_ref().map(|_| ()).map_err(Clone::clone);
                let stopped = || Err("It was stopped.".to_owned());
                heard(if origin.is_some() { ended } else { stopped() });
            });
            match placed {
                Ok(file) if origin.is_none() => {
                    if let Err(e) = std::fs::remove_file(&file) {
                        log::warn!("hatch: a stopped download stays in the folder: {e}");
                    }
                }
                Ok(file) => host.shell.downloaded(&file),
                Err(why) => {
                    let _ = std::fs::remove_file(&download.staged);
                    if let Some(origin) = origin.filter(|_| heard.is_none()) {
                        log::warn!("hatch: a download failed: {why}");
                        host.download_failed(origin, name, why);
                    }
                }
            }
        });
    }

    /// Tells the user a download from `origin` failed.
    pub(super) fn download_failed(
        self: &Arc<Self>,
        origin: String,
        name: Option<String>,
        why: String,
    ) {
        let failed = Failed { origin, name, why };
        self.state().files.failed.push(failed);
        self.tell_failed();
    }

    /// The app's window came into view, or left it: the user hears now of
    /// the downloads that failed meanwhile.
    pub fn window_shown(self: &Arc<Self>, shown: bool) {
        self.state().files.hidden = !shown;
        self.settled.notify_waiters();
        self.tell_failed();
    }

    pub(super) fn tell_failed(self: &Arc<Self>) {
        let question = {
            let mut state = self.state();
            let covered = state.covered;
            let files = &mut state.files;
            if files.telling || files.hidden || covered || files.failed.is_empty() {
                return;
            }
            files.telling = true;
            question(&std::mem::take(&mut files.failed))
        };
        let host = self.clone();
        let heard: Agreed = Box::new(move |_| {
            host.state().files.telling = false;
            host.settled.notify_waiters();
            host.tell_failed();
        });
        self.shell.ask(question, heard);
    }

    /// Stops download `id`, also one on its way into the folder; one that is
    /// there stays.
    pub(super) fn stop_download(&self, id: u64) {
        let stopped = self.state().files.running.remove(&id);
        if let Some((_, stop)) = stopped {
            stop();
        }
    }

    /// Stops the downloads from `origin`: the user leaves it.
    pub(super) fn stop_downloads(&self, origin: &str) {
        let stopped: Vec<Stop> = {
            let files = &mut self.state().files;
            files.failed.retain(|failed| failed.origin != origin);
            files
                .running
                .extract_if(|_, (from, _)| from == origin)
                .map(|(_, (_, stop))| stop)
                .collect()
        };
        for stop in stopped {
            stop();
        }
    }

    /// `url.open` with `download`: the instance's own files alone, with the
    /// session of `engine`'s instance. Answered as it begins.
    pub(super) fn download_file(
        self: &Arc<Self>,
        session: Option<Session>,
        url: &str,
        reply: Reply,
    ) {
        let Some((session, url)) = session.and_then(|session| {
            let url = downloads::instance_file(&session.origin, url)?;
            Some((session, url))
        }) else {
            reply(Err("not a file this host downloads".into()));
            return;
        };
        let cancel = Arc::new(Cancel::default());
        let stop = {
            let cancel = cancel.clone();
            Box::new(move || cancel.cancel())
        };
        let Some(download) = self.begin_download(&session.origin, stop) else {
            reply(Ok(json!({ "opened": false })));
            return;
        };
        reply(Ok(json!({ "opened": true })));
        let host = self.clone();
        self.runtime.spawn(async move {
            let fetched = tokio::select! {
                fetched = host.instances.file(&session, &url, &download.staged) => fetched,
                _ = cancel.cancelled() => Err(FileError::failed("It was stopped.")),
            };
            let (name, ended) = match fetched {
                Ok(name) => (name, Ok(())),
                Err(FileError { name, why, refused }) => {
                    if refused {
                        host.ask_session(&session.origin, &session.token);
                    }
                    (name, Err(why))
                }
            };
            host.end_download(download, name, ended);
        });
    }
}

/// Whether the user is signed in to `origin`, and not on the way out.
fn signed_in(state: &State, origin: &str) -> bool {
    state.signing_out.as_deref() != Some(origin)
        && state
            .store
            .listed(origin)
            .is_some_and(|listed| listed.user.is_some() && !listed.expired)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failures_that_wait_are_told_together() {
        let failed = |name: &str| Failed {
            origin: "https://a.example.com".into(),
            name: Some(name.into()),
            why: "The instance answered 404.".into(),
        };
        let one = question(&[failed("a.pdf")]);
        assert_eq!(one.title, "Could not download \u{201c}a.pdf\u{201d}");
        assert_eq!(one.message, "The instance answered 404.");
        let many: Vec<Failed> = (1..=7).map(|n| failed(&format!("{n}.pdf"))).collect();
        let many = question(&many);
        assert_eq!(many.title, "Could not download 7 files");
        let lines: Vec<&str> = many.message.lines().collect();
        assert_eq!(lines.len(), 6);
        assert_eq!(lines[4], "5.pdf: The instance answered 404.");
        assert_eq!(lines[5], "\u{2026}");
    }
}
