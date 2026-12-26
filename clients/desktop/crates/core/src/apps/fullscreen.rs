//! An App alone in the window, full screen (the native capability
//! `fullscreen`; `docs/app-native-runtime.md`, "Full screen"): when it may
//! enter, and what a platform does as it enters and leaves. The rules, with
//! no window in them: what happens goes in, what to do comes out ([`Do`]).
//!
//! The App covers the platform UI first and the window becomes full screen
//! after; it leaves at once, and the window follows. The system animates
//! each change and takes no other meanwhile, so what the last call wants is
//! done once the change ends.

use std::collections::HashMap;
use std::time::{Duration, Instant};

/// How long after the user touched the App it may enter; while a screen
/// reader runs, how long after it left.
pub const TOUCH: Duration = Duration::from_secs(5);

/// How long the system has to begin a change of the window it was asked for
/// ([`Fullscreen::overdue`]).
pub const BEGINS: Duration = Duration::from_secs(2);

/// How long the App that is full screen may be without a place in the
/// platform UI: a UI that lays itself out for the new width may take the
/// place away and make another. Past it the App's page is gone, and full
/// screen ends.
pub const PLACE: Duration = Duration::from_secs(1);

/// How long the host's words on the way out stay.
pub const NOTE: Duration = Duration::from_secs(3);

/// The host's words on the way out, over the App `name`, whose length is no
/// reason for them not to fit.
pub fn note(name: &str) -> String {
    const NAME: usize = 40;
    let mut shown: String = name.chars().take(NAME).collect();
    if name.chars().nth(NAME).is_some() {
        shown.push('\u{2026}');
    }
    let name = shown;
    format!("\u{201c}{name}\u{201d} is full screen. Press Esc to leave.")
}

/// Why an App did not enter.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refused {
    /// The user does not see it, or a dialog is over it.
    NotInFront,
    /// The user did not touch it just before.
    NeedsTouch,
    /// The system did not do it, or it ended before it was done.
    Failed,
}

impl Refused {
    pub fn code(self) -> &'static str {
        match self {
            Self::NotInFront => "not_in_front",
            Self::NeedsTouch => "needs_touch",
            Self::Failed => "failed",
        }
    }

    pub fn message(self) -> &'static str {
        match self {
            Self::NotInFront => "The App is not in front.",
            Self::NeedsTouch => {
                "The user did not touch the App in the last 5 seconds, or not since it left full screen."
            }
            Self::Failed => "The App did not become full screen.",
        }
    }
}

/// How a call for full screen ended.
pub type Entered = Result<(), Refused>;

/// What the platform does, in this order. `A` answers a call.
#[derive(Debug, PartialEq)]
pub enum Do<A> {
    /// The view of this session covers the platform UI.
    Cover(String),
    /// It goes back to its place in the platform UI.
    Uncover(String),
    Answer(A, Entered),
    /// `hatch.fullscreen`: whether the session is full screen.
    Tell(String, bool),
    /// The window becomes full screen or leaves it. [`BEGINS`] later the
    /// platform hands back the number ([`Fullscreen::overdue`]).
    Window(bool, u64),
    /// The window closes: it was asked to while it was full screen.
    Close,
}

/// When one App may enter.
#[derive(Debug, Default, Clone, Copy)]
struct Rule {
    touched: Option<Instant>,
    left: Option<Instant>,
}

impl Rule {
    /// A touch before it last left does not count: an App could go back in
    /// each time and hold the user there. A screen reader's press reaches no
    /// host, so while one runs only that pause holds.
    fn allows(self, reader: bool, now: Instant) -> bool {
        let since = |at: Instant| now.saturating_duration_since(at);
        self.touched.is_some_and(|at| since(at) <= TOUCH)
            || reader && self.left.is_none_or(|at| since(at) >= TOUCH)
    }
}

/// The App that covers the platform UI.
struct Covering<A> {
    session: String,
    /// The calls that wait for the window.
    waits: Vec<A>,
    /// It was told that it is full screen.
    entered: bool,
}

/// One window's full screen.
pub struct Fullscreen<A> {
    covering: Option<Covering<A>>,
    /// Whether the window is full screen, once no change is under way.
    full: bool,
    /// The change the system was asked for and has not begun, and its number.
    asked: Option<(bool, u64)>,
    /// The change it is making.
    moving: Option<bool>,
    /// The window is full screen for an App, not by the user's own word.
    ours: bool,
    /// The window closes once it left.
    closing: bool,
    turn: u64,
    rules: HashMap<String, Rule>,
    /// The Esc that ended full screen is still down.
    esc: bool,
}

