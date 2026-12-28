//! A queue: what `play` takes, and its moves, as the App, the system's
//! controls and the device's player ask for them
//! (`clients/phone-core/fixtures/media/player.json`).

use super::Failure;
use super::addresses::{MediaAddresses, MediaRequest, Use, decode};
use crate::apps::bridge::Refusal;
use serde_json::{Map, Value, json};
use std::collections::HashSet;

const MAX_ITEMS: usize = 100;
/// The longest `id` and `title`, in Unicode code points.
const MAX_TEXT: usize = 200;
/// `previous` within this much of an item goes to the one before.
const START: f64 = 3.0;

/// One item of a queue, its addresses checked.
#[derive(Debug, Clone, PartialEq)]
pub struct MediaItem {
    pub id: String,
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub video: bool,
    /// How long the App says it is.
    pub seconds: Option<f64>,
    pub source: MediaRequest,
    pub artwork: Option<MediaRequest>,
}

/// The arguments of `play`, checked.
#[derive(Debug, Clone, PartialEq)]
pub struct MediaQueue {
    pub items: Vec<MediaItem>,
    pub index: usize,
    pub seconds: f64,
    pub rate: f64,
}

fn invalid(message: impl Into<String>) -> Refusal {
    Refusal::new("invalid_argument", message)
}

/// A number of 0 or more.
fn amount(value: Option<&Value>) -> Option<f64> {
    let number = value?.as_f64()?;
    (number.is_finite() && number >= 0.0).then_some(number)
}

impl MediaQueue {
    pub fn read(args: &Value, addresses: &MediaAddresses) -> Result<Self, Refusal> {
        let list = args
            .get("items")
            .and_then(Value::as_array)
            .filter(|list| (1..=MAX_ITEMS).contains(&list.len()))
            .ok_or_else(|| {
                invalid(format!(
                    "play needs {{ items }}, a list of 1 to {MAX_ITEMS}."
                ))
            })?;
        let mut items = Vec::with_capacity(list.len());
        let mut ids = HashSet::new();
        for (at, entry) in list.iter().enumerate() {
            let item = MediaItem::read(entry, &format!("items[{at}]"), addresses)?;
            if !ids.insert(item.id.clone()) {
                return Err(invalid(format!("The id of items[{at}] is there twice.")));
            }
            items.push(item);
        }
        let mut index = 0;
        let mut seconds = 0.0;
        if let Some(start) = args.get("start").filter(|start| !start.is_null()) {
            let start = start
                .as_object()
                .ok_or_else(|| invalid("start must be { id?, seconds? }."))?;
            if let Some(id) = start.get("id") {
                index = items
                    .iter()
                    .position(|item| Some(item.id.as_str()) == id.as_str())
                    .ok_or_else(|| invalid("start.id names no item of the queue."))?;
            }
            if let Some(value) = start.get("seconds") {
                seconds = amount(Some(value))
                    .ok_or_else(|| invalid("start.seconds must be 0 or more."))?;
            }
        }
        let rate = args
            .get("rate")
            .map_or(Ok(1.0), |rate| read_rate(Some(rate)))?;
        Ok(Self {
            items,
            index,
            seconds,
            rate,
        })
    }
}

/// The argument of `seek`.
pub fn read_seconds(value: Option<&Value>) -> Result<f64, Refusal> {
    amount(value).ok_or_else(|| invalid("seek needs { seconds }, 0 or more."))
}

/// A rate, as `play` and `setRate` take it.
pub fn read_rate(value: Option<&Value>) -> Result<f64, Refusal> {
    amount(value)
        .filter(|rate| (0.5..=2.0).contains(rate))
        .ok_or_else(|| invalid("rate must be 0.5 to 2."))
}

