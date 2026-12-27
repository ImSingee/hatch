//! What the user picks from, on all instances at once
//! (`docs/app-actions.md`, "What the user picks from").

use super::{Action, ActionRef, AppRef, List, Locale};

/// How many Apps are offered before the user searches.
const SUGGESTED: usize = 50;

/// An App or an action as the Shortcuts app shows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Item<Id> {
    pub id: Id,
    pub title: String,
    /// `None` where the title says all.
    pub subtitle: Option<String>,
}

pub struct Account<'a> {
    pub origin: &'a str,
    pub list: &'a List,
}

/// The lists of every account, put together.
pub struct Choices<'a> {
    pub accounts: Vec<Account<'a>>,
    pub locale: &'a dyn Locale,
}

impl Choices<'_> {
    /// The Apps opened last on this device, then the others by name; with
    /// `text` all whose name has it.
    pub fn apps(&self, text: Option<&str>) -> Vec<Item<AppRef>> {
        let of = |list: &List| {
            let apps = list.apps.iter();
            apps.map(|it| (it.id.clone(), it.name.clone())).collect()
        };
        let limit = text.map_or(SUGGESTED, |_| usize::MAX);
        self.ranked(of)
            .into_iter()
            .map(|id| self.app(id))
            .filter(|it| self.finds(text, &[&it.title]))
            .take(limit)
            .collect()
    }

    /// The App of `id`; one that is on no list by its host.
    pub fn app(&self, id: AppRef) -> Item<AppRef> {
        let (title, subtitle) = match self.name(&id) {
            Some(name) => (name.to_owned(), joined(&self.detail(&id, name))),
            None => (id.host().to_owned(), None),
        };
        Item {
            id,
            title,
            subtitle,
        }
    }

    /// Those of the Apps opened last, then of the others; each App's in its
    /// own order.
    pub fn actions(&self, text: Option<&str>) -> Vec<Item<ActionRef>> {
        let of = |list: &List| {
            let offers = list.offers.iter();
            offers
                .map(|it| (it.app_id.clone(), it.name.clone()))
                .collect()
        };
        let limit = text.map_or(SUGGESTED, |_| usize::MAX);
        let mut found = Vec::new();
        for app in self.ranked(of).into_iter().take(limit) {
            let offer = self.list(&app).and_then(|it| it.offer(&app.app_id));
            for action in offer.into_iter().flat_map(|it| &it.actions) {
                let item = self.action(ActionRef {
                    app: app.clone(),
                    name: action.name.clone(),
                });
                let subtitle = item.subtitle.as_deref().unwrap_or_default();
                if self.finds(text, &[&item.title, subtitle]) {
                    found.push(item);
                }
            }
        }
        found
    }

    /// The action of `id`. One that is on no list is still what a saved
    /// shortcut holds: its run says what is wrong with it.
    pub fn action(&self, id: ActionRef) -> Item<ActionRef> {
        // The instance is said only where the App's name does not do.
        let subtitle = match self.name(&id.app) {
            Some(name) => {
                let mut parts = vec![name];
                parts.extend(self.detail(&id.app, name));
                joined(&parts)
            }
            None => Some(id.app.host().to_owned()),
        };
        let title = self.declared(&id).map_or(&id.name, |it| &it.title).clone();
        Item {
            id,
            title,
            subtitle,
        }
    }

    pub fn declared(&self, id: &ActionRef) -> Option<&Action> {
        let offer = self.list(&id.app)?.offer(&id.app.app_id)?;
        offer.actions.iter().find(|it| it.name == id.name)
    }

    pub fn name(&self, id: &AppRef) -> Option<&str> {
        self.list(id)?.names(&id.app_id).map(|it| it.0)
    }

    fn list(&self, id: &AppRef) -> Option<&List> {
        let mut accounts = self.accounts.iter();
        accounts.find(|it| it.origin == id.origin).map(|it| it.list)
    }

    /// What tells the App from others of its name: its slug on the same
    /// instance, its host among several.
    fn detail<'b>(&'b self, id: &'b AppRef, name: &str) -> Vec<&'b str> {
        let of_name = |list: &List| {
            let offers = list.offers.iter().map(|it| &*it.app_id);
            let apps = list.apps.iter().map(|it| &*it.id);
            let apps = apps.filter(|id| list.offer(id).is_none());
            offers
                .chain(apps)
                .filter(|id| list.names(id).is_some_and(|it| it.0 == name))
                .count()
        };
        let mut parts = Vec::new();
        if let Some(list) = self.list(id)
            && of_name(list) > 1
        {
            parts.extend(list.names(&id.app_id).map(|it| it.1));
        }
        let mut others = self.accounts.iter().filter(|it| it.origin != id.origin);
        if others.any(|it| of_name(it.list) > 0) {
            parts.push(id.host());
        }
        parts
    }

    /// The Apps `of` each list, by id and name: those opened last first, then
    /// by name.
    fn ranked(&self, of: impl Fn(&List) -> Vec<(String, String)>) -> Vec<AppRef> {
        let mut all = Vec::new();
        for account in &self.accounts {
            for (app_id, name) in of(account.list) {
                let opened = account.list.opened.get(&app_id).copied();
                let origin = account.origin.to_owned();
                all.push((opened, name, AppRef { origin, app_id }));
            }
        }
        all.sort_by(|a, b| {
            let names = self.locale.order(&a.1, &b.1);
            let last = b.0.cmp(&a.0).then(names);
            last.then_with(|| a.2.to_string().cmp(&b.2.to_string()))
        });
        all.into_iter().map(|it| it.2).collect()
    }

    /// Every word of `text` is in one of `texts`: "garden water" finds
    /// Garden's "Log water".
    fn finds(&self, text: Option<&str>, texts: &[&str]) -> bool {
        let mut words = text.unwrap_or_default().split_whitespace();
        words.all(|word| texts.iter().any(|it| self.locale.finds(it, word)))
    }
}

