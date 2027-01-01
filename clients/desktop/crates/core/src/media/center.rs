//! The player of the `media` capability: one queue for this process, of one
//! App on one instance and account. It outlives the App's engine, and ends
//! with the session, the grant or the user.
//!
//! It lives on one thread, that of the device's player ([`Player`]), where
//! everything that concerns it runs in the order it was asked for.

use super::addresses::{MediaAddresses, MediaRequest};
use super::loader::{Clients, Load};
use super::playback::{Effect, MediaPlayback, MediaQueue, Move, Status};
use super::{Failure, loader::Lost};
use crate::apps::bridge::Refusal;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

/// The most `play`s of one App in a minute.
const PLAYS_A_MINUTE: usize = 30;
/// How often the position is written down while it plays, in seconds: the
/// process may end without a word.
const SAVE_EVERY: u32 = 10;

/// An App on one instance, for one account.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Owner {
    pub origin: String,
    /// The account's own.
    pub directory: PathBuf,
    pub app_id: String,
}

/// What an instance says of an App's `media` grant.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Grant {
    Held,
    /// Its definite answer: the grant or the App is gone.
    Gone,
    /// It did not answer, or not as Hatch does.
    Unknown,
}

/// Where the player's work runs: each job on the thread that has the center,
/// in the order they came. It must return before the job runs.
pub trait Player: Send + Sync + 'static {
    fn run(&self, job: Job);
}
pub type Job = Box<dyn FnOnce(&mut MediaCenter) + Send>;

/// What the player asks of the host, and tells it. Called on the player's
/// thread, and must not wait.
pub trait Host: Send + Sync + 'static {
    /// Whether `token` is the session on `origin` now.
    fn is_current(&self, origin: &str, token: &str) -> bool;
    fn grant(&self, owner: &Owner, token: &str, answer: Box<dyn FnOnce(Grant) + Send>);
    /// A file was refused `token` with HTTP 401. The App's own backend may
    /// have said so: the host asks the instance whether the session ended.
    fn refused(&self, origin: &str, token: &str);
    /// What `owner` plays now, for its own engines; `each_second`: only for
    /// those on screen.
    fn tell(&self, owner: &Owner, state: &Value, each_second: bool);
}

/// What the device's player tells of the item it has loaded.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Report {
    /// Sound comes, or stands still until more is loaded.
    Moves(bool),
    /// How long it is, or where it is after a seek, became known.
    Measured,
    /// The system paused it.
    Paused,
    /// The system went on with what it paused ([`Device::resumed`]).
    Resumed,
    Ended,
    /// It plays no more, and is told to [`unload`](Device::unload) it.
    Failed(Lost),
}

/// Where the item is, and how long it is once that is known, in seconds.
pub type Position = (f64, Option<f64>);

/// The device's one player. It reports with a job of its own
/// ([`MediaCenter::reported`]), never within a call.
pub trait Device {
    /// Takes the place of what it had loaded.
    fn load(&mut self, load: Load);
    fn play(&mut self);
    fn pause(&mut self);
    fn seek(&mut self, seconds: f64);
    /// Whether it still plays what the system went on with, and was asked
    /// for nothing since: then it is as if asked to play.
    fn resumed(&mut self) -> bool;
    fn set_rate(&mut self, rate: f64);
    /// `None` while it has none, also during a seek.
    fn position(&self) -> Option<Position>;
    /// Forgets the item.
    fn unload(&mut self);
    /// Whose video the picture is of, if any.
    fn show_video(&mut self, owner: Option<&Owner>);
    /// Whether something loads or plays: the process is to run at its full
    /// speed until then.
    fn keeps_awake(&mut self, awake: bool);
}

/// What the system's controls show.
#[derive(Debug, Clone, PartialEq)]
pub struct Shown {
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub artwork: Option<Arc<Vec<u8>>>,
    pub video: bool,
    pub plays: bool,
    pub seconds: f64,
    pub duration: Option<f64>,
    pub rate: f64,
    /// A queue of one item has 15 second skips in place of next and
    /// previous.
    pub queue: bool,
    pub has_next: bool,
}

