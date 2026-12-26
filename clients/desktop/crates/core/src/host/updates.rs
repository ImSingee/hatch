//! The app's own updates ([`crate::updates`]): when the host looks for one,
//! and what it asks. Nothing is downloaded before the user said yes, and
//! Hatch restarts only on a second one; without it, the update that is ready
//! takes the app's place as the user quits.

use super::links::Asking;
use super::{Host, Question, Shell, State, now_ms};
use crate::apps::sessions::Leaves;
use crate::updates::{Offer, Staged, Updates};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::SystemTime;

/// The longest notes a dialog shows, in characters.
const NOTES: usize = 1_000;

#[derive(Default)]
enum Step {
    #[default]
    Idle,
    Checking,
    /// The user is asked, or will be once nothing else is.
    Offered(String),
    Downloading {
        version: String,
        percent: u8,
    },
    Ready {
        version: String,
        staged: Staged,
        /// A dialog asks whether to restart.
        asking: bool,
    },
}

#[derive(Default)]
pub(super) struct Update {
    step: Step,
    /// When the server last answered, whoever asked.
    answered: Option<SystemTime>,
    /// The app quits to start again.
    restart: bool,
}

/// How the app ends ([`Host::finish_update`]).
#[derive(Debug, PartialEq, Eq)]
pub struct Ending {
    /// The user agreed to a restart.
    pub restart: bool,
    /// The executable of the version now in place, if an update took it:
    /// an app the user renamed has its own name again.
    pub updated: Option<PathBuf>,
}

/// The menu's item about updates.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpdateItem {
    pub title: String,
    pub enabled: bool,
}

fn offer_question(offer: &Offer, current: &str, sudden: bool) -> Question {
    let megabytes = offer.size.div_ceil(1_000_000);
    let mut message = format!(
        "You have {current}. Hatch downloads the new version (at most {megabytes} MB) while you go on, and asks before it restarts."
    );
    if let Some(notes) = offer.notes.as_deref().map(str::trim)
        && !notes.is_empty()
    {
        message.push_str("\n\n");
        message.extend(notes.chars().take(NOTES));
        if notes.chars().nth(NOTES).is_some() {
            message.push('\u{2026}');
        }
    }
    Question {
        title: format!("Hatch {} is available", offer.version),
        message,
        accept: Some("Download and Install".into()),
        decline: Some("Later".into()),
        sudden,
    }
}

impl State {
    /// Takes the turn to show a dialog; `false` while the window is out of
    /// view, an App is full screen or another dialog of the host shows.
    fn take_turn(&mut self) -> bool {
        let free = !self.files.hidden
            && !self.covered
            && !self.files.telling
            && self.opens.asking.is_none();
        if free {
            self.opens.asking = Some(Asking::Update);
        }
        free
    }
}

impl<S: Shell> Host<S> {
    /// Offers the app's updates from now on: set once, before
    /// [`Self::launch`]. Without it the host asks no server.
    pub fn serve_updates(&self, updates: Updates) {
        // Before anyone can ask for an update, whose files these would be.
        updates.clear();
        let _ = self.updates.set(Arc::new(updates));
    }

    /// The menu's item, as it is now; `None` for an app without updates.
    pub fn update_item(&self) -> Option<UpdateItem> {
        self.updates.get()?;
        let (title, enabled) = match &self.state().update.step {
            Step::Idle => ("Check for Updates\u{2026}".into(), true),
            Step::Checking => ("Checking for Updates\u{2026}".into(), false),
            Step::Offered(version) => (format!("Update to Hatch {version}\u{2026}"), true),
            Step::Downloading { version, percent } => {
                (format!("Downloading Hatch {version} ({percent}%)"), false)
            }
            Step::Ready { version, .. } => (
                format!("Restart to Update to Hatch {version}\u{2026}"),
                true,
            ),
        };
        Some(UpdateItem { title, enabled })
    }

