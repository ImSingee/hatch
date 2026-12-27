// @ts-self-types="./native-http-server.d.ts"
/**
 * @hatch/app/native/http-server — an HTTP server on the user's device, for an
 * App that holds the native capability `device-http`. Hatch listens, checks
 * who asks and hands each request to the App; other devices on the same Wi-Fi
 * or Ethernet network reach it, the internet does not (a webhook does that).
 *
 * The handler runs with the user's session: what it does, it does as the
 * user, whoever sent the request. Never pass a path, a method or an address
 * from a request on to the backend, and change nothing for a GET.
 */
import { host, signal } from 'nsh';
import { HostCallError } from './native-bridge.js';
import { native } from './native.js';

const DEVICE_HTTP = 'device-http';

/**
 * `link`: only who has the server's link, which carries a secret key. `open`:
 * every device on the network; declare `{ id: 'device-http', params:
 * { access: ['open'] } }` for it.
 */
export type DeviceServerAccess = 'link' | 'open';

export type DeviceServerOptions = {
  /** `link` when absent. */
  access?: DeviceServerAccess;
  /**
   * Goes on while the App is off screen, where the device can do that (a Mac
   * as long as Hatch runs, an Android device until the user swipes Hatch away,
   * not an iPhone): see `inBackground`. As Hatch starts again on a Mac it
   * starts the App too, without a window, for `resume`. Without it the server
   * pauses there, and comes back with the App.
   */
  background?: boolean;
  /**
   * A wish, 1024 to 65535; another one is used when it is taken. Without it
   * the App keeps the port it had last, if that is free.
   */
  port?: number;
};

/** A request from another device, after Hatch let it in. */
export type DeviceRequest = {
  method: string;
  /** Starts with `/`, percent-encoded as it was sent. */
  path: string;
  query: URLSearchParams;
  /** By lower-case name; without cookies and what let the sender in. */
  headers: Record<string, string>;
  /** The sender's address. Others on the network can take the same one. */
  from: string;
  text(): string;
  /** One that is no JSON answers the request with 400 unless caught. */
  // The sender decides what is in it.
  // oxlint-disable-next-line typescript/no-explicit-any
  json(): any;
  bytes(): Uint8Array;
  /**
   * Aborts once nobody waits for the answer: the sender hung up, their 25
   * seconds are over, or the server stopped. The request counts among the 8
   * an App works on until the handler is done, so check `aborted` between the
   * steps of what takes long. A call to the App's server under way goes on.
   */
  signal: AbortSignal;
};

/** At most one of `html`, `text`, `json` and `bytes`: at most 4 MiB. */
export type DeviceResponse = {
  html?: string;
  text?: string;
  json?: unknown;
  bytes?: Uint8Array;
  /** 200 when absent. */
  status?: number;
  /**
   * Hatch sets the length and the connection's headers itself, and drops
   * those that would let pages of other sites read the answer
   * (`Access-Control-*`), and `Set-Cookie`: a browser would send the cookie
   * to every server on this device. A page keeps a token in `localStorage`
   * and sends it in a header of its own, such as `X-Session`.
   */
  headers?: Record<string, string | string[]>;
};

/**
 * Has 25 seconds, then `request.signal` aborts; one that throws answers with
 * 500, without the reason.
 */
export type DeviceRequestHandler = (
  request: DeviceRequest,
) => DeviceResponse | Promise<DeviceResponse>;

export type DeviceServerState = {
  /** The App has a server here, even one that waits for its `reason`. */
  running: boolean;
  /**
   * The address to give away, for example as a QR code; with `link` it
   * carries the key. `null` while nobody can reach the server.
   */
  link: string | null;
  /** Without the key, such as `http://192.168.1.7:8421`; one per network. */
  addresses: string[];
  /**
   * Why nobody can reach a running server now: `no-network` (neither Wi-Fi
   * nor Ethernet), `off-screen` (it comes back with the App),
   * `network-changed` (an `open` one waits until the user sees the App
   * again), `no-port` (none is free; Hatch tries again when the user opens
   * the App) or `unconfirmed` (the instance does not answer whether the App
   * may still have a server). More may come.
   */
  reason: string | null;
  /** It goes on while the App is off screen. */
  inBackground: boolean;
};

/** The App's server; `link`, `addresses` and the rest are the current ones. */
export type DeviceServer = Readonly<DeviceServerState> & {
  /** Ends it. No error when it has ended already. */
  stop(): Promise<void>;
  /** Makes a new key: the links given away before stop working. */
  renewLink(): Promise<string | null>;
};

const STOPPED: DeviceServerState = {
  running: false,
  link: null,
  addresses: [],
  reason: null,
  inBackground: false,
};

