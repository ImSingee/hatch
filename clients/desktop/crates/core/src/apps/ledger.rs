//! The Desk's run rules without the engines: which Apps run, which one goes
//! first when the limit needs a place, and which have waited off screen
//! long enough to stop. A port of the web Desk's `AppSessionStore`
//! (`src/components/desk/app-sessions.tsx`), as iOS ports it
//! (`RunLedger.swift`):
//!
//! - one session per App; opening a running App shows it again;
//! - at the limit the App shown least recently stops first (an App on
//!   screen counts as shown now);
//! - an App off screen (its section hidden, the window minimized or the
//!   app hidden) starts its background time, and stops once it waited the
//!   user's background minutes;
//! - an App others on the network reach ([`super::device_http`]) is held:
//!   neither ends it, and only so many are.

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

/// Apps that run at once, as on the web Desk (`WEB_RUNNING_APP_LIMIT`).
pub const LIMIT: usize = 12;
/// Apps held at once.
pub const HELD_LIMIT: usize = 6;
/// The background minutes until the instance says otherwise.
pub const DEFAULT_BACKGROUND_MINUTES: u32 = 5;

#[derive(Debug)]
pub struct RunLedger {
    limit: usize,
    /// `None`: an App off screen never stops for it.
    background: Option<Duration>,
    /// Running Apps in the order they started.
    running: Vec<String>,
    shown_at: HashMap<String, u64>,
    /// When each App left the screen.
    hidden_at: HashMap<String, Instant>,
    visible: HashSet<String>,
    held: HashSet<String>,
    clock: u64,
}

impl RunLedger {
    pub fn new(limit: usize) -> Self {
        Self {
            limit: limit.max(1),
            background: Some(minutes(DEFAULT_BACKGROUND_MINUTES)),
            running: Vec::new(),
            shown_at: HashMap::new(),
            hidden_at: HashMap::new(),
            visible: HashSet::new(),
            held: HashSet::new(),
            clock: 0,
        }
    }

    pub fn set_background_minutes(&mut self, minutes_off_screen: u32) {
        if self.background.is_some() {
            self.background = Some(minutes(minutes_off_screen));
        }
    }

    /// From now on no App stops for being off screen.
    pub fn keep_off_screen(&mut self) {
        self.background = None;
    }

    fn tick(&mut self) -> u64 {
        self.clock += 1;
        self.clock
    }

    pub fn is_running(&self, app: &str) -> bool {
        self.running.iter().any(|running| running == app)
    }

    /// `app` has started (it is about to be shown): the Apps to stop for
    /// it, least recently shown first.
    pub fn start(&mut self, app: &str, now: Instant) -> Vec<String> {
        if self.is_running(app) {
            return vec![];
        }
        let mut victims = Vec::new();
        while self.running.len() >= self.limit {
            let Some(victim) = self
                .running
                .iter()
                .filter(|running| !self.held.contains(*running))
                .min_by_key(|running| self.rank(running))
                .cloned()
            else {
                break;
            };
            self.stopped(&victim);
            victims.push(victim);
        }
        self.running.push(app.to_owned());
        let tick = self.tick();
        self.shown_at.insert(app.to_owned(), tick);
        if !self.visible.contains(app) {
            self.hidden_at.insert(app.to_owned(), now);
        }
        victims
    }

    fn rank(&self, app: &str) -> u64 {
        if self.visible.contains(app) {
            u64::MAX
        } else {
            self.shown_at.get(app).copied().unwrap_or_default()
        }
    }

    fn stopped(&mut self, app: &str) {
        self.running.retain(|running| running != app);
        self.hidden_at.remove(app);
        self.shown_at.remove(app);
        self.held.remove(app);
    }

    /// Whether `app` may be held: it is, or there is room.
    pub fn may_hold(&self, app: &str) -> bool {
        self.held.contains(app) || self.held.len() < HELD_LIMIT
    }

    /// Holds `app` from now on, or no longer: off screen, its time there
    /// begins then. `false` when as many as may be are held.
    pub fn hold(&mut self, app: &str, held: bool, now: Instant) -> bool {
        if held {
            if !self.may_hold(app) {
                return false;
            }
            self.held.insert(app.to_owned());
        } else if self.held.remove(app)
            && let Some(since) = self.hidden_at.get_mut(app)
        {
            *since = now;
        }
        true
    }

    /// Stops `app`: closed, failed or signed out.
    pub fn stop(&mut self, app: &str) {
        // It may be held before it started.
        self.held.remove(app);
        if self.is_running(app) {
            self.stopped(app);
        }
    }

