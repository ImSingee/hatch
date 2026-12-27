//! The platform UI's host contract (`hatch.host.*`) as this host serves it:
//! `docs/platform-ui-host.md` and `packages/hatch-platform-ui/app/host/contract.ts`.

/// The contract majors this host serves (`hello`'s `contract`).
pub const CONTRACT_MIN: u32 = 1;
pub const CONTRACT_MAX: u32 = 1;

pub const PREFIX: &str = "hatch.host.";

pub const HELLO: &str = "hatch.host.hello";
pub const SESSION_GET: &str = "hatch.host.session.get";
pub const SESSION_EXPIRED: &str = "hatch.host.session.expired";
pub const SESSION_SIGN_OUT: &str = "hatch.host.session.signOut";
pub const SESSION_CHANGED: &str = "hatch.host.session.changed";
pub const URL_OPEN: &str = "hatch.host.url.open";
pub const THEME_CHANGED: &str = "hatch.host.theme.changed";
pub const THEME_SHOWN: &str = "hatch.host.theme.shown";
pub const LANGUAGE_CHANGED: &str = "hatch.host.language.changed";
pub const CLIPBOARD_WRITE: &str = "hatch.host.clipboard.write";
pub const INSTANCES_CHOOSE: &str = "hatch.host.instances.choose";
pub const INSTANCES_LIST: &str = "hatch.host.instances.list";
pub const INSTANCES_ADD: &str = "hatch.host.instances.add";
pub const INSTANCES_REMOVE: &str = "hatch.host.instances.remove";
pub const INSTANCES_SELECT: &str = "hatch.host.instances.select";
pub const SIGN_IN_BEGIN: &str = "hatch.host.signIn.begin";
pub const SIGN_IN_CANCEL: &str = "hatch.host.signIn.cancel";
pub const SIGN_IN_ENDED: &str = "hatch.host.signIn.ended";
pub const APPS_OPEN: &str = "hatch.host.apps.open";
pub const APPS_ATTACH: &str = "hatch.host.apps.attach";
pub const APPS_CLOSE: &str = "hatch.host.apps.close";
pub const APPS_CLOSED: &str = "hatch.host.apps.closed";
pub const APPS_NAVIGATE: &str = "hatch.host.apps.navigate";
pub const WIDGETS_UNITS: &str = "hatch.host.widgets.units";
pub const WIDGETS_REFRESH: &str = "hatch.host.widgets.refresh";
pub const WIDGETS_STARTED: &str = "hatch.host.widgets.started";
pub const WIDGETS_REFRESHABLE: &str = "hatch.host.widgets.refreshable";
pub const WIDGETS_REFRESHED: &str = "hatch.host.widgets.refreshed";
pub const LINK_OPEN: &str = "hatch.host.link.open";
pub const ANNOUNCEMENTS_CHANGED: &str = "hatch.host.announcements.changed";
pub const STANDALONE_GET: &str = "hatch.host.standalone.get";
pub const STANDALONE_CREATE: &str = "hatch.host.standalone.create";
pub const STANDALONE_OPEN: &str = "hatch.host.standalone.open";
pub const STANDALONE_REMOVE: &str = "hatch.host.standalone.remove";
pub const MENU_BAR_GET: &str = "hatch.host.menuBar.get";
pub const MENU_BAR_SET: &str = "hatch.host.menuBar.set";
pub const MENU_BAR_LOGIN: &str = "hatch.host.menuBar.openAtLogin";
pub const MENU_BAR_CHANGED: &str = "hatch.host.menuBar.changed";
/// What the user of this device allowed the Apps.
pub const CONSENTS_LIST: &str = "hatch.host.consents.list";
pub const CONSENTS_WITHDRAW: &str = "hatch.host.consents.withdraw";
/// The Apps' servers on this device ([`crate::apps::device_http`]).
pub const SERVERS_STOP: &str = "hatch.host.servers.stop";
pub const SERVERS_CHANGED: &str = "hatch.host.servers.changed";
/// The first contract whose UI shows the servers, and what the user allowed.
pub const SERVERS_MINOR: u32 = 23;
/// The first contract whose UI shows the server of an App it did not open.
pub const SERVERS_RESTART_MINOR: u32 = 24;
pub const COMMAND: &str = "hatch.host.command";
/// Whether an App covers the platform UI, full screen: what the UI shows
/// meanwhile, nobody sees.
pub const COVERED: &str = "hatch.host.covered";
/// The first contract whose UI hears [`COVERED`].
pub const COVERED_MINOR: u32 = 20;

/// `@hatch/ui`'s own calls (not versioned), which every engine may make.
pub const THEME_GET: &str = "hatch.theme.get";
pub const THEME_EVENT: &str = "hatch.theme";
pub const NAV_SET_TITLE: &str = "hatch.nav.setTitle";
pub const NAV_SET_ROUTE: &str = "hatch.nav.setRoute";
pub const NAV_OPEN: &str = "hatch.nav.open";

/// The calls only the engine the host started as the instance picker gets.
pub const PICKER_CALLS: [&str; 6] = [
    INSTANCES_LIST,
    INSTANCES_ADD,
    INSTANCES_REMOVE,
    INSTANCES_SELECT,
    SIGN_IN_BEGIN,
    SIGN_IN_CANCEL,
];

