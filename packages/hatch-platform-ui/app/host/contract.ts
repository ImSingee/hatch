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
export const HOST_CONTRACT_MINOR = 0;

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
  /** App sessions, defined for the Apps slice and not used yet. */
  appsOpen: 'hatch.host.apps.open',
  appsAttach: 'hatch.host.apps.attach',
  appsClose: 'hatch.host.apps.close',
  /** Takes a photo with the camera, for an attachment. */
  cameraCapture: 'hatch.host.camera.capture',
} as const;

/** The events of version 1 (`host.on`). */
export const HOST_EVENTS = {
  /** The host signed in again, switched user or instance, or signed out. */
  sessionChanged: 'hatch.host.session.changed',
  /** An App session ended (the user closed it, or it crashed). */
  appsClosed: 'hatch.host.apps.closed',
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

/** Optional calls, each answered only by a host that lists it in
 * `capabilities` (the name after `hatch.host.`). */
export type HostCapability =
  | 'url.open'
  | 'apps.open'
  | 'apps.attach'
  | 'apps.close'
  | 'camera.capture';

const CAPABILITIES: readonly HostCapability[] = [
  'url.open',
  'apps.open',
  'apps.attach',
  'apps.close',
  'camera.capture',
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

/** `apps.open`: starts an App session, at a route of its own. */
export type AppsOpenRequest = { appId: string; route: string };
export type AppsOpenResponse = { sessionId: string };
/** `apps.attach`: shows a running App session in the view the UI names
 * (`viewId`, the `id` of a host view the UI renders). */
export type AppsAttachRequest = { sessionId: string; viewId: string };
/** `apps.close`: ends an App session. */
export type AppsCloseRequest = { sessionId: string };
/** `apps.closed`'s payload. */
export type AppsClosedEvent = {
  sessionId: string;
  reason: 'closed' | 'crashed';
};

/** `camera.capture`: one photo, or `null` when the user cancelled. */
export type CameraCaptureResponse = {
  name: string;
  type: string;
  /** Base64 of the image bytes. */
  data: string;
} | null;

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

/** Hosts whose plain `http://` never leaves the device. */
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The instance's origin, or `null` when `value` is not `https://host`
 * (or `http://` on this device's loopback) with an optional port and
 * nothing after it. Every request carries the session token, which plain
 * HTTP over a network would give away, so the UI refuses it as the Mobile
 * app does. */
export function instanceOrigin(value: unknown): string | null {
  if (!text(value, 300)) return null;
  const match =
    /^(https?):\/\/([A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(:\d{1,5})?\/?$/.exec(
      value,
    );
  if (!match) return null;
  const host = match[2].toLowerCase();
  if (match[1] === 'http' && !LOOPBACK.has(host)) return null;
  const port = match[3] ? Number(match[3].slice(1)) : null;
  if (port !== null && (port < 1 || port > 65535)) return null;
  // As fetch writes it (and a response's URL): no default port, no
  // leading zeros.
  const shown =
    port === null || port === (match[1] === 'https' ? 443 : 80)
      ? ''
      : `:${port}`;
  return `${match[1]}://${host}${shown}`;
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
