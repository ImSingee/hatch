//! The Apps' items in the menu bar (`docs/glance.md`, "The macOS menu bar"):
//! what the instance's documents come to, what the user hid, and who draws an
//! App's item when it has an application of its own. The host decides which
//! show (`host/menu_bar.rs`), and the platform layer draws them.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeSet, HashMap};
use std::fs::File;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

/// At most this many items show, those granted first; the settings name the
/// others.
pub const SHOWN: usize = 12;
/// The most characters drawn in the bar.
const BAR_TEXT: usize = 24;
/// The most rows a menu has (`GLANCE_LIMITS.menuRows`).
const ROWS: usize = 50;
/// The most characters drawn in a row; a document may have 200, since a row
/// may show what a user wrote.
const ROW_TEXT: usize = 64;
/// The document version this host reads.
const VERSION: u64 = 1;

/// Whose item one is: the App `app_id` of the instance `origin`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ItemTag {
    pub origin: String,
    pub app_id: String,
}

/// An item to draw.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MenuBarItem {
    pub tag: ItemTag,
    /// What the system remembers its place by: the same in every run. Up to
    /// macOS 26 it forgets the place of an item that is taken out.
    pub place: String,
    /// The App's name, which the system reads out.
    pub name: String,
    /// The path of its icon ([`icon`]).
    pub icon: Option<&'static str>,
    /// Never empty without an icon.
    pub text: String,
    pub menu: Vec<Row>,
    /// Whether the user may take it out, by dragging it too: somewhere else
    /// they can bring it back.
    pub hides: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Row {
    Divider,
    Item(RowItem),
}

/// A row of a menu; one with neither `press` nor `children` is a line of
/// text.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RowItem {
    pub label: String,
    pub icon: Option<&'static str>,
    pub checked: bool,
    pub press: Option<Press>,
    pub children: Vec<Row>,
}

impl RowItem {
    pub fn text(label: String) -> Row {
        Row::Item(Self {
            label,
            ..Self::default()
        })
    }

    pub fn button(label: String, press: Press) -> Row {
        Row::Item(Self {
            label,
            press: Some(press),
            ..Self::default()
        })
    }
}

/// What pressing a row does.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Press {
    /// The App's action `id`, by its row's `label`.
    Action { id: String, label: String },
    /// Opens the App at a route.
    Route(String),
    /// Takes the item out of the menu bar.
    Hide,
}

/// An App's item as the instance has it (`AppService/ListMenuBarItems`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Item {
    pub app_id: String,
    pub slug: String,
    pub name: String,
    pub icon: Option<&'static str>,
    pub text: String,
    pub rows: Vec<Row>,
    /// Where the App opens.
    pub route: String,
}

/// The items in the answer to `ListMenuBarItems`, in its order. One this
/// host cannot read is left out; `None` for an answer that is none.
pub fn read(answer: &Value) -> Option<Vec<Item>> {
    match answer.get("items") {
        // Connect leaves an empty list out.
        None => answer.is_object().then(Vec::new),
        Some(items) => Some(items.as_array()?.iter().filter_map(item).collect()),
    }
}

fn item(value: &Value) -> Option<Item> {
    let app_id = value["appId"]
        .as_str()
        .filter(|id| crate::apps::is_app_id(id))?;
    let slug = value["slug"].as_str().filter(|slug| !slug.is_empty())?;
    let name = value["name"]
        .as_str()
        .map(line)
        .filter(|name| !name.is_empty());
    let name = name.unwrap_or_else(|| slug.to_owned());
    let document = &value["document"];
    if document["v"].as_u64() != Some(VERSION) {
        return None;
    }
    let (icon, text) = bar(&document["layouts"]["bar"], &document["data"]);
    let text = match (icon, text.is_empty()) {
        // Nothing this host knows how to draw: the item is there all the
        // same, with its menu.
        (None, true) => cut(&name, BAR_TEXT),
        _ => text,
    };
    let mut room = ROWS;
    Some(Item {
        app_id: app_id.to_owned(),
        slug: slug.to_owned(),
        icon,
        text,
        rows: rows(&document["layouts"]["menu"]["children"], &mut room, true),
        route: route(&document["route"]).unwrap_or_default(),
        name,
    })
}