    /// The menu's item was pressed. Any thread.
    pub fn update_pressed(self: &Arc<Self>) {
        self.uncover(Leaves::Any);
        let host = self.clone();
        self.runtime.spawn(async move {
            if matches!(host.state().update.step, Step::Ready { .. }) {
                host.ask_restart(false).await;
            } else {
                // While an offer waits, the window the press brought back
                // shows it.
                host.look_for_update(true).await;
            }
        });
    }

    /// Looks for updates by itself, from the launch on.
    pub(super) fn follow_updates(self: &Arc<Self>) {
        let Some(updates) = self.updates.get().cloned() else {
            return;
        };
        let host = self.clone();
        self.runtime.spawn(async move {
            tokio::time::sleep(updates.timing.first).await;
            if let Some(why) = updates.failure() {
                host.update_failed(&why).await;
                // Only now: the app may quit before the dialog could show.
                updates.forget_failure();
            }
            loop {
                let answered = host.state().update.answered;
                // A clock set back counts as time passed.
                let due = answered.is_none_or(|at| {
                    at.elapsed()
                        .map_or(true, |past| past >= updates.timing.every)
                });
                if due {
                    host.look_for_update(false).await;
                }
                tokio::time::sleep(updates.timing.tick).await;
            }
        });
    }

    /// `asked`: the user asked for it, so they hear of any outcome.
    async fn look_for_update(self: &Arc<Self>, asked: bool) {
        let Some(updates) = self.updates.get().cloned() else {
            return;
        };
        {
            let update = &mut self.state().update;
            if !matches!(update.step, Step::Idle) {
                return;
            }
            update.step = Step::Checking;
        }
        let found = updates.check().await;
        if found.is_ok() {
            self.state().update.answered = Some(SystemTime::now());
        }
        let offer = match found {
            Ok(Some(offer)) if asked || updates.is_due(&offer.version, now_ms()) => offer,
            found => {
                self.step(Step::Idle);
                match &found {
                    Err(why) => log::warn!("hatch: no answer about updates: {why}"),
                    Ok(None) => log::info!("hatch: this is the latest version"),
                    Ok(Some(offer)) => log::info!("hatch: {} was put off", offer.version),
                }
                if asked {
                    let (title, message) = match &found {
                        Err(why) => ("Could not check for updates", why.clone()),
                        _ => (
                            "Hatch is up to date",
                            format!("{} is the latest version.", updates.version()),
                        ),
                    };
                    self.ask_in_turn(Question::tell(title.into(), message))
                        .await;
                }
                return;
            }
        };
        log::info!("hatch: {} is available", offer.version);
        self.step(Step::Offered(offer.version.clone()));
        let agreed = self
            .ask_in_turn(offer_question(&offer, updates.version(), !asked))
            .await;
        if !agreed {
            updates.put_off(&offer.version, now_ms());
            self.step(Step::Idle);
            return;
        }
        updates.wanted();
        self.download_update(&updates, offer).await;
    }

    async fn download_update(self: &Arc<Self>, updates: &Arc<Updates>, offer: Offer) {
        let progress = |percent| {
            self.step(Step::Downloading {
                version: offer.version.clone(),
                percent,
            });
        };
        progress(0);
        // Not before the yes: macOS may ask the user whether the app may
        // use the folder it is in.
        let stays = if let Err(why) = updates.replaceable() {
            Some(why)
        } else if updates.can_install().await {
            None
        } else if self.info.platform == "windows" {
            Some("Hatch may not change the folder it is installed in. Install the new version yourself.".into())
        } else {
            Some("Hatch cannot replace itself where it is now. Move it to your Applications folder, open it from there, and choose \u{201c}Check for Updates\u{2026}\u{201d} in the Hatch menu.".into())
        };
        if let Some(why) = stays {
            log::warn!("hatch: the app cannot be replaced where it is");
            updates.put_off(&offer.version, now_ms());
            self.step(Step::Idle);
            let title = "Could not update Hatch".into();
            self.ask_in_turn(Question::tell(title, why)).await;
            return;
        }
        match updates.prepare(&offer, progress).await {
            Ok(staged) => {
                log::info!("hatch: {} is ready", offer.version);
                self.step(Step::Ready {
                    version: offer.version,
                    staged,
                    asking: false,
                });
                self.ask_restart(true).await;
            }
            Err(why) => {
                log::warn!("hatch: the update to {} failed: {why}", offer.version);
                self.step(Step::Idle);
                self.update_failed(&why).await;
            }
        }
    }