/// The system's controls. What the user does there is a job of its own
/// ([`MediaCenter::command`]).
pub trait Controls {
    fn show(&mut self, shown: Option<&Shown>);
}

/// Where an App's last queue stopped (`status().last`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Last {
    item_id: String,
    seconds: f64,
    at: u64,
}

struct Queue {
    owner: Owner,
    token: String,
    addresses: MediaAddresses,
    playback: MediaPlayback,
    /// The load under way or done.
    load: u64,
    /// The grant is asked for; the device has nothing yet.
    waits: bool,
    artwork: Option<(MediaRequest, Arc<Vec<u8>>)>,
    fetch: Option<Fetch>,
}

/// The artwork that loads. It ends with the load it is for: a server could
/// hold every one that an App moved on from.
struct Fetch(tokio::task::AbortHandle);

impl Drop for Fetch {
    fn drop(&mut self) {
        self.0.abort();
    }
}

/// What a center works with.
pub struct Parts {
    pub device: Box<dyn Device>,
    pub controls: Box<dyn Controls>,
    pub host: Arc<dyn Host>,
    /// The one that runs jobs on the center made of this.
    pub player: Arc<dyn Player>,
    pub clients: Clients,
    pub runtime: tokio::runtime::Handle,
}

pub struct MediaCenter {
    parts: Parts,
    queue: Option<Queue>,
    loads: u64,
    /// When each App started to play, in the last minute.
    plays: HashMap<Owner, Vec<u64>>,
    /// The sessions of an App whose grant is being asked for.
    asked: HashSet<(Owner, String)>,
    /// Counts the seconds while it plays.
    clock: Option<tokio::task::AbortHandle>,
    ticks: u32,
    /// A second, shorter in tests.
    second: Duration,
    now: fn() -> u64,
}

impl MediaCenter {
    pub fn new(parts: Parts) -> Self {
        Self {
            parts,
            queue: None,
            loads: 0,
            plays: HashMap::new(),
            asked: HashSet::new(),
            clock: None,
            ticks: 0,
            second: Duration::from_secs(1),
            now: crate::host::now_ms,
        }
    }

    // ---- an App's calls ----

    pub fn play(&mut self, owner: &Owner, token: &str, args: &Value) -> Result<Value, Refusal> {
        let addresses = MediaAddresses::new(&owner.origin, &owner.app_id)
            .ok_or_else(|| Refusal::new("invalid_argument", "Not an App of an instance."))?;
        let playback = MediaPlayback::new(MediaQueue::read(args, &addresses)?);
        let now = (self.now)();
        for plays in self.plays.values_mut() {
            plays.retain(|at| now.saturating_sub(*at) < 60_000);
        }
        self.plays.retain(|_, plays| !plays.is_empty());
        let plays = self.plays.entry(owner.clone()).or_default();
        if plays.len() >= PLAYS_A_MINUTE {
            return Err(Refusal::new(
                "too_many",
                format!("An App may start to play {PLAYS_A_MINUTE} times a minute."),
            ));
        }
        plays.push(now);
        if self.queue.as_ref().is_some_and(|q| q.owner != *owner) {
            self.replace();
        }
        self.queue = Some(Queue {
            owner: owner.clone(),
            token: token.to_owned(),
            addresses,
            playback,
            load: 0,
            waits: true,
            // The same picture may stay.
            artwork: self.queue.take().and_then(|queue| queue.artwork),
            fetch: None,
        });
        self.load();
        self.changed();
        Ok(self.state(owner))
    }

    /// What `owner` plays after `wanted`; it moves nothing of another App's.
    pub fn order(&mut self, owner: &Owner, wanted: Move) -> Value {
        if self.plays_of(owner) {
            self.command(wanted);
        }
        self.state(owner)
    }

    /// The App stopped it, or the user closed the App.
    pub fn stop(&mut self, owner: &Owner) {
        if self.plays_of(owner) {
            self.leave();
        }
    }

    /// `status`'s answer, without its envelope.
    pub fn status(&mut self, owner: &Owner) -> Value {
        let playback = self.state(owner);
        let last = if playback.is_null() {
            read(&owner.directory).remove(&owner.app_id)
        } else {
            None
        };
        json!({ "playback": playback, "last": last })
    }

