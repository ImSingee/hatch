//! What the system's notifications say about the instance's
//! (`docs/platform-ui-host.md`, "Notifications on the desktop"): the platform
//! events that change them, which ones show, their words, and which of the
//! ones that show leave.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

/// How many of the newest notifications are read at a time.
pub const LISTED: usize = 20;
/// At most this many show at once: after a time without a connection, or
/// for a burst, the newest ones.
const SHOWN_AT_ONCE: usize = 5;
/// The longest text handed to the system, which shows a few lines.
const MAX_TEXT: usize = 1000;
/// The longest line of an event stream.
const MAX_LINE: usize = 64 * 1024;

/// A place in the timeline: the activity time, then the id
/// (`src/server/notifications/read-state.ts`). The instance writes every
/// time as `toISOString` does, so times compare as text.
#[derive(Debug, Clone, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Position {
    pub at: String,
    pub id: String,
}

/// Which notification of which instance one of the system's is about: it
/// stays with the system's, which may outlive this run of the app.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Tag {
    pub origin: String,
    pub position: Position,
    /// What pressing it opens in place of the notification.
    pub url: Option<String>,
}

/// One for the system to show, in place of one of the same notification.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Notice {
    pub tag: Tag,
    pub title: String,
    pub subtitle: String,
    pub body: String,
    /// The system groups the notices of one source.
    pub thread: String,
    /// It goes to the list without a banner or a sound.
    pub quiet: bool,
}

/// The notices that leave.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Withdraw {
    /// Every one of an instance: the user signed out.
    Instance(String),
    /// These notifications': deleted, recalled or answered.
    These { origin: String, ids: Vec<String> },
    /// Those the user has read, on any device.
    ReadThrough { origin: String, position: Position },
    /// Those the instance no longer has: newer than the oldest one of its
    /// list (`None`: the list is whole) and not `listed`. A deletion says
    /// nothing to an app that was not connected.
    Missing {
        origin: String,
        floor: Option<Position>,
        listed: HashSet<String>,
    },
}

impl Withdraw {
    pub fn takes(&self, tag: &Tag) -> bool {
        match self {
            Self::Instance(origin) => *origin == tag.origin,
            Self::These { origin, ids } => *origin == tag.origin && ids.contains(&tag.position.id),
            Self::ReadThrough { origin, position } => {
                *origin == tag.origin && tag.position <= *position
            }
            Self::Missing {
                origin,
                floor,
                listed,
            } => {
                *origin == tag.origin
                    && floor.as_ref().is_none_or(|floor| tag.position > *floor)
                    && !listed.contains(&tag.position.id)
            }
        }
    }
}

/// The notices that wait for the user to allow them. One question is under
/// way at a time: macOS says no to a second at once, whatever the user
/// answers to the first.
#[derive(Debug, Default)]
pub struct Waiting {
    notices: Vec<Notice>,
    asking: bool,
}

impl Waiting {
    /// Keeps the notice, in the place of an earlier version of it. True to
    /// put the question now.
    pub fn add(&mut self, notice: Notice) -> bool {
        self.notices.retain(|other| {
            other.tag.origin != notice.tag.origin || other.tag.position.id != notice.tag.position.id
        });
        self.notices.push(notice);
        if self.notices.len() > SHOWN_AT_ONCE {
            self.notices.remove(0);
        }
        !std::mem::replace(&mut self.asking, true)
    }

    /// The notices to show now: none where the answer is no.
    pub fn answered(&mut self, allowed: bool) -> Vec<Notice> {
        self.asking = false;
        let mut notices = std::mem::take(&mut self.notices);
        notices.retain(|_| allowed);
        notices
    }

    pub fn withdraw(&mut self, which: &Withdraw) {
        self.notices.retain(|notice| !which.takes(&notice.tag));
    }
}

/// Splits an event stream into its events' data as it arrives. The names of
/// the events are not needed: a `resync` has no `type`.
#[derive(Default)]
pub struct EventLines {
    rest: Vec<u8>,
}

impl EventLines {
    /// The data the `bytes` complete; `None` for a line no instance sends.
    pub fn push(&mut self, bytes: &[u8]) -> Option<Vec<Value>> {
        self.rest.extend_from_slice(bytes);
        let mut events = Vec::new();
        while let Some(end) = self.rest.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = self.rest.drain(..=end).collect();
            if let Some(data) = line.strip_prefix(b"data:")
                && let Ok(event) = serde_json::from_slice(data)
            {
                events.push(event);
            }
        }
        (self.rest.len() <= MAX_LINE).then_some(events)
    }
}

/// Which of the themes a user sees may have changed.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum ThemeChange {
    /// Their own, which every App has that they gave no other, and with it
    /// any App's.
    All,
    /// The one of the App with this id.
    Of(String),
}