/// The bar's icon and text: a node of either, or a stack of both. Nodes of a
/// type this host does not know are left out, as every glance host does.
fn bar(node: &Value, data: &Value) -> (Option<&'static str>, String) {
    let mut found = (None, String::new());
    let parts = match node["type"].as_str() {
        Some("stack") => node["children"].as_array().map_or(&[][..], Vec::as_slice),
        _ => std::slice::from_ref(node),
    };
    for part in parts {
        match part["type"].as_str() {
            Some("image") if found.0.is_none() => {
                found.0 = part["icon"].as_str().and_then(icon);
            }
            Some("text") if found.1.is_empty() => {
                let bound = part["bind"].as_str().and_then(|key| shown(&data[key]));
                let text = bound.or_else(|| shown(&part["text"])).unwrap_or_default();
                found.1 = cut(&line(&text), BAR_TEXT);
            }
            _ => {}
        }
    }
    found
}

/// A value of a document's `data` as text; `None` for one that has none.
fn shown(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => Some(text.clone()),
        Value::Bool(value) => Some(value.to_string()),
        Value::Number(value) => value.as_f64().map(number),
        _ => None,
    }
}

/// `value` as JavaScript's `String(value)` writes it, like every glance host:
/// the shortest digits that read back as the same number, in plain decimal
/// from 1e-6 up to 1e21 and with an exponent (`1e-7`, `1e+21`) outside.
fn number(value: f64) -> String {
    let size = value.abs();
    if size == 0.0 {
        return "0".into();
    }
    if (1e-6..1e21).contains(&size) {
        return value.to_string();
    }
    let text = format!("{value:e}");
    match size < 1.0 {
        true => text,
        false => text.replace('e', "e+"),
    }
}

fn rows(children: &Value, room: &mut usize, submenus: bool) -> Vec<Row> {
    let mut found = Vec::new();
    for child in children.as_array().into_iter().flatten() {
        if *room == 0 {
            break;
        }
        let row = match child["type"].as_str() {
            Some("menu-divider") => Row::Divider,
            Some("menu-item") => {
                let label = cut(&line(child["label"].as_str().unwrap_or_default()), ROW_TEXT);
                if label.is_empty() {
                    continue;
                }
                *room -= 1;
                let children = match submenus {
                    true => rows(&child["children"], room, false),
                    false => Vec::new(),
                };
                *room += 1;
                let press = match (child["action"].as_str(), route(&child["route"])) {
                    _ if child["disabled"] == true || !children.is_empty() => None,
                    (Some(id), _) => Some(Press::Action {
                        id: id.to_owned(),
                        label: label.clone(),
                    }),
                    (None, Some(route)) => Some(Press::Route(route)),
                    (None, None) => None,
                };
                Row::Item(RowItem {
                    label,
                    icon: child["icon"].as_str().and_then(icon),
                    checked: child["checked"] == true,
                    press,
                    // A disabled submenu does not open.
                    children: match child["disabled"] == true {
                        true => Vec::new(),
                        false => children,
                    },
                })
            }
            _ => continue,
        };
        *room -= 1;
        found.push(row);
    }
    found
}

/// A route as the platform UI opens one (`apps.open`).
fn route(value: &Value) -> Option<String> {
    let route = value.as_str()?;
    (route.len() <= crate::apps::MAX_ROUTE && !route.starts_with('#')).then(|| route.to_owned())
}

/// `text` as one line.
fn line(text: &str) -> String {
    let words: Vec<&str> = text.split_whitespace().collect();
    words.join(" ")
}

/// What a screen reader says for the item of App `name` that shows `text`:
/// the name once, also where it is the text.
pub fn spoken(name: &str, text: &str) -> String {
    match text.is_empty() || text == cut(name, BAR_TEXT) {
        true => name.to_owned(),
        false => format!("{name}, {text}"),
    }
}

fn cut(text: &str, most: usize) -> String {
    match text.char_indices().nth(most) {
        Some((end, _)) => format!("{}\u{2026}", text[..end].trim_end()),
        None => text.to_owned(),
    }
}