impl<A> Default for Fullscreen<A> {
    fn default() -> Self {
        Self {
            covering: None,
            full: false,
            asked: None,
            moving: None,
            ours: false,
            closing: false,
            turn: 0,
            rules: HashMap::new(),
            esc: false,
        }
    }
}

impl<A> Fullscreen<A> {
    /// The session that covers the platform UI.
    pub fn covering(&self) -> Option<&str> {
        self.covering.as_ref().map(|c| c.session.as_str())
    }

    // ---- the App ----

    /// `session` asks for full screen. `front`: the user sees it, with no
    /// dialog over it. `reader`: a screen reader runs.
    pub fn enter(
        &mut self,
        session: &str,
        front: bool,
        reader: bool,
        now: Instant,
        answer: A,
    ) -> Vec<Do<A>> {
        if let Some(covering) = self.covering.as_mut().filter(|c| c.session == session) {
            if covering.entered {
                return vec![Do::Answer(answer, Ok(()))];
            }
            covering.waits.push(answer);
            return vec![];
        }
        let rule = self.rules.get(session).copied().unwrap_or_default();
        let refused = if !front || self.closing || self.covering.is_some() {
            Some(Refused::NotInFront)
        } else if !rule.allows(reader, now) {
            Some(Refused::NeedsTouch)
        } else {
            None
        };
        if let Some(refused) = refused {
            return vec![Do::Answer(answer, Err(refused))];
        }
        self.covering = Some(Covering {
            session: session.to_owned(),
            waits: vec![answer],
            entered: false,
        });
        self.settle(vec![Do::Cover(session.to_owned())])
    }

    /// `session` leaves; no error when it is not full screen.
    pub fn exit(&mut self, session: &str, answer: A, now: Instant) -> Vec<Do<A>> {
        let mut todo = if self.covering() == Some(session) {
            self.uncover(Some(now))
        } else {
            vec![]
        };
        todo.push(Do::Answer(answer, Ok(())));
        self.settle(todo)
    }

    /// The user touched `session`, or pressed a key in it.
    pub fn touched(&mut self, session: &str, now: Instant) {
        self.rules.entry(session.to_owned()).or_default().touched = Some(now);
    }

    /// `session` ended.
    pub fn ended(&mut self, session: &str) -> Vec<Do<A>> {
        self.rules.remove(session);
        if self.covering() != Some(session) {
            return vec![];
        }
        let todo = self.uncover(None);
        self.settle(todo)
    }

    // ---- the user and the host ----

    /// Whatever App is full screen leaves.
    pub fn leave(&mut self, now: Instant) -> Vec<Do<A>> {
        let todo = self.uncover(Some(now));
        self.settle(todo)
    }

    /// Esc went down, `repeat` as it is held; `spoken_for`: a dialog of the
    /// host or the input method takes it. Whether nobody else hears of it.
    pub fn esc_down(&mut self, repeat: bool, spoken_for: bool, now: Instant) -> (bool, Vec<Do<A>>) {
        if repeat {
            return (self.esc, vec![]);
        }
        self.esc = !spoken_for && self.covering.is_some();
        let todo = if self.esc { self.leave(now) } else { vec![] };
        (self.esc, todo)
    }

    /// Esc went up. Whether nobody else hears of it.
    pub fn esc_up(&mut self) -> bool {
        std::mem::take(&mut self.esc)
    }

    /// The user closes the window: it leaves full screen first, or its space
    /// would stay, and black.
    pub fn close(&mut self, now: Instant) -> Vec<Do<A>> {
        let todo = self.uncover(Some(now));
        self.closing = true;
        self.settle(todo)
    }

    /// The window is to show after all.
    pub fn keep_open(&mut self) {
        self.closing = false;
    }

    // ---- the window ----

    /// Whether the system is still to be asked for the change numbered
    /// `turn`. A platform asks a moment after [`Do::Window`]: AppKit ignores
    /// what is asked while it says that the last change ended.
    pub fn asks(&self, turn: u64) -> bool {
        self.asked.is_some_and(|(_, asked)| asked == turn)
    }

