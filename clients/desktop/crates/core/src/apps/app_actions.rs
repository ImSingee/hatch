//! The actions Apps offer the system's Shortcuts (`docs/app-actions.md`):
//! what an App declares, how its inputs are filled, what the user picks from
//! ([`choices`]) and what a run comes to ([`outcome`]). The rules are those of
//! the iOS client (`AppActions.swift`, `AppActionLists.swift`), and the
//! fixtures in `clients/phone-core/fixtures/app-actions` hold for both. The host
//! reads the lists and runs the actions (`host/app_actions.rs`).

pub mod choices;
pub mod outcome;

use super::is_app_id;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::cmp::Ordering;
use std::collections::BTreeMap;
use std::fmt;

/// What the system knows better than this crate. Any thread.
pub trait Locale: Send + Sync + 'static {
    /// How the user expects two names to be sorted.
    fn order(&self, a: &str, b: &str) -> Ordering;
    /// Whether a search for `word` finds `text`: whatever the case, the
    /// accents and the width.
    fn finds(&self, text: &str, word: &str) -> bool;
    /// Whether two texts are the same characters: an é can be written in two
    /// ways.
    fn same(&self, a: &str, b: &str) -> bool;
    /// What time it is here, in RFC 3339 with the time zone.
    fn now(&self) -> String;
}

/// An App on an instance, as the system keeps it in a saved shortcut:
/// `<instance origin>#<App id>`.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct AppRef {
    pub origin: String,
    pub app_id: String,
}

impl AppRef {
    pub fn parse(text: &str) -> Option<Self> {
        let (origin, app_id) = text.split_once('#')?;
        (!origin.is_empty() && is_app_id(app_id)).then(|| Self {
            origin: origin.to_owned(),
            app_id: app_id.to_owned(),
        })
    }

    /// The instance as the user knows it: host and port.
    pub fn host(&self) -> &str {
        self.origin
            .split_once("://")
            .map_or(&self.origin, |it| it.1)
    }
}

impl fmt::Display for AppRef {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}#{}", self.origin, self.app_id)
    }
}

/// An action of an App: `<instance origin>#<App id>#<action name>`.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct ActionRef {
    pub app: AppRef,
    pub name: String,
}

impl ActionRef {
    pub fn parse(text: &str) -> Option<Self> {
        let (app, name) = text.rsplit_once('#')?;
        let app = AppRef::parse(app)?;
        (!name.is_empty()).then(|| Self {
            app,
            name: name.to_owned(),
        })
    }
}

impl fmt::Display for ActionRef {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}#{}", self.app, self.name)
    }
}

/// The type of an input. An action takes at most one of each: the type says
/// which field a value is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Text,
    Number,
    Date,
    Choice,
}

impl Kind {
    const ALL: [Self; 4] = [Self::Text, Self::Number, Self::Date, Self::Choice];
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Input {
    pub name: String,
    #[serde(rename = "type")]
    pub kind: Kind,
    pub title: String,
    /// The question for the user when the value is missing.
    #[serde(default)]
    pub ask: Option<String>,
    #[serde(default)]
    pub options: Vec<String>,
    /// Used when the user gives no value; for a date only `now`.
    #[serde(default)]
    pub default_value: Option<Value>,
}

impl Input {
    /// What to ask the user with.
    pub fn question(&self) -> &str {
        self.ask.as_deref().unwrap_or(&self.title)
    }

    fn default(&self) -> Option<&Value> {
        let default = self.default_value.as_ref();
        default.filter(|it| it.is_string() || it.is_number())
    }
}

/// An action an App declares, as `AppService/ListAppActions` gives it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Action {
    pub name: String,
    pub title: String,
    #[serde(default)]
    pub inputs: Vec<Input>,
}

/// What the user or an earlier step gave, in the one field of each type.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct Fields {
    pub text: Option<String>,
    pub number: Option<f64>,
    /// RFC 3339, with a time zone.
    pub date: Option<String>,
    pub choice: Option<String>,
}

impl Fields {
    fn value(&self, kind: Kind) -> Option<Value> {
        let text = |text: &Option<String>| {
            let text = text.as_deref().filter(|it| !it.is_empty());
            text.map(Value::from)
        };
        match kind {
            Kind::Text => text(&self.text),
            Kind::Number => self.number.filter(|it| it.is_finite()).map(number),
            Kind::Date => self.date.as_deref().map(Value::from),
            Kind::Choice => text(&self.choice),
        }
    }
}