    /// Whether `token` is still the session its App runs with.
    pub fn is_current(&self, owner: &Owner, token: &str) -> bool {
        self.parts.host.is_current(&owner.origin, token)
    }

    fn plays_of(&self, owner: &Owner) -> bool {
        self.queue.as_ref().is_some_and(|q| q.owner == *owner)
    }

    /// What the App plays now; null when it plays nothing, also while
    /// another does.
    fn state(&mut self, owner: &Owner) -> Value {
        if !self.plays_of(owner) {
            return Value::Null;
        }
        self.read_position();
        let queue = self.queue.as_ref();
        queue.map_or(Value::Null, |queue| queue.playback.json())
    }

    // ---- what ends it ----

    /// What the account of `directory` on `origin` plays stops; its place is
    /// kept.
    pub fn leave_account(&mut self, origin: &str, directory: &Path) {
        if self.is_of(origin, directory) {
            self.leave();
        }
    }

    fn is_of(&self, origin: &str, directory: &Path) -> bool {
        self.queue
            .as_ref()
            .is_some_and(|q| q.owner.origin == origin && q.owner.directory == directory)
    }

    /// The session of the account whose directory is `directory` on `origin`
    /// is over: its queue stops, and nothing of it is written any more.
    pub fn ended(&mut self, origin: &str, directory: &Path) {
        if self.is_of(origin, directory) {
            self.clear();
        }
        match std::fs::remove_file(file(directory)) {
            Err(why) if why.kind() != std::io::ErrorKind::NotFound => {
                log::warn!("hatch: where the Apps stopped to play was not deleted: {why}");
            }
            _ => {}
        }
    }

    /// The process ends: what plays stops here, and its place is kept.
    pub fn quit(&mut self) {
        if self.queue.is_some() {
            self.leave();
        }
    }

    /// Another App plays.
    fn replace(&mut self) {
        self.read_position();
        self.save();
        if let Some(queue) = &mut self.queue {
            queue.playback.replaced();
            let state = queue.playback.json();
            self.parts.host.tell(&queue.owner, &state, false);
        }
        self.clear();
    }

    fn leave(&mut self) {
        self.read_position();
        self.save();
        self.clear();
    }

    /// Nothing plays. The App hears of it.
    fn clear(&mut self) {
        let Some(queue) = self.queue.take() else {
            return;
        };
        self.stop_clock();
        self.parts.device.unload();
        self.parts.device.show_video(None);
        self.parts.device.keeps_awake(false);
        self.parts.controls.show(None);
        self.parts.host.tell(&queue.owner, &Value::Null, false);
    }

    // ---- playing ----

    /// The App, or the user in the system's controls, wants `wanted`.
    pub fn command(&mut self, wanted: Move) {
        self.read_position();
        let Some(queue) = &mut self.queue else {
            return;
        };
        let before = queue.playback.clone();
        let effect = queue.playback.make(wanted);
        let changed = effect != Effect::None || queue.playback != before;
        self.apply(effect);
        if changed {
            self.changed();
        }
    }

    fn apply(&mut self, effect: Effect) {
        if effect == Effect::Load {
            return self.load();
        }
        // Until the grant is confirmed the device has no item: what it then
        // loads is what the queue says by that time.
        let Some(queue) = self.queue.as_ref().filter(|queue| !queue.waits) else {
            return;
        };
        let device = &mut self.parts.device;
        match effect {
            Effect::None | Effect::Load => {}
            Effect::Play => device.play(),
            Effect::Pause => device.pause(),
            Effect::Seek => device.seek(queue.playback.seconds()),
            Effect::Rate => device.set_rate(queue.playback.rate()),
        }
    }