const state = signal<DeviceServerState>(STOPPED);
/** A handler, for the requests of those `access` lets in. */
type Serves = { handler: DeviceRequestHandler; access: DeviceServerAccess };
/** The one of the server that runs. */
let serving: Serves | null = null;
/** The one of a start under way: requests may come before it is answered. */
let starting: Serves | null = null;
/** The requests handed to a handler that is not done with them. */
const underway = new Map<string, AbortController>();
/** One start at a time. */
let turn: Promise<unknown> = Promise.resolve();
let following = false;
/** Counts what was heard of the server, and the shell's events among it, so
 * that an answer older than those changes nothing. */
let heard = 0;
let events = 0;

function readState(value: unknown): DeviceServerState {
  const said = (value ?? {}) as Partial<DeviceServerState>;
  return {
    running: said.running === true,
    link: typeof said.link === 'string' ? said.link : null,
    addresses: Array.isArray(said.addresses) ? said.addresses : [],
    reason: typeof said.reason === 'string' ? said.reason : null,
    inBackground: said.inBackground === true,
  };
}

function hear(value: unknown): void {
  heard += 1;
  const said = readState(value);
  if (!said.running) serving = null;
  state.set(said);
}

async function askState(): Promise<void> {
  const before = heard;
  const said = await native.call(DEVICE_HTTP, 'status');
  if (heard === before) hear(said);
}

function follow(): void {
  if (following) return;
  following = true;
  host.on('hatch.native.device-http.changed', (payload) => {
    events += 1;
    hear(payload);
  });
  host.on('hatch.native.device-http.request', (payload) => {
    void answer(payload as SentRequest);
  });
  host.on('hatch.native.device-http.left', (payload) => {
    const { requestId } = payload as { requestId: string };
    underway.get(requestId)?.abort();
    // Any call: the shell ends the server of an App that says nothing now.
    void askState().catch(() => undefined);
  });
}

type SentRequest = {
  requestId: string;
  method: string;
  path: string;
  query: string;
  headers: Record<string, string>;
  body: string;
  encoding: 'utf8' | 'base64';
  from: string;
  /** What let it in. */
  access: DeviceServerAccess;
};

/** The sender's fault, so 400 and not 500. */
class BadBody extends Error {
  override name = 'BadBody';
}

function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function toBase64(bytes: Uint8Array): string {
  // In parts: a call takes only so many arguments.
  const part = 0x2000;
  const binary: string[] = [];
  for (let at = 0; at < bytes.length; at += part)
    binary.push(String.fromCharCode(...bytes.subarray(at, at + part)));
  return btoa(binary.join(''));
}

function readRequest(sent: SentRequest, signal: AbortSignal): DeviceRequest {
  const { method, path, query, headers, body, encoding, from } = sent;
  const bytes = () =>
    encoding === 'base64' ? fromBase64(body) : new TextEncoder().encode(body);
  const text = () =>
    encoding === 'base64' ? new TextDecoder().decode(bytes()) : body;
  return {
    method,
    path,
    query: new URLSearchParams(query),
    headers,
    from,
    text,
    json() {
      try {
        return JSON.parse(text());
      } catch {
        throw new BadBody('The body of the request is no JSON.');
      }
    },
    bytes,
    signal,
  };
}

let warned = false;
/** Once a run: an App's author would look for the cookie in vain. */
function warnOfCookies(headers: object): void {
  if (warned) return;
  warned = Object.keys(headers).some((it) => it.toLowerCase() === 'set-cookie');
  if (warned)
    console.warn(
      'A device server sets no cookies: Set-Cookie is not sent. Keep a token in localStorage and send it in a header such as X-Session.',
    );
}

type Answer = {
  status: number;
  headers: Record<string, string | string[]>;
  body: string;
  encoding: 'utf8' | 'base64';
};

function writeAnswer(response: DeviceResponse): Answer {
  const { html, text, json, bytes, status = 200, headers = {} } = response;
  warnOfCookies(headers);
  const given = { html, text, json, bytes };
  const kinds = Object.entries(given).filter(([, it]) => it !== undefined);
  if (kinds.length > 1)
    throw new TypeError(
      `An answer has one body, not ${kinds.map(([kind]) => kind).join(', ')}.`,
    );
  const as = (type: string, body: string, encoding: Answer['encoding']) => {
    const typed = Object.keys(headers).some(
      (name) => name.toLowerCase() === 'content-type',
    );
    return {
      status,
      headers: typed ? headers : { 'Content-Type': type, ...headers },
      body,
      encoding,
    };
  };
  if (html !== undefined) return as('text/html; charset=utf-8', html, 'utf8');
  if (text !== undefined) return as('text/plain; charset=utf-8', text, 'utf8');
  if (json !== undefined)
    return as('application/json', JSON.stringify(json), 'utf8');
  if (bytes !== undefined)
    return as('application/octet-stream', toBase64(bytes), 'base64');
  return { status, headers, body: '', encoding: 'utf8' };
}

function begun(requestId: string): AbortController {
  const abort = new AbortController();
  underway.set(requestId, abort);
  return abort;
}