impl MediaItem {
    fn read(value: &Value, name: &str, addresses: &MediaAddresses) -> Result<Self, Refusal> {
        let item: &Map<String, Value> = value
            .as_object()
            .ok_or_else(|| invalid(format!("{name} must be an object.")))?;
        let text = |key: &str| {
            item.get(key)
                .and_then(Value::as_str)
                .filter(|text| (1..=MAX_TEXT).contains(&text.chars().count()))
                .map(str::to_owned)
                .ok_or_else(|| {
                    invalid(format!(
                        "{name}.{key} must have 1 to {MAX_TEXT} characters."
                    ))
                })
        };
        let address = |key: &str, usage: Use| {
            let Some(value) = item.get(key) else {
                return Ok(None);
            };
            let request = value
                .as_str()
                .and_then(|text| addresses.request(text, usage));
            request
                .map(Some)
                .ok_or_else(|| invalid(format!("{name}.{key} is no address the player may use.")))
        };
        let some = |key: &str| item.get(key).and_then(Value::as_str).map(str::to_owned);
        let id = text("id")?;
        let title = text("title")?;
        let video = match item.get("kind").map(Value::as_str) {
            None | Some(Some("audio")) => false,
            Some(Some("video")) => true,
            Some(_) => return Err(invalid(format!("{name}.kind must be audio or video."))),
        };
        let seconds = match item.get("seconds") {
            None => None,
            value => Some(
                amount(value)
                    .ok_or_else(|| invalid(format!("{name}.seconds must be 0 or more.")))?,
            ),
        };
        let artwork = address("artwork", Use::Artwork)?;
        let source = match (address("path", Use::Path)?, address("url", Use::Url)?) {
            (Some(source), None) | (None, Some(source)) => source,
            _ => return Err(invalid(format!("{name} needs either path or url."))),
        };
        let mut path = decode(source.url.path().as_bytes());
        path.make_ascii_lowercase();
        if path.ends_with(b".m3u8") {
            return Err(Refusal::new(
                Failure::UnsupportedSource.as_str(),
                format!("{name}: HLS does not play here."),
            ));
        }
        Ok(Self {
            id,
            title,
            artist: some("artist"),
            album: some("album"),
            video,
            seconds,
            source,
            artwork,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    Loading,
    Playing,
    Paused,
    Ended,
    Failed,
}

impl Status {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Loading => "loading",
            Self::Playing => "playing",
            Self::Paused => "paused",
            Self::Ended => "ended",
            Self::Failed => "failed",
        }
    }
}

/// What the device's player has to do for a move.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[must_use]
pub enum Effect {
    None,
    /// Load the item at `index`, from `seconds`; play it unless `Paused`.
    Load,
    Play,
    Pause,
    Seek,
    Rate,
}

/// What the App and the system's controls ask of a queue.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Move {
    Pause,
    Resume,
    /// The one of the two that it is not doing.
    Toggle,
    Next,
    Previous,
    Seek(f64),
    /// From where it is.
    Skip(f64),
    SetRate(f64),
}

/// A queue under way.
#[derive(Debug, Clone, PartialEq)]
pub struct MediaPlayback {
    items: Vec<MediaItem>,
    index: usize,
    status: Status,
    seconds: f64,
    /// `None` until the device knows.
    duration: Option<f64>,
    rate: f64,
    error: Option<Failure>,
}

impl MediaPlayback {
    pub fn new(queue: MediaQueue) -> Self {
        Self {
            items: queue.items,
            index: queue.index,
            status: Status::Loading,
            seconds: queue.seconds,
            duration: None,
            rate: queue.rate,
            error: None,
        }
    }

    pub fn item(&self) -> &MediaItem {
        &self.items[self.index]
    }
    pub fn status(&self) -> Status {
        self.status
    }
    pub fn seconds(&self) -> f64 {
        self.seconds
    }
    pub fn rate(&self) -> f64 {
        self.rate
    }
    pub fn has_next(&self) -> bool {
        self.index + 1 < self.items.len()
    }
    pub fn is_queue(&self) -> bool {
        self.items.len() > 1
    }
    /// The device's, or what the App said until then.
    pub fn length(&self) -> Option<f64> {
        self.duration.or(self.item().seconds)
    }

