/**
 * The `hatch.host.*` contract: what the platform UI asks of the native app
 * that hosts it (the desktop, iOS and Android shells), over NSH's
 * `host.call`, `host.post` and `host.on`. Documented in
 * `docs/platform-ui-host.md`; keep the two in step.
 *
 * Pure: no `nsh` import, so the validators run in unit tests.
 */

import { isWebLink } from '../core/announcements';
import {
  MAX_DEEP_LINK_FRAGMENT,
  MAX_DEEP_LINK_LENGTH,
} from '../core/shared/deep-link.gen';

/** The contract's major version: a host that serves no range including it
 * cannot run this UI. A minor change (a new call or field) keeps the major;
 * the UI checks `capabilities` before every optional call. */
export const HOST_CONTRACT_MAJOR = 1;
export const HOST_CONTRACT_MINOR = 29;

/** The calls of version 1. */
export const HOST_CALLS = {
  /** First call: the versions and capabilities the host has. */
  hello: 'hatch.host.hello',
  /** The instance the UI talks to and the signed-in user's token. */
  sessionGet: 'hatch.host.session.get',
  /** A post: the instance refused the token. */
  sessionExpired: 'hatch.host.session.expired',
  /** Opens a link: in the browser or the host's own web view. */
  urlOpen: 'hatch.host.url.open',
  /** Starts (or finds) an App session: the host runs the App. */
  appsOpen: 'hatch.host.apps.open',
  /** Shows a running App session in a view the UI renders. */
  appsAttach: 'hatch.host.apps.attach',
  /** Ends an App session. */
  appsClose: 'hatch.host.apps.close',
  /** A post: a widget session's card changed its grid units. */
  widgetsUnits: 'hatch.host.widgets.units',
  /** A post: refresh a widget session. */
  widgetsRefresh: 'hatch.host.widgets.refresh',
  /** Takes a photo with the camera, for an attachment. */
  cameraCapture: 'hatch.host.camera.capture',
  /** Whether this device gets push notifications from the instance. */
  pushGet: 'hatch.host.push.get',
  /** Turns push on (asking the system's permission and registering
   * the device) or off (unregistering it). */
  pushSet: 'hatch.host.push.set',
  /** Shows the system's notification settings for the app. */
  pushOpenSettings: 'hatch.host.push.openSettings',
  /** A post: notifications the instance no longer has. */
  notificationsDeleted: 'hatch.host.notifications.deleted',
  /** Signs out: the host ends every App session, forgets the
   * session and sends `session.changed` with `null`. */
  sessionSignOut: 'hatch.host.session.signOut',
  /** A post: the user picked another theme or accent on the
   * instance, for everything or for one App; the host reads them again and
   * restyles every engine. */
  themeChanged: 'hatch.host.theme.changed',
  /** A post: the App whose own theme the UI draws around it now. */
  themeShown: 'hatch.host.theme.shown',
  /** A post: the language the user's preference names, for the
   * host's own text; `null` while they have picked none. */
  languageChanged: 'hatch.host.language.changed',
  /** Shows the notices of the software the app is built with. */
  licensesShow: 'hatch.host.licenses.show',
  /** Puts text on the clipboard. Nothing reads it. */
  clipboardWrite: 'hatch.host.clipboard.write',
  /** What the device's user allowed the Apps of this account here. */
  consentsList: 'hatch.host.consents.list',
  /** Takes back one of those. */
  consentsWithdraw: 'hatch.host.consents.withdraw',
  /** What an App offers to run from the home screen. */
  actionsList: 'hatch.host.actions.list',
  /** Asks the launcher to put one of those on the home screen. */
  actionsPin: 'hatch.host.actions.pin',
  /** Ends the server an App has on this device. */
  serversStop: 'hatch.host.servers.stop',
  /** In a signed-in engine: leave for the instance picker. */
  instancesChoose: 'hatch.host.instances.choose',
  /** In the picker only: the saved instances. */
  instancesList: 'hatch.host.instances.list',
  /** In the picker only: checks an instance and saves it. */
  instancesAdd: 'hatch.host.instances.add',
  /** In the picker only: signs out there and forgets the instance. */
  instancesRemove: 'hatch.host.instances.remove',
  /** In the picker only: runs the platform UI for a saved instance
   * that has a session. */
  instancesSelect: 'hatch.host.instances.select',
  /** In the picker only: starts the native sign-in to an instance. */
  signInBegin: 'hatch.host.signIn.begin',
  /** A post, in the picker only: stops a sign-in. */
  signInCancel: 'hatch.host.signIn.cancel',
  /** Whether this computer has an application of one App. */
  standaloneGet: 'hatch.host.standalone.get',
  /** Makes that application, or makes it again. */
  standaloneCreate: 'hatch.host.standalone.create',
  /** Opens it. */
  standaloneOpen: 'hatch.host.standalone.open',
  /** Ends its session and deletes it with its data. */
  standaloneRemove: 'hatch.host.standalone.remove',
  /** The Apps' items in this computer's menu bar. */
  menuBarGet: 'hatch.host.menuBar.get',
  /** Shows or hides one of them. */
  menuBarSet: 'hatch.host.menuBar.set',
  /** Whether the system opens the app when the user logs in. */
  menuBarOpenAtLogin: 'hatch.host.menuBar.openAtLogin',
} as const;

/** The events of version 1 (`host.on`). */
export const HOST_EVENTS = {
  /** The host signed in again, switched user or instance, or signed out. */
  sessionChanged: 'hatch.host.session.changed',
  /** An App session ended (the user closed it, or it crashed). */
  appsClosed: 'hatch.host.apps.closed',
  /** An App session asked to open an App (`hatch.nav.open`). */
  appsNavigate: 'hatch.host.apps.navigate',
  /** An App session is at another route of the App's own. */
  appsRoute: 'hatch.host.apps.route',
  /** A widget session's entry module ran. */
  widgetsStarted: 'hatch.host.widgets.started',
  /** A widget session says whether it refreshes. */
  widgetsRefreshable: 'hatch.host.widgets.refreshable',
  /** A widget session finished a refresh. */
  widgetsRefreshed: 'hatch.host.widgets.refreshed',
  /** Push turned on or off, or the system's permission changed. */
  pushChanged: 'hatch.host.push.changed',
  /** The user opened a push from the instance: the UI shows that
   * notification. */
  pushOpened: 'hatch.host.push.opened',
  /** In the picker: a sign-in ended (approved, declined, expired,
   * failed). */
  signInEnded: 'hatch.host.signIn.ended',
  /** In a signed-in engine: the user opened a `hatch:` link to a
   * page of this instance; the UI shows that page. */
  linkOpen: 'hatch.host.link.open',
  /** Where the display folds across the engine's surface, once after
   * `hello` and again on every change. */
  windowChanged: 'hatch.host.window.changed',
  /** The announcements to show, once after `hello` and again on every
   * change. */
  announcementsChanged: 'hatch.host.announcements.changed',
  /** In a signed-in engine: the user chose a command of the app's
   * menu that is about what the UI shows. */
  command: 'hatch.host.command',
  /** What `menuBar.get` answers may have changed. */
  menuBarChanged: 'hatch.host.menuBar.changed',
  /** An App fills the screen over the UI, or no longer does. */
  covered: 'hatch.host.covered',
  /** The Apps that have a server on this device, whenever they change. */
  serversChanged: 'hatch.host.servers.changed',
} as const;

/** Calls `@hatch/ui` makes on its own (`docs/app-native-runtime.md`): the
 * shell's theme, the page title and route, a card link's App. A host may
 * refuse them: the library then keeps its built-in theme, route and title. */
export const LIBRARY_HOST_CALLS = [
  'hatch.theme.get',
  'hatch.nav.setTitle',
  'hatch.nav.setRoute',
  'hatch.nav.open',
] as const;

/** Every call the UI's `nsh.json` grants (`capabilities.host`). */
export const GRANTED_HOST_CALLS: readonly string[] = [
  ...Object.values(HOST_CALLS),
  ...LIBRARY_HOST_CALLS,
];

