//! The Apps' actions in the system's Shortcuts (`docs/app-actions.md`): what
//! the user picks from, a run, and Open App. There is one list per account,
//! kept with what its Apps save. The rules are the iOS client's
//! (`AppActionCenter.swift`).

use super::menu_bar::app_link;
use super::{Host, Shell, State};
use crate::apps::app_actions::choices::{Account, Choices, Item};
use crate::apps::app_actions::outcome::{self, Failure, Named};
use crate::apps::app_actions::{ActionRef, App, AppRef, Fields, Input, Kind, List, Locale, Offer};
use crate::apps::catalog::APP_ACTS;
use crate::apps::data as app_data;
use crate::apps::sessions::{ACTION_DEADLINE, Act, Why};
use crate::instance::RpcError;
use crate::store::Session;
use crate::tongue::Tongue;
use crate::trust::write_whole;
use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::watch;
use tokio::time::{timeout, timeout_at};

/// A list read this recently is not read again as the user comes back or
/// picks from it.
const GAP: Duration = Duration::from_secs(30);
/// The longest the user waits for the lists as they pick from them.
const PATIENCE: Duration = Duration::from_secs(3);
/// How long the instance has to say what one App offers, or how it is
/// opened, where this device cannot do without.
const ANSWER: Duration = Duration::from_secs(10);
/// How long it has for all its Apps'.
const LISTING: Duration = Duration::from_secs(30);
const PAGES: usize = 50;
/// Told of a change, the system asks for everything within so long.
const ECHO: Duration = Duration::from_secs(10);
/// How wide Shortcuts gets the icons, in pixels, how large, and how long each
/// has.
const ICON_SIZE: u32 = 128;
const MAX_ICON: usize = 512 * 1024;
const ICON: Duration = Duration::from_secs(15);
const PNG: &[u8] = b"\x89PNG\r\n\x1a\n";

/// The lists read or changed in this run, and the reads of them.
#[derive(Default)]
pub(super) struct Lists {
    /// By instance and user.
    kept: HashMap<(String, String), List>,
    /// Those the disk did not take: the next read writes them.
    unsaved: HashSet<(String, String)>,
    /// The last read, by instance.
    reads: HashMap<String, Reading>,
    /// The last read of the icons, by instance.
    icons: HashMap<String, Reading>,
    /// When the system was last told that something changed.
    told: Option<Instant>,
    /// [`ACTION_DEADLINE`], shorter in tests.
    pub deadline: Option<Duration>,
}

#[cfg(test)]
impl Lists {
    /// As if this run had read none.
    pub fn forget_reads(&mut self) {
        self.reads.clear();
        self.told = None;
    }

    /// As if the last read was a while ago.
    pub fn age_reads(&mut self) {
        for read in self.reads.values_mut() {
            read.begun = read.begun.checked_sub(GAP).unwrap();
        }
    }

    /// As if the system was told of the last change a while ago.
    pub fn age_word(&mut self) {
        self.told = None;
    }
}

struct Reading {
    /// The session it was begun with.
    token: String,
    begun: Instant,
    /// Something changed since it began: another one follows.
    again: bool,
    /// Closed once it is done.
    done: watch::Receiver<()>,
}

impl Reading {
    fn is_under_way(&self) -> bool {
        self.done.has_changed().is_ok()
    }
}

/// What a run comes to, short of a failure.
#[derive(Debug, Clone, PartialEq)]
pub enum Ran {
    Done {
        /// Shown and spoken.
        dialog: String,
        /// The result of the shortcut's step.
        value: String,
    },
    /// The App did not start: the user has to say these first. The caller
    /// asks, and runs the action again with the answers, for `user`.
    Asks { user: String, inputs: Vec<Input> },
}

/// Why an action or an App did not do what the user asked for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Unmet {
    pub failure: Failure,
    /// For the user, in the device's language.
    pub words: String,
}

impl<S: Shell> Host<S> {
    /// Offers the Apps' actions to the system from now on: set once, before
    /// [`Self::launch`]. An App may declare them only where this is.
    pub fn serve_app_actions(&self, locale: Arc<dyn Locale>) {
        if self.info.app.is_none() {
            let _ = self.locale.set(locale);
        }
    }

    // ---- What the user picks from ----

