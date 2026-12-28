//! Sound and video of native Apps (`docs/media.md`): the one player of this
//! process, which goes on while its App is off screen or its engine has
//! ended. The rules are here; the platform layer plays the files
//! ([`center::Device`]) and shows them in the system's controls
//! ([`center::Controls`]).

pub mod addresses;
pub mod calls;
pub mod center;
pub mod loader;
pub mod playback;
#[cfg(test)]
mod test_server;

/// The capability's id in the platform's catalog.
pub const CAPABILITY: &str = "media";
/// Tells the App's own engines what it plays (`{ state }`).
pub const EVENT: &str = "hatch.native.media.changed";
/// The native component that shows the video's picture.
pub const VIEW: &str = "HatchMediaView";

pub const PLAY: &str = "hatch.native.media.play";
pub const PAUSE: &str = "hatch.native.media.pause";
pub const RESUME: &str = "hatch.native.media.resume";
pub const STOP: &str = "hatch.native.media.stop";
pub const NEXT: &str = "hatch.native.media.next";
pub const PREVIOUS: &str = "hatch.native.media.previous";
pub const SEEK: &str = "hatch.native.media.seek";
pub const SET_RATE: &str = "hatch.native.media.setRate";
pub const STATUS: &str = "hatch.native.media.status";
pub const CALLS: [&str; 9] = [
    PLAY, PAUSE, RESUME, STOP, NEXT, PREVIOUS, SEEK, SET_RATE, STATUS,
];

/// Why an item failed, or its App plays no more (`state.error`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Failure {
    Network,
    Unavailable,
    Unauthorized,
    NotAllowed,
    NotFound,
    UnsupportedSource,
    Failed,
    Replaced,
}

impl Failure {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Network => "network",
            Self::Unavailable => "unavailable",
            Self::Unauthorized => "unauthorized",
            Self::NotAllowed => "not_allowed",
            Self::NotFound => "not_found",
            Self::UnsupportedSource => "unsupported_source",
            Self::Failed => "failed",
            Self::Replaced => "replaced",
        }
    }

    /// For the status a file was answered with.
    pub fn of_status(status: u16) -> Self {
        match status {
            401 => Self::Unauthorized,
            403 => Self::NotAllowed,
            404 | 410 => Self::NotFound,
            500.. => Self::Unavailable,
            _ => Self::Failed,
        }
    }
}

/// The shared cases every client's core runs.
#[cfg(test)]
fn cases(name: &str) -> serde_json::Value {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../../clients/phone-core/fixtures/media")
        .join(name);
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}
