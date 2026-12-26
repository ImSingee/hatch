//! The Apps' items in the menu bar (`docs/platform-ui-host.md`, "The menu
//! bar"): which of them show, and what pressing them does. Hatch draws the
//! items of the instance on the screen, window or not; the application of
//! one App draws that App's while it runs signed in, and Hatch leaves it to
//! that one.

use super::{EngineId, Host, Reply, Role, Shell, State, error};
use crate::apps::OpenFailure;
use crate::apps::catalog;
use crate::contract::{MENU_BAR_CHANGED, MENU_BAR_GET, MENU_BAR_LOGIN, MENU_BAR_MINOR};
use crate::instance::StatusError;
use crate::links::{self, Link};
use crate::menu_bar::{
    Claims, Hidden, Item, ItemTag, LoginItems, MenuBarItem, Press, Row, RowItem, SHOWN, Whose, read,
};
use crate::store::Session;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, MutexGuard};
use std::time::Duration;

/// How long a change of the items waits for more of them: an App that writes
/// its item often is read this often.
pub(super) const SETTLE: Duration = Duration::from_millis(250);

/// The menu bar of a platform that has one.
pub struct MenuBar {
    /// Where the items the user hid are kept.
    pub hidden: PathBuf,
    /// In the application of one App: how it takes its App's item.
    pub claims: Option<Arc<dyn Claims>>,
    /// Where this copy of the app can open at login.
    pub login: Option<Arc<dyn LoginItems>>,
}

/// The Apps' items as an account of an instance had them last.
struct Known {
    origin: String,
    storage: String,
    user: String,
    items: Vec<Item>,
}

impl Known {
    fn whose(&self, app: &str) -> Whose {
        Whose {
            storage: self.storage.clone(),
            user: self.user.clone(),
            app: app.to_owned(),
        }
    }
}

struct Failed {
    /// Its row's.
    label: String,
    /// What the user can do about it, if anything.
    help: Option<String>,
}

#[derive(Default)]
pub(super) struct Bar {
    hidden: Hidden,
    known: Option<Known>,
    /// The instance does not answer: the items may be old.
    offline: bool,
    /// The action that failed last, by App.
    failed: HashMap<String, Failed>,
    /// The Apps whose own application draws their item.
    elsewhere: HashSet<String>,
    claimed: bool,
    /// What the shell draws.
    drawn: Vec<MenuBarItem>,
    /// What the settings page was last told to read.
    listed: Option<Vec<Value>>,
    /// Whether Hatch opens at login, as the page heard last.
    login: Option<Option<&'static str>>,
    /// [`SETTLE`], shorter in tests.
    pub(super) settle: Option<Duration>,
}

impl<S: Shell> Host<S> {
    /// Draws the Apps' items from now on: set once, before
    /// [`Self::launch`].
    pub fn serve_menu_bar(&self, menu_bar: MenuBar) {
        self.state().bar.hidden = Hidden::open(menu_bar.hidden.clone());
        let _ = self.menu_bar.set(menu_bar);
    }