/** The calls every version 1 host answers. */
export const REQUIRED_HOST_CALLS: readonly string[] = [
  HOST_CALLS.hello,
  HOST_CALLS.sessionGet,
  HOST_CALLS.sessionExpired,
];

/** What a host lists in `capabilities` for each group of optional calls
 * it answers. Some are a call's name after `hatch.host.` (`url.open`);
 * others name a group (`widgets`, `push`, `theme`, `language`,
 * `licenses`, `consents`, `actions`), whose calls each one documents. */
export type HostCapability =
  | 'url.open'
  | 'apps.open'
  | 'apps.attach'
  | 'apps.close'
  /** The host runs Desk widgets as App sessions on `widget:<id>`
   * surfaces (`apps.open` with `widget`), takes `widgets.units` and
   * `widgets.refresh`, and sends the `widgets.*` events. The UI uses it
   * only with `apps.open`, `apps.attach` and `apps.close`. */
  | 'widgets'
  /** 1.21: `widgets` includes those of the `web` runtime. Without it the UI
   * shows their page in a web view of its own. */
  | 'widgets.web'
  /** 1.21: the host says where in the App a session is (`apps.route`), and
   * `apps.open` takes a session that runs to the route it names. */
  | 'apps.route'
  | 'camera.capture'
  /** The device takes push notifications. The host answers
   * `push.get`, `push.set` and `push.openSettings` and sends
   * `push.changed` and `push.opened`. */
  | 'push'
  /** 1.16: the host takes back the pushes it shows of deleted
   * notifications (`notifications.deleted`). */
  | 'notifications.deleted'
  /** The host signs out when the user asks here
   * (`session.signOut`). */
  | 'session.signOut'
  /** The host applies the user's theme to every engine and reads it
   * again on `theme.changed`. */
  | 'theme'
  /** 1.25: the host draws each App, and what lies around it, in the theme
   * the user gave that App (`/api/theme/native?app=<id>`), and takes
   * `theme.shown`. */
  | 'appThemes'
  /** The host takes the user's language (`language.changed`). */
  | 'language'
  /** The host shows its open source notices (`licenses.show`). */
  | 'licenses'
  /** 1.29: the host puts text on the clipboard (`clipboard.write`). In a
   * browser the page does. */
  | 'clipboard.write'
  /** 1.17: the host keeps what the device's user allowed each App
   * (`consents.list`), and takes it back (`consents.withdraw`). */
  | 'consents'
  /** 1.27: the device's launcher takes an App's actions: the host says what
   * an App offers (`actions.list`) and asks for one (`actions.pin`). */
  | 'actions'
  /** 1.23: Apps can have an HTTP server on this device
   * (`docs/device-http.md`): the host says which do (`servers.changed`)
   * and ends one (`servers.stop`). 1.24: also of an App the UI did not
   * open, which the host started again with itself. */
  | 'servers'
  /** This engine is the instance picker: the host started the
   * built-in copy, signed out, to manage instances and sign in. It answers
   * `instances.list`, `add`, `remove`, `select` and `signIn.*` and sends
   * `signIn.ended`. No engine with a session lists it. */
  | 'instances'
  /** A signed-in engine may leave for the picker
   * (`instances.choose`). */
  | 'instances.choose'
  /** The host opens `hatch:` links: it sends `link.open` with the
   * page's path on this instance. */
  | 'links'
  /** The host reports where the display folds across the engine's
   * surface (`window.changed`). */
  | 'window'
  /** 1.8: `url.open` takes the mode `download`: the host saves a file of
   * the instance with the session: to the user's Downloads folder, or on
   * a phone where the user picks. */
  | 'downloads'
  /** The host gets announcements from the central server and sends
   * `announcements.changed`. Every engine lists it, the picker too. */
  | 'announcements'
  /** 1.10: `apps.open` takes a page of the instance (`PageOpenRequest`),
   * which the host shows signed in, in a web view of its own. The UI uses
   * it only with `apps.open`, `apps.attach` and `apps.close`. */
  | 'pages'
  /** The app has a menu, and sends `command` for what the user
   * chooses there. */
  | 'commands'
  /** The host makes an application of one App on this computer: it answers
   * `standalone.get`, `create`, `open` and `remove`. */
  | 'standalone'
  /** The host shows Apps' items in the menu bar: it answers `menuBar.get`,
   * `set` and `openAtLogin`, and sends `menuBar.changed`. */
  | 'menuBar'
  /** 1.22: the host registers `CHAT_TEXT_COMPONENT`, which takes what an
   * open chat says: a browser finds and selects only what is in its page. */
  | 'chat.text';

const CAPABILITIES: readonly HostCapability[] = [
  'url.open',
  'apps.open',
  'apps.attach',
  'apps.close',
  'widgets',
  'widgets.web',
  'apps.route',
  'camera.capture',
  'push',
  'notifications.deleted',
  'session.signOut',
  'theme',
  'appThemes',
  'language',
  'licenses',
  'clipboard.write',
  'consents',
  'actions',
  'servers',
  'instances',
  'instances.choose',
  'links',
  'window',
  'downloads',
  'announcements',
  'pages',
  'commands',
  'standalone',
  'menuBar',
  'chat.text',
];

/** What the UI sends with `hello`. */
export type HelloRequest = {
  contract: { major: number; minor: number };
  /** The UI bundle's version. */
  ui: string;
};

/** What the host answers to `hello`. */
export type HelloResponse = {
  /** The majors it serves, `min` to `max`. */
  contract: { min: number; max: number };
  host: { name: string; version: string; platform: string };
  /** The optional calls it answers; names it does not know are dropped. */
  capabilities: HostCapability[];
  /** The language the user picked, as `language.changed` said last: shown
   * until the UI read it from the instance, and by the picker. `null`: the
   * device's. Absent: the host keeps none (before minor 13). */
  language?: string | null;
  /** In the application of one App: that App, the only one the host runs
   * there. */
  app?: StandaloneApp;
};

/** The App an application is made of: its instance's origin and its id
 * there, and its slug and name when the application was made. */
export type StandaloneApp = {
  origin: string;
  id: string;
  slug: string;
  name: string;
};

/** The signed-in user, for display. */
export type HostUser = { id: string; name: string; email: string | null };

/** `session.get`'s answer, and `session.changed`'s payload; `null` while
 * signed out. */
export type HostSession = {
  /** `https://host[:port]` (`http://` on loopback only), without a path. */
  origin: string;
  /** Sent as `Authorization: Bearer`; never stored by the UI. `null` (1.21):
   * the UI runs in a page of the instance, and the browser sends the
   * session's cookie itself. */
  token: string | null;
  user: HostUser;
} | null;

/** `session.expired`'s payload: the origin and token that were refused. */
export type SessionExpired = { origin: string; token: string | null };

/** `url.open`. `inApp`: the host's web view, where it has one; else the
 * browser. */
export type UrlOpenRequest = {
  url: string;
  /** `download`: only where the host lists `downloads`. */
  mode: 'browser' | 'inApp' | 'download';
};
export type UrlOpenResponse = { opened: boolean };

/** How an App's live deployment shows its frontend: on the host's NSH
 * runtime from the signed package, or as a web page. */
export type AppRuntime = 'native' | 'web';

/** Where an App session shows. `app`: the App's own screen.
 * `widget:<id>`: one of the App's Desk widgets, by its id in the
 * App's manifest, on a host that lists `widgets`. */
export type AppSurface = 'app' | `widget:${string}`;

/** A widget's footprint on the Desk, in grid units: up to 12 columns and
 * 100 rows. */
export type WidgetUnits = { w: number; h: number };

/** `apps.open`'s `widget`, with every `widget:<id>` surface: the
 * placement it shows and its grid units at the open. */
export type WidgetOpen = {
  /** The Desk placement: one session per placement, so a widget placed
   * twice runs twice. */
  instanceId: string;
  units: WidgetUnits;
  /** With a `web` widget: the dashboard of the placement. */
  dashboardId?: string;
};

/** `apps.open`: runs an App, or finds the session that already runs it for
 * this `surface`. */
