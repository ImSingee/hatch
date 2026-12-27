//! `hatch.native.media.*` as one engine calls it: what its surface may do,
//! while its session is the account's.

use super::center::{MediaCenter, Owner};
use super::playback::{Move, read_rate, read_seconds};
use super::{NEXT, PAUSE, PLAY, PREVIOUS, RESUME, SEEK, SET_RATE, STATUS, STOP};
use crate::apps::bridge::Refusal;
use serde_json::{Value, json};

/// What the engine runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Surface {
    /// The App. `in_front`: the user sees it now.
    App { in_front: bool },
    /// One of its Desk widgets.
    Widget,
    /// No window: an action of its menu bar item.
    Headless,
}

/// Who calls.
#[derive(Debug, Clone)]
pub struct Caller {
    pub owner: Owner,
    /// The session its engine runs with.
    pub token: String,
    pub surface: Surface,
}

impl Caller {
    fn may(&self, name: &str) -> Result<(), Refusal> {
        let may = match self.surface {
            _ if name == STATUS => true,
            Surface::App { in_front } => in_front || name != PLAY,
            Surface::Widget => matches!(name, PAUSE | RESUME),
            Surface::Headless => false,
        };
        if may {
            return Ok(());
        }
        let why = if name == PLAY {
            "Only the App on screen starts to play."
        } else {
            "Only the App itself may do that."
        };
        Err(Refusal::new("not_in_front", why))
    }
}

impl MediaCenter {
    /// Answers call `name`, one of [`CALLS`](super::CALLS).
    pub fn answer(&mut self, caller: &Caller, name: &str, args: &Value) -> Value {
        self.perform(caller, name, args)
            .unwrap_or_else(|refusal| refusal.envelope())
    }

    fn perform(&mut self, caller: &Caller, name: &str, args: &Value) -> Result<Value, Refusal> {
        let owner = &caller.owner;
        if !self.is_current(owner, &caller.token) {
            let why = "Sign in to this instance again.";
            return Err(Refusal::new("unauthenticated", why));
        }
        caller.may(name)?;
        let wanted = match name {
            STATUS => {
                let mut status = self.status(owner);
                status["ok"] = true.into();
                return Ok(status);
            }
            PLAY => {
                let state = self.play(owner, &caller.token, args)?;
                return Ok(json!({ "ok": true, "state": state }));
            }
            STOP => {
                self.stop(owner);
                return Ok(json!({ "ok": true, "state": null }));
            }
            PAUSE => Move::Pause,
            RESUME => Move::Resume,
            NEXT => Move::Next,
            PREVIOUS => Move::Previous,
            SEEK => Move::Seek(read_seconds(args.get("seconds"))?),
            SET_RATE => Move::SetRate(read_rate(args.get("rate"))?),
            _ => {
                let why = format!("{name} is not a host function.");
                return Err(Refusal::new("unimplemented", why));
            }
        };
        Ok(json!({ "ok": true, "state": self.order(owner, wanted) }))
    }
}