    /// The Apps opened last, or those whose name has `text`, as this device
    /// knows them.
    pub fn shortcut_apps(&self, text: Option<&str>) -> Vec<Item<AppRef>> {
        self.choose(&[], |it| it.apps(text)).unwrap_or_default()
    }

    /// [`Self::shortcut_apps`], of actions.
    pub fn shortcut_actions(&self, text: Option<&str>) -> Vec<Item<ActionRef>> {
        self.choose(&[], |it| it.actions(text)).unwrap_or_default()
    }

    /// One for each id, whatever became of it: a saved shortcut then runs,
    /// and says what is wrong.
    pub fn shortcut_apps_of(&self, ids: &[AppRef]) -> Vec<Item<AppRef>> {
        let of: Vec<_> = ids.iter().collect();
        let items = self.choose(&of, |it| ids.iter().cloned().map(|id| it.app(id)).collect());
        items.unwrap_or_default()
    }

    /// [`Self::shortcut_apps_of`], of actions.
    pub fn shortcut_actions_of(&self, ids: &[ActionRef]) -> Vec<Item<ActionRef>> {
        let of: Vec<_> = ids.iter().map(|id| &id.app).collect();
        let items = self.choose(&of, |it| {
            ids.iter().cloned().map(|id| it.action(id)).collect()
        });
        items.unwrap_or_default()
    }

    /// What the action's choice may be.
    pub fn shortcut_options(&self, id: &ActionRef) -> Vec<String> {
        let options = self.choose(&[&id.app], |it| {
            let mut inputs = it.declared(id)?.inputs.iter();
            let choice = inputs.find(|it| it.kind == Kind::Choice)?;
            Some(choice.options.clone())
        });
        options.flatten().unwrap_or_default()
    }

    /// The App's icon, a PNG on this device.
    pub fn shortcut_icon(&self, app: &AppRef) -> Option<PathBuf> {
        let mut state = self.state();
        let list = self.known_list(&mut state, &app.origin)?;
        if !list.icons.contains_key(&app.app_id) {
            return None;
        }
        let user = state.store.account(&app.origin)?.to_owned();
        let list = self.list_file(&state, &app.origin, &user)?;
        Some(icon_file(&list, &app.app_id))
    }

    /// Reads what the user is about to pick from, unless that was just done,
    /// with the icons. They pick from what is there when it takes too long.
    ///
    /// It reads the session of every instance, for which the Keychain may ask
    /// the user. So only those this run has read already when it may be the
    /// system that asks, for having been told of a change.
    pub async fn renew_shortcuts(self: &Arc<Self>) {
        let origins = {
            let state = self.state();
            let mut origins = self.signed_in(&state);
            let told = state.actions.told;
            if told.is_some_and(|at| at.elapsed() < ECHO) {
                origins.retain(|origin| state.store.has_read_session(origin));
            }
            origins
        };
        let reads: Vec<_> = origins
            .into_iter()
            .map(|origin| {
                let host = self.clone();
                // On its own: it goes on when the user waits no longer.
                self.runtime.spawn(async move {
                    if let Ok(session) = host.session_now(&origin).await {
                        let mut read = host.read_list(&session, false);
                        let _ = read.changed().await;
                        let icons = host
                            .state()
                            .actions
                            .icons
                            .get(&origin)
                            .map(|it| it.done.clone());
                        if let Some(mut icons) = icons {
                            let _ = icons.changed().await;
                        }
                    }
                })
            })
            .collect();
        let all = async {
            for read in reads {
                let _ = read.await;
            }
        };
        let _ = timeout(PATIENCE, all).await;
    }

    fn signed_in(&self, state: &State) -> Vec<String> {
        let mut saved = state.store.list();
        saved.retain(|it| it.user.is_some() && state.signing_out.as_ref() != Some(&it.origin));
        saved.into_iter().map(|it| it.origin).collect()
    }