export type AppsOpenRequest = {
  appId: string;
  /** The App's slug, as the instance listed it: the web player's address
   * (`/app/<slug>/embed/`) and a name for the host's own messages. */
  slug: string;
  /** The App's name, for the host's own messages and window titles. */
  name: string;
  /** How the live deployment runs, as the instance listed it. The host
   * checks it again from what it loads (`GetApp`, the package). */
  runtime: AppRuntime;
  surface: AppSurface;
  /** Where the App opens: its own route, `''` for its home. */
  route: string;
  /** With the route `''`, on a host that lists `apps.route`: its home is
   * meant, also for an App that runs, which else stays where it is. */
  home?: true;
  /** The keyboard chords the App handles itself (`keyboard.reserve` of its
   * live deployment, as its manifest writes them), when it names any: a host
   * that hands `UI_CHORDS` back leaves these to the App. */
  reserved?: readonly string[];
  /** With a `widget:<id>` surface only. */
  widget?: WidgetOpen;
};

/** The UI's shortcuts that work everywhere (⌘K, its search). An App on
 * screen has the keyboard to itself, so a host that can hands a press of
 * these back to the UI, unless the App reserved it. `mod` is Command on
 * Apple platforms, Control elsewhere. */
export const SEARCH_CHORD = 'mod+k';
export const UI_CHORDS: readonly string[] = [SEARCH_CHORD];

/** `apps.open` for a page of the instance that only the web has (1.10,
 * `pages`): a session of its own, shown with `apps.attach` and ended like
 * an App's. Only a path `isPagePath` (`../core/pages`) takes; the host
 * checks it again and answers `not_found` for any other. */
export type PageOpenRequest = {
  surface: 'page';
  /** The page's path on the instance, with its query and fragment. */
  path: string;
};

/** Why `apps.open` did not start the App. An open set: the UI shows a
 * generic failure for a code it does not know. */
export type AppsOpenErrorCode =
  /** The instance has no such App for the signed-in user. */
  | 'not_found'
  /** The App has no live deployment to run. */
  | 'not_deployed'
  /** The host cannot show this runtime (a web App on a host without a web
   * view, a native App on one without the App runtime). */
  | 'unsupported_runtime'
  /** The signed package did not arrive: the instance failed, the network
   * broke off. Trying again may help. */
  | 'package_unavailable'
  /** The package failed verification: a bad signature, a revoked key. */
  | 'untrusted_package'
  /** The package needs a newer host (its NSH release or its App
   * compatibility version), or is older than the host still runs. */
  | 'incompatible_package'
  /** The host runs as many App sessions as it allows. */
  | 'too_many'
  /** A web App or a page was led to one the host may not show, such as the
   * sign-in page of a proxy in front of the instance. */
  | 'page_refused'
  | (string & {});

export type AppsOpenResponse =
  | {
      sessionId: string;
      /** `embedded`: the UI shows the session in a view of its own
       * (`apps.attach`). `external`: the host shows it itself (a window of
       * its own, the browser). Defaults to `embedded`. */
      presentation: 'embedded' | 'external';
    }
  | { error: { code: AppsOpenErrorCode; message: string } };

/** `standalone.*`: the App, of the instance the UI is signed in to. */
export type StandaloneRequest = { appId: string };
/** `standalone.get`: whether this computer has its application. */
export type StandaloneGetResponse = { made: boolean };
/** Why the host did not make or remove an application: one of `apps.open`'s
 * codes, `running` (it is open and did not quit), `not_writable` (the user
 * may not write to its folder), `not_signed` (the system did not sign it) or
 * `failed`. */
export type StandaloneError = {
  code:
    | 'running'
    | 'not_writable'
    | 'not_signed'
    | 'failed'
    | AppsOpenErrorCode;
  message: string;
};
export type StandaloneCreateResponse =
  | { made: true }
  | { error: StandaloneError };
export type StandaloneOpenResponse = { opened: boolean };
/** `signedOut`: whether its session is gone from this computer. When it is
 * not, the instance still takes that session. */
export type StandaloneRemoveResponse =
  | { signedOut: boolean }
  | { error: StandaloneError };

/** `menuBar.set`: the App, of the instance the UI is signed in to. */
export type MenuBarSetRequest = { appId: string; shown: boolean };
export type MenuBarOpenAtLoginRequest = { open: boolean };
/** An App that may have an item and sent one. `shown`: the user has not
 * hidden it on this computer. `fits` is false for one that shows once
 * another leaves: the host draws only so many. `elsewhere`: the App's own
 * application runs and holds the item, shown there or hidden, so `shown`
 * counts once it has quit. */
export type MenuBarApp = {
  appId: string;
  name: string;
  shown: boolean;
  fits: boolean;
  elsewhere: boolean;
};
/** What every `menuBar.*` call answers. `items` is `null` until the host read
 * them from the instance, `openAtLogin` where the host offers no such
 * setting; `needsApproval` waits for the user in the system's settings. */
export type MenuBarState = {
  items: MenuBarApp[] | null;
  openAtLogin: 'off' | 'on' | 'needsApproval' | null;
};
/** `menuBar.openAtLogin` was refused: `not_offered` or `failed`. */
export type MenuBarOpenAtLoginResponse =
  | MenuBarState
  | { error: { code: string; message: string } };

/** `covered`: an App fills the screen over the UI, which stays as it is
 * under it. `false` comes however that ends. */
export type CoveredEvent = { covered: boolean };

/** `servers.stop`: the App session whose server ends. */
export type ServersStopRequest = { sessionId: string };

/** An App session with a server on this device. */
export type HostServer = {
  sessionId: string;
  /** Whose session it is; `null` from a host older than 1.24. */
  appId: string | null;
  /** Others can reach it now. */
  reachable: boolean;
  /**
   * What it waits for otherwise: `no-network`, `network-changed` or
   * `no-port`, both of which end once the user opens the App, or
   * `unconfirmed` (whether it is still granted). More may come.
   */
  reason: string | null;
};

/** `servers.changed`: every App session that has one now. */
export type ServersChangedEvent = { servers: HostServer[] };

/** `apps.attach`: shows a running App session in the view the UI names:
 * the `viewId` of a `HatchAppSurface` native component the UI renders
 * (`APP_SURFACE_COMPONENT`). The host moves the session's view there and
 * out of any view it showed in before. */
export type AppsAttachRequest = {
  sessionId: string;
  viewId: string;
  /** The view is beside a screen, which goes on naming the browser's tab.
   * Other hosts have nothing to do with it. */
  beside?: true;
};
/** `false` when the session has ended: the UI opens the App again. */
export type AppsAttachResponse = { attached: boolean };
/** `apps.close`: ends an App session; ending one that has ended already
 * changes nothing. */
export type AppsCloseRequest = {
  sessionId: string;
  /** 1.19: the user closes the App, so what it plays stops too. Left out
   * for any other end, as when the App starts again. */
  byUser?: true;
};
/** Why an App session ended. Hosts may send others: the UI reads a reason
 * it does not know as `closed` (`readAppsClosed`). */
export type AppsClosedReason =
  /** The user closed it outside this UI, or the UI asked (`apps.close`). */
  | 'closed'
  /** Its engine stopped: an error, a heap limit, a timeout. */
  | 'crashed'
  /** The host stopped it to run another App. */
  | 'evicted'
  /** The host signed out or switched user or instance. */
  | 'signed_out';

const CLOSED_REASONS: readonly AppsClosedReason[] = [
  'closed',
  'crashed',
  'evicted',
  'signed_out',
];
/** `apps.closed`'s payload. */
export type AppsClosedEvent = { sessionId: string; reason: AppsClosedReason };

/** `hatch.host.widgets.units` (a post): the widget session's card now
 * spans `units`. */
export type WidgetsUnitsPost = { sessionId: string; units: WidgetUnits };
/** `hatch.host.widgets.refresh` (a post): the host sends the widget
 * `hatch.widget.refresh { requestId }`. */
export type WidgetsRefreshPost = { sessionId: string; requestId: string };
/** `hatch.host.widgets.started`: the widget's entry module ran. */
export type WidgetStartedEvent = { sessionId: string };
/** `hatch.host.widgets.refreshable`: the widget said whether it refreshes
 * (`hatch.widget.refreshable`). */