async function answer(sent: SentRequest): Promise<void> {
  const failed = (status: number): Answer => ({
    status,
    headers: {},
    body: '',
    encoding: 'utf8',
  });
  const respond = (it: Answer) =>
    native.call(DEVICE_HTTP, 'respond', { requestId: sent.requestId, ...it });
  const { signal } = begun(sent.requestId);
  let done: Answer;
  try {
    // Never one for those who have the link for a sender who may not: while
    // a start changes who is let in, requests by either rule may come.
    const to = [serving, starting].find((it) => it?.access === sent.access);
    done = to
      ? writeAnswer(await to.handler(readRequest(sent, signal)))
      : failed(503);
  } catch (error) {
    if (!(error instanceof BadBody || signal.aborted))
      console.error('A request to the device server failed:', error);
    done = failed(error instanceof BadBody ? 400 : 500);
  }
  underway.delete(sent.requestId);
  // Also when nobody waits: until then it counts.
  try {
    await respond(done);
  } catch (error) {
    // Browsers leave requests often: no fault of the App's.
    if (error instanceof HostCallError && error.code === 'not_found')
      return console.info(
        'The sender of a request left, or the time for its answer was up.',
      );
    // The shell answered 500 instead of this.
    console.error('An answer of the device server was not sent:', error);
  }
}

function server(): DeviceServer {
  return {
    get running() {
      return state().running;
    },
    get link() {
      return state().link;
    },
    get addresses() {
      return state().addresses;
    },
    get reason() {
      return state().reason;
    },
    get inBackground() {
      return state().inBackground;
    },
    async stop() {
      await native.call(DEVICE_HTTP, 'stop');
      hear(STOPPED);
    },
    async renewLink() {
      const before = events;
      const { link } = await native.call<{ link: string | null }>(
        DEVICE_HTTP,
        'renewLink',
      );
      if (events === before) hear({ ...state(), link });
      // What was said meanwhile may be of before the new key, or later.
      else await askState();
      return link;
    },
  };
}

async function begin(
  next: DeviceRequestHandler,
  options: DeviceServerOptions,
): Promise<DeviceServer> {
  const { access = 'link', background = false, port } = options;
  starting = { handler: next, access };
  const said = events;
  try {
    const started = await native.call(
      DEVICE_HTTP,
      'start',
      { access, background, ...(port === undefined ? {} : { port }) },
      // No time limit: the user may take a while to answer.
      0,
    );
    // It may have ended by now: the user took their consent back.
    if (events === said) hear(started);
    if (state().running) serving = starting;
  } finally {
    starting = null;
  }
  return server();
}

/**
 * Check `native.supports('device-http')` first: a Mac, an iPhone, an iPad and
 * an Android device offer it, Windows not yet.
 */
export const deviceServer = {
  /**
   * Starts the App's server, or gives the running one a new handler and new
   * options. Call it as the user asks for it, with the App on screen, or as
   * the App opens: it waits until the App shows. The first call, and the
   * first with `open`, asks the user. It waits for their answer, and for a
   * start before it.
   *
   * Fails with a `HostCallError`, whose `code` says why: `not_consented` (the
   * user said no: do not ask again until they act), `not_in_front` (the App is
   * not on screen, or they did not answer), `permission_denied` (`open` is
   * not declared or not granted), `too_many` (as many Apps as may go on in the
   * background do), `system_denied` (Android's settings do not let Hatch reach
   * the local network) or `invalid_argument`. One that fails leaves the server
   * as it was, unless no port can be had: that ends it (`failed`). What the
   * user allowed before it failed stays allowed.
   */
  start(
    next: DeviceRequestHandler,
    options: DeviceServerOptions = {},
  ): Promise<DeviceServer> {
    follow();
    const started = turn.then(() => begin(next, options));
    turn = started.catch(() => undefined);
    return started;
  },

  /**
   * Starts the server again that went on in the background as Hatch quit,
   * with the access it had. `null` when there is none: the user, or the App,
   * ended it, or this device has no servers. Call it as the App starts,
   * outside any component: Hatch starts the App again for it alone, without a
   * window, and ends it after half a minute without its server. Nobody is
   * asked. Fails as `start` does.
   */
  async resume(next: DeviceRequestHandler): Promise<DeviceServer | null> {
    if (!(await native.supports(DEVICE_HTTP))) return null;
    const { restarts } = await native.call<{ restarts?: unknown }>(
      DEVICE_HTTP,
      'status',
    );
    if (restarts !== 'link' && restarts !== 'open') return null;
    return deviceServer.start(next, { access: restarts, background: true });
  },
};

/**
 * The state of the App's server, for a component to show: call what it
 * returns while rendering.
 */
export function useDeviceServer(): () => DeviceServerState {
  if (!following) {
    follow();
    // Without the capability there is none, as `state` says already.
    void askState().catch(() => undefined);
  }
  return state;
}
