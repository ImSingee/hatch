/**
 * The `hatch.host.*` contract: what the platform UI asks of the native app
 * that hosts it (the desktop, iOS and Android shells), over NSH's
 * `host.call`, `host.post` and `host.on`. Documented in
 * `docs/platform-ui-host.md`; keep the two in step.
 *
 * Pure: no `nsh` import, so the validators run in unit tests.
 */

/** The contract's major version: a host that serves no range including it
 * cannot run this UI. A minor change (a new call or field) keeps the major;
 * the UI checks `capabilities` before every optional call. */
export const HOST_CONTRACT_MAJOR = 1;
export const HOST_CONTRACT_MINOR = 4;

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
  /** A post (1.2): a widget session's card changed its grid units. */
  widgetsUnits: 'hatch.host.widgets.units',
  /** A post (1.2): refresh a widget session. */
  widgetsRefresh: 'hatch.host.widgets.refresh',
  /** Takes a photo with the camera, for an attachment. */
  cameraCapture: 'hatch.host.camera.capture',
  /** 1.3: whether this device gets push notifications from the instance. */
  pushGet: 'hatch.host.push.get',
  /** 1.3: turns push on (asking the system's permission and registering
   * the device) or off (unregistering it). */
  pushSet: 'hatch.host.push.set',
  /** 1.3: shows the system's notification settings for the app. */
  pushOpenSettings: 'hatch.host.push.openSettings',
  /** 1.4: signs out: the host ends every App session, forgets the
   * session and sends `session.changed` with `null`. */
  sessionSignOut: 'hatch.host.session.signOut',
  /** A post (1.4): the user picked another theme or accent on the
   * instance; the host reads it again and restyles every engine. */
  themeChanged: 'hatch.host.theme.changed',
  /** A post (1.4): the language the user's preference names, for the
   * host's own text; `null` while they have picked none. */
  languageChanged: 'hatch.host.language.changed',
  /** 1.4: shows the notices of the software the app is built with. */
  licensesShow: 'hatch.host.licenses.show',
} as const;

/** The events of version 1 (`host.on`). */
export const HOST_EVENTS = {
  /** The host signed in again, switched user or instance, or signed out. */
  sessionChanged: 'hatch.host.session.changed',
  /** An App session ended (the user closed it, or it crashed). */
  appsClosed: 'hatch.host.apps.closed',
  /** An App session asked to open an App (`hatch.nav.open`), 1.2. */
  appsNavigate: 'hatch.host.apps.navigate',
  /** A widget session's entry module ran, 1.2. */
  widgetsStarted: 'hatch.host.widgets.started',
  /** A widget session says whether it refreshes, 1.2. */
  widgetsRefreshable: 'hatch.host.widgets.refreshable',
  /** A widget session finished a refresh, 1.2. */
  widgetsRefreshed: 'hatch.host.widgets.refreshed',
  /** 1.3: push turned on or off, or the system's permission changed. */
  pushChanged: 'hatch.host.push.changed',
  /** 1.3: the user opened a push from the instance: the UI shows that
   * notification. */
  pushOpened: 'hatch.host.push.opened',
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
 * `licenses`), whose calls each one documents. */
export type HostCapability =
  | 'url.open'
  | 'apps.open'
  | 'apps.attach'
  | 'apps.close'
  /** 1.2: the host runs Desk widgets as App sessions on `widget:<id>`
   * surfaces (`apps.open` with `widget`), takes `widgets.units` and
   * `widgets.refresh`, and sends the `widgets.*` events. The UI uses it
   * only with `apps.open`, `apps.attach` and `apps.close`. */
  | 'widgets'
  | 'camera.capture'
  /** 1.3: the device takes push notifications. The host answers
   * `push.get`, `push.set` and `push.openSettings` and sends
   * `push.changed` and `push.opened`. */
  | 'push'
  /** 1.4: the host signs out when the user asks here
   * (`session.signOut`). */
  | 'session.signOut'
  /** 1.4: the host applies the user's theme to every engine and reads it
   * again on `theme.changed`. */
  | 'theme'
  /** 1.4: the host takes the user's language (`language.changed`). */
  | 'language'
  /** 1.4: the host shows its open source notices (`licenses.show`). */
  | 'licenses';

const CAPABILITIES: readonly HostCapability[] = [
  'url.open',
  'apps.open',
  'apps.attach',
  'apps.close',
  'widgets',
  'camera.capture',
  'push',
  'session.signOut',
  'theme',
  'language',
  'licenses',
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
};

/** The signed-in user, for display. */
export type HostUser = { id: string; name: string; email: string | null };

