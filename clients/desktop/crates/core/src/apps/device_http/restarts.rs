//! The Apps whose server went on in the background: Hatch starts them again
//! with itself. The file is what the disk has at any time, since a crash or a
//! power cut writes nothing.

use super::check::Access;
use crate::trust::write_whole;
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};

/// Its name in the account's directory. No App has it: an App id has no dot.
pub const FILE: &str = "device-http-restarts.json";

pub struct Restarts {
    path: PathBuf,
    kept: Mutex<Kept>,
}

#[derive(Default)]
struct Kept {
    /// `{ "<appId>": "link" | "open" }`, once read.
    apps: Option<BTreeMap<String, Access>>,
    /// The file may have more, or less.
    owes: bool,
    /// The account's sessions ended: a sign-out may be moving its directory
    /// away, and what ends with them is to start again.
    ended: bool,
}

impl Kept {
    fn apps(&mut self, path: &PathBuf) -> &mut BTreeMap<String, Access> {
        self.apps.get_or_insert_with(|| {
            let read = std::fs::read(path).ok();
            let read: Map<String, Value> = read
                .and_then(|bytes| serde_json::from_slice(&bytes).ok())
                .unwrap_or_default();
            let access = |value: Value| Access::read(value.as_str()?);
            let apps = read.into_iter();
            apps.filter_map(|(app, value)| Some((app, access(value)?)))
                .collect()
        })
    }
}

impl Restarts {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            kept: Mutex::default(),
        }
    }

    fn kept(&self) -> MutexGuard<'_, Kept> {
        self.kept.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// What is kept stays from now on.
    pub fn end(&self) {
        self.kept().ended = true;
    }

    pub fn apps(&self) -> Vec<String> {
        self.kept().apps(&self.path).keys().cloned().collect()
    }

    /// The access the server of `app` had, if it is to start again.
    pub fn of(&self, app: &str) -> Option<Access> {
        self.kept().apps(&self.path).get(app).copied()
    }

    /// `app` starts again with Hatch, with a server of `access`; `None`: not.
    pub fn set(&self, app: &str, access: Option<Access>) {
        let mut kept = self.kept();
        if kept.ended {
            return;
        }
        let apps = kept.apps(&self.path);
        let before = match access {
            Some(access) => apps.insert(app.to_owned(), access),
            None => apps.remove(app),
        };
        if before == access && !kept.owes {
            return;
        }
        let apps = kept.apps(&self.path).iter();
        let document: Map<String, Value> = apps
            .map(|(app, access)| (app.clone(), access.as_str().into()))
            .collect();
        let written = write_whole(&self.path, Value::from(document).to_string().as_bytes());
        kept.owes = written.is_err();
        if let Err(why) = written {
            // One that ended would start again. By an empty file none does,
            // and that needs neither room nor a new file.
            let emptied = std::fs::File::create(&self.path).is_ok();
            log::warn!(
                "hatch: could not keep which Apps' servers start again (none does: {emptied}): {why}"
            );
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    /// Rather no App starts again than one whose server ended.
    #[test]
    fn a_server_that_ended_does_not_start_again_though_the_disk_refuses() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("account").join(FILE);
        let restarts = Restarts::new(path.clone());
        restarts.set("garden", Some(Access::Link));
        restarts.set("shed", Some(Access::Open));
        let again = Restarts::new(path.clone());
        assert_eq!(again.of("garden"), Some(Access::Link));
        assert_eq!(again.of("shed"), Some(Access::Open));

        let account = path.parent().unwrap();
        let writable = |mode| {
            let mode = std::fs::Permissions::from_mode(mode);
            std::fs::set_permissions(account, mode).unwrap();
        };
        writable(0o500);
        restarts.set("garden", None);
        assert!(Restarts::new(path.clone()).apps().is_empty());
        // The next one that is written has the others again.
        writable(0o700);
        restarts.set("garden", None);
        assert_eq!(Restarts::new(path).apps(), ["shed"]);
    }
}