/// `value` as JSON writes it: 250, not 250.0.
fn number(value: f64) -> Value {
    const EXACT: f64 = 9_007_199_254_740_992.0;
    if value.fract() == 0.0 && value.abs() < EXACT {
        return Value::from(value as i64);
    }
    Value::from(value)
}

#[derive(Debug, Default, PartialEq)]
pub struct Filled {
    /// What the App receives, once there is nothing to `ask` for.
    pub values: Map<String, Value>,
    pub ask: Vec<Input>,
    /// Given, but no input of the action takes it.
    pub unused: Vec<Kind>,
}

impl Action {
    /// `now` is the time the run starts, in RFC 3339.
    pub fn fill(&self, fields: &Fields, now: &str, locale: &dyn Locale) -> Filled {
        let mut filled = Filled::default();
        for input in &self.inputs {
            let given = fields.value(input.kind);
            let value = match (input.kind, &given) {
                // Two ways to write an é are the same to the user, not to
                // the App: it gets its own.
                (Kind::Choice, Some(Value::String(given))) => {
                    let mut options = input.options.iter();
                    let option = options.find(|it| locale.same(it, given));
                    option.map(|it| Value::from(it.as_str()))
                }
                _ => given.clone(),
            };
            let default = || match input.kind {
                Kind::Date => input.default().map(|_| Value::from(now)),
                _ => input.default().cloned(),
            };
            match value.or_else(|| given.is_none().then(default).flatten()) {
                Some(value) => {
                    filled.values.insert(input.name.clone(), value);
                }
                None => filled.ask.push(input.clone()),
            }
        }
        let unused = Kind::ALL.into_iter().filter(|kind| {
            fields.value(*kind).is_some() && !self.inputs.iter().any(|it| it.kind == *kind)
        });
        filled.unused = unused.collect();
        filled
    }
}

/// An App that offers actions now.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Offer {
    pub app_id: String,
    pub slug: String,
    pub name: String,
    #[serde(default)]
    pub icon_path: Option<String>,
    /// In the App's order.
    #[serde(default)]
    pub actions: Vec<Action>,
}

impl Offer {
    /// One of `ListAppActions`' `apps`. An action is left out that this host
    /// could not run: one with an input it does not know.
    pub fn read(value: &Value) -> Option<Self> {
        let text = |name: &str| value.get(name)?.as_str().map(str::to_owned);
        let actions = value.get("actions").and_then(Value::as_array);
        let actions = actions.into_iter().flatten();
        Some(Self {
            app_id: text("appId").filter(|id| is_app_id(id))?,
            slug: text("slug")?,
            name: text("name")?,
            icon_path: text("iconPath"),
            actions: actions
                .filter_map(|it| Action::deserialize(it).ok())
                .collect(),
        })
    }
}

/// An App that opens.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct App {
    pub id: String,
    pub slug: String,
    pub name: String,
    #[serde(default)]
    pub icon_path: Option<String>,
}

impl App {
    /// One of `ListApps`' `resources`, if it opens: it has a page and is not
    /// archived.
    pub fn read(resource: &Value) -> Option<Self> {
        let text = |name: &str| resource.get(name)?.as_str().map(str::to_owned);
        let archived = resource
            .pointer("/view/status")
            .is_some_and(|it| it == "archived");
        let has = resource
            .pointer("/view/capabilities")
            .and_then(Value::as_array)?;
        if archived || !has.iter().any(|it| it == "frontend") {
            return None;
        }
        Some(Self {
            id: text("id").filter(|id| is_app_id(id))?,
            slug: text("slug")?,
            name: text("name")?,
            icon_path: text("iconPath"),
        })
    }
}

/// What an account's Apps offer Shortcuts, as its instance said last. Kept
/// with what its Apps save, so it goes with the account.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct List {
    /// The Apps that open.
    pub apps: Vec<App>,
    /// Those that offer actions.
    pub offers: Vec<Offer>,
    /// When the user opened an App on this device last, in milliseconds.
    pub opened: BTreeMap<String, u64>,
    /// The icons on this device, by App: the path each was read from, which
    /// is another one for another icon.
    pub icons: BTreeMap<String, String>,
}

/// What is to happen to the icons on this device ([`List::icons_due`]).
#[derive(Debug, Default, PartialEq)]
pub struct IconsDue {
    /// Apps whose icon goes.
    pub gone: Vec<String>,
    /// Apps whose icon is to be read, and where.
    pub read: Vec<(String, String)>,
}