    /// Loads the queue's item, once the App may still play: its webhook does
    /// not know of the grant.
    fn load(&mut self) {
        self.parts.device.unload();
        self.loads += 1;
        let Some(queue) = &mut self.queue else {
            return;
        };
        queue.load = self.loads;
        queue.waits = true;
        queue.fetch = None;
        // The same picture is not loaded again for each item of an album.
        let wanted = queue.playback.item().artwork.as_ref();
        queue.artwork.take_if(|(shown, _)| Some(&*shown) != wanted);
        // One question at a time: its answer serves whichever item the queue
        // is at by then, however often the App moved on.
        let question = (queue.owner.clone(), queue.token.clone());
        if !self.asked.insert(question.clone()) {
            return;
        }
        let player = self.parts.player.clone();
        let (owner, token) = question.clone();
        let answer =
            move |grant| player.run(Box::new(move |center| center.answered(&question, grant)));
        self.parts.host.grant(&owner, &token, Box::new(answer));
    }

    /// What the instance says of the grant of the App and session it was
    /// asked about.
    fn answered(&mut self, question: &(Owner, String), grant: Grant) {
        self.asked.remove(question);
        let (owner, token) = question;
        let its = |q: &&mut Queue| q.owner == *owner && q.token == *token && q.waits;
        let Some(queue) = self.queue.as_mut().filter(its) else {
            return;
        };
        if grant == Grant::Gone {
            log::info!("hatch: App {} may no longer play", owner.app_id);
            self.clear();
            edit(&owner.directory, |all| {
                all.remove(&owner.app_id);
            });
            return;
        }
        queue.waits = false;
        let playback = &queue.playback;
        self.parts.device.load(Load {
            id: queue.load,
            request: playback.item().source.clone(),
            addresses: queue.addresses.clone(),
            token: queue.token.clone(),
            seconds: playback.seconds(),
            rate: playback.rate(),
            plays: playback.status() != Status::Paused,
        });
        self.load_artwork();
    }

    /// Loads the item's artwork beside its sound. One that fails is left
    /// out.
    fn load_artwork(&mut self) {
        let Some(queue) = self.queue.as_mut().filter(|q| q.artwork.is_none()) else {
            return;
        };
        let Some(request) = queue.playback.item().artwork.clone() else {
            return;
        };
        let (load, addresses, token) = (queue.load, queue.addresses.clone(), queue.token.clone());
        let (clients, player) = (self.parts.clients.clone(), self.parts.player.clone());
        let fetch = self.parts.runtime.spawn(async move {
            let picture = clients.artwork(request.clone(), &addresses, &token).await;
            let Some(picture) = picture.map(Arc::new) else {
                return;
            };
            player.run(Box::new(move |center| {
                if let Some(queue) = center.queue.as_mut().filter(|q| q.load == load) {
                    queue.artwork = Some((request, picture));
                    center.show();
                }
            }));
        });
        queue.fetch = Some(Fetch(fetch.abort_handle()));
    }

    /// The device's player says something of load `id`. What it said of an
    /// earlier one is of no item any more.
    pub fn reported(&mut self, id: u64, report: Report) {
        let its = |queue: &Queue| queue.load == id && !queue.waits;
        if !self.queue.as_ref().is_some_and(its) {
            return;
        }
        let before = self.queue.as_ref().map(|queue| queue.playback.clone());
        self.read_position();
        let Some(queue) = &mut self.queue else {
            return;
        };
        match report {
            Report::Moves(moves) => queue.playback.moves(moves),
            Report::Measured => {}
            Report::Paused => {
                // It stands still already.
                let _ = queue.playback.make(Move::Pause);
            }
            Report::Resumed => {
                let paused = queue.playback.status() == Status::Paused;
                if paused && self.parts.device.resumed() {
                    // It plays already.
                    let _ = queue.playback.make(Move::Resume);
                }
            }
            Report::Ended => {
                let effect = queue.playback.item_ended();
                self.apply(effect);
            }
            Report::Failed(lost) => {
                queue.playback.item_failed(lost.failure);
                self.parts.device.unload();
                if lost.token_refused {
                    let (origin, token) = (&queue.owner.origin, &queue.token);
                    self.parts.host.refused(origin, token);
                }
            }
        }
        if self.queue.as_ref().map(|queue| &queue.playback) != before.as_ref() {
            self.changed();
        }
    }