/// Which theme `user` sees `event` may change: they picked another, for
/// Hatch or for an App, here or anywhere else, or someone edited a theme of
/// the shared library. So may one with no `type`, the `resync` each
/// connection begins with: what changed before it is not told again.
pub fn changes_theme(event: &Value, user: &str) -> Option<ThemeChange> {
    match event["type"].as_str() {
        Some("theme.updated") if event["userId"].as_str() == Some(user) => {
            Some(match event["appId"].as_str() {
                Some(app) => ThemeChange::Of(app.to_owned()),
                None => ThemeChange::All,
            })
        }
        Some("themes.updated") | None => Some(ThemeChange::All),
        Some(_) => None,
    }
}

/// Whether an event may have changed the Apps' items in the menu bar: what
/// one shows, or which Apps have one; or one with no `type`, as above.
pub fn changes_menu_bar(event: &Value) -> bool {
    matches!(
        event["type"].as_str(),
        Some("menu-bar.updated" | "apps.updated" | "app.deployment.activated") | None
    )
}

/// Whether what some App is granted may be another after `event`; one without
/// a type says that anything may have changed.
pub fn changes_grants(event: &Value) -> bool {
    matches!(
        event["type"].as_str(),
        Some("apps.updated" | "app.deployment.activated") | None
    )
}

/// What the events said since the last time it was dealt with.
#[derive(Debug, Default)]
pub struct Changes {
    /// The stream connected: anything may have changed.
    resync: bool,
    read: bool,
    created: HashSet<String>,
    updated: HashSet<String>,
    deleted: HashSet<String>,
}

impl Changes {
    /// Takes in one event of `user`'s stream; the ones that change no
    /// notification of theirs change nothing.
    pub fn take(&mut self, event: &Value, user: &str) {
        let id = || event["notificationId"].as_str().map(str::to_owned);
        match event.get("type").and_then(Value::as_str) {
            None => self.resync = true,
            Some("notification.created") => self.created.extend(id()),
            Some("notification.updated") => self.updated.extend(id()),
            Some("notification.deleted") => self.deleted.extend(id()),
            Some("notification.read") => {
                self.read |= event["reader"]
                    .as_str()
                    .and_then(|r| r.strip_prefix("user:"))
                    == Some(user);
            }
            _ => {}
        }
    }

    pub fn is_empty(&self) -> bool {
        !self.resync
            && !self.read
            && self.created.is_empty()
            && self.updated.is_empty()
            && self.deleted.is_empty()
    }

    /// Whether the newest notifications have to be read, not only how far
    /// the user has read them.
    pub fn needs_list(&self) -> bool {
        self.resync || !self.created.is_empty() || !self.updated.is_empty()
    }
}

/// The user of a stream, and the instance.
pub struct Reader<'a> {
    pub origin: &'a str,
    pub user: &'a str,
    /// In the application of one App, its id: the notifications of
    /// anything else show nothing there.
    pub app: Option<&'a str>,
}

/// What was dealt with of one instance's timeline, so each notification
/// (and each edit of one) shows once however often the stream connects.
#[derive(Debug, Clone, Default)]
pub struct Followed {
    /// The newest ones as last read, by id, with their activity times.
    seen: HashMap<String, String>,
    /// The oldest of them: what is older was dealt with before.
    floor: Option<Position>,
}

/// What changes on the screen.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Outcome {
    pub show: Vec<Notice>,
    pub withdraw: Vec<Withdraw>,
}

impl Followed {
    /// Deals with `changes`, with the newest notifications (`list`, newest
    /// first, when [`Changes::needs_list`]) and how far the user has `read`.
    /// `before` is what was dealt with before (`None`: this run just began
    /// to follow the instance, and what is there already shows nothing).
    pub fn deal(
        before: Option<&Self>,
        changes: &Changes,
        list: Option<&[Value]>,
        read: &Position,
        reader: &Reader,
    ) -> (Option<Self>, Outcome) {
        let mut gone: Vec<String> = changes.deleted.iter().cloned().collect();
        let mut show = Vec::new();
        let mut withdraw = Vec::new();
        let mut after = before.cloned();
        if let Some(list) = list {
            let mut now = Self::default();
            // A recall or an answer moves nothing: one older than the list
            // has nothing left to say.
            let listed: HashSet<&str> = list.iter().filter_map(|n| n["id"].as_str()).collect();
            gone.extend(
                changes
                    .updated
                    .iter()
                    .filter(|id| !listed.contains(id.as_str()))
                    .cloned(),
            );
            for item in list {
                let (Some(id), Some(at)) = (item["id"].as_str(), item["activityAt"].as_str())
                else {
                    continue;
                };
                let position = Position {
                    at: at.to_owned(),
                    id: id.to_owned(),
                };
                now.seen.insert(id.to_owned(), at.to_owned());
                if list.len() >= LISTED {
                    now.floor = Some(position.clone());
                }
                // An edit since the answer (what came of it) is news again.
                let answered = item["respondedAt"].as_str().is_some_and(|when| when >= at);
                if set(item, "recalledAt") || answered {
                    gone.push(id.to_owned());
                    continue;
                }
                let known = before.and_then(|before| before.seen.get(id));
                let news = match before {
                    Some(before) => {
                        known.is_none_or(|known| known != at)
                            && before.floor.as_ref().is_none_or(|floor| position > *floor)
                    }
                    None => changes.created.contains(id) || changes.updated.contains(id),
                };
                if !news || position <= *read || show.len() >= SHOWN_AT_ONCE {
                    continue;
                }
                // The instance does not say which edits asked to be silent:
                // every edit is.
                let edit =
                    known.is_some() || (set(item, "editedAt") && !changes.created.contains(id));
                show.extend(notice(item, position, edit, reader));
            }
            // The newest comes last, so it is on top.
            show.reverse();
            if changes.resync {
                withdraw.push(Withdraw::Missing {
                    origin: reader.origin.to_owned(),
                    floor: now.floor.clone(),
                    listed: now.seen.keys().cloned().collect(),
                });
            }
            after = Some(now);
        }
        if !gone.is_empty() {
            gone.sort();
            withdraw.push(Withdraw::These {
                origin: reader.origin.to_owned(),
                ids: gone,
            });
        }
        withdraw.push(Withdraw::ReadThrough {
            origin: reader.origin.to_owned(),
            position: read.clone(),
        });
        (after, Outcome { show, withdraw })
    }
}