export type WidgetRefreshableEvent = { sessionId: string; supported: boolean };
/** `hatch.host.widgets.refreshed`: the widget finished the refresh
 * `requestId` (`hatch.widget.refreshed`). */
export type WidgetRefreshedEvent = {
  sessionId: string;
  requestId: string;
  ok: boolean;
};
/** `hatch.host.apps.navigate`: the App session asked to open the App
 * `slug` at `route` (`hatch.nav.open`). */
export type AppsNavigateEvent = {
  sessionId: string;
  slug: string;
  route: string;
};

/** `hatch.host.apps.route` (1.21): where in its App the session now is; `''`
 * the App's home, or a route too long to name. */
export type AppsRouteEvent = { sessionId: string; route: string };

/** The name of the native component a host registers for `apps.attach`:
 * a view that shows whichever App session the host attaches to its
 * `viewId`, and nothing before that. Where no host registered it (`nsh
 * run`), NSH renders an empty view. */
export const APP_SURFACE_COMPONENT = 'HatchAppSurface';

/** The native component of an open chat's text (capability `chat.text`),
 * which shows nothing. Its event `reveal` asks for a message by its key. */
export const CHAT_TEXT_COMPONENT = 'HatchChatText';

export type ChatText = {
  /** The row of the message `key` has the test id `<rows>/<key>`. */
  rows: string;
  /** Every message of the chat, oldest first. */
  keys: readonly string[];
  /** What the messages say, as plain text, by key. A long chat's come in
   * parts, the newest messages' first. */
  texts: Readonly<Record<string, string>>;
  /** The same of those that still change. */
  live: Readonly<Record<string, string>>;
};

/** `camera.capture`: one photo, or `null` when the user cancelled. */
export type CameraCaptureResponse = {
  name: string;
  type: string;
  /** Base64 of the image bytes. */
  data: string;
} | null;

/** Whether the system lets the app show notifications: `prompt` until the
 * user was asked. Hosts may send others: the UI reads one it does not know
 * as `prompt`. */
export type PushPermission = 'granted' | 'denied' | 'prompt';

const PUSH_PERMISSIONS: readonly PushPermission[] = [
  'granted',
  'denied',
  'prompt',
];

/** `push.get`'s answer and `push.changed`'s payload. `enabled`: the
 * host registered this device with the instance (`RegisterDevice`, under
 * the native session whose token the UI has), so `GetCurrentDevice` names
 * it. */
export type PushState = { enabled: boolean; permission: PushPermission };

/** `push.opened`'s payload: the notification whose push the user
 * opened, on the instance the session names. */
export type PushOpenedEvent = { notificationId: string };

/** `push.set`. */
export type PushSetRequest = { enabled: boolean };

/** Why `push.set` did not change push. An open set: the UI shows a
 * generic failure for a code it does not know. */
export type PushErrorCode =
  /** The user refused notifications: only the system settings turn them
   * on (`push.openSettings`). */
  | 'permission_denied'
  /** The instance refused the device, or the system gave no token. */
  | 'registration_failed'
  /** This build or device cannot receive pushes. */
  | 'unavailable'
  | (string & {});

export type PushSetResponse =
  | PushState
  | { error: { code: PushErrorCode; message: string } };

/** How many notifications one `notifications.deleted` names at most. */
export const MAX_DELETED_NOTIFICATIONS = 100;

/** `notifications.deleted`'s payload. */
export type NotificationsDeletedPost = { notificationIds: string[] };

/** `session.signOut`'s answer: whether the host signed out here
 * (whether or not the instance could be told), or why it could not. */
export type SessionSignOutResponse =
  | { signedOut: boolean }
  | { error: { code: string; message: string } };

/** `theme.shown`: an App with a theme of its own has the whole surface, its
 * title bar included, whether it runs, opens or could not. The host draws
 * what it owns around the surface (the status and navigation bars, a
 * window's title bar) in that App's theme until the next post; `null`: in
 * the user's. */
export type ThemeShownPost = { appId: string | null };

/** `language.changed`'s payload: the user's language preference on
 * the instance (`en`, `zh-CN`), `null` while they have picked none. */
export type LanguageChangedPost = { language: string | null };

/** `licenses.show`'s answer. */
export type LicensesShowResponse = { opened: boolean };

/** `clipboard.write`: `text` takes the place of what is on the clipboard. At
 * most 262,144 bytes of UTF-8. The UI asks only when the user presses a copy
 * button. */
export type ClipboardWriteRequest = { text: string };

/** `clipboard.write`'s answer: whether the text is there now. */
export type ClipboardWriteResponse = { copied: boolean };

/** What the user of this device allowed one App here: a sensitive native
 * capability. */
export type HostConsent = {
  appId: string;
  /** The capability's id (`alarm`); a later host may name one this UI does
   * not know. */
  capability: string;
  /** What of it they allowed: the capability's params and their values (the
   * types of `health`, say). Absent: the host does not say. */
  params?: Record<string, string[]>;
  /** When they last allowed it, ISO 8601; `null` when the host cannot
   * tell. */
  at: string | null;
};

/** `consents.withdraw`'s request. */
export type ConsentsWithdrawRequest = { appId: string; capability: string };

/** `consents.withdraw`'s answer: whether the App no longer has it. */
export type ConsentsWithdrawResponse = { withdrawn: boolean };

/** An action an App offers outside its window (`docs/app-actions.md`). */
export type HostAppAction = { name: string; title: string };

/** `actions.list`'s request. */
export type ActionsListRequest = { appId: string };

/** `actions.pin`'s request. */
export type ActionsPinRequest = { appId: string; name: string };

/** `actions.pin`'s answer: whether the launcher now asks the user. What they
 * say to it, the host does not learn. */
export type ActionsPinResponse = { asked: boolean };

/** A saved instance, as `instances.list` names it. */
export type SavedInstance = {
  /** The origin, as `instanceOrigin` writes it. */
  origin: string;
  /** The account signed in there; `null` while none is (never signed in,
   * signed out, or the session ended). */
  user: HostUser | null;
  /** The instance refused its last session: the picker asks to sign in
   * again. */
  expired: boolean;
};

/** `instances.list`'s answer. */
export type InstancesListResponse = {
  /** The saved instances, most recently used first. */
  instances: SavedInstance[];
  /** The instance the host ran last (or still runs, beneath the picker);
   * `null` before the first one. */
  current: string | null;
};

/** `instances.add`: the origin as the user typed it, written as
 * `instanceOrigin` writes it (the UI does that first; the host checks it
 * again). */
export type InstancesAddRequest = { origin: string };

/** Why `instances.add` did not save the instance. An open set: the UI
 * shows a generic failure for a code it does not know. */
export type InstancesAddErrorCode =
  /** Not `https://host[:port]` (or `http://` on loopback). */
  | 'invalid_origin'
  /** No answer: the network, a timeout, a certificate the system refused. */
  | 'unreachable'
  /** It answered, but not as a Hatch instance does. */
  | 'not_hatch'
  | (string & {});

export type InstancesAddResponse =
  | { instance: SavedInstance }
  | { error: { code: InstancesAddErrorCode; message: string } };

/** `instances.remove` and `instances.select`. */
export type InstanceRequest = { origin: string };

/** `instances.remove`'s answer: `false` when no such instance was
 * saved. */
export type InstancesRemoveResponse = { removed: boolean };

/** Why `instances.select` did not switch. An open set. */
export type InstancesSelectErrorCode =
  /** No such instance is saved. */
  | 'not_found'
  /** No session is saved for it: sign in first. */
  | 'signed_out'
  | (string & {});

/** `instances.select`'s answer. The host stops this engine once it
 * switched, so the UI may never read `{ selected: true }`. */
export type InstancesSelectResponse =
  | { selected: boolean }
  | { error: { code: InstancesSelectErrorCode; message: string } };

/** `signIn.begin`: the saved instance to sign in to. */
export type SignInBeginRequest = { origin: string };

/** Why `signIn.begin` did not start. An open set. */
export type SignInBeginErrorCode =
  /** No such instance is saved. */
  | 'not_found'
  /** No answer from the instance. */
  | 'unreachable'
  /** The instance answered that it cannot serve now (a 5xx, too many
   * requests). The UI shows its generic failure. */
  | 'unavailable'
  /** The instance refused to start a sign-in for this app: one too old
   * for its sign-in client, or with sign-in turned off. */
  | 'refused'
  /** The instance named its sign-in page under another address than the
   * one saved (`localhost` for `127.0.0.1`): it goes by that one. */
  | 'other_origin'
  | (string & {});