    /// Looks at the lists of the signed-in instances, and of those `ids` name
    /// whose session ended: their lists are still here.
    fn choose<T>(&self, ids: &[&AppRef], look: impl FnOnce(&Choices<'_>) -> T) -> Option<T> {
        let locale = &**self.locale.get()?;
        let mut state = self.state();
        let mut origins = self.signed_in(&state);
        for id in ids {
            if !origins.contains(&id.origin) {
                origins.push(id.origin.clone());
            }
        }
        origins.retain(|origin| self.known_list(&mut state, origin).is_some());
        let accounts = origins.iter().filter_map(|origin| {
            let user = state.store.account(origin)?.to_owned();
            let list = state.actions.kept.get(&(origin.clone(), user))?;
            Some(Account::new(origin, list))
        });
        Some(look(&Choices {
            accounts: accounts.collect(),
            locale,
        }))
    }

    fn shortcut_name(&self, app: &AppRef) -> Option<String> {
        self.choose(&[app], |it| it.name(app).map(str::to_owned))?
    }

    // ---- The lists ----

    fn list_file(&self, state: &State, origin: &str, user: &str) -> Option<PathBuf> {
        let storage = state.store.app_storage(origin)?;
        let account = app_data::account_dir(&self.apps.get()?.data, &storage, user);
        Some(account.join(List::FILE))
    }

    /// The list of `origin`'s account, its session ended or not; `None` once
    /// the user signs out there.
    fn known_list<'a>(&self, state: &'a mut State, origin: &str) -> Option<&'a mut List> {
        if state.signing_out.as_deref() == Some(origin) {
            return None;
        }
        let user = state.store.account(origin)?.to_owned();
        let file = self.list_file(state, origin, &user)?;
        let kept = state.actions.kept.entry((origin.to_owned(), user));
        Some(kept.or_insert_with(|| {
            let kept = std::fs::read(file).ok();
            kept.and_then(|it| serde_json::from_slice(&it).ok())
                .unwrap_or_default()
        }))
    }

    /// Whether `session` is still that of its instance.
    fn holds(&self, state: &mut State, session: &Session) -> bool {
        let origin = &session.origin;
        // Unread it is another one, and reading it may wait on the user.
        state.signing_out.as_ref() != Some(origin)
            && state.store.has_read_session(origin)
            && state.store.session(origin).as_ref() == Some(session)
    }

    /// Changes the account's list, under the session that says so: a
    /// sign-out takes its file away, and nothing brings it back.
    fn keep_list(&self, session: &Session, change: impl FnOnce(&mut List)) {
        let mut state = self.state();
        if !self.holds(&mut state, session) {
            return;
        }
        let file = self.list_file(&state, &session.origin, &session.user.id);
        let list = self.known_list(&mut state, &session.origin);
        let (Some(file), Some(list)) = (file, list) else {
            return;
        };
        let before = list.clone();
        change(list);
        let changed = *list != before;
        let document = serde_json::to_vec(list).expect("a list is JSON");
        if changed {
            self.tell_shortcuts(&mut state);
        }
        let unsaved = &mut state.actions.unsaved;
        let account = (session.origin.clone(), session.user.id.clone());
        if !changed && !unsaved.contains(&account) {
            return;
        }
        if let Err(why) = write_whole(&file, &document) {
            log::warn!("hatch: what the Apps offer Shortcuts was not kept: {why}");
            unsaved.insert(account);
        } else {
            unsaved.remove(&account);
        }
    }

    fn tell_shortcuts(&self, state: &mut State) {
        if self.locale.get().is_some() {
            state.actions.told = Some(Instant::now());
            self.shell.shortcuts_changed();
        }
    }

    /// The user leaves `origin`.
    pub(super) fn forget_app_actions(&self, state: &mut State, origin: &str) {
        self.tell_shortcuts(state);
        state.actions.kept.retain(|(of, _), _| of != origin);
        state.actions.unsaved.retain(|(of, _)| of != origin);
        state.actions.reads.remove(origin);
        state.actions.icons.remove(origin);
    }

    /// The user opened App `app_id`.
    pub(super) fn app_was_opened(&self, origin: &str, app_id: &str) {
        if self.locale.get().is_none() {
            return;
        }
        let session = {
            let mut state = self.state();
            if !state.store.has_read_session(origin) {
                return;
            }
            state.store.session(origin)
        };
        if let Some(session) = session {
            self.keep_list(&session, |list| {
                list.opened.insert(app_id.to_owned(), super::now_ms());
            });
        }
    }

    /// The user comes back: reads the lists under the sessions this run has
    /// read already. The others' would each ask the user for the Keychain.
    pub(super) fn look_for_app_actions(self: &Arc<Self>) {
        if self.locale.get().is_none() {
            return;
        }
        let sessions: Vec<_> = {
            let mut state = self.state();
            let mut origins = self.signed_in(&state);
            origins.retain(|origin| state.store.has_read_session(origin));
            let store = &mut state.store;
            origins.iter().filter_map(|it| store.session(it)).collect()
        };
        for session in sessions {
            self.read_list(&session, false);
        }
    }

    /// The instance says that its Apps changed.
    pub(super) fn app_actions_changed(self: &Arc<Self>, session: &Session) {
        if self.locale.get().is_some() {
            self.read_list(session, true);
        }
    }

    /// Reads what the instance's Apps offer now, unless that was just done,
    /// or is under way: that one is waited for. `again`: they changed.
    fn read_list(self: &Arc<Self>, session: &Session, again: bool) -> watch::Receiver<()> {
        let mut state = self.state();
        let last = state.actions.reads.get_mut(&session.origin);
        if let Some(last) = last.filter(|it| it.token == session.token) {
            let under_way = last.is_under_way();
            last.again |= again && under_way;
            if under_way || (!again && last.begun.elapsed() < GAP) {
                return last.done.clone();
            }
        }
        let (open, done) = watch::channel(());
        let reading = Reading {
            token: session.token.clone(),
            begun: Instant::now(),
            again: false,
            done: done.clone(),
        };
        let reads = &mut state.actions.reads;
        // What was offered under the session before is offered again, also
        // where the list is the same.
        let before = reads.insert(session.origin.clone(), reading);
        let mut first = before.is_none_or(|it| it.token != session.token);
        drop(state);
        let (host, session) = (self.clone(), session.clone());
        self.runtime.spawn(async move {
            loop {
                let read = host.read_list_once(&session).await;
                if read {
                    host.read_icons(&session);
                }
                let mut state = host.state();
                if read && std::mem::take(&mut first) {
                    host.tell_shortcuts(&mut state);
                }
                let reads = &mut state.actions.reads;
                let own = reads.get_mut(&session.origin);
                if let Some(own) = own.filter(|it| it.token == session.token) {
                    if std::mem::take(&mut own.again) {
                        own.begun = Instant::now();
                        continue;
                    }
                    if !read {
                        // The next one who asks may have more luck.
                        reads.remove(&session.origin);
                    }
                }
                // Under the lock: nobody waits for more of it from here on.
                drop(open);
                return;
            }
        });
        done
    }

    /// An instance that does not answer for all its Apps changes nothing.
    async fn read_list_once(self: &Arc<Self>, session: &Session) -> bool {
        let both = async { tokio::try_join!(self.openable(session), self.offers(session, None)) };
        match timeout(LISTING, both).await {
            Ok(Ok((apps, offers))) => {
                self.keep_list(session, |list| list.renew(apps, offers));
                true
            }
            Ok(Err(why)) => {
                if is_refused(&why) {
                    self.refused(session).await;
                } else {
                    log::warn!("hatch: what the Apps offer Shortcuts was not read: {why}");
                }
                false
            }
            Err(_) => false,
        }
    }

    /// Reads the icons the list names. That can take minutes, so nothing that
    /// reads a list waits for it; icons under way are finished first.
    fn read_icons(self: &Arc<Self>, session: &Session) {
        let mut state = self.state();
        let icons = &mut state.actions.icons;
        let last = icons.get_mut(&session.origin);
        if let Some(last) = last.filter(|it| it.token == session.token && it.is_under_way()) {
            last.again = true;
            return;
        }
        let (open, done) = watch::channel(());
        let reading = Reading {
            token: session.token.clone(),
            begun: Instant::now(),
            again: false,
            done,
        };
        icons.insert(session.origin.clone(), reading);
        drop(state);
        let (host, session) = (self.clone(), session.clone());
        self.runtime.spawn(async move {
            loop {
                host.read_icons_once(&session).await;
                let mut state = host.state();
                let own = state.actions.icons.get_mut(&session.origin);
                let own = own.filter(|it| it.token == session.token);
                if own.is_none_or(|it| !std::mem::take(&mut it.again)) {
                    // Under the lock, as in `read_list`.
                    drop(open);
                    return;
                }
            }
        });
    }

    async fn read_icons_once(&self, session: &Session) {
        let Session { origin, token, .. } = session;
        let (due, list) = {
            let mut state = self.state();
            if !self.holds(&mut state, session) {
                return;
            }
            let file = self.list_file(&state, origin, &session.user.id);
            let list = self.known_list(&mut state, origin);
            let (Some(file), Some(list)) = (file, list) else {
                return;
            };
            (list.icons_due(), file)
        };
        for id in due.gone {
            self.keep_list(session, |kept| {
                let _ = std::fs::remove_file(icon_file(&list, &id));
                kept.icons.remove(&id);
            });
        }
        for (id, path) in due.read {
            if !self.holds(&mut self.state(), session) {
                return;
            }
            let png = self.instances.app_icon(origin, token, &path, ICON_SIZE);
            let Ok(Ok(png)) = timeout(ICON, png).await else {
                continue;
            };
            if png.len() > MAX_ICON || !png.starts_with(PNG) {
                continue;
            }
            // It is written only while the session is there.
            self.keep_list(session, |kept| {
                match write_whole(&icon_file(&list, &id), &png) {
                    Ok(()) => drop(kept.icons.insert(id, path)),
                    Err(why) => log::warn!("hatch: the icon of an App was not kept: {why}"),
                }
            });
        }
    }

    /// The Apps that open.
    async fn openable(&self, session: &Session) -> Result<Vec<App>, RpcError> {
        let Session { origin, token, .. } = session;
        let (method, all) = ("AppService/ListApps", json!({}));
        let answer = self.instances.unary(origin, token, method, &all).await?;
        let apps = answer["resources"].as_array().into_iter().flatten();
        Ok(apps.filter_map(App::read).collect())
    }

    /// The actions of every App that offers some, or of App `only`.
    async fn offers(&self, session: &Session, only: Option<&str>) -> Result<Vec<Offer>, RpcError> {
        let Session { origin, token, .. } = session;
        let mut body = Map::from_iter([("limit".to_owned(), json!(100))]);
        if let Some(only) = only {
            body.insert("id".into(), only.into());
        }
        let mut offers = Vec::new();
        for _ in 0..PAGES {
            let method = "AppService/ListAppActions";
            let page = Value::Object(body.clone());
            let answer = self.instances.unary(origin, token, method, &page).await?;
            let apps = answer["apps"].as_array().into_iter().flatten();
            offers.extend(apps.filter_map(Offer::read));
            match answer["nextCursor"].as_str() {
                Some(next) if !next.is_empty() => body.insert("cursor".into(), next.into()),
                _ => return Ok(offers),
            };
        }
        let endless = "the instance lists its Apps' actions without an end";
        Err(RpcError::unavailable(endless))
    }

    // ---- The session ----

    /// The session of `origin`, read from the credential store if this run
    /// has not yet. What the user answers the Keychain is kept, also when the
    /// caller waits no longer.
    async fn session_now(self: &Arc<Self>, origin: &str) -> Result<Session, Failure> {
        let read = self.state().store.session_read(origin);
        let mut locked = false;
        if let Some(read) = read {
            let host = self.clone();
            let reads = self.runtime.spawn_blocking(move || {
                let done = read.run();
                let refused = done.is_refused();
                host.state().store.keep_session_read(done);
                refused
            });
            locked = reads.await.map_err(|_| Failure::CouldNot)?;
        }
        let mut state = self.state();
        if state.signing_out.as_deref() != Some(origin) && state.store.has_read_session(origin) {
            return state.store.session(origin).ok_or(Failure::SignedOut);
        }
        Err(match self.no_session(&state, origin) {
            Failure::SignedOut if locked => Failure::Locked,
            failure => failure,
        })
    }

    /// Why there is no session of `origin`.
    fn no_session(&self, state: &State, origin: &str) -> Failure {
        let expired = state.store.listed(origin).is_some_and(|it| it.expired);
        match expired {
            true => Failure::Expired,
            false => Failure::SignedOut,
        }
    }

    /// `failure`, unless the session ended meanwhile, by a sign-out or as
    /// the instance refused it: then that.
    fn or_no_session(&self, session: &Session, failure: Failure) -> Failure {
        let mut state = self.state();
        match self.holds(&mut state, session) {
            true => failure,
            false => self.no_session(&state, &session.origin),
        }
    }

    /// A call was refused `session`: what that means once the instance said
    /// whether it lives.
    async fn refused(self: &Arc<Self>, session: &Session) -> Failure {
        let _ = timeout(ANSWER, async {
            self.ask_session(&session.origin, &session.token);
            loop {
                let said = self.asked.notified();
                tokio::pin!(said);
                said.as_mut().enable();
                if !self.state().asking.contains(&session.token) {
                    return;
                }
                said.await;
            }
        })
        .await;
        self.or_no_session(session, Failure::Unreachable)
    }

    /// Why a call of the instance's failed.
    async fn failure_of(self: &Arc<Self>, session: &Session, why: Option<RpcError>) -> Failure {
        let failure = match why {
            Some(why) if is_refused(&why) => return self.refused(session).await,
            // A proxy's answer is no word on the App.
            Some(why) if why.from_instance => {
                let gone = ["not_found", "permission_denied"].contains(&why.code.as_str());
                if gone || why.public_code.as_deref() == Some("APP_ARCHIVED") {
                    Failure::Gone
                } else {
                    Failure::CouldNot
                }
            }
            _ => Failure::Unreachable,
        };
        self.or_no_session(session, failure)
    }

    // ---- A run ----

    fn unmet(&self, failure: Failure, app: &AppRef, name: Option<&str>) -> Unmet {
        let named = Named {
            app: name,
            host: app.host(),
        };
        let words = failure.words(self.device_tongue(), named);
        Unmet { failure, words }
    }

    fn device_tongue(&self) -> Tongue {
        Tongue::of_device(&self.shell.languages())
    }

    /// Runs the action with what the user or an earlier step gave. `user`:
    /// whom [`Ran::Asks`] was for, when these are the answers to it.
    pub async fn run_shortcut(
        self: &Arc<Self>,
        id: &ActionRef,
        fields: &Fields,
        user: Option<&str>,
    ) -> Result<Ran, Unmet> {
        // From before the instance is asked: an App that is gone is on no
        // list after it.
        let mut name = self.shortcut_name(&id.app);
        let ran = self.run_until_done(id, fields, user, &mut name).await;
        ran.map_err(|failure| {
            log::warn!("hatch: the action {id} did not run: {failure:?}");
            self.unmet(failure, &id.app, name.as_deref())
        })
    }

    async fn run_until_done(
        self: &Arc<Self>,
        id: &ActionRef,
        fields: &Fields,
        user: Option<&str>,
        name: &mut Option<String>,
    ) -> Result<Ran, Failure> {
        let locale = self.locale.get().ok_or(Failure::CouldNot)?;
        let deadline = self.state().actions.deadline.unwrap_or(ACTION_DEADLINE);
        let until = tokio::time::Instant::now() + deadline;
        let mut user = user.map(str::to_owned);
        loop {
            let session = timeout_at(until, self.session_now(&id.app.origin)).await;
            let session = session.map_err(|_| Failure::TooLong)??;
            // Not for somebody else than it was asked for.
            if *user.get_or_insert_with(|| session.user.id.clone()) != session.user.id {
                return Err(Failure::SignedOut);
            }
            let offer = timeout_at(until, self.offer_now(&id.app, &session)).await;
            let offer = offer.map_err(|_| Failure::TooLong)??;
            if !self.holds(&mut self.state(), &session) {
                continue;
            }
            if let Some(offer) = &offer {
                *name = Some(offer.name.clone());
            }
            let actions = offer.into_iter().flat_map(|it| it.actions);
            let action = actions.into_iter().find(|it| it.name == id.name);
            let action = action.ok_or(Failure::Gone)?;
            let filled = action.fill(fields, &locale.now(), &**locale);
            if !filled.ask.is_empty() {
                return Ok(Ran::Asks {
                    user: session.user.id,
                    inputs: filled.ask,
                });
            }
            let sessions = self.account_sessions(&id.app.origin);
            // Those of the session the action was read with.
            let Some(sessions) = sessions.filter(|it| it.account().token == session.token) else {
                if self.holds(&mut self.state(), &session) {
                    return Err(Failure::CouldNot);
                }
                continue;
            };
            let asked = Map::from_iter([
                ("name".to_owned(), id.name.as_str().into()),
                ("values".to_owned(), filled.values.into()),
                ("source".to_owned(), "shortcuts".into()),
            ]);
            let act = Act {
                acts: &APP_ACTS,
                action: asked,
            };
            let time = tokio::time::sleep_until(until);
            let acted = match sessions.run_action(&id.app.app_id, act, time).await {
                Ok(acted) => acted,
                Err(unacted) => {
                    log::warn!("hatch: the App gave no answer: {}", unacted.failure);
                    return Err(match unacted.why {
                        Why::Late => Failure::TooLong,
                        Why::Refused => timeout_at(until, self.refused(&session))
                            .await
                            .unwrap_or(Failure::TooLong),
                        Why::Gone => Failure::Gone,
                        Why::OpenedBefore => Failure::Reopen,
                        Why::Unreachable => self.or_no_session(&session, Failure::Unreachable),
                        Why::Ended | Why::Unfinished => {
                            self.or_no_session(&session, Failure::CouldNot)
                        }
                    });
                }
            };
            let done = outcome::read(&acted.answer, acted.open)?;
            let tongue = self.device_tongue();
            let say = done.say.as_deref();
            return Ok(Ran::Done {
                dialog: outcome::dialog(say, &action.title, &filled.unused, tongue),
                value: done.value,
            });
        }
    }

    /// What the App offers now; `None` when that is nothing. What the user
    /// picks from follows at once.
    async fn offer_now(
        self: &Arc<Self>,
        app: &AppRef,
        session: &Session,
    ) -> Result<Option<Offer>, Failure> {
        let offers = match timeout(ANSWER, self.offers(session, Some(&app.app_id))).await {
            Ok(Ok(offers)) => offers,
            Ok(Err(why)) => return Err(self.failure_of(session, Some(why)).await),
            Err(_) => return Err(self.failure_of(session, None).await),
        };
        let offer = offers.into_iter().find(|it| it.app_id == app.app_id);
        self.keep_list(session, |list| list.renew_offer(&app.app_id, offer.clone()));
        Ok(offer)
    }

    // ---- Open App ----

    /// Opens the App in Hatch's window, on its instance. Done once Hatch has
    /// the link, as on iOS: not a word that the App opened.
    pub async fn open_shortcut(self: &Arc<Self>, app: &AppRef) -> Result<(), Unmet> {
        let name = self.shortcut_name(app);
        // Before the session is read: the Keychain may ask once Hatch shows.
        self.shell.come_forward();
        let _ = timeout(PATIENCE, self.appeared()).await;
        match self.slug_now(app).await {
            Ok(slug) => {
                self.open_link_from(app_link(&app.origin, &slug, ""), false);
                Ok(())
            }
            Err(failure) => Err(self.unmet(failure, app, name.as_deref())),
        }
    }

    /// The App's slug. The instance says it, as another App may have the one
    /// it had; where it does not answer soon, the kept one has to do.
    async fn slug_now(self: &Arc<Self>, app: &AppRef) -> Result<String, Failure> {
        let session = self.session_now(&app.origin).await?;
        let kept = {
            let mut state = self.state();
            let list = self.known_list(&mut state, &app.origin);
            list.and_then(|it| Some(it.app(&app.app_id)?.slug.clone()))
        };
        // None is kept of a shortcut from another device.
        let patience = kept.as_ref().map_or(ANSWER, |_| PATIENCE);
        let apps = match timeout(patience, self.openable(&session)).await {
            Ok(Ok(apps)) => apps,
            answer => {
                let why = answer.ok().and_then(Result::err);
                let refused = why.as_ref().is_some_and(is_refused);
                return match kept {
                    Some(kept) if !refused && self.holds(&mut self.state(), &session) => Ok(kept),
                    _ => Err(self.failure_of(&session, why).await),
                };
            }
        };
        if !self.holds(&mut self.state(), &session) {
            return Err(self.no_session(&self.state(), &app.origin));
        }
        let found = apps.iter().find(|it| it.id == app.app_id);
        let slug = found.map(|it| it.slug.clone());
        self.keep_list(&session, |list| list.apps = apps);
        slug.ok_or(Failure::NoApp)
    }
}

/// The icon of App `app_id`, beside the account's `list`.
fn icon_file(list: &Path, app_id: &str) -> PathBuf {
    list.with_file_name(app_data::ICONS)
        .join(format!("{app_id}.png"))
}

/// Whether the instance itself refused the session: a proxy that wants its
/// own sign-in says nothing of it.
fn is_refused(why: &RpcError) -> bool {
    why.code == "unauthenticated" && why.from_instance
}