fn joined(parts: &[&str]) -> Option<String> {
    (!parts.is_empty()).then(|| parts.join(" · "))
}

#[cfg(test)]
mod tests {
    use super::super::tests::Plain;
    use super::super::{App, Offer};
    use super::*;

    const HOME: &str = "https://home.example.test";
    const WORK: &str = "https://work.example.test";

    fn list(apps: &[(&str, &str, &[&str])]) -> List {
        let mut list = List::default();
        for (id, name, actions) in apps {
            let (id, name) = ((*id).to_owned(), (*name).to_owned());
            let slug = format!("{id}-slug");
            list.apps.push(App {
                id: id.clone(),
                slug: slug.clone(),
                name: name.clone(),
                icon_path: None,
            });
            let action = |title: &&str| Action {
                name: title.to_lowercase().replace(' ', "-"),
                title: (*title).to_owned(),
                inputs: Vec::new(),
            };
            if !actions.is_empty() {
                list.offers.push(Offer {
                    app_id: id,
                    slug,
                    name,
                    icon_path: None,
                    actions: actions.iter().map(action).collect(),
                });
            }
        }
        list
    }

    fn with<T>(lists: &[(&str, &List)], look: impl FnOnce(&Choices<'_>) -> T) -> T {
        let accounts = lists.iter().map(|(origin, list)| Account { origin, list });
        look(&Choices {
            accounts: accounts.collect(),
            locale: &Plain,
        })
    }

    fn shown<Id>(items: Vec<Item<Id>>) -> Vec<String> {
        let line = |it: Item<Id>| match it.subtitle {
            Some(subtitle) => format!("{} | {subtitle}", it.title),
            None => it.title,
        };
        items.into_iter().map(line).collect()
    }

    #[test]
    fn apps_opened_last_come_first_and_names_are_told_apart() {
        let mut home = list(&[
            ("g1", "garden", &["Water"]),
            ("g2", "garden", &[]),
            ("b", "Budget", &[]),
            ("n", "notes", &["Add note", "Find"]),
        ]);
        home.opened.insert("n".into(), 5);
        let work = list(&[("b", "Budget", &["Add"]), ("z", "Zoo", &[])]);
        let lists = [(HOME, &home), (WORK, &work)];
        with(&lists, |it| {
            assert_eq!(
                shown(it.apps(None)),
                [
                    "notes",
                    "Budget | home.example.test",
                    "Budget | work.example.test",
                    "garden | g1-slug",
                    "garden | g2-slug",
                    "Zoo",
                ]
            );
            assert_eq!(
                shown(it.actions(None)),
                [
                    "Add note | notes",
                    "Find | notes",
                    "Add | Budget · work.example.test",
                    "Water | garden · g1-slug",
                ]
            );
            // Every word, in the action's name or the App's.
            assert_eq!(
                shown(it.actions(Some("GARD wat"))),
                ["Water | garden · g1-slug"]
            );
            assert_eq!(shown(it.actions(Some("add note"))), ["Add note | notes"]);
            assert_eq!(shown(it.apps(Some("work"))), Vec::<String>::new());
        });
    }

    #[test]
    fn what_became_of_a_saved_one_is_still_shown() {
        let home = list(&[("n", "Notes", &["Find"])]);
        with(&[(HOME, &home)], |it| {
            let action = |id: &str| {
                let id = ActionRef::parse(id).unwrap();
                shown(vec![it.action(id)]).remove(0)
            };
            assert_eq!(action(&format!("{HOME}#n#gone")), "gone | Notes");
            assert_eq!(
                action(&format!("{HOME}#x#find")),
                "find | home.example.test"
            );
            assert_eq!(
                action(&format!("{WORK}#n#find")),
                "find | work.example.test"
            );
        });
    }

    #[test]
    fn a_long_list_is_cut_until_the_user_searches() {
        let names: Vec<_> = (0..60)
            .map(|n| (format!("a{n}"), format!("App {n:02}")))
            .collect();
        let apps: Vec<(&str, &str, &[&str])> = names
            .iter()
            .map(|(id, name)| (&**id, &**name, &["One", "Two"][..]))
            .collect();
        let home = list(&apps);
        with(&[(HOME, &home)], |it| {
            assert_eq!((it.apps(None).len(), it.actions(None).len()), (50, 100));
            let all = (it.apps(Some("app")).len(), it.actions(Some("app")).len());
            assert_eq!(all, (60, 120));
        });
    }
}