/** A sign-in the host started: the user approves `userCode` on the
 * instance's page at `verificationUrl`, in the browser. */
export type SignInAttempt = {
  /** Names the attempt in `signIn.cancel` and `signIn.ended`. */
  attemptId: string;
  /** The code the instance's page shows, for the user to compare. */
  userCode: string;
  /** `<origin>/cli/authorize?user_code=<userCode>`. */
  verificationUrl: string;
  /** When the host gives up, in milliseconds since the epoch. */
  expiresAt: number;
};

export type SignInBeginResponse =
  | SignInAttempt
  | { error: { code: SignInBeginErrorCode; message: string } };

/** `signIn.cancel` (a post). */
export type SignInCancelPost = { attemptId: string };

/** How a sign-in ended. An open set: the UI reads one it does not
 * know as `failed`. */
export type SignInOutcome =
  /** The host saved the session and now runs the platform UI for the
   * instance: this engine stops. */
  | 'signed_in'
  /** The user declined the request on the instance. */
  | 'denied'
  /** The request expired before anyone approved it. */
  | 'expired'
  /** The instance serves a platform UI for a newer host contract than
   * this app serves: update the app. */
  | 'too_new'
  /** The instance serves a platform UI for an older host contract than
   * this app still serves: update the instance. */
  | 'too_old'
  /** Anything else: an answer the host could not use, a session the
   * instance refused at once. */
  | 'failed';

const SIGN_IN_OUTCOMES: readonly SignInOutcome[] = [
  'signed_in',
  'denied',
  'expired',
  'too_new',
  'too_old',
  'failed',
];

/** `signIn.ended`'s payload. */
export type SignInEndedEvent = { attemptId: string; outcome: SignInOutcome };

/** `instances.choose`'s answer: whether the host shows the picker. */
export type InstancesChooseResponse = { opened: boolean };

/** A host answer the UI cannot use. */
export class HostContractError extends Error {
  constructor(
    readonly code: 'invalid_answer' | 'incompatible',
    message: string,
  ) {
    super(message);
    this.name = 'HostContractError';
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown, max = 2048): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max;
}

function invalid(what: string): HostContractError {
  return new HostContractError(
    'invalid_answer',
    `The host sent an invalid ${what}.`,
  );
}

function readStandaloneApp(value: unknown): StandaloneApp {
  const origin = record(value) ? instanceOrigin(value.origin) : null;
  if (
    !record(value) ||
    !origin ||
    !text(value.id, 191) ||
    !text(value.slug, 191) ||
    !text(value.name, 1024)
  )
    throw invalid('App of its own');
  return { origin, id: value.id, slug: value.slug, name: value.name };
}

/** Reads `hello`'s answer; throws `incompatible` when the host serves no
 * range including this UI's major. */
export function readHello(value: unknown): HelloResponse {
  if (!record(value) || !record(value.contract) || !record(value.host))
    throw invalid('hello answer');
  const { min, max } = value.contract;
  if (
    !Number.isSafeInteger(min) ||
    !Number.isSafeInteger(max) ||
    (min as number) < 1 ||
    (max as number) < (min as number)
  )
    throw invalid('contract range');
  const { name, version, platform } = value.host;
  if (!text(name, 200) || !text(version, 200) || !text(platform, 50))
    throw invalid('host description');
  const language = value.language;
  if (!Array.isArray(value.capabilities)) throw invalid('capability list');
  if (
    HOST_CONTRACT_MAJOR < (min as number) ||
    HOST_CONTRACT_MAJOR > (max as number)
  )
    throw new HostContractError(
      'incompatible',
      `The host serves contract ${min}–${max}; this UI needs ${HOST_CONTRACT_MAJOR}.`,
    );
  return {
    contract: { min: min as number, max: max as number },
    host: { name, version, platform },
    capabilities: CAPABILITIES.filter((capability) =>
      (value.capabilities as unknown[]).includes(capability),
    ),
    ...(language === undefined
      ? {}
      : { language: text(language, 35) ? language : null }),
    ...(value.app === undefined ? {} : { app: readStandaloneApp(value.app) }),
  };
}

