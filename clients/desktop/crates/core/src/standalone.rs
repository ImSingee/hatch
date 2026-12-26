//! One App as an application of its own on the computer: its process, its
//! icon, its data and its sign-in, with no Desk, sidebar or other Apps. What
//! names it, and what the host does differently for it, is here and in
//! `host/standalone.rs`; the platform makes the application (macOS).

use crate::apps::is_app_id;
use crate::links::{self, Link};
use crate::origin::instance_origin;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::Path;

/// Between the bundle id of the Hatch an application belongs to and its own
/// part. A profile's name has no dot, so no such id names a profile.
const INFIX: &str = ".app.";
/// How much of the digest names an application, in hex digits.
const DIGITS: usize = 20;

/// The App an application is made of.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StandaloneApp {
    /// The instance's canonical origin.
    pub origin: String,
    /// The App's id there, which a rename leaves as it is.
    pub id: String,
    /// Its slug and name when the application was made.
    pub slug: String,
    pub name: String,
}

impl StandaloneApp {
    /// Whether every part is one the host uses as it is.
    pub fn valid(&self) -> bool {
        instance_origin(&self.origin).as_deref() == Some(&self.origin)
            && is_app_id(&self.id)
            && is_app_id(&self.slug)
            && !self.name.trim().is_empty()
    }

    /// The bundle id of this App's application, for the Hatch with the
    /// bundle id `owner`: the same each time it is made, and another one for
    /// another App, instance or Hatch.
    pub fn bundle_id(&self, owner: &str) -> String {
        bundle_id(owner, &self.origin, &self.id)
    }

    /// Whether `link` opens in this application: this App, under the slug it
    /// has `now`. Where nobody ever said that, under the one it had when the
    /// application was made. Either may be another App's since.
    pub(crate) fn opens(&self, link: &Link, now: Option<&str>) -> bool {
        link.instance.as_ref().is_none_or(|on| *on == self.origin)
            && links::app_slug(&link.path).is_some_and(|slug| slug == now.unwrap_or(&self.slug))
    }
}

/// The slug the App had when its application last opened it, kept in the
/// application's data: a rename since the application was made changes the
/// App's links, and not the application.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct LastSlug {
    /// The slug the application was made with. One made again since knows
    /// better than this.
    made: String,
    slug: String,
}

impl LastSlug {
    pub fn of(app: &StandaloneApp, slug: &str) -> Self {
        Self {
            made: app.slug.clone(),
            slug: slug.to_owned(),
        }
    }

    /// The slug `path` keeps for `app`.
    pub fn read(path: &Path, app: &StandaloneApp) -> Option<String> {
        let bytes = std::fs::read(path).ok()?;
        let kept: Self = serde_json::from_slice(&bytes).ok()?;
        (kept.made == app.slug && is_app_id(&kept.slug)).then_some(kept.slug)
    }

    pub fn write(&self, path: &Path) {
        let bytes = serde_json::to_vec_pretty(self).expect("names serialize");
        if let Err(why) = crate::store::write_private(path, &bytes) {
            log::warn!("hatch: {} was not written: {why}", path.display());
        }
    }
}

/// [`StandaloneApp::bundle_id`] of App `id` of `origin`.
pub fn bundle_id(owner: &str, origin: &str, id: &str) -> String {
    let digest = Sha256::digest(format!("{origin}\n{id}"));
    let digits: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
    format!("{owner}{INFIX}{}", &digits[..DIGITS])
}

/// The bundle id of the Hatch the application `id` belongs to; `None` for
/// an id that no application has.
pub fn owner_of(id: &str) -> Option<&str> {
    let (owner, digits) = id.rsplit_once(INFIX)?;
    let named = digits.len() == DIGITS
        && digits
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    (named && !owner.is_empty()).then_some(owner)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn app(origin: &str, id: &str) -> StandaloneApp {
        StandaloneApp {
            origin: origin.into(),
            id: id.into(),
            slug: "todo".into(),
            name: "Todo".into(),
        }
    }

    #[test]
    fn each_app_of_each_instance_and_hatch_has_an_id_of_its_own() {
        let todo = app("https://a.example.com", "app1");
        let id = todo.bundle_id("app.hatch.desktop");
        assert_eq!(owner_of(&id), Some("app.hatch.desktop"));
        // A renamed App keeps its application, with its data and sign-in.
        let renamed = StandaloneApp {
            slug: "tasks".into(),
            name: "Tasks".into(),
            ..todo.clone()
        };
        assert_eq!(renamed.bundle_id("app.hatch.desktop"), id);
        for other in [
            app("https://a.example.com", "app2").bundle_id("app.hatch.desktop"),
            app("https://b.example.com", "app1").bundle_id("app.hatch.desktop"),
            todo.bundle_id("app.hatch.desktop.next.acc"),
        ] {
            assert_ne!(other, id);
            assert!(owner_of(&other).is_some());
        }
        for none in [
            "app.hatch.desktop",
            "app.hatch.desktop.next.acc",
            "app.hatch.desktop.app.",
            "app.hatch.desktop.app.0123",
            "app.hatch.desktop.app.0123456789ABCDEF0123",
            ".app.0123456789abcdef0123",
        ] {
            assert_eq!(owner_of(none), None, "{none}");
        }
    }

    #[test]
    fn only_a_whole_app_is_valid() {
        let todo = app("https://a.example.com", "app1");
        assert!(todo.valid());
        assert!(!app("https://a.example.com/", "app1").valid());
        assert!(!app("https://a.example.com", "../app1").valid());
        let unnamed = StandaloneApp {
            name: " ".into(),
            ..todo.clone()
        };
        assert!(!unnamed.valid());
    }
}
