//! Where Apps keep what they save on this device, and how a sign-out lets
//! go of it (`docs/platform-ui-host.md`, "Signing out"):
//! `<root>/<instance storage>/accounts/<account>/<App id>/`, and beside it
//! [`WIDGETS`] for the Desk's widgets, so one rename of `accounts` moves
//! every account's App data for an instance aside.

use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

const ACCOUNTS: &str = "accounts";
const FORGOTTEN: &str = "accounts-forgotten-";

/// Where NSH caches what an account's Apps fetched (in the account's
/// directory, so a sign-out's one rename takes it too): a name no App id
/// takes ([`super::is_app_id`]).
pub const CACHE: &str = ".cache";

/// The theme each App was drawn in last, `<App id>.json`, which its next
/// start is drawn on until the instance answered. A name no App id takes, as
/// [`CACHE`].
pub const THEMES: &str = ".themes";

/// Where the Desk's widgets keep what they save, `<App id>/<placement>/`
/// each, so what one placement saves does not show in another. Whether two
/// engines on one directory would lose entries was measured on iOS only (they
/// do not). A name no App id takes, as [`CACHE`].
pub const WIDGETS: &str = ".widgets";

/// The Apps' icons for the system's Shortcuts, `<App id>.png`, beside the list
/// that names them (`host/app_actions.rs`). A name no App id takes, as
/// [`CACHE`].
pub const ICONS: &str = ".icons";

/// The directory of the account `user_id` signs in as on the instance
/// whose storage name is `storage`: its Apps' storage, `<App id>/` each,
/// and NSH's caches for them ([`CACHE`]).
/// Named by the id's SHA-256, so no id names a path of its own.
pub fn account_dir(root: &Path, storage: &str, user_id: &str) -> PathBuf {
    let account: String = Sha256::digest(user_id.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    root.join(storage).join(ACCOUNTS).join(account)
}

/// Moves what Apps saved for the instance (every account's) aside in one
/// rename, without deleting it; what it moved, if there was anything.
pub fn move_aside(root: &Path, storage: &str) -> Result<Option<PathBuf>, String> {
    let instance = root.join(storage);
    let accounts = instance.join(ACCOUNTS);
    let mut suffix = [0u8; 8];
    getrandom::fill(&mut suffix).expect("the system has randomness");
    let suffix: String = suffix.iter().map(|b| format!("{b:02x}")).collect();
    let aside = instance.join(format!("{FORGOTTEN}{suffix}"));
    match std::fs::rename(&accounts, &aside) {
        Ok(()) => Ok(Some(aside)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("{} was not moved aside: {e}", accounts.display())),
    }
}

/// Deletes every instance's `accounts-forgotten-*`: what sign-outs moved
/// aside and did not get to delete.
pub fn delete_forgotten(root: &Path) {
    let Ok(instances) = std::fs::read_dir(root) else {
        return;
    };
    for instance in instances.flatten() {
        let Ok(entries) = std::fs::read_dir(instance.path()) else {
            continue;
        };
        for entry in entries.flatten() {
            if entry.file_name().to_string_lossy().starts_with(FORGOTTEN) {
                delete(&entry.path());
            }
        }
    }
}

/// Deletes `path`, a directory moved aside; a failure waits for the next
/// launch.
pub fn delete(path: &Path) {
    match std::fs::remove_dir_all(path) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => log::warn!(
            "hatch: {} is deleted at the next launch: {e}",
            path.display()
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_sign_out_moves_every_account_aside_and_launch_deletes_it() {
        let root = tempfile::tempdir().unwrap();
        let (alice, bob) = (
            account_dir(root.path(), "entry", "user-a"),
            account_dir(root.path(), "entry", "user-b"),
        );
        let other = account_dir(root.path(), "other", "user-a");
        for dir in [&alice, &bob, &other] {
            std::fs::create_dir_all(dir.join("app-1")).unwrap();
            std::fs::write(dir.join("app-1/saved"), b"saved").unwrap();
        }
        assert_ne!(alice, bob);

        let aside = move_aside(root.path(), "entry").unwrap().unwrap();
        assert!(!alice.exists() && !bob.exists());
        assert!(
            aside
                .join(alice.file_name().unwrap())
                .join("app-1/saved")
                .exists()
        );
        // Nothing left to move: the next sign-out moves nothing.
        assert_eq!(move_aside(root.path(), "entry").unwrap(), None);

        delete_forgotten(root.path());
        assert!(!aside.exists());
        // Another instance's, and what is not aside, stay.
        assert!(other.join("app-1/saved").exists());
        assert!(root.path().join("entry").exists());
    }
}