    async fn ask_restart(self: &Arc<Self>, sudden: bool) {
        let version = match &mut self.state().update.step {
            Step::Ready {
                version, asking, ..
            } if !*asking => {
                *asking = true;
                version.clone()
            }
            _ => return,
        };
        let mut message =
            "Hatch restarts to finish the update. Open Apps close, and downloads under way stop."
                .to_owned();
        if self.info.platform == "macos" {
            // The Keychain knows an app signed ad hoc by its exact build.
            message.push_str(" macOS may then ask once whether Hatch may use its saved sign-ins.");
        }
        let agreed = self
            .ask_alone(Question {
                title: format!("Hatch {version} is ready"),
                message,
                accept: Some("Restart Now".into()),
                decline: Some("When I Quit".into()),
                sudden,
            })
            .await;
        {
            let update = &mut self.state().update;
            if let Step::Ready { asking, .. } = &mut update.step {
                *asking = false;
            }
            update.restart |= agreed;
        }
        if agreed {
            // Without the link that waits: its dialog would hold that up.
            self.shell.quit();
        } else {
            self.open_later();
        }
    }

    async fn update_failed(self: &Arc<Self>, why: &str) {
        self.ask_in_turn(Question::tell(
            "Could not update Hatch".into(),
            format!("{why}\n\nThis version stays as it is."),
        ))
        .await;
    }

    /// Puts the update that is ready in the app's place, as the app quits.
    /// Called once, when nothing of the host runs any more, and while no
    /// other process of this profile can start.
    pub fn finish_update(&self) -> Ending {
        let update = std::mem::take(&mut self.state().update);
        let mut updated = None;
        if let (Step::Ready { staged, .. }, Some(updates)) = (update.step, self.updates.get()) {
            let placed = updates
                .replaceable()
                .and_then(|()| staged.finish().map_err(crate::updates::text));
            match placed {
                Ok(executable) => {
                    updates.installed();
                    updated = Some(executable);
                }
                Err(why) => {
                    log::warn!("hatch: the update was not put in place");
                    updates.failed(why);
                }
            }
        }
        Ending {
            restart: update.restart,
            updated,
        }
    }

    fn step(&self, step: Step) {
        self.state().update.step = step;
    }

    /// [`Self::ask_alone`], and then opens the link that came meanwhile.
    async fn ask_in_turn(self: &Arc<Self>, question: Question) -> bool {
        let agreed = self.ask_alone(question).await;
        self.open_later();
        agreed
    }

    fn open_later(self: &Arc<Self>) {
        let later = self.state().opens.later.take();
        if let Some((link, asks)) = later {
            self.open_link_from(link, asks);
        }
    }

    /// Asks once the window is in view and no other dialog of the host
    /// shows, and returns whether the user agreed.
    async fn ask_alone(self: &Arc<Self>, question: Question) -> bool {
        loop {
            let settled = self.settled.notified();
            if self.state().take_turn() {
                break;
            }
            settled.await;
        }
        let (tx, rx) = tokio::sync::oneshot::channel();
        self.shell.ask(
            question,
            Box::new(move |agreed| {
                let _ = tx.send(agreed);
            }),
        );
        let agreed = rx.await.unwrap_or(false);
        self.state().opens.asking = None;
        self.settled.notify_waiters();
        agreed
    }
}