    /// The native capabilities an App can use here.
    pub(super) fn offered(&self) -> &'static [&'static str] {
        match self.menu_bar.get() {
            Some(_) => &catalog::WITH_MENU_BAR,
            None => &[],
        }
    }

    /// Reads the items anew. Any failure but a refused session only marks
    /// them as old: also a 401 to this alone, once the instance said that the
    /// session lives.
    pub(super) async fn read_menu_bar(
        self: &Arc<Self>,
        engine: EngineId,
        session: &Session,
    ) -> Result<bool, StatusError> {
        let method = "AppService/ListMenuBarItems";
        let (origin, token) = (&session.origin, &session.token);
        let body = json!({});
        let answer = self.instances.unary(origin, token, method, &body);
        let items = match answer.await {
            Ok(answer) => read(&answer),
            Err(why) => match why.code.as_str() {
                "unauthenticated" => {
                    if let Some(check) = self.ask_session(origin, token) {
                        let _ = check.await;
                    }
                    let kept = self.state().store.session(origin);
                    if kept.is_none_or(|kept| kept.token != *token) {
                        return Err(StatusError::Unauthorized);
                    }
                    None
                }
                // An instance older than the menu bar.
                "unimplemented" | "not_found" => Some(vec![]),
                _ => {
                    log::warn!("hatch: the menu bar items were not read: {why}");
                    None
                }
            },
        };
        // One look at a time, until it is written: an application that
        // takes its item meanwhile is looked for after this.
        let _turn = self.look();
        let elsewhere = items
            .as_ref()
            .map(|items| self.drawn_elsewhere(origin, items));
        // Under the lock, as `deal` does: a sign-out that began before keeps
        // the items from showing, and one after it takes them away.
        let mut state = self.state();
        let runs = matches!(&state.engine, Some((id, Role::SignedIn { .. })) if *id == engine);
        let kept = state.store.session(origin);
        let held = kept.is_some_and(|kept| kept.token == *token);
        if !runs || !held || state.shown().as_deref() != Some(origin) {
            return Ok(true);
        }
        let answered = items.is_some();
        state.bar.offline = !answered;
        if let (Some(items), Some(elsewhere), Some(storage)) =
            (items, elsewhere, state.store.storage(origin))
        {
            let bar = &mut state.bar;
            bar.failed
                .retain(|app, _| items.iter().any(|item| item.app_id == *app));
            bar.elsewhere = elsewhere;
            bar.known = Some(Known {
                origin: origin.clone(),
                storage,
                user: session.user.id.clone(),
                items,
            });
        }
        self.show_menu_bar(&mut state);
        Ok(answered)
    }

    /// The connection that says when they change is lost, and did not come
    /// back at once.
    pub(super) fn menu_bar_offline(&self) {
        let mut state = self.state();
        if state.bar.known.is_some() && !state.bar.offline {
            state.bar.offline = true;
            self.show_menu_bar(&mut state);
        }
    }

    /// The user leaves `origin`: its items go at once.
    pub(super) fn forget_menu_bar(&self, state: &mut State, origin: &str) {
        if state
            .bar
            .known
            .take_if(|known| known.origin == origin)
            .is_some()
        {
            state.bar.failed.clear();
            state.bar.elsewhere.clear();
        }
        self.show_menu_bar(state);
    }

    /// Has the shell draw what shows now, if that changed.
    pub(super) fn show_menu_bar(&self, state: &mut State) {
        let Some(menu_bar) = self.menu_bar.get() else {
            return;
        };
        let shown = state.shown();
        let has_page = has_page(state);
        let hides = self.info.app.is_some() || has_page;
        let bar = &mut state.bar;
        let known = bar
            .known
            .as_ref()
            .filter(|known| shown.as_ref() == Some(&known.origin));
        let has_own = match (&self.info.app, known) {
            (Some(app), Some(known)) => known.items.iter().any(|item| item.app_id == app.id),
            _ => false,
        };
        // Its own before it draws, so that Hatch's goes first; and drawn no
        // more before Hatch draws it.
        let claims = menu_bar.claims.as_deref();
        let claimed = std::mem::replace(&mut bar.claimed, has_own);
        if let (Some(claims), true, false) = (claims, has_own, claimed) {
            claims.claim(true);
        }
        let drawn: Vec<MenuBarItem> = known
            .into_iter()
            .flat_map(|known| known.items.iter().map(move |item| (known, item)))
            .filter(|(known, item)| self.draws(bar, known, item))
            .take(SHOWN)
            .map(|(known, item)| bar.draw(known, item, hides))
            .collect();
        if drawn != bar.drawn {
            bar.drawn.clone_from(&drawn);
            self.shell.show_menu_bar(drawn);
        }
        if let (Some(claims), false, true) = (claims, has_own, claimed) {
            claims.claim(false);
        }
        let listed = shown.and_then(|origin| self.menu_bar_list(bar, &origin));
        if listed != bar.listed {
            bar.listed = listed;
            self.tell_page(state);
        }
    }

    /// Has the settings page, if the UI has one, read anew.
    fn tell_page(&self, state: &State) {
        if let (true, None, Some(engine)) = (has_page(state), &self.info.app, state.listening) {
            self.shell.send(engine, MENU_BAR_CHANGED, Value::Null);
        }
    }

    /// The user comes back, maybe from the system's settings, where they
    /// can change whether Hatch opens at login.
    pub(super) fn check_login_item(self: &Arc<Self>) {
        let login = self.menu_bar.get().and_then(|it| it.login.clone());
        let (Some(login), true) = (login, self.state().bar.login.is_some()) else {
            return;
        };
        let host = self.clone();
        self.runtime.spawn_blocking(move || {
            let now = login.get().ok().map(|state| state.as_str());
            let mut state = host.state();
            if state.bar.login.replace(now) != Some(now) {
                host.tell_page(&state);
            }
        });
    }

    /// Whether this process is the one that draws `item`, and the user wants
    /// it.
    fn draws(&self, bar: &Bar, known: &Known, item: &Item) -> bool {
        self.has(item)
            && !bar.elsewhere.contains(&item.app_id)
            && !bar.hidden.has(&known.whose(&item.app_id))
    }

    /// Whether `item` is one this process may draw at all.
    fn has(&self, item: &Item) -> bool {
        self.info
            .app
            .as_ref()
            .is_none_or(|app| app.id == item.app_id)
    }

    /// Taken before a look at who draws the items, and held until what it
    /// found is written: a later look has the later answer.
    fn look(&self) -> MutexGuard<'_, ()> {
        self.looking.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The Apps of `items` whose own application draws their item now.
    fn drawn_elsewhere(&self, origin: &str, items: &[Item]) -> HashSet<String> {
        let Some(applications) = self.applications.get() else {
            return HashSet::new();
        };
        let apps = items.iter().map(|item| &item.app_id);
        apps.filter(|app| applications.has_menu_bar_item(origin, app))
            .cloned()
            .collect()
    }

    /// An application of one App took its item, left it, started or ended.
    /// Any thread.
    pub fn applications_changed(self: &Arc<Self>) {
        let host = self.clone();
        self.runtime.spawn_blocking(move || {
            // Before the items are read: a list may be on its way in.
            let _turn = host.look();
            let (origin, items) = {
                let state = host.state();
                let Some(known) = &state.bar.known else {
                    return;
                };
                (known.origin.clone(), known.items.clone())
            };
            let elsewhere = host.drawn_elsewhere(&origin, &items);
            let mut state = host.state();
            if state
                .bar
                .known
                .as_ref()
                .is_some_and(|known| known.origin == origin)
            {
                state.bar.elsewhere = elsewhere;
                host.show_menu_bar(&mut state);
            }
        });
    }

    /// The user pressed a row of the item `tag` names. Any thread.
    pub fn menu_bar_pressed(self: &Arc<Self>, tag: &ItemTag, press: Press) {
        let app = &tag.app_id;
        let (engine, slug, name) = {
            let mut state = self.state();
            // The menu may have stood open while the item went.
            let shown = state.shown();
            let (Some((engine, _)), true) =
                (state.engine.clone(), shown.as_ref() == Some(&tag.origin))
            else {
                return;
            };
            let known = state.bar.known.as_ref();
            let Some(item) = known.and_then(|it| it.items.iter().find(|it| it.app_id == *app))
            else {
                return;
            };
            let (slug, name) = (item.slug.clone(), item.name.clone());
            if state.bar.failed.remove(app).is_some() {
                self.show_menu_bar(&mut state);
            }
            (engine, slug, name)
        };
        match press {
            Press::Hide => self.set_menu_bar_item(app, false),
            Press::Route(route) => {
                self.shell.come_forward();
                self.open_link_from(app_link(&tag.origin, &slug, &route), false);
            }
            Press::Action { id, label } => {
                let host = self.clone();
                let ItemTag { origin, app_id } = tag.clone();
                self.runtime.spawn(async move {
                    let sessions = {
                        let Some(apps) = host.apps.get() else { return };
                        let mut state = host.state();
                        host.sessions_for(&mut state, apps, engine, &origin)
                    };
                    let result = match sessions {
                        Some(sessions) => sessions.act(&app_id, &id).await,
                        None => Err(OpenFailure::signed_out()),
                    };
                    let Err(why) = result else { return };
                    log::warn!("hatch: an action of App {app_id}'s menu bar item failed: {why}");
                    let mut state = host.state();
                    let known = state.bar.known.as_ref();
                    if known.is_some_and(|it| it.origin == origin) {
                        // In its own application the App runs until that quits.
                        let way = match host.info.app {
                            Some(_) => "quit",
                            None => "close",
                        };
                        let help = (why.code == OpenFailure::OPENED_BEFORE)
                            .then(|| format!("{way} {name} and open it again"));
                        let failed = Failed { label, help };
                        state.bar.failed.insert(app_id, failed);
                        host.show_menu_bar(&mut state);
                    }
                });
            }
        }
    }

    /// Shows or hides the item of App `app` on this computer. Any thread.
    pub fn set_menu_bar_item(&self, app: &str, shown: bool) {
        let mut state = self.state();
        let Some(known) = &state.bar.known else {
            return;
        };
        let whose = known.whose(app);
        state.bar.hidden.set(whose, !shown);
        self.show_menu_bar(&mut state);
    }

    /// In the application of one App: whether its item shows; `None` while
    /// the App has none.
    pub fn own_menu_bar_item(&self) -> Option<bool> {
        let app = self.info.app.as_ref()?;
        let state = self.state();
        let known = state.bar.known.as_ref()?;
        let item = known.items.iter().find(|item| item.app_id == app.id)?;
        Some(!state.bar.hidden.has(&known.whose(&item.app_id)))
    }

    /// The `menuBar.*` calls of the signed-in engine; each answers what the
    /// settings page shows.
    pub(super) fn menu_bar_call(
        self: &Arc<Self>,
        name: &str,
        origin: &str,
        data: &Value,
        reply: Reply,
    ) {
        let Some(login) = self.menu_bar.get().map(|it| it.login.clone()) else {
            reply(Err(format!("{name} is not handled here")));
            return;
        };
        let mut opens = None;
        match name {
            MENU_BAR_GET => {}
            MENU_BAR_LOGIN => match (data.get("open").and_then(Value::as_bool), &login) {
                (Some(open), Some(_)) => opens = Some(open),
                (Some(_), None) => {
                    let why = "This copy of Hatch cannot open at login.";
                    return reply(Ok(error("not_offered", why)));
                }
                (None, _) => return reply(Err(format!("{name} needs {{ open }}"))),
            },
            _ => {
                let app = data.get("appId").and_then(Value::as_str);
                let (Some(app), Some(shown)) = (app, data.get("shown").and_then(Value::as_bool))
                else {
                    return reply(Err(format!("{name} needs {{ appId, shown }}")));
                };
                self.set_menu_bar_item(app, shown);
            }
        }
        let items = self.menu_bar_list(&self.state().bar, origin);
        let host = self.clone();
        // The system's list is another process's, which may take its time.
        self.runtime.spawn_blocking(move || {
            let state = login.as_deref().map(|login| match opens {
                Some(opens) => login.set(opens),
                None => login.get(),
            });
            reply(Ok(match state {
                Some(Err(why)) if opens.is_some() => {
                    log::warn!("hatch: opening at login was not changed: {why}");
                    error("failed", &why)
                }
                state => {
                    let login = state.and_then(Result::ok).map(|state| state.as_str());
                    host.state().bar.login = Some(login);
                    json!({ "items": items, "openAtLogin": login })
                }
            }));
        });
    }

    /// The `items` of what the calls answer; `None` until the instance named
    /// them.
    fn menu_bar_list(&self, bar: &Bar, origin: &str) -> Option<Vec<Value>> {
        let known = bar.known.as_ref().filter(|known| known.origin == origin)?;
        let mut room = SHOWN;
        let list = known
            .items
            .iter()
            .filter(|item| self.has(item))
            .map(|item| {
                let drawn = self.draws(bar, known, item);
                let fits = !drawn || room > 0;
                if drawn && fits {
                    room -= 1;
                }
                json!({
                    "appId": item.app_id,
                    "name": item.name,
                    "shown": !bar.hidden.has(&known.whose(&item.app_id)),
                    "fits": fits,
                    "elsewhere": bar.elsewhere.contains(&item.app_id),
                })
            });
        Some(list.collect())
    }
}

