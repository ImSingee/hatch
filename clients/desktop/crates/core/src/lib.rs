//! The platform-neutral core of the Hatch desktop host: what it keeps, what
//! it asks instances, and how it answers the platform UI's host contract
//! (`docs/platform-ui-host.md`). The platform layers (AppKit, Win32) live in
//! the `hatch-desktop` crate and start the engines this core decides on.

pub mod announcements;
pub mod applications;
pub mod apps;
pub mod chunks;
pub mod contract;
pub mod downloads;
pub mod ground;
pub mod host;
pub mod instance;
pub mod links;
pub mod media;
pub mod menu_bar;
pub mod notices;
pub mod origin;
pub mod pages;
pub mod standalone;
pub mod store;
pub mod strict_json;
pub mod tongue;
pub mod trust;
pub mod ui_grant;
pub mod ui_package;
pub mod ui_packages;
pub mod updates;

#[cfg(test)]
mod test_server;