/** `session.get`'s answer, and `session.changed`'s payload; `null` while
 * signed out. */
export type HostSession = {
  /** `https://host[:port]` (`http://` on loopback only), without a path. */
  origin: string;
  /** Sent as `Authorization: Bearer`; never stored by the UI. */
  token: string;
  user: HostUser;
} | null;

/** `session.expired`'s payload: the origin and token that were refused. */
export type SessionExpired = { origin: string; token: string };

/** `url.open`. `inApp`: the host's web view, where it has one; else the
 * browser. */
export type UrlOpenRequest = { url: string; mode: 'browser' | 'inApp' };
export type UrlOpenResponse = { opened: boolean };

/** How an App's live deployment shows its frontend: on the host's NSH
 * runtime from the signed package, or as a web page. */
export type AppRuntime = 'native' | 'web';

/** Where an App session shows. `app`: the App's own screen.
 * `widget:<id>` (1.2): one of the App's Desk widgets, by its id in the
 * App's manifest, on a host that lists `widgets`. */
export type AppSurface = 'app' | `widget:${string}`;

/** A widget's footprint on the Desk, in grid units: up to 12 columns and
 * 100 rows. */
export type WidgetUnits = { w: number; h: number };

/** `apps.open`'s `widget` (1.2), with every `widget:<id>` surface: the
 * placement it shows and its grid units at the open. */
export type WidgetOpen = {
  /** The Desk placement: one session per placement, so a widget placed
   * twice runs twice. */
  instanceId: string;
  units: WidgetUnits;
};

/** `apps.open`: runs an App, or finds the session that already runs it for
 * this `surface`. Contract 1.0 defined `appId` and `route` only; the other
 * fields came in 1.1, and a host reads a request without them as an `app`
 * surface of an App it looks up itself. */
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
  /** With a `widget:<id>` surface only (1.2). */
  widget?: WidgetOpen;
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

/** `apps.attach`: shows a running App session in the view the UI names:
 * the `viewId` of a `HatchAppSurface` native component the UI renders
 * (`APP_SURFACE_COMPONENT`). The host moves the session's view there and
 * out of any view it showed in before. */
export type AppsAttachRequest = { sessionId: string; viewId: string };
/** `false` when the session has ended: the UI opens the App again. A 1.0
 * host defined no answer: one without `attached` (`null` included) reads
 * as attached. */
export type AppsAttachResponse = { attached: boolean };
/** `apps.close`: ends an App session; ending one that has ended already
 * changes nothing. */
export type AppsCloseRequest = { sessionId: string };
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

/** `hatch.host.widgets.units` (a post, 1.2): the widget session's card now
 * spans `units`. */
export type WidgetsUnitsPost = { sessionId: string; units: WidgetUnits };
/** `hatch.host.widgets.refresh` (a post, 1.2): the host sends the widget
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
/** `hatch.host.apps.navigate` (1.2): the App session asked to open the App
 * `slug` at `route` (`hatch.nav.open`). */
export type AppsNavigateEvent = {
  sessionId: string;
  slug: string;
  route: string;
};

/** The name of the native component a host registers for `apps.attach`:
 * a view that shows whichever App session the host attaches to its
 * `viewId`, and nothing before that. Where no host registered it (`nsh
 * run`), NSH renders an empty view. */
export const APP_SURFACE_COMPONENT = 'HatchAppSurface';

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

/** `push.get`'s answer and `push.changed`'s payload (1.3). `enabled`: the
 * host registered this device with the instance (`RegisterDevice`, under
 * the native session whose token the UI has), so `GetCurrentDevice` names
 * it. */
export type PushState = { enabled: boolean; permission: PushPermission };

/** `push.opened`'s payload (1.3): the notification whose push the user
 * opened, on the instance the session names. */
export type PushOpenedEvent = { notificationId: string };

/** `push.set` (1.3). */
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

/** `session.signOut`'s answer (1.4): whether the host signed out here
 * (whether or not the instance could be told), or why it could not. */
export type SessionSignOutResponse =
  | { signedOut: boolean }
  | { error: { code: string; message: string } };

/** `language.changed`'s payload (1.4): the user's language preference on
 * the instance (`en`, `zh-CN`), `null` while they have picked none. */
export type LanguageChangedPost = { language: string | null };

/** `licenses.show`'s answer (1.4). */
export type LicensesShowResponse = { opened: boolean };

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