/** Hosts whose plain `http://` never leaves the device, as the URL
 * standard writes them. */
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The instance's origin as the URL standard writes it (`new URL(value)
 * .origin`: lower case, no default port, an IPv4 address in dotted decimal,
 * an IPv6 address compressed), or `null` when `value` is not
 * `https://host` (or `http://` on this device's loopback) with an optional
 * port and nothing after it. Every request carries the session token,
 * which plain HTTP over a network would give away, so the UI refuses it as
 * the Mobile app does. Every origin the UI compares (a response's, a
 * link's) is written the same way, so `https://127.1` and
 * `https://127.0.0.1` are one instance. */
export function instanceOrigin(value: unknown): string | null {
  if (!text(value, 300)) return null;
  if (
    !/^https?:\/\/([A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(:\d{1,5})?\/?$/i.test(
      value,
    )
  )
    return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const origin = url.origin;
  if (!origin || origin === 'null' || url.pathname !== '/') return null;
  if (url.protocol === 'http:' && !LOOPBACK.has(url.hostname)) return null;
  return origin;
}

/** A session token as a host may hold one: printable ASCII, at most 8 KiB
 * (the limit the hosts apply to the token they get at sign-in). */
export function sessionToken(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 8192 &&
    /^[\x21-\x7e]+$/.test(value)
  );
}

/** Reads `session.get`'s answer or `session.changed`'s payload. */
export function readSession(value: unknown): HostSession {
  if (value === null) return null;
  if (!record(value) || !record(value.user)) throw invalid('session');
  const origin = instanceOrigin(value.origin);
  if (!origin) throw invalid('instance origin');
  const { token } = value;
  if (token !== null && !sessionToken(token)) throw invalid('session token');
  return { origin, token, user: readUser(value.user) };
}

/** Reads `url.open`'s answer. */
export function readUrlOpen(value: unknown): UrlOpenResponse {
  if (!record(value) || typeof value.opened !== 'boolean')
    throw invalid('url.open answer');
  return { opened: value.opened };
}

/** Reads `instances.choose`'s answer. */
export function readInstancesChoose(value: unknown): InstancesChooseResponse {
  if (!record(value) || typeof value.opened !== 'boolean')
    throw invalid('instances.choose answer');
  return { opened: value.opened };
}

/** Reads `apps.open`'s answer. A 1.0 host answers `{ sessionId }`
 * alone: an embedded session. A `null` field is absent, as Swift and
 * Kotlin encoders write optional fields. */
export function readAppsOpen(value: unknown): AppsOpenResponse {
  if (!record(value)) throw invalid('apps.open answer');
  const error = readError(value, 'apps.open');
  if (error) return { error };
  if (!text(value.sessionId, 200)) throw invalid('App session');
  const presentation = value.presentation ?? undefined;
  if (
    presentation !== undefined &&
    presentation !== 'embedded' &&
    presentation !== 'external'
  )
    throw invalid('App session presentation');
  return {
    sessionId: value.sessionId,
    presentation: presentation ?? 'embedded',
  };
}

/** Reads `apps.attach`'s answer. */
export function readAppsAttach(value: unknown): AppsAttachResponse {
  if (!record(value) || typeof value.attached !== 'boolean')
    throw invalid('apps.attach answer');
  return { attached: value.attached };
}

const OPEN_AT_LOGIN = ['off', 'on', 'needsApproval'] as const;

/** Reads `standalone.get`'s answer. */
export function readStandaloneGet(value: unknown): StandaloneGetResponse {
  if (!record(value) || typeof value.made !== 'boolean')
    throw invalid('standalone.get answer');
  return { made: value.made };
}

/** Reads `standalone.create`'s answer. */
export function readStandaloneCreate(value: unknown): StandaloneCreateResponse {
  if (!record(value)) throw invalid('standalone.create answer');
  const error = readError(value, 'standalone.create');
  if (error) return { error };
  if (value.made !== true) throw invalid('standalone.create answer');
  return { made: true };
}

/** Reads `standalone.open`'s answer. */
export function readStandaloneOpen(value: unknown): StandaloneOpenResponse {
  if (!record(value) || typeof value.opened !== 'boolean')
    throw invalid('standalone.open answer');
  return { opened: value.opened };
}

/** Reads `standalone.remove`'s answer. */
export function readStandaloneRemove(value: unknown): StandaloneRemoveResponse {
  if (!record(value)) throw invalid('standalone.remove answer');
  const error = readError(value, 'standalone.remove');
  if (error) return { error };
  if (typeof value.signedOut !== 'boolean')
    throw invalid('standalone.remove answer');
  return { signedOut: value.signedOut };
}

/** Reads the answer of `menuBar.get` and `menuBar.set`. */
export function readMenuBar(value: unknown): MenuBarState {
  if (!record(value) || !(value.items === null || Array.isArray(value.items)))
    throw invalid('menuBar answer');
  const items: unknown[] | null = value.items;
  return {
    items:
      items &&
      items.map((item) => {
        if (
          !record(item) ||
          !text(item.appId, 200) ||
          !text(item.name, 1000) ||
          typeof item.shown !== 'boolean' ||
          typeof item.fits !== 'boolean' ||
          typeof item.elsewhere !== 'boolean'
        )
          throw invalid('menuBar answer');
        const { appId, name, shown, fits, elsewhere } = item;
        return { appId, name, shown, fits, elsewhere };
      }),
    openAtLogin:
      OPEN_AT_LOGIN.find((known) => known === value.openAtLogin) ?? null,
  };
}

/** Reads `menuBar.openAtLogin`'s answer. */
export function readMenuBarOpenAtLogin(
  value: unknown,
): MenuBarOpenAtLoginResponse {
  const error = record(value) ? readError(value, 'menuBar.openAtLogin') : null;
  return error ? { error } : readMenuBar(value);
}

/** Reads `apps.closed`'s payload; `null` when it names no session. */
export function readAppsClosed(value: unknown): AppsClosedEvent | null {
  if (!record(value) || !text(value.sessionId, 200)) return null;
  return {
    sessionId: value.sessionId,
    reason: CLOSED_REASONS.find((known) => known === value.reason) ?? 'closed',
  };
}

/** Reads `covered`'s payload; `null` when it does not say. */
export function readCovered(value: unknown): CoveredEvent | null {
  if (!record(value) || typeof value.covered !== 'boolean') return null;
  return { covered: value.covered };
}

/** The most servers the UI reads. */
const MAX_SERVERS = 200;

/** Reads `servers.changed`'s payload; `null` when it does not say. */
export function readServersChanged(value: unknown): ServersChangedEvent | null {
  if (
    !record(value) ||
    !Array.isArray(value.servers) ||
    value.servers.length > MAX_SERVERS
  )
    return null;
  const servers: HostServer[] = [];
  for (const entry of value.servers) {
    if (
      !record(entry) ||
      !text(entry.sessionId, 200) ||
      typeof entry.reachable !== 'boolean'
    )
      return null;
    const { sessionId, appId, reachable, reason } = entry;
    servers.push({
      sessionId,
      appId: text(appId, 200) ? appId : null,
      reachable,
      reason: typeof reason === 'string' ? reason : null,
    });
  }
  return { servers };
}

/** Reads `camera.capture`'s answer. */
export function readCameraCapture(value: unknown): CameraCaptureResponse {
  if (value === null) return null;
  if (
    !record(value) ||
    !text(value.name, 255) ||
    !text(value.type, 255) ||
    typeof value.data !== 'string'
  )
    throw invalid('photo');
  return { name: value.name, type: value.type, data: value.data };
}

/** Reads `widgets.started`'s payload; `null` when it names no session. */
export function readWidgetStarted(value: unknown): WidgetStartedEvent | null {
  if (!record(value) || !text(value.sessionId, 200)) return null;
  return { sessionId: value.sessionId };
}

/** Reads `widgets.refreshable`'s payload; `null` when it is not one. */
export function readWidgetRefreshable(
  value: unknown,
): WidgetRefreshableEvent | null {
  if (
    !record(value) ||
    !text(value.sessionId, 200) ||
    typeof value.supported !== 'boolean'
  )
    return null;
  return { sessionId: value.sessionId, supported: value.supported };
}

/** Reads `widgets.refreshed`'s payload; `null` when it is not one. */
export function readWidgetRefreshed(
  value: unknown,
): WidgetRefreshedEvent | null {
  if (
    !record(value) ||
    !text(value.sessionId, 200) ||
    !text(value.requestId, 200) ||
    typeof value.ok !== 'boolean'
  )
    return null;
  return {
    sessionId: value.sessionId,
    requestId: value.requestId,
    ok: value.ok,
  };
}

/** An App's slug, as the instance writes one. */
const SLUG = /^[A-Za-z0-9_-]{1,191}$/;

/** Reads `apps.navigate`'s payload; `null` when it is not one. A `null` or
 * absent route is the App's home. */
export function readAppsNavigate(value: unknown): AppsNavigateEvent | null {
  if (
    !record(value) ||
    !text(value.sessionId, 200) ||
    typeof value.slug !== 'string' ||
    !SLUG.test(value.slug)
  )
    return null;
  const route = value.route ?? '';
  if (typeof route !== 'string' || route.length > 2048) return null;
  return { sessionId: value.sessionId, slug: value.slug, route };
}

/** Reads `apps.route`'s payload; `null` when it is not one. */
export function readAppsRoute(value: unknown): AppsRouteEvent | null {
  if (
    !record(value) ||
    !text(value.sessionId, 200) ||
    typeof value.route !== 'string' ||
    value.route.length > MAX_DEEP_LINK_FRAGMENT
  )
    return null;
  return { sessionId: value.sessionId, route: value.route };
}

/** Reads `push.get`'s answer or `push.changed`'s payload. */
export function readPushState(value: unknown): PushState {
  if (!record(value) || typeof value.enabled !== 'boolean')
    throw invalid('push state');
  return {
    enabled: value.enabled,
    permission:
      PUSH_PERMISSIONS.find((known) => known === value.permission) ?? 'prompt',
  };
}

/** Reads `push.opened`'s payload. */
export function readPushOpened(value: unknown): PushOpenedEvent {
  if (!record(value) || !text(value.notificationId, 64))
    throw invalid('push.opened');
  return { notificationId: value.notificationId };
}

/** `link.open`'s payload: the page's path on the instance, as a
 * `hatch:` link names it (`hatchLinkPath`): segments, the query without
 * `instance`, and the fragment. */
export type LinkOpenEvent = { path: string };

/** The longest path `link.open` carries: the `hatchLinkPath` of the
 * longest `hatch:` link (`MAX_DEEP_LINK_LENGTH`), which is one written
 * without slashes (`hatch:agent/c1`): its path gains the leading `/`. */
export const LINK_PATH_MAX = MAX_DEEP_LINK_LENGTH - 'hatch:'.length + 1;

/** Reads `link.open`'s payload. Only its shape: `core/links.ts`
 * reads the path itself, by the shared link grammar. */
export function readLinkOpen(value: unknown): LinkOpenEvent {
  if (
    !record(value) ||
    typeof value.path !== 'string' ||
    !value.path.startsWith('/') ||
    value.path.length > LINK_PATH_MAX
  )
    throw invalid('link.open');
  return { path: value.path };
}

/** What `command` asks: `back`, what the back button of the page on
 * screen does; `openInBrowser`, that page in the browser; `toggleSidebar`,
 * what the sidebar's button does; `reload`, in the application of one App,
 * closes the App and opens it in its newest version; `settings`, there too,
 * shows its Settings, where the application has no menu for what is in them. */
export type HostCommand =
  | 'back'
  | 'openInBrowser'
  | 'toggleSidebar'
  | 'reload'
  | 'settings';

/** `command`'s payload. */
export type CommandEvent = { command: HostCommand };

const COMMANDS: readonly HostCommand[] = [
  'back',
  'openInBrowser',
  'toggleSidebar',
  'reload',
  'settings',
];

/** Reads `command`'s payload; `null`: a command this UI does not
 * know, which a later minor may add. */
export function readCommand(value: unknown): CommandEvent | null {
  if (!record(value) || typeof value.command !== 'string')
    throw invalid('command');
  const command = COMMANDS.find((known) => known === value.command);
  return command ? { command } : null;
}

/** Which way a fold runs across the surface: `vertical` splits it into a
 * left and a right part, `horizontal` into a top and a bottom one. */
export type FoldOrientation = 'vertical' | 'horizontal';

const FOLD_ORIENTATIONS: readonly FoldOrientation[] = [
  'vertical',
  'horizontal',
];

/** How far the display is folded there: `flat` (open all the way, the fold
 * still where it would bend) or `halfOpened` (bent part way). */
export type FoldState = 'flat' | 'halfOpened';

/** A place where the display folds, as UIKit's division reserved
 * regions and Jetpack WindowManager's `FoldingFeature` report one. */
export type HostFold = {
  /** In the engine's surface, in points as layout places views, with the
   * margin content keeps clear of it. */
  bounds: { x: number; y: number; width: number; height: number };
  orientation: FoldOrientation;
  state: FoldState;
  /** Whether the fold hides content (a hinge between two screens): what
   * lies under `bounds` is not seen. */
  occludes: boolean;
};

/** `window.changed`'s payload: every fold across the surface, none
 * while the display does not fold (a closed foldable, a phone, a tablet). */
export type WindowChangedEvent = { folds: HostFold[] };

/** The most folds `window.changed` carries. */
export const MAX_FOLDS = 8;

/** The largest coordinate a fold's bounds may have, in points. */
const MAX_POINTS = 100_000;

function points(value: unknown, min: number): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= min &&
    value <= MAX_POINTS
  );
}