/// Whether the UI has the page that shows an item again.
fn has_page(state: &State) -> bool {
    state
        .ui_minor
        .is_some_and(|minor| minor >= u64::from(MENU_BAR_MINOR))
}

impl Bar {
    /// The instance under `storage` was removed: a later one hides nothing.
    pub(super) fn forget(&mut self, storage: &str) {
        self.hidden.forget(storage);
    }

    fn draw(&self, known: &Known, item: &Item, hides: bool) -> MenuBarItem {
        let mut menu = item.rows.clone();
        if !menu.is_empty() {
            menu.push(Row::Divider);
        }
        if self.offline {
            menu.push(RowItem::text("Not connected".into()));
        }
        if let Some(Failed { label, help }) = self.failed.get(&item.app_id) {
            let help = help
                .as_ref()
                .map_or(String::new(), |help| format!(": {help}"));
            menu.push(RowItem::text(format!("“{label}” failed{help}")));
        }
        menu.push(RowItem::button(
            format!("Open {}", item.name),
            Press::Route(item.route.clone()),
        ));
        if hides {
            menu.push(RowItem::button("Hide from Menu Bar".into(), Press::Hide));
        }
        MenuBarItem {
            tag: ItemTag {
                origin: known.origin.clone(),
                app_id: item.app_id.clone(),
            },
            place: format!("{}-{}", known.storage, item.app_id),
            name: item.name.clone(),
            icon: item.icon,
            text: item.text.clone(),
            menu,
            hides,
        }
    }
}

/// The App `slug` of `origin` at `route`; at its home where no link can
/// carry the route.
fn app_link(origin: &str, slug: &str, route: &str) -> Link {
    let home = format!("/app/{slug}");
    let path = match route {
        "" => home.clone(),
        route => format!("{home}#{route}"),
    };
    links::parse(&links::write(origin, &path)).unwrap_or(Link {
        instance: Some(origin.to_owned()),
        path: home,
    })
}