/** Reads `session.get`'s answer or `session.changed`'s payload. */
export function readSession(value: unknown): HostSession {
  if (value === null) return null;
  if (!record(value) || !record(value.user)) throw invalid('session');
  const origin = instanceOrigin(value.origin);
  if (!origin) throw invalid('instance origin');
  if (!text(value.token, 4096) || /\s/.test(value.token))
    throw invalid('session token');
  const { id, name, email } = value.user;
  if (!text(id, 200) || typeof name !== 'string' || name.length > 200)
    throw invalid('user');
  if (email !== undefined && email !== null && typeof email !== 'string')
    throw invalid('user');
  return {
    origin,
    token: value.token,
    user: { id, name, email: typeof email === 'string' ? email : null },
  };
}

/** Reads `url.open`'s answer. */
export function readUrlOpen(value: unknown): UrlOpenResponse {
  if (!record(value) || typeof value.opened !== 'boolean')
    throw invalid('url.open answer');
  return { opened: value.opened };
}

/** Reads `apps.open`'s answer. A 1.0 host answers `{ sessionId }`
 * alone: an embedded session. A `null` field is absent, as Swift and
 * Kotlin encoders write optional fields. */
export function readAppsOpen(value: unknown): AppsOpenResponse {
  if (!record(value)) throw invalid('apps.open answer');
  if (value.error !== undefined && value.error !== null) {
    if (!record(value.error) || !text(value.error.code, 100))
      throw invalid('apps.open error');
    const { message } = value.error;
    return {
      error: {
        code: value.error.code,
        message: typeof message === 'string' ? message.slice(0, 2000) : '',
      },
    };
  }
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

/** Reads `apps.attach`'s answer. A 1.0 host's answer has no `attached`
 * (it may be `null`): attached. */
export function readAppsAttach(value: unknown): AppsAttachResponse {
  if (value === null || value === undefined) return { attached: true };
  if (!record(value)) throw invalid('apps.attach answer');
  if (value.attached === undefined) return { attached: true };
  if (typeof value.attached !== 'boolean') throw invalid('apps.attach answer');
  return { attached: value.attached };
}

/** Reads `apps.closed`'s payload; `null` when it names no session. */
export function readAppsClosed(value: unknown): AppsClosedEvent | null {
  if (!record(value) || !text(value.sessionId, 200)) return null;
  return {
    sessionId: value.sessionId,
    reason: CLOSED_REASONS.find((known) => known === value.reason) ?? 'closed',
  };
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

/** Reads `push.get`'s answer or `push.changed`'s payload (1.3). */
export function readPushState(value: unknown): PushState {
  if (!record(value) || typeof value.enabled !== 'boolean')
    throw invalid('push state');
  return {
    enabled: value.enabled,
    permission:
      PUSH_PERMISSIONS.find((known) => known === value.permission) ?? 'prompt',
  };
}

/** Reads `push.opened`'s payload (1.3). */
export function readPushOpened(value: unknown): PushOpenedEvent {
  if (!record(value) || !text(value.notificationId, 64))
    throw invalid('push.opened');
  return { notificationId: value.notificationId };
}

/** Reads `push.set`'s answer (1.3). A `null` error is absent. */
export function readPushSet(value: unknown): PushSetResponse {
  if (record(value) && value.error !== undefined && value.error !== null) {
    if (!record(value.error) || !text(value.error.code, 100))
      throw invalid('push.set error');
    const { message } = value.error;
    return {
      error: {
        code: value.error.code,
        message: typeof message === 'string' ? message.slice(0, 2000) : '',
      },
    };
  }
  return readPushState(value);
}

/** Reads `session.signOut`'s answer (1.4). An `error` (not `null`) is a
 * failure: the host did not sign out. Otherwise a `null` answer, or one
 * without `signedOut`, is a sign-out: the host ends the session whether or
 * not the instance answered. */
export function readSessionSignOut(value: unknown): SessionSignOutResponse {
  if (value === null || value === undefined) return { signedOut: true };
  if (!record(value)) throw invalid('session.signOut answer');
  if (value.error !== undefined && value.error !== null) {
    if (!record(value.error) || !text(value.error.code, 100))
      throw invalid('session.signOut error');
    const { message } = value.error;
    return {
      error: {
        code: value.error.code,
        message: typeof message === 'string' ? message.slice(0, 2000) : '',
      },
    };
  }
  const signedOut = value.signedOut ?? true;
  if (typeof signedOut !== 'boolean') throw invalid('session.signOut answer');
  return { signedOut };
}

/** Reads `licenses.show`'s answer (1.4). */
export function readLicensesShow(value: unknown): LicensesShowResponse {
  if (!record(value) || typeof value.opened !== 'boolean')
    throw invalid('licenses.show answer');
  return { opened: value.opened };
}