/** A fold of `window.changed`, or `null` for one running a way this
 * version does not know (it cannot be laid out around). A state it does
 * not know reads as `flat`: the UI lays out alike for both. */
function readFold(value: unknown): HostFold | null {
  if (!record(value) || !record(value.bounds)) throw invalid('window.changed');
  const { x, y, width, height } = value.bounds;
  if (
    !points(x, -MAX_POINTS) ||
    !points(y, -MAX_POINTS) ||
    !points(width, 0) ||
    !points(height, 0) ||
    typeof value.orientation !== 'string' ||
    typeof value.state !== 'string' ||
    typeof value.occludes !== 'boolean'
  )
    throw invalid('window.changed');
  const orientation = FOLD_ORIENTATIONS.find(
    (known) => known === value.orientation,
  );
  if (!orientation) return null;
  return {
    bounds: { x, y, width, height },
    orientation,
    state: value.state === 'halfOpened' ? 'halfOpened' : 'flat',
    occludes: value.occludes,
  };
}

/** Reads `window.changed`'s payload. */
export function readWindowChanged(value: unknown): WindowChangedEvent {
  if (
    !record(value) ||
    !Array.isArray(value.folds) ||
    value.folds.length > MAX_FOLDS
  )
    throw invalid('window.changed');
  return {
    folds: value.folds
      .map(readFold)
      .filter((fold): fold is HostFold => fold !== null),
  };
}

/** Text of an announcement by language tag, always with `en`. */
export type AnnouncementText = Readonly<Record<string, string>>;

/** A link an announcement offers; the UI only opens it. */
export type AnnouncementAction = { label: AnnouncementText; url: string };

/** An announcement of the central server (1.9,
 * `docs/central-server-protocol.md`). The user cannot dismiss it: it goes
 * when the host leaves it out. */
export type HostAnnouncement = {
  id: string;
  severity: 'important' | 'critical';
  title: AnnouncementText;
  /** Markdown. */
  body: AnnouncementText;
  actions: AnnouncementAction[];
};

/** `announcements.changed`'s payload: every announcement to show now,
 * the most urgent first; none while there is nothing to say. */
export type AnnouncementsChangedEvent = { announcements: HostAnnouncement[] };

/** The most announcements the UI shows, and actions of one. */
export const MAX_ANNOUNCEMENTS = 8;
const MAX_ANNOUNCEMENT_ACTIONS = 3;

function readAnnouncementText(
  value: unknown,
  max: number,
): AnnouncementText | null {
  if (!record(value) || !text(value.en, max)) return null;
  const out: Record<string, string> = {};
  for (const [language, words] of Object.entries(value))
    if (text(words, max)) out[language] = words;
  return out;
}

function readAnnouncement(value: unknown): HostAnnouncement | null {
  if (!record(value) || !text(value.id, 100)) return null;
  const title = readAnnouncementText(value.title, 400);
  const body = readAnnouncementText(value.body, 16_384);
  if (!title || !body) return null;
  const actions: AnnouncementAction[] = [];
  for (const action of Array.isArray(value.actions) ? value.actions : []) {
    if (!record(action) || typeof action.url !== 'string') continue;
    const label = readAnnouncementText(action.label, 120);
    if (label && isWebLink(action.url))
      actions.push({ label, url: action.url });
  }
  return {
    id: value.id,
    severity: value.severity === 'critical' ? 'critical' : 'important',
    title,
    body,
    actions: actions.slice(0, MAX_ANNOUNCEMENT_ACTIONS),
  };
}

/** Reads `announcements.changed`'s payload. One the UI cannot show
 * is left out, so it does not hide the others. */
export function readAnnouncementsChanged(
  value: unknown,
): AnnouncementsChangedEvent {
  if (!record(value) || !Array.isArray(value.announcements))
    throw invalid('announcements.changed');
  const seen = new Set<string>();
  const announcements: HostAnnouncement[] = [];
  for (const entry of value.announcements) {
    const announcement = readAnnouncement(entry);
    if (!announcement || seen.has(announcement.id)) continue;
    seen.add(announcement.id);
    announcements.push(announcement);
  }
  return { announcements: announcements.slice(0, MAX_ANNOUNCEMENTS) };
}

/** Reads `push.set`'s answer. A `null` error is absent. */
export function readPushSet(value: unknown): PushSetResponse {
  const error = record(value) ? readError(value, 'push.set') : null;
  if (error) return { error };
  return readPushState(value);
}

/** Reads `session.signOut`'s answer. An `error` (not `null`) is a
 * failure: the host did not sign out. Otherwise a `null` answer, or one
 * without `signedOut`, is a sign-out: the host ends the session whether or
 * not the instance answered. */
export function readSessionSignOut(value: unknown): SessionSignOutResponse {
  if (value === null || value === undefined) return { signedOut: true };
  if (!record(value)) throw invalid('session.signOut answer');
  const error = readError(value, 'session.signOut');
  if (error) return { error };
  const signedOut = value.signedOut ?? true;
  if (typeof signedOut !== 'boolean') throw invalid('session.signOut answer');
  return { signedOut };
}

/** Reads `licenses.show`'s answer. */
export function readLicensesShow(value: unknown): LicensesShowResponse {
  if (!record(value) || typeof value.opened !== 'boolean')
    throw invalid('licenses.show answer');
  return { opened: value.opened };
}

/** Reads `clipboard.write`'s answer. */
export function readClipboardWrite(value: unknown): ClipboardWriteResponse {
  if (!record(value) || typeof value.copied !== 'boolean')
    throw invalid('clipboard.write answer');
  return { copied: value.copied };
}

/** The most consents the UI reads. */
const MAX_CONSENTS = 2000;

/** What a consent covers; anything malformed is not said. */
function readConsentParams(
  value: unknown,
): Record<string, string[]> | undefined {
  if (!record(value)) return undefined;
  const entries = Object.entries(value);
  return entries.length <= 16 &&
    entries.every(
      ([, values]) =>
        Array.isArray(values) &&
        values.length <= 200 &&
        values.every((item) => text(item, 200)),
    )
    ? (Object.fromEntries(entries) as Record<string, string[]>)
    : undefined;
}