    /// The system begins to change the window: as asked, or because the user
    /// did it by themselves, which ends an App's full screen.
    pub fn window_will(&mut self, full: bool, now: Instant) -> Vec<Do<A>> {
        let asked = self.asked.take().is_some_and(|(asked, _)| asked == full);
        self.moving = Some(full);
        if asked {
            return vec![];
        }
        self.ours = false;
        if full {
            vec![]
        } else {
            self.uncover(Some(now))
        }
    }

    /// The system has changed the window.
    pub fn window_did(&mut self, full: bool) -> Vec<Do<A>> {
        self.full = full;
        self.moving = None;
        self.asked = None;
        self.settle(vec![])
    }

    /// The system could not make the change it began, or begins none.
    pub fn window_failed(&mut self) -> Vec<Do<A>> {
        let Some(to) = self.moving.take().or(self.asked.take().map(|(to, _)| to)) else {
            return vec![];
        };
        self.asked = None;
        // It is what it was: nothing asks again by itself.
        self.full = !to;
        self.ours = false;
        let mut todo = if to { self.uncover(None) } else { vec![] };
        // The user closed it all the same. No App is in it: that ended one,
        // and none enters meanwhile.
        if std::mem::take(&mut self.closing) {
            todo.push(Do::Close);
            return todo;
        }
        self.settle(todo)
    }

    /// [`BEGINS`] passed since the change numbered `turn` was asked for.
    pub fn overdue(&mut self, turn: u64) -> Vec<Do<A>> {
        match self.asked {
            Some((_, asked)) if asked == turn => self.window_failed(),
            _ => vec![],
        }
    }

    /// The App that covers the platform UI goes back to its place: `left`
    /// when it was, for the pause before it may enter again.
    fn uncover(&mut self, left: Option<Instant>) -> Vec<Do<A>> {
        let Some(covering) = self.covering.take() else {
            return vec![];
        };
        let session = covering.session;
        if left.is_some() {
            let rule = Rule {
                touched: None,
                left,
            };
            self.rules.insert(session.clone(), rule);
        }
        let mut todo = vec![Do::Uncover(session.clone())];
        let waits = covering.waits.into_iter();
        todo.extend(waits.map(|answer| Do::Answer(answer, Err(Refused::Failed))));
        if covering.entered {
            todo.push(Do::Tell(session, false));
        }
        todo
    }