/// The path of the glance icon `name`, on a 24-point grid and drawn as a
/// 2-point stroke with round caps and joins. `scripts/generate-glance.ts`
/// writes them.
pub fn icon(name: &str) -> Option<&'static str> {
    static ICONS: OnceLock<HashMap<String, String>> = OnceLock::new();
    let icons = ICONS.get_or_init(|| {
        serde_json::from_str(include_str!("glance-icons.json")).expect("the icons are written well")
    });
    icons.get(name).map(String::as_str)
}

// ---- what the user hid ----

/// An App's item on this computer: the storage name of its instance
/// ([`crate::store::InstanceStore::storage`]), the account and the App.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Whose {
    pub storage: String,
    pub user: String,
    pub app: String,
}

/// The items the user took out of the menu bar.
#[derive(Debug, Default)]
pub struct Hidden {
    path: Option<PathBuf>,
    items: BTreeSet<Whose>,
}

#[derive(Default, Serialize, Deserialize)]
struct HiddenFile {
    #[serde(default)]
    hidden: BTreeSet<Whose>,
}

impl Hidden {
    /// Reads `path`; one that cannot be read hides nothing.
    pub fn open(path: PathBuf) -> Self {
        let read = match std::fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(io::Error::from),
            Err(why) if why.kind() == io::ErrorKind::NotFound => Ok(HiddenFile::default()),
            Err(why) => Err(why),
        };
        let file = read.unwrap_or_else(|why| {
            log::warn!("hatch: {} could not be read: {why}", path.display());
            HiddenFile::default()
        });
        Self {
            path: Some(path),
            items: file.hidden,
        }
    }

    pub fn has(&self, item: &Whose) -> bool {
        self.items.contains(item)
    }

    pub fn set(&mut self, item: Whose, hidden: bool) {
        let changed = match hidden {
            true => self.items.insert(item),
            false => self.items.remove(&item),
        };
        if changed {
            self.save();
        }
    }

    /// The instance under `storage` was removed.
    pub fn forget(&mut self, storage: &str) {
        let before = self.items.len();
        self.items.retain(|item| item.storage != storage);
        if self.items.len() != before {
            self.save();
        }
    }

    fn save(&self) {
        let Some(path) = &self.path else { return };
        let file = HiddenFile {
            hidden: self.items.clone(),
        };
        let bytes = serde_json::to_vec_pretty(&file).expect("names serialize");
        if let Err(why) = crate::store::write_private(path, &bytes) {
            log::warn!("hatch: {} was not written: {why}", path.display());
        }
    }
}

// ---- an App with an application of its own ----

/// The file, in the data directory of the application of one App, that says
/// while it is locked that this application has its App's item in the menu
/// bar: Hatch then draws none. The system lets the lock go with the process,
/// however that ends.
pub fn claim_file(data: &Path) -> PathBuf {
    data.join("menu-bar.lock")
}

/// Takes the item: for as long as the returned file is open.
pub fn claim(data: &Path) -> io::Result<File> {
    std::fs::create_dir_all(data)?;
    let file = File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(claim_file(data))?;
    // Only Hatch's look below is ever in the way, for a moment.
    file.lock()?;
    Ok(file)
}

/// Whether the application with this data directory has the item now.
pub fn claimed(data: &Path) -> bool {
    File::open(claim_file(data)).is_ok_and(|file| {
        matches!(
            file.try_lock_shared(),
            Err(std::fs::TryLockError::WouldBlock)
        )
    })
}

/// How the application of one App takes and leaves its item.
pub trait Claims: Send + Sync + 'static {
    fn claim(&self, takes: bool);
}

// ---- opening at login ----

/// Whether the system opens the app when the user logs in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LoginItem {
    Off,
    On,
    /// It is to, once the user allows it in the system's settings.
    NeedsApproval,
}

impl LoginItem {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::On => "on",
            Self::NeedsApproval => "needsApproval",
        }
    }
}