    /// Which Apps are on screen now. One that leaves the screen starts its
    /// background time; one that comes back is stamped as shown.
    pub fn set_visible(&mut self, apps: &HashSet<String>, now: Instant) {
        for app in self.running.clone() {
            if apps.contains(&app) {
                self.hidden_at.remove(&app);
            } else {
                self.hidden_at.entry(app.clone()).or_insert(now);
            }
            if apps.contains(&app) != self.visible.contains(&app) {
                let tick = self.tick();
                self.shown_at.insert(app, tick);
            }
        }
        self.visible = apps.clone();
    }

    /// Stops every App that waited off screen for the background time, and
    /// returns them with when the next waiting App is due (`None` when none
    /// waits).
    pub fn stop_waiting(&mut self, now: Instant) -> (Vec<String>, Option<Instant>) {
        let Some(background) = self.background else {
            return (Vec::new(), None);
        };
        let expired: Vec<String> = self
            .running
            .iter()
            .filter(|app| !self.held.contains(*app))
            .filter(|app| {
                self.hidden_at
                    .get(*app)
                    .is_some_and(|since| *since + background <= now)
            })
            .cloned()
            .collect();
        for app in &expired {
            self.stopped(app);
        }
        let next = self
            .running
            .iter()
            .filter(|app| !self.held.contains(*app))
            .filter_map(|app| self.hidden_at.get(app).map(|since| *since + background))
            .min();
        (expired, next)
    }
}

fn minutes(minutes: u32) -> Duration {
    Duration::from_secs(u64::from(minutes.max(1)) * 60)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn set(apps: &[&str]) -> HashSet<String> {
        apps.iter().map(|a| (*a).to_owned()).collect()
    }

    #[test]
    fn at_the_limit_the_app_shown_least_recently_stops_and_one_on_screen_never_does() {
        let now = Instant::now();
        let mut ledger = RunLedger::new(2);
        assert!(ledger.start("a", now).is_empty());
        ledger.set_visible(&set(&["a"]), now);
        assert!(ledger.start("b", now).is_empty());
        ledger.set_visible(&set(&["b"]), now);
        // `a` was shown before `b`: it goes, though it started first and
        // `b` started later.
        assert_eq!(ledger.start("c", now), ["a"]);
        ledger.set_visible(&set(&["c"]), now);
        ledger.set_visible(&set(&["b", "c"]), now);
        // Both on screen: the one shown earlier still counts as shown now.
        let victims = ledger.start("d", now);
        assert_eq!(victims.len(), 1);
        assert!(ledger.is_running("d"));
    }

    #[test]
    fn an_app_off_screen_stops_after_the_background_minutes_and_one_back_on_screen_does_not() {
        let now = Instant::now();
        let mut ledger = RunLedger::new(LIMIT);
        ledger.set_background_minutes(1);
        ledger.start("a", now);
        ledger.start("b", now);
        ledger.set_visible(&set(&["b"]), now);
        let (stopped, next) = ledger.stop_waiting(now + Duration::from_secs(30));
        assert!(stopped.is_empty());
        assert_eq!(next, Some(now + Duration::from_secs(60)));
        let (stopped, next) = ledger.stop_waiting(now + Duration::from_secs(60));
        assert_eq!(stopped, ["a"]);
        assert_eq!(next, None);
        // Off screen again later: its time starts then.
        ledger.set_visible(&set(&[]), now + Duration::from_secs(90));
        assert!(
            ledger
                .stop_waiting(now + Duration::from_secs(120))
                .0
                .is_empty()
        );
        assert_eq!(ledger.stop_waiting(now + Duration::from_secs(150)).0, ["b"]);
    }

    #[test]
    fn a_held_app_neither_waits_nor_gives_its_place_until_it_is_let_go() {
        let now = Instant::now();
        let mut ledger = RunLedger::new(2);
        ledger.set_background_minutes(1);
        ledger.start("a", now);
        assert!(ledger.hold("a", true, now));
        ledger.start("b", now);
        // `b` was shown later, and goes.
        assert_eq!(ledger.start("c", now), ["b"]);
        ledger.set_visible(&set(&["c"]), now);
        let later = now + Duration::from_secs(3600);
        assert_eq!(ledger.stop_waiting(later), (vec![], None));
        ledger.hold("a", false, later);
        let next = later + Duration::from_secs(60);
        assert_eq!(ledger.stop_waiting(later), (vec![], Some(next)));
        assert_eq!(ledger.stop_waiting(next).0, ["a"]);
    }

    #[test]
    fn only_so_many_apps_are_held() {
        let now = Instant::now();
        let mut ledger = RunLedger::new(LIMIT);
        for app in 0..HELD_LIMIT {
            assert!(ledger.hold(&app.to_string(), true, now));
        }
        assert!(!ledger.hold("more", true, now));
        assert!(ledger.hold("0", true, now));
        ledger.hold("0", false, now);
        assert!(ledger.hold("more", true, now));
    }
}