    // ---- asked for ----

    pub fn make(&mut self, wanted: Move) -> Effect {
        match wanted {
            Move::Pause => self.pause(),
            Move::Resume => self.resume(),
            Move::Toggle if matches!(self.status, Status::Playing | Status::Loading) => {
                self.pause()
            }
            Move::Toggle => self.resume(),
            Move::Next if self.has_next() => self.load(self.index + 1, 0.0),
            Move::Next => Effect::None,
            Move::Previous => self.previous(),
            Move::Seek(to) => self.seek(to),
            Move::Skip(by) => self.seek(self.seconds + by),
            Move::SetRate(rate) => {
                self.rate = rate;
                Effect::Rate
            }
        }
    }

    fn pause(&mut self) -> Effect {
        if !matches!(self.status, Status::Playing | Status::Loading) {
            return Effect::None;
        }
        self.status = Status::Paused;
        Effect::Pause
    }

    fn resume(&mut self) -> Effect {
        match self.status {
            Status::Playing | Status::Loading => Effect::None,
            Status::Ended => self.load(0, 0.0),
            Status::Failed => self.load(self.index, self.seconds),
            Status::Paused => {
                self.status = Status::Loading;
                Effect::Play
            }
        }
    }

    fn previous(&mut self) -> Effect {
        match self.status {
            Status::Ended => self.load(self.index, 0.0),
            Status::Failed => self.load(self.index.saturating_sub(1), 0.0),
            _ if self.seconds <= START && self.index > 0 => self.load(self.index - 1, 0.0),
            _ => self.seek(0.0),
        }
    }

    fn seek(&mut self, to: f64) -> Effect {
        self.seconds = to.max(0.0).min(self.length().unwrap_or(f64::INFINITY));
        match self.status {
            // It has nothing loaded: this is where it tries again.
            Status::Failed => return Effect::None,
            Status::Ended => self.status = Status::Paused,
            _ => {}
        }
        Effect::Seek
    }

    fn load(&mut self, index: usize, seconds: f64) -> Effect {
        if self.status != Status::Paused {
            self.status = Status::Loading;
        }
        if index != self.index {
            self.duration = None;
        }
        self.index = index;
        self.seconds = seconds;
        self.error = None;
        Effect::Load
    }

    // ---- reported by the device's player ----

    /// Sound comes, or stands still until more is loaded.
    pub fn moves(&mut self, moves: bool) {
        if matches!(self.status, Status::Playing | Status::Loading) {
            self.status = if moves {
                Status::Playing
            } else {
                Status::Loading
            };
        }
    }

    pub fn at(&mut self, seconds: f64, duration: Option<f64>) {
        if let Some(duration) = duration.filter(|d| d.is_finite() && *d > 0.0) {
            self.duration = Some(duration);
        }
        if !matches!(self.status, Status::Ended | Status::Failed) && seconds.is_finite() {
            self.seconds = seconds.max(0.0).min(self.duration.unwrap_or(f64::INFINITY));
        }
    }

    pub fn item_ended(&mut self) -> Effect {
        if matches!(self.status, Status::Ended | Status::Failed) {
            return Effect::None;
        }
        if self.has_next() {
            return self.load(self.index + 1, 0.0);
        }
        self.status = Status::Ended;
        if let Some(length) = self.length() {
            self.seconds = length;
        }
        Effect::None
    }

    pub fn item_failed(&mut self, failure: Failure) {
        if self.status != Status::Ended {
            self.status = Status::Failed;
            self.error = Some(failure);
        }
    }

    /// Another App plays now: what this one hears last.
    pub fn replaced(&mut self) {
        self.status = Status::Paused;
        self.error = Some(Failure::Replaced);
    }