fn set(item: &Value, key: &str) -> bool {
    item.get(key).is_some_and(|value| !value.is_null())
}

/// How far the user has read, from `GetNotificationReadState`'s answer.
pub fn read_position(answer: &Value) -> Option<Position> {
    let state = answer.get("state")?;
    Some(Position {
        at: state["readThroughAt"].as_str()?.to_owned(),
        id: state["readThroughId"]
            .as_str()
            .unwrap_or_default()
            .to_owned(),
    })
}

/// The notice of `item`, in the words a phone's push has (`pushText` in
/// `src/server/notifications/adapters/device.ts`); `None` for the lowest
/// priority, which only the history keeps, and for what the user sent.
fn notice(item: &Value, position: Position, edit: bool, reader: &Reader) -> Option<Notice> {
    let text = |key: &str| item[key].as_str().filter(|text| !text.trim().is_empty());
    let priority = item["priority"].as_i64().unwrap_or_default();
    let source_type = text("sourceType").unwrap_or_default();
    let source_id = text("sourceId");
    if priority <= -2 || (source_type == "user" && source_id == Some(reader.user)) {
        return None;
    }
    if reader.app.is_some() && (source_type != "app" || source_id != reader.app) {
        return None;
    }
    let source = text("sourceName").unwrap_or("Hatch");
    let kind = text("kindName").unwrap_or_default();
    // Markdown and cards have no title: their source stands there.
    let (title, subtitle, body) = match text("title") {
        Some(title) => (
            title,
            format!("{source} \u{b7} {kind}"),
            text("summary").or(text("body")),
        ),
        None => (source, kind.to_owned(), text("summary").or(text("text"))),
    };
    Some(Notice {
        title: cut(title),
        subtitle: cut(&subtitle),
        body: cut(body.unwrap_or_default()),
        thread: format!("{}|{}", reader.origin, source_id.unwrap_or(source_type)),
        quiet: priority < 0 || edit,
        tag: Tag {
            origin: reader.origin.to_owned(),
            position,
            url: text("url")
                .filter(|_| item["autoOpenUrl"] == true)
                .map(str::to_owned),
        },
    })
}

fn cut(text: &str) -> String {
    match text.char_indices().nth(MAX_TEXT) {
        Some((end, _)) => format!("{}\u{2026}", &text[..end]),
        None => text.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn notice(n: usize) -> Notice {
        Notice {
            tag: Tag {
                origin: "https://hatch.example".into(),
                position: Position {
                    at: format!("2026-12-22T01:{n:02}:00.000Z"),
                    id: format!("n{n}"),
                },
                url: None,
            },
            title: format!("Bed {n}"),
            subtitle: String::new(),
            body: String::new(),
            thread: String::new(),
            quiet: false,
        }
    }

    #[test]
    fn notices_wait_for_the_users_answer() {
        let mut waiting = Waiting::default();
        assert!(waiting.add(notice(1)));
        assert!(!waiting.add(notice(2)), "a second question is refused");
        waiting.withdraw(&Withdraw::These {
            origin: "https://hatch.example".into(),
            ids: vec!["n1".into()],
        });
        assert!(!waiting.add(notice(3)));
        assert_eq!(waiting.answered(true), [notice(2), notice(3)]);

        assert!(waiting.add(notice(4)));
        assert_eq!(waiting.answered(false), []);
        for n in 5..12 {
            waiting.add(notice(n));
        }
        let newest: Vec<Notice> = (7..12).map(notice).collect();
        assert_eq!(waiting.answered(true), newest);
    }
}