impl List {
    pub const FILE: &str = "app-actions.json";
    /// Of how many Apps an icon is kept.
    const ICONS: usize = 60;

    pub fn offer(&self, app_id: &str) -> Option<&Offer> {
        self.offers.iter().find(|it| it.app_id == app_id)
    }

    pub fn app(&self, app_id: &str) -> Option<&App> {
        self.apps.iter().find(|it| it.id == app_id)
    }

    /// The App's name and slug.
    fn names(&self, app_id: &str) -> Option<(&str, &str)> {
        let offer = self.offer(app_id).map(|it| (&*it.name, &*it.slug));
        offer.or_else(|| self.app(app_id).map(|it| (&*it.name, &*it.slug)))
    }

    /// The icons are kept of the Apps shown first: those with actions, then
    /// those opened last.
    pub fn icons_due(&self) -> IconsDue {
        let mut paths: BTreeMap<&str, Option<&str>> = BTreeMap::new();
        for app in &self.apps {
            paths.insert(&app.id, app.icon_path.as_deref());
        }
        for offer in &self.offers {
            paths
                .entry(&offer.app_id)
                .or_insert(offer.icon_path.as_deref());
        }
        let mut shown: Vec<_> = paths.into_iter().collect();
        shown.sort_by_key(|(id, _)| {
            let opened = self.opened.get(*id).copied().unwrap_or(0);
            (self.offer(id).is_none(), std::cmp::Reverse(opened))
        });
        shown.truncate(Self::ICONS);
        let wanted: Vec<_> = shown
            .into_iter()
            .filter_map(|(id, path)| Some((id, path?)))
            .collect();
        let is_wanted = |id: &str| wanted.iter().any(|it| it.0 == id);
        let gone = self.icons.keys().filter(|id| !is_wanted(id)).cloned();
        let due = wanted
            .iter()
            .filter(|(id, path)| self.icons.get(*id).is_none_or(|it| it != path));
        IconsDue {
            gone: gone.collect(),
            read: due
                .map(|(id, path)| ((*id).into(), (*path).into()))
                .collect(),
        }
    }

    /// Takes over what the instance offers now.
    pub fn renew(&mut self, apps: Vec<App>, offers: Vec<Offer>) {
        (self.apps, self.offers) = (apps, offers);
        let mut opened = std::mem::take(&mut self.opened);
        opened.retain(|id, _| self.names(id).is_some());
        self.opened = opened;
    }