/** Reads `consents.list`'s answer. */
export function readConsentsList(value: unknown): HostConsent[] {
  if (
    !record(value) ||
    !Array.isArray(value.consents) ||
    value.consents.length > MAX_CONSENTS
  )
    throw invalid('consents.list answer');
  return value.consents.map((entry: unknown) => {
    if (
      !record(entry) ||
      !text(entry.appId, 200) ||
      !text(entry.capability, 200)
    )
      throw invalid('consents.list answer');
    const { appId, capability, at } = entry;
    const params = readConsentParams(entry.params);
    return {
      appId,
      capability,
      ...(params ? { params } : {}),
      at: text(at, 64) && !Number.isNaN(Date.parse(at)) ? at : null,
    };
  });
}

/** Reads `consents.withdraw`'s answer. */
export function readConsentsWithdraw(value: unknown): ConsentsWithdrawResponse {
  if (!record(value) || typeof value.withdrawn !== 'boolean')
    throw invalid('consents.withdraw answer');
  return { withdrawn: value.withdrawn };
}

/** Reads `actions.list`'s answer: an App declares 20 at most. */
export function readActionsList(value: unknown): HostAppAction[] {
  if (
    !record(value) ||
    !Array.isArray(value.actions) ||
    value.actions.length > 100
  )
    throw invalid('actions.list answer');
  return value.actions.map((entry: unknown) => {
    if (!record(entry) || !text(entry.name, 200) || !text(entry.title, 200))
      throw invalid('actions.list answer');
    return { name: entry.name, title: entry.title };
  });
}

/** Reads `actions.pin`'s answer. */
export function readActionsPin(value: unknown): ActionsPinResponse {
  if (!record(value) || typeof value.asked !== 'boolean')
    throw invalid('actions.pin answer');
  return { asked: value.asked };
}

/** Reads a host's `{ error: { code, message } }`, or `null` when the
 * answer has no error (a `null` error is absent). */
function readError(
  value: Record<string, unknown>,
  what: string,
): { code: string; message: string } | null {
  if (value.error === undefined || value.error === null) return null;
  if (!record(value.error) || !text(value.error.code, 100))
    throw invalid(`${what} error`);
  const { message } = value.error;
  return {
    code: value.error.code,
    message: typeof message === 'string' ? message.slice(0, 2000) : '',
  };
}

function readUser(value: unknown): HostUser {
  if (!record(value)) throw invalid('user');
  const { id, name, email } = value;
  if (!text(id, 200) || typeof name !== 'string' || name.length > 200)
    throw invalid('user');
  if (email !== undefined && email !== null && typeof email !== 'string')
    throw invalid('user');
  return { id, name, email: typeof email === 'string' ? email : null };
}

function readSavedInstance(value: unknown): SavedInstance {
  if (!record(value)) throw invalid('instance');
  const origin = instanceOrigin(value.origin);
  if (!origin) throw invalid('instance origin');
  const user =
    value.user === undefined || value.user === null
      ? null
      : readUser(value.user);
  return { origin, user, expired: value.expired === true };
}

/** Reads `instances.list`'s answer. An origin listed twice is kept
 * once, where it first shows; an entry the UI cannot read is left out
 * (and logged), so one bad entry does not hide the others. */
export function readInstancesList(value: unknown): InstancesListResponse {
  if (!record(value) || !Array.isArray(value.instances))
    throw invalid('instance list');
  const seen = new Set<string>();
  const instances: SavedInstance[] = [];
  for (const item of value.instances.slice(0, 100)) {
    let instance: SavedInstance;
    try {
      instance = readSavedInstance(item);
    } catch (error) {
      console.warn(`platform-ui: left out a saved instance: ${String(error)}`);
      continue;
    }
    if (seen.has(instance.origin)) continue;
    seen.add(instance.origin);
    instances.push(instance);
  }
  const current =
    value.current === undefined || value.current === null
      ? null
      : instanceOrigin(value.current);
  return {
    instances,
    current: current && seen.has(current) ? current : null,
  };
}

/** Reads `instances.add`'s answer. */
export function readInstancesAdd(value: unknown): InstancesAddResponse {
  if (!record(value)) throw invalid('instances.add answer');
  const error = readError(value, 'instances.add');
  if (error) return { error };
  return { instance: readSavedInstance(value.instance) };
}

/** Reads `instances.remove`'s answer. */
export function readInstancesRemove(value: unknown): InstancesRemoveResponse {
  if (!record(value) || typeof value.removed !== 'boolean')
    throw invalid('instances.remove answer');
  return { removed: value.removed };
}

/** Reads `instances.select`'s answer. A `null` answer, or one
 * without `selected`, is a switch: the host may stop the engine before it
 * answers. */
export function readInstancesSelect(value: unknown): InstancesSelectResponse {
  if (value === null || value === undefined) return { selected: true };
  if (!record(value)) throw invalid('instances.select answer');
  const error = readError(value, 'instances.select');
  if (error) return { error };
  const selected = value.selected ?? true;
  if (typeof selected !== 'boolean') throw invalid('instances.select answer');
  return { selected };
}

/** The page where the user approves a sign-in to `origin`:
 * `<origin>/cli/authorize?user_code=<userCode>` and nothing else, or
 * `null`. The UI opens no other page for a sign-in, whatever the host
 * sends. */
export function signInPage(
  origin: string,
  value: unknown,
  userCode: string,
): string | null {
  // Controls, spaces and backslashes, before the URL parser drops them.
  // oxlint-disable-next-line no-control-regex
  if (!text(value, 2048) || /[\u0000-\u0020\u007f\\]/.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (
    url.origin !== origin ||
    url.username ||
    url.password ||
    url.hash ||
    url.pathname !== '/cli/authorize'
  )
    return null;
  const keys = [...url.searchParams.keys()];
  if (keys.length !== 1 || keys[0] !== 'user_code') return null;
  if (url.searchParams.get('user_code') !== userCode) return null;
  return url.href;
}

/** Whether `value` is a sign-in page (`/cli/authorize`) on an origin other
 * than `origin`: the instance goes by another address than the one saved
 * (`signIn.begin`'s `other_origin`). */
export function signInPageElsewhere(origin: string, value: unknown): boolean {
  if (typeof value !== 'string') return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    (url.protocol === 'http:' || url.protocol === 'https:') &&
    url.pathname === '/cli/authorize' &&
    url.origin !== origin
  );
}

/** A user code as Better Auth's device flow writes one. */
const USER_CODE = /^[A-Za-z0-9-]{1,64}$/;

/** How far ahead a sign-in's `expiresAt` may be: a device login lasts at
 * most 30 minutes. */
export const SIGN_IN_MAX_MS = 30 * 60_000;

/** The attempt a `signIn.begin` answer names, even one the UI refuses:
 * the UI cancels it, so that the host stops polling. */
export function signInAttemptId(value: unknown): string | null {
  return record(value) && text(value.attemptId, 200) ? value.attemptId : null;
}

/** Reads `signIn.begin`'s answer for a sign-in to `origin`. */
export function readSignInBegin(
  origin: string,
  value: unknown,
): SignInBeginResponse {
  if (!record(value)) throw invalid('signIn.begin answer');
  const error = readError(value, 'signIn.begin');
  if (error) return { error };
  const { attemptId, userCode, expiresAt } = value;
  if (!text(attemptId, 200)) throw invalid('sign-in attempt');
  if (typeof userCode !== 'string' || !USER_CODE.test(userCode))
    throw invalid('sign-in code');
  const verificationUrl = signInPage(origin, value.verificationUrl, userCode);
  if (!verificationUrl) throw invalid('sign-in page');
  // Milliseconds since the epoch: a time in seconds reads as 1970.
  if (
    typeof expiresAt !== 'number' ||
    !Number.isFinite(expiresAt) ||
    expiresAt < 1e12
  )
    throw invalid('sign-in expiry');
  return { attemptId, userCode, verificationUrl, expiresAt };
}

/** Reads `signIn.ended`'s payload; `null` when it names no attempt.
 * An outcome the UI does not know is `failed`. */
export function readSignInEnded(value: unknown): SignInEndedEvent | null {
  if (!record(value) || !text(value.attemptId, 200)) return null;
  return {
    attemptId: value.attemptId,
    outcome:
      SIGN_IN_OUTCOMES.find((known) => known === value.outcome) ?? 'failed',
  };
}