    /// `MediaState` of `@hatch/app/native/media`.
    pub fn json(&self) -> Value {
        json!({
            "status": self.status.as_str(),
            "itemId": self.item().id,
            "index": self.index,
            "seconds": self.seconds,
            "duration": self.duration,
            "rate": self.rate,
            "error": self.error.map(Failure::as_str),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn addresses() -> MediaAddresses {
        MediaAddresses::new("https://hatch.example", "podcasts").unwrap()
    }

    /// Compares numbers as numbers: the cases have whole ones.
    fn same(one: &Value, other: &Value) -> bool {
        match (one.as_f64(), other.as_f64()) {
            (Some(one), Some(other)) => one == other,
            _ => one == other,
        }
    }

    #[test]
    fn play_takes_a_queue_of_addresses_it_may_use() {
        for case in crate::media::cases("player.json")["read"]
            .as_array()
            .unwrap()
        {
            let mut args = case["args"].clone();
            if let Some(copies) = case["copies"].as_u64() {
                let item = args["items"][0].clone();
                let copy = |id: u64| {
                    let mut item = item.clone();
                    item["id"] = id.to_string().into();
                    item
                };
                args["items"] = (1..=copies).map(copy).collect();
            }
            let expected = &case["expected"];
            match MediaQueue::read(&args, &addresses()) {
                Ok(queue) => {
                    assert_eq!(expected["index"], queue.index, "{}", case["name"]);
                    let numbers = [("seconds", queue.seconds), ("rate", queue.rate)];
                    for (key, number) in numbers {
                        assert_eq!(expected[key].as_f64(), Some(number), "{}", case["name"]);
                    }
                }
                Err(refusal) => assert_eq!(*expected, refusal.code, "{}", case["name"]),
            }
        }
    }

    /// A queue of three items of 1800 seconds, brought to `state` the way
    /// the player gets there.
    fn playback(state: &Value) -> MediaPlayback {
        let item = |id: u64| {
            json!({ "id": id.to_string(), "path": format!("/{id}.m4a"),
                    "title": "Episode", "seconds": 1800 })
        };
        let args = json!({
            "items": [item(0), item(1), item(2)],
            "start": { "id": state["index"].to_string(), "seconds": state["seconds"] },
            "rate": state["rate"],
        });
        let mut playback = MediaPlayback::new(MediaQueue::read(&args, &addresses()).unwrap());
        match state["status"].as_str().unwrap() {
            "loading" => {}
            "playing" => playback.moves(true),
            "paused" => drop(playback.make(Move::Pause)),
            "ended" => drop(playback.item_ended()),
            "failed" => playback.item_failed(failure(&state["error"])),
            other => panic!("an unknown status: {other}"),
        }
        assert_eq!(playback.status().as_str(), state["status"]);
        playback
    }

    fn failure(name: &Value) -> Failure {
        use Failure::*;
        let all = [
            Network,
            Unavailable,
            Unauthorized,
            NotAllowed,
            NotFound,
            UnsupportedSource,
            Failed,
        ];
        let found = all.into_iter().find(|one| one.as_str() == name);
        found.expect("a failure")
    }

    #[test]
    fn a_queue_moves_as_every_clients_does() {
        for case in crate::media::cases("player.json")["moves"]
            .as_array()
            .unwrap()
        {
            let mut playback = playback(&case["before"]);
            let to = || case["to"].as_f64().unwrap();
            let _ = match case["do"].as_str().unwrap() {
                "pause" => playback.make(Move::Pause),
                "resume" => playback.make(Move::Resume),
                "next" => playback.make(Move::Next),
                "previous" => playback.make(Move::Previous),
                "seek" => playback.make(Move::Seek(to())),
                "setRate" => playback.make(Move::SetRate(to())),
                "itemEnded" => playback.item_ended(),
                "itemFailed" => {
                    playback.item_failed(failure(&case["error"]));
                    Effect::None
                }
                other => panic!("an unknown move: {other}"),
            };
            let state = playback.json();
            for (key, expected) in case["expected"].as_object().unwrap() {
                let name = &case["name"];
                assert!(
                    same(&state[key], expected),
                    "{name}: {key} is {}",
                    state[key]
                );
            }
        }
    }
}