/// The app's entry in the system's list. Nothing but [`Self::set`] changes
/// it, and the host calls that only when the user asks for it.
pub trait LoginItems: Send + Sync + 'static {
    fn get(&self) -> Result<LoginItem, String>;
    fn set(&self, opens: bool) -> Result<LoginItem, String>;
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn shared() -> Value {
        serde_json::from_str(include_str!(
            "../../../../../packages/hatch-platform-api/fixtures/menu-bar.json"
        ))
        .unwrap()
    }

    fn one(document: Value) -> Vec<Item> {
        read(&json!({ "items": [
            { "appId": "water", "slug": "water", "name": "Water", "document": document },
        ] }))
        .unwrap()
    }

    fn action(label: &str, id: &str) -> RowItem {
        let press = Press::Action {
            id: id.into(),
            label: label.into(),
        };
        RowItem {
            label: label.into(),
            press: Some(press),
            ..RowItem::default()
        }
    }

    #[test]
    fn the_shared_document_reads_whole() {
        let go =
            |label: &str, route: &str| RowItem::button(label.into(), Press::Route(route.into()));
        assert_eq!(
            one(shared()),
            [Item {
                app_id: "water".into(),
                slug: "water".into(),
                name: "Water".into(),
                icon: icon("droplet"),
                text: "5".into(),
                rows: vec![
                    RowItem::text("5 of 8 glasses".into()),
                    Row::Divider,
                    Row::Item(RowItem {
                        icon: icon("plus"),
                        ..action("Add a glass", "add-glass")
                    }),
                    Row::Item(RowItem {
                        checked: true,
                        ..action("Remind me", "toggle-reminders")
                    }),
                    Row::Item(RowItem {
                        label: "History".into(),
                        children: vec![
                            go("This week", "/week"),
                            Row::Divider,
                            go("Everything", "/history"),
                        ],
                        ..RowItem::default()
                    }),
                ],
                route: "/today".into(),
            }]
        );
        assert!(icon("droplet").is_some() && icon("plus").is_some());
    }

    /// The fixture says what each number is as text; every glance host reads it.
    #[test]
    fn a_bound_value_shows_as_every_glance_host_shows_it() {
        let shown = |text: &Value, data: &Value| bar(text, data).1;
        let numbers: Value = serde_json::from_str(include_str!(
            "../../../../../clients/phone-core/fixtures/glance/widget-number-text.json"
        ))
        .unwrap();
        let texts = numbers["layouts"]["small"]["children"].as_array().unwrap();
        assert!(!texts.is_empty());
        for text in texts {
            let bound = json!({ "type": "text", "bind": text["bind"], "text": "no value" });
            assert_eq!(shown(&bound, &numbers["data"]), text["text"], "{text}");
        }
        let bound = json!({ "type": "text", "bind": "on", "text": "no value" });
        assert_eq!(shown(&bound, &json!({ "on": false })), "false");
    }

    #[test]
    fn what_this_host_does_not_know_is_left_out() {
        let bar = |bar: Value| {
            let item = one(json!({ "v": 1, "layouts": { "bar": bar } })).remove(0);
            (item.icon.is_some(), item.text)
        };
        let text = |text: &str| json!({ "type": "text", "text": text });
        assert_eq!(bar(json!({ "type": "gauge" })), (false, "Water".into()));
        assert_eq!(
            bar(json!({ "type": "image", "icon": "nope" })),
            (false, "Water".into())
        );
        assert_eq!(
            bar(json!({ "type": "stack", "axis": "h", "children": [
                { "type": "gauge" }, { "type": "image", "icon": "bolt" }, text(" a\nb ") ] })),
            (true, "a b".into())
        );
        let long = "0123456789".repeat(3);
        assert_eq!(bar(text(&long)).1, format!("{}\u{2026}", &long[..24]));

        // Said once.
        let name = "Water the plants of the garden";
        assert_eq!(spoken(name, &cut(name, BAR_TEXT)), name);
        assert_eq!(spoken("Water", ""), "Water");
        assert_eq!(spoken("Water", "5"), "Water, 5");

        // A bound value the data does not have, or that is null.
        let bound = |data: Value| {
            let bar = json!({ "type": "text", "text": "0", "bind": "n" });
            one(json!({ "v": 1, "layouts": { "bar": bar }, "data": data }))[0]
                .text
                .clone()
        };
        assert_eq!(bound(Value::Null), "0");
        assert_eq!(bound(json!({ "n": null })), "0");
        assert_eq!(bound(json!({ "n": "5" })), "5");

        let menu = |children: Value| {
            let layouts =
                json!({ "bar": text("x"), "menu": { "type": "menu", "children": children } });
            one(json!({ "v": 1, "layouts": layouts })).remove(0).rows
        };
        assert_eq!(
            menu(json!([
                { "type": "menu-slider", "label": "Volume" },
                { "type": "menu-item" },
                { "type": "menu-item", "label": "Off", "action": "a", "disabled": true },
                { "type": "menu-item", "label": "On", "action": "a" },
            ])),
            [RowItem::text("Off".into()), Row::Item(action("On", "a"))]
        );
        // What a user wrote is drawn shorter, a submenu's name too.
        let title = "Water the tomatoes and the basil on the balcony, ".repeat(4);
        let short = "Water the tomatoes and the basil on the balcony, Water the tomat\u{2026}";
        let long = menu(json!([
            { "type": "menu-item", "label": title, "action": "a" },
            { "type": "menu-item", "label": title, "children": [
                { "type": "menu-item", "label": title }] },
        ]));
        assert_eq!(
            long,
            [
                Row::Item(action(short, "a")),
                Row::Item(RowItem {
                    label: short.into(),
                    children: vec![RowItem::text(short.into())],
                    ..RowItem::default()
                }),
            ]
        );
        let many: Vec<Value> = (0..60)
            .map(|n| json!({ "type": "menu-item", "label": format!("{n}") }))
            .collect();
        assert_eq!(menu(json!(many)).len(), ROWS);

        // A document of a later version, and an entry that is none.
        assert!(one(json!({ "v": 2, "layouts": { "bar": text("x") } })).is_empty());
        let entries = json!({ "items": [{ "appId": "../x", "document": shared() }, 5] });
        assert_eq!(read(&entries), Some(vec![]));
        assert_eq!(read(&json!({})), Some(vec![]));
        assert_eq!(read(&json!({ "items": 5 })), None);
    }

    #[test]
    fn what_the_user_hid_is_kept() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("menu-bar.json");
        let whose = |storage: &str, user: &str| Whose {
            storage: storage.into(),
            user: user.into(),
            app: "water".into(),
        };
        let mut hidden = Hidden::open(path.clone());
        hidden.set(whose("i1", "u1"), true);
        hidden.set(whose("i2", "u1"), true);
        let mut again = Hidden::open(path.clone());
        assert!(again.has(&whose("i1", "u1")));
        assert!(!again.has(&whose("i1", "u2")));
        again.forget("i1");
        again.set(whose("i2", "u1"), false);
        assert!(Hidden::open(path.clone()).items.is_empty());
        std::fs::write(&path, "{").unwrap();
        assert!(Hidden::open(path).items.is_empty());
    }

    /// Not a test by itself: the process the next one kills.
    #[test]
    fn holds_a_claim_until_it_is_killed() {
        let Ok(data) = std::env::var("HATCH_TEST_CLAIM") else {
            return;
        };
        let _claim = claim(Path::new(&data)).unwrap();
        std::thread::sleep(std::time::Duration::from_secs(60));
    }

    #[test]
    fn a_claim_ends_with_its_process() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!claimed(dir.path()));
        let claim = claim(dir.path()).unwrap();
        assert!(claimed(dir.path()));
        drop(claim);
        assert!(!claimed(dir.path()));

        let mut process = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "menu_bar::tests::holds_a_claim_until_it_is_killed",
            ])
            .env("HATCH_TEST_CLAIM", dir.path())
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap();
        let end = std::time::Instant::now() + std::time::Duration::from_secs(20);
        while !claimed(dir.path()) {
            assert!(std::time::Instant::now() < end, "no claim was made");
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        process.kill().unwrap();
        process.wait().unwrap();
        assert!(!claimed(dir.path()));
    }
}