/// The calls the host answers for the picker engine. Its grant names only
/// these (`app/src/builtin.rs`), so NSH refuses any other before it reaches
/// the host, which refuses them too.
pub const PICKER_HANDLED: [&str; 13] = [
    HELLO,
    SESSION_GET,
    URL_OPEN,
    THEME_GET,
    NAV_SET_TITLE,
    NAV_SET_ROUTE,
    NAV_OPEN,
    INSTANCES_LIST,
    INSTANCES_ADD,
    INSTANCES_REMOVE,
    INSTANCES_SELECT,
    SIGN_IN_BEGIN,
    SIGN_IN_CANCEL,
];

/// The calls the host answers for a signed-in engine, as above. The App
/// calls are refused where the host runs no Apps (it lists them in `hello`
/// only where it does).
pub const SIGNED_IN_HANDLED: [&str; 29] = [
    HELLO,
    SESSION_GET,
    SESSION_EXPIRED,
    SESSION_SIGN_OUT,
    URL_OPEN,
    THEME_GET,
    NAV_SET_TITLE,
    NAV_SET_ROUTE,
    NAV_OPEN,
    THEME_CHANGED,
    THEME_SHOWN,
    LANGUAGE_CHANGED,
    CLIPBOARD_WRITE,
    INSTANCES_CHOOSE,
    APPS_OPEN,
    APPS_ATTACH,
    APPS_CLOSE,
    WIDGETS_UNITS,
    WIDGETS_REFRESH,
    STANDALONE_GET,
    STANDALONE_CREATE,
    STANDALONE_OPEN,
    STANDALONE_REMOVE,
    MENU_BAR_GET,
    MENU_BAR_SET,
    MENU_BAR_LOGIN,
    CONSENTS_LIST,
    CONSENTS_WITHDRAW,
    SERVERS_STOP,
];

/// The calls refused in an application of one App, whose instance is the
/// App's, and so is its item in the menu bar; it has no page that shows what
/// the user allowed, and offers nothing that needs it.
pub const NOT_STANDALONE: [&str; 10] = [
    INSTANCES_ADD,
    INSTANCES_REMOVE,
    INSTANCES_SELECT,
    INSTANCES_CHOOSE,
    MENU_BAR_GET,
    MENU_BAR_SET,
    MENU_BAR_LOGIN,
    CONSENTS_LIST,
    CONSENTS_WITHDRAW,
    SERVERS_STOP,
];

/// The optional capabilities (`hello`'s `capabilities`) of the picker engine.
pub const PICKER_CAPABILITIES: [&str; 2] = ["url.open", "instances"];

/// The optional capabilities of a signed-in engine.
pub const SIGNED_IN_CAPABILITIES: [&str; 6] = [
    "url.open",
    "session.signOut",
    "theme",
    "language",
    "clipboard.write",
    "instances.choose",
];

/// The capabilities a signed-in engine gets where the host runs Apps.
pub const APPS_CAPABILITIES: [&str; 3] = ["apps.open", "apps.attach", "apps.close"];

/// The capability a signed-in engine gets where the host runs native Apps:
/// it runs their Desk widgets too.
pub const WIDGETS_CAPABILITY: &str = "widgets";

/// The capability that goes with it: the host draws each native App, and what
/// lies around it, in the theme the user gave that App, and takes
/// [`THEME_SHOWN`].
pub const APP_THEMES_CAPABILITY: &str = "appThemes";

/// The capability a signed-in engine gets with [`APPS_CAPABILITIES`]:
/// `apps.open` takes a page of the instance ([`crate::pages`]) as the
/// surface [`PAGE_SURFACE`].
pub const PAGES_CAPABILITY: &str = "pages";
pub const PAGE_SURFACE: &str = "page";

/// The capability a signed-in engine gets where the system hands the app
/// `hatch:` links.
pub const LINKS_CAPABILITY: &str = "links";

/// The capability a signed-in engine gets where the host saves the
/// instance's files to the user's Downloads folder: `url.open` takes
/// the mode [`DOWNLOAD_MODE`].
pub const DOWNLOADS_CAPABILITY: &str = "downloads";
pub const DOWNLOAD_MODE: &str = "download";

/// The capability every engine gets, the picker too, where the app was built
/// with a central server.
pub const ANNOUNCEMENTS_CAPABILITY: &str = "announcements";

/// The capability of every signed-in engine: the app has a menu, and sends
/// [`COMMAND`] for what the user chooses there about the page on screen.
pub const COMMANDS_CAPABILITY: &str = "commands";

/// The capability a signed-in engine gets where the host makes an application
/// of one App ([`crate::applications`]).
pub const STANDALONE_CAPABILITY: &str = "standalone";

/// The capability a signed-in engine gets where the host draws the Apps'
/// items in the menu bar ([`crate::menu_bar`]); in the application of one
/// App its own menu does what the calls do. A platform UI from before
/// [`MENU_BAR_MINOR`] has no page that brings a hidden item back.
pub const MENU_BAR_CAPABILITY: &str = "menuBar";
pub const MENU_BAR_MINOR: u32 = 18;

/// The capabilities a signed-in engine gets where Apps can have a server on
/// this device: what the user allowed them, and which have one.
pub const SERVERS_CAPABILITIES: [&str; 2] = ["consents", "servers"];

/// Schemes `url.open` opens: those the UI asks for (`app/core/links.ts`).
pub const OPENABLE_SCHEMES: [&str; 4] = ["https", "http", "mailto", "tel"];

/// The longest URL `url.open` takes.
pub const MAX_URL: usize = 8192;

/// The longest text `clipboard.write` takes, in bytes.
pub const MAX_COPIED: usize = 262_144;