    /// Takes over what App `app_id` offers now, `None`: nothing.
    pub fn renew_offer(&mut self, app_id: &str, offer: Option<Offer>) {
        let at = self.offers.iter().position(|it| it.app_id == app_id);
        match (at, offer) {
            (Some(at), Some(offer)) => self.offers[at] = offer,
            (Some(at), None) => {
                self.offers.remove(at);
            }
            (None, Some(offer)) => self.offers.push(offer),
            (None, None) => {}
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use serde_json::json;

    /// Enough of a locale for tests: case alone.
    pub(crate) struct Plain;

    impl Locale for Plain {
        fn order(&self, a: &str, b: &str) -> Ordering {
            a.to_lowercase().cmp(&b.to_lowercase())
        }
        fn finds(&self, text: &str, word: &str) -> bool {
            text.to_lowercase().contains(&word.to_lowercase())
        }
        fn same(&self, a: &str, b: &str) -> bool {
            let whole = |it: &str| it.replace("e\u{301}", "\u{e9}");
            whole(a) == whole(b)
        }
        fn now(&self) -> String {
            "2026-12-26T09:30:00+08:00".into()
        }
    }

    const VALUES: &str =
        include_str!("../../../../../../clients/phone-core/fixtures/app-actions/values.json");

    #[test]
    fn the_shared_cases_fill_the_inputs() {
        let fixture: Value = serde_json::from_str(VALUES).unwrap();
        let action = |name: &Value| {
            let mut inputs = fixture["actions"][name.as_str().unwrap()].clone();
            for input in inputs.as_array_mut().unwrap() {
                let default = input.as_object_mut().unwrap().remove("default");
                input["defaultValue"] = default.unwrap_or_default();
            }
            let action = json!({ "name": name, "title": "Action", "inputs": inputs });
            Action::deserialize(action).unwrap()
        };
        let cases = fixture["cases"].as_array().unwrap();
        assert_eq!(cases.len(), 13);
        for case in cases {
            let name = &case["name"];
            let given = &case["given"];
            let text = |field: &str| given[field].as_str().map(str::to_owned);
            let fields = Fields {
                text: text("text"),
                number: given["number"].as_f64(),
                date: text("date"),
                choice: text("choice"),
            };
            let now = fixture["now"].as_str().unwrap();
            let filled = action(&case["action"]).fill(&fields, now, &Plain);
            let expected = &case["expected"];
            assert_eq!(Value::Object(filled.values), expected["values"], "{name}");
            let ask: Vec<_> = filled.ask.iter().map(|it| &it.name).collect();
            assert_eq!(json!(ask), expected["ask"], "{name}");
            assert_eq!(json!(filled.unused), expected["unused"], "{name}");
        }
    }

    #[test]
    fn an_app_gets_its_own_spelling_of_a_choice() {
        let drink = json!({ "name": "log", "title": "Log", "inputs": [
            { "name": "drink", "type": "choice", "title": "Drink", "options": ["Caf\u{e9}"] },
        ] });
        let action = Action::deserialize(drink).unwrap();
        let fields = Fields {
            choice: Some("Cafe\u{301}".into()),
            number: Some(f64::NAN),
            ..Fields::default()
        };
        let filled = action.fill(&fields, "", &Plain);
        assert_eq!(filled.values["drink"], "Caf\u{e9}");
        assert_eq!((filled.ask, filled.unused), (vec![], vec![]));
    }

    #[test]
    fn what_this_host_cannot_run_is_not_offered() {
        let offer = json!({ "appId": "garden", "slug": "g", "name": "Garden", "actions": [
            { "name": "old", "title": "Old", "inputs": [
                { "name": "x", "type": "file", "title": "File" },
            ] },
            { "name": "new", "title": "New" },
        ] });
        let offer = Offer::read(&offer).unwrap();
        assert_eq!(offer.actions.len(), 1);
        assert_eq!(offer.actions[0].name, "new");
        let strange = json!({ "appId": "../x", "slug": "g", "name": "Garden" });
        assert_eq!(Offer::read(&strange), None);

        let app = |status: &str, has: Value| {
            let view = json!({ "status": status, "capabilities": has });
            App::read(&json!({ "id": "a", "slug": "a", "name": "A", "view": view })).is_some()
        };
        assert!(app("active", json!(["frontend"])));
        assert!(!app("archived", json!(["frontend"])));
        assert!(!app("active", json!(["data"])));
    }

    #[test]
    fn icons_are_kept_of_the_apps_shown_first() {
        let app = |id: &str, icon: Option<&str>| App {
            id: id.into(),
            slug: id.into(),
            name: id.into(),
            icon_path: icon.map(str::to_owned),
        };
        let mut list = List {
            apps: (0..70)
                .map(|n| app(&format!("a{n:02}"), Some("/i?v=1")))
                .collect(),
            ..List::default()
        };
        list.apps[3].icon_path = None;
        list.opened.insert("a69".into(), 7);
        list.offers = vec![Offer {
            app_id: "a68".into(),
            slug: "a68".into(),
            name: "a68".into(),
            icon_path: Some("/i?v=1".into()),
            actions: Vec::new(),
        }];
        let kept = |id: &str, path: &str| (id.to_owned(), path.to_owned());
        // One of another path, one without, one that is gone, one as it is.
        list.icons = BTreeMap::from([
            kept("a00", "/i?v=0"),
            kept("a03", "/i?v=1"),
            kept("b", "/i?v=1"),
            kept("a01", "/i?v=1"),
        ]);
        let due = list.icons_due();
        assert_eq!(due.gone, ["a03", "b"]);
        let read: Vec<_> = due.read.iter().map(|it| &*it.0).collect();
        assert_eq!(read[..4], ["a68", "a69", "a00", "a02"]);
        // 60 less the one without and the one that is as it was.
        assert_eq!(read.len(), 58);
    }

    #[test]
    fn an_id_reads_back() {
        let id = "https://hatch.example.test:8443#garden#log-water";
        let action = ActionRef::parse(id).unwrap();
        assert_eq!(action.to_string(), id);
        assert_eq!(action.app.host(), "hatch.example.test:8443");
        assert_eq!(action.name, "log-water");
        for wrong in [
            "",
            "garden",
            "#garden",
            "https://h#",
            "https://h#a#",
            "h#a b",
            "h#a#b#c",
        ] {
            let app = AppRef::parse(wrong).is_some() && !wrong.contains(' ');
            assert!(ActionRef::parse(wrong).is_none() && !app, "{wrong}");
        }
    }
}
