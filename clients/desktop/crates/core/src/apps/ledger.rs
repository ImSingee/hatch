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
//!   user's background minutes.

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

/// Apps that run at once, as on the web Desk (`WEB_RUNNING_APP_LIMIT`).
pub const LIMIT: usize = 12;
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
    }

    /// Stops `app`: closed, failed or signed out.
    pub fn stop(&mut self, app: &str) {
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
}