    /// Once no change is under way: the next one, or what waited for the
    /// last. It ends `todo`, as the system may answer while it is asked.
    fn settle(&mut self, mut todo: Vec<Do<A>>) -> Vec<Do<A>> {
        if self.asked.is_some() || self.moving.is_some() {
            return todo;
        }
        let full = match &self.covering {
            Some(_) => true,
            None if self.closing || self.ours => false,
            None => self.full,
        };
        if full != self.full {
            self.turn += 1;
            self.asked = Some((full, self.turn));
            self.ours = full;
            todo.push(Do::Window(full, self.turn));
            return todo;
        }
        if let Some(covering) = self.covering.as_mut().filter(|c| !c.entered) {
            covering.entered = true;
            // The event first, as when it leaves: an App that waited for
            // the answer finds its state right.
            todo.push(Do::Tell(covering.session.clone(), true));
            let waits = std::mem::take(&mut covering.waits).into_iter();
            todo.extend(waits.map(|answer| Do::Answer(answer, Ok(()))));
        } else if std::mem::take(&mut self.closing) {
            todo.push(Do::Close);
        }
        todo
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use Do::*;

    /// A window, and what the user touched just now.
    struct Fixture {
        state: Fullscreen<u8>,
        now: Instant,
    }

    impl Fixture {
        fn new() -> Self {
            let (mut state, now) = (Fullscreen::default(), Instant::now());
            state.touched("s1", now);
            Self { state, now }
        }

        fn enter(&mut self, session: &str, answer: u8) -> Vec<Do<u8>> {
            self.state.enter(session, true, false, self.now, answer)
        }

        /// The system makes the change it was asked for.
        fn moves(&mut self, full: bool) -> Vec<Do<u8>> {
            assert_eq!(self.state.window_will(full, self.now), []);
            self.state.window_did(full)
        }

        fn full_screen(mut self) -> Self {
            self.enter("s1", 0);
            self.moves(true);
            self
        }
    }

    fn cover(session: &str) -> Do<u8> {
        Cover(session.into())
    }
    fn uncover(session: &str) -> Do<u8> {
        Uncover(session.into())
    }
    fn tell(session: &str, full: bool) -> Do<u8> {
        Tell(session.into(), full)
    }

    /// The cases every shell that offers it runs.
    #[test]
    fn an_app_enters_only_just_after_a_touch() {
        let cases: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../../../clients/phone-core/fixtures/fullscreen/enter.json"
        ))
        .unwrap();
        for case in cases["cases"].as_array().unwrap() {
            let start = Instant::now();
            let mut rule = Rule::default();
            for step in case["steps"].as_array().unwrap() {
                let now = start + Duration::from_millis(step["at"].as_u64().unwrap());
                if step["touched"] == true {
                    rule.touched = Some(now);
                } else if step["left"] == true {
                    rule = Rule {
                        touched: None,
                        left: Some(now),
                    };
                } else {
                    let expected = step["expected"].as_bool().unwrap();
                    let allowed = rule.allows(step["screenReader"] == true, now);
                    assert_eq!(allowed, expected, "{}: {step}", case["name"]);
                }
            }
        }
    }

    #[test]
    fn the_answer_waits_for_the_window() {
        let mut f = Fixture::new();
        assert_eq!(f.enter("s1", 1), [cover("s1"), Window(true, 1)]);
        assert_eq!(f.enter("s1", 2), []);
        assert_eq!(
            f.moves(true),
            [tell("s1", true), Answer(1, Ok(())), Answer(2, Ok(()))]
        );
        assert_eq!(f.enter("s1", 3), [Answer(3, Ok(()))]);
        assert_eq!(
            f.state.exit("s1", 4, f.now),
            [
                uncover("s1"),
                tell("s1", false),
                Answer(4, Ok(())),
                Window(false, 2)
            ]
        );
        assert_eq!(f.moves(false), []);
        assert_eq!(f.state.exit("s1", 5, f.now), [Answer(5, Ok(()))]);
    }

    #[test]
    fn an_app_nobody_sees_or_touched_does_not_enter() {
        let mut f = Fixture::new();
        let out = f.state.enter("s1", false, false, f.now, 1);
        assert_eq!(out, [Answer(1, Err(Refused::NotInFront))]);
        assert_eq!(f.enter("s2", 2), [Answer(2, Err(Refused::NeedsTouch))]);

        let mut f = Fixture::new().full_screen();
        assert_eq!(f.state.leave(f.now).len(), 3);
        assert_eq!(f.enter("s1", 3), [Answer(3, Err(Refused::NeedsTouch))]);
        // Another App touched beside it is not held up by the one that left.
        f.state.touched("s2", f.now);
        assert_eq!(f.enter("s2", 4), [cover("s2")]);
        assert_eq!(f.moves(false), [Window(true, 3)]);
        assert_eq!(f.moves(true), [tell("s2", true), Answer(4, Ok(()))]);
    }

    /// The host takes the Esc that leaves, as it is held and as it goes up.
    #[test]
    fn the_first_esc_leaves_and_the_app_hears_nothing_of_it() {
        let mut f = Fixture::new();
        assert_eq!(f.state.esc_down(false, false, f.now), (false, vec![]));
        assert!(!f.state.esc_up());

        let mut f = f.full_screen();
        // The input method's, or a question's of the host.
        assert_eq!(f.state.esc_down(false, true, f.now), (false, vec![]));
        assert_eq!(f.state.esc_down(true, true, f.now), (false, vec![]));
        assert!(!f.state.esc_up());

        let (taken, todo) = f.state.esc_down(false, false, f.now);
        assert!(taken);
        assert_eq!(todo, [uncover("s1"), tell("s1", false), Window(false, 2)]);
        assert_eq!(f.state.esc_down(true, false, f.now), (true, vec![]));
        assert!(f.state.esc_up());
        assert_eq!(f.state.esc_down(false, false, f.now), (false, vec![]));
    }

    #[test]
    fn a_window_the_user_made_full_screen_stays_so() {
        let mut f = Fixture::new();
        assert_eq!(f.moves(true), []);
        assert_eq!(
            f.enter("s1", 1),
            [cover("s1"), tell("s1", true), Answer(1, Ok(()))]
        );
        assert_eq!(f.state.leave(f.now), [uncover("s1"), tell("s1", false)]);
        // Theirs while the App was in it, too.
        f.state.touched("s1", f.now);
        assert_eq!(f.enter("s1", 2).len(), 3);
        let left = f.state.window_will(false, f.now);
        assert_eq!(left, [uncover("s1"), tell("s1", false)]);
        assert_eq!(f.state.window_did(false), []);
    }

    #[test]
    fn the_last_call_counts_while_the_window_moves() {
        let mut f = Fixture::new();
        f.enter("s1", 1);
        assert_eq!(f.state.window_will(true, f.now), []);
        assert_eq!(
            f.state.exit("s1", 2, f.now),
            [
                uncover("s1"),
                Answer(1, Err(Refused::Failed)),
                Answer(2, Ok(()))
            ]
        );
        f.state.touched("s1", f.now);
        assert_eq!(f.enter("s1", 3), [cover("s1")]);
        assert_eq!(f.state.leave(f.now).len(), 2);
        assert_eq!(f.state.window_did(true), [Window(false, 2)]);
        assert_eq!(f.moves(false), []);
    }

    #[test]
    fn a_window_the_system_does_not_change_brings_the_app_back() {
        // It says so, or it never begins.
        let failed = [uncover("s1"), Answer(1, Err(Refused::Failed))];
        let mut f = Fixture::new();
        f.enter("s1", 1);
        f.state.window_will(true, f.now);
        assert_eq!(f.state.window_failed(), failed);
        assert_eq!(f.state.overdue(1), []);

        let mut f = Fixture::new();
        f.enter("s1", 1);
        assert_eq!(f.state.overdue(1), failed);
        // The touch still counts, and the first number is not the second's.
        assert_eq!(f.enter("s1", 2), [cover("s1"), Window(true, 2)]);
        assert_eq!(f.state.overdue(1), []);
        assert_eq!(f.moves(true).len(), 2);

        // One that does not leave stays full screen, and nothing asks again.
        assert_eq!(f.state.leave(f.now).len(), 3);
        assert_eq!(f.state.overdue(3), []);
        f.state.touched("s1", f.now);
        assert_eq!(
            f.enter("s1", 3),
            [cover("s1"), tell("s1", true), Answer(3, Ok(()))]
        );
    }

    /// Every call is answered, whatever ends the App.
    #[test]
    fn an_app_that_ends_leaves() {
        let mut f = Fixture::new();
        f.enter("s1", 1);
        f.enter("s1", 2);
        assert_eq!(
            f.state.ended("s1"),
            [
                uncover("s1"),
                Answer(1, Err(Refused::Failed)),
                Answer(2, Err(Refused::Failed))
            ]
        );
        assert_eq!(f.moves(true), [Window(false, 2)]);
        assert_eq!(f.state.ended("s2"), []);
        assert_eq!(f.state.covering(), None);
    }

    #[test]
    fn a_window_that_closes_leaves_first() {
        let mut f = Fixture::new();
        assert_eq!(f.state.close(f.now), [Close]);
        let mut f = f.full_screen();
        assert_eq!(
            f.state.close(f.now),
            [uncover("s1"), tell("s1", false), Window(false, 2)]
        );
        f.state.touched("s1", f.now);
        assert_eq!(f.enter("s1", 1), [Answer(1, Err(Refused::NotInFront))]);
        assert_eq!(f.moves(false), [Close]);

        let mut f = Fixture::new().full_screen();
        f.state.close(f.now);
        f.state.keep_open();
        assert_eq!(f.moves(false), []);
    }

    /// The user closed it, whatever the system does.
    #[test]
    fn a_window_that_cannot_leave_closes_all_the_same() {
        let mut f = Fixture::new();
        f.enter("s1", 1);
        assert_eq!(f.state.window_will(true, f.now), []);
        assert_eq!(f.state.close(f.now).len(), 2);
        assert_eq!(f.state.window_did(true), [Window(false, 2)]);
        assert!(f.state.asks(2) && !f.state.asks(1));
        assert_eq!(f.state.overdue(2), [Close]);
        assert!(!f.state.asks(2));
        assert_eq!(f.state.leave(f.now), []);

        // It never became full screen.
        let mut f = Fixture::new();
        f.enter("s1", 1);
        assert_eq!(f.state.window_will(true, f.now), []);
        assert_eq!(f.state.close(f.now).len(), 2);
        assert_eq!(f.state.window_failed(), [Close]);
    }
}