    fn read_position(&mut self) {
        if let Some(queue) = self.queue.as_mut().filter(|queue| !queue.waits)
            && let Some((seconds, duration)) = self.parts.device.position()
        {
            queue.playback.at(seconds, duration);
        }
    }

    // ---- telling of it ----

    /// The queue changed: its App, the system's controls and the file with
    /// its place hear of it.
    fn changed(&mut self) {
        let Some(queue) = &self.queue else {
            return;
        };
        let state = queue.playback.json();
        self.parts.host.tell(&queue.owner, &state, false);
        let video = queue.playback.item().video.then_some(&queue.owner);
        self.parts.device.show_video(video);
        let status = queue.playback.status();
        let awake = matches!(status, Status::Loading | Status::Playing);
        self.parts.device.keeps_awake(awake);
        self.show();
        self.save();
        if status != Status::Playing {
            self.stop_clock();
        } else if self.clock.is_none() {
            self.start_clock();
        }
    }

    fn show(&mut self) {
        let Some(queue) = &self.queue else {
            return;
        };
        let playback = &queue.playback;
        let item = playback.item();
        self.parts.controls.show(Some(&Shown {
            title: item.title.clone(),
            artist: item.artist.clone(),
            album: item.album.clone(),
            artwork: queue.artwork.as_ref().map(|(_, picture)| picture.clone()),
            video: item.video,
            plays: playback.status() == Status::Playing,
            seconds: playback.seconds(),
            duration: playback.length(),
            rate: playback.rate(),
            queue: playback.is_queue(),
            has_next: playback.has_next(),
        }));
    }

    fn start_clock(&mut self) {
        let (player, second) = (self.parts.player.clone(), self.second);
        self.ticks = 0;
        let clock = self.parts.runtime.spawn(async move {
            loop {
                tokio::time::sleep(second).await;
                player.run(Box::new(MediaCenter::second_passed));
            }
        });
        self.clock = Some(clock.abort_handle());
    }

    fn stop_clock(&mut self) {
        if let Some(clock) = self.clock.take() {
            clock.abort();
        }
    }

    /// One more second played.
    fn second_passed(&mut self) {
        // A last one may come after the clock stopped.
        if self.clock.is_none() {
            return;
        }
        self.read_position();
        if let Some(queue) = &self.queue {
            let state = queue.playback.json();
            self.parts.host.tell(&queue.owner, &state, true);
        }
        self.ticks += 1;
        if self.ticks.is_multiple_of(SAVE_EVERY) {
            self.save();
        }
    }

    // ---- where it stopped ----

    fn save(&self) {
        let Some(queue) = &self.queue else {
            return;
        };
        let last = Last {
            item_id: queue.playback.item().id.clone(),
            seconds: queue.playback.seconds(),
            at: (self.now)(),
        };
        edit(&queue.owner.directory, |all| {
            all.insert(queue.owner.app_id.clone(), last);
        });
    }
}

impl Drop for MediaCenter {
    fn drop(&mut self) {
        self.stop_clock();
    }
}

/// Where the queues of an account's Apps stopped, by App: a name no App's
/// own directory has beside it (`apps::is_app_id`).
fn file(directory: &Path) -> PathBuf {
    directory.join("media.json")
}

fn read(directory: &Path) -> BTreeMap<String, Last> {
    std::fs::read(file(directory))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn edit(directory: &Path, change: impl FnOnce(&mut BTreeMap<String, Last>)) {
    let mut all = read(directory);
    change(&mut all);
    let write = || {
        std::fs::create_dir_all(directory)?;
        // Not waited for until it is on the disk: that takes long, and this
        // is written every few seconds.
        let mut temporary = tempfile::NamedTempFile::new_in(directory)?;
        serde_json::to_writer(&mut temporary, &all)?;
        temporary.persist(file(directory)).map_err(|e| e.error)?;
        std::io::Result::Ok(())
    };
    if let Err(why) = write() {
        log::warn!("hatch: where an App stopped to play was not saved: {why}");
    }
}

impl From<Failure> for Report {
    fn from(failure: Failure) -> Self {
        Self::Failed(failure.into())
    }
}

#[cfg(test)]
mod tests;
