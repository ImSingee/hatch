// @ts-self-types="./native-player.d.ts"
/**
 * @hatch/app/native/player — not for App source. The platform build bundles
 * it as the script of a `native` App's web player page: it starts the NSH
 * web runtime, runs the App's packaged module with the App's grant, answers
 * the App's `hatch.*` host calls with same-origin requests scoped to this
 * App, and talks to the framing `AppSurface` over the surface channel.
 *
 * NSH does not isolate an App from the page that hosts it on the web, so the
 * page's CSP (set by the platform) and this App-scoped host are the boundary.
 */
import { isStaleAnswer, reloadStalePage } from './data-stale.js';
import {
  NATIVE_PACKAGE_BUILD_META,
  NATIVE_SURFACE_PROTOCOL,
  parseSurfaceMessage,
  type PlayerMessage,
  type SurfaceMessage,
  type WidgetUnits,
} from './native-surface.js';
import {
  createPlayerDevice,
  deviceFeatures,
  isDeviceCall,
  type PlayerDevice,
} from './native-player-device.js';

/** What the platform build writes into `#hatch-player` (JSON). */
export type NativePlayerConfig = {
  appId: string;
  deploymentId: string;
  name: string;
  /** NSH app id the module is packaged under (`dev.hatch.app.<id>`). */
  nshAppId: string;
  /** The packaged NSH web runtime, shared by Apps of the same NSH version. */
  runtime: {
    /** Absolute path of the shared runtime directory, ending in '/'. */
    base: string;
    module: string;
    wasm: string;
    data: Record<string, string>;
    sides: Record<string, { url: string } & Record<string, unknown>>;
  };
  /** The App's packaged code, relative to the page. */
  app: {
    code: string;
    chunks: Record<string, string>;
    assets: Record<string, string>;
    /** Font assets (`assets` keys) the entry needs before it starts. */
    fonts: string[];
    /** Font assets each chunk needs before it runs, by chunk id. */
    chunkFonts: Record<string, string[]>;
    /** Side modules (`runtime.sides` keys) each chunk needs, by chunk id. */
    chunkSides: Record<string, string[]>;
    /** Chunks the entry imports statically: their fonts load at start. */
    entryChunks: string[];
    nativeExports: Record<string, string[]>;
  };
  /** The App's grant, as the JSON text of an NSH capabilities document. */
  grant: string;
  /** Unary methods the page may call, by fully-qualified service name. */
  rpc: { url: string; methods: Record<string, string[]> } | null;
  data: { url: string } | null;
  /** NSH theme per accent name. */
  themes: Record<string, unknown>;
  /** The viewer's theme for this App; the platform adds it on every load. */
  theme?: InstanceNativeTheme;
  defaultAccent: string;
};

type Answer =
  | ({ ok: true } & Record<string, unknown>)
  | { ok: false; code: string; message: string };

type Player = {
  runModule(url: string, options: Record<string, unknown>): Promise<void>;
  hostEvent(event: string, payload: unknown): void;
  /** Loads the named side modules (and what they need) into the engine. */
  loadSides(
    names: string[] | undefined,
    sides: NativePlayerConfig['runtime']['sides'],
  ): Promise<void>;
  /** Downloads, behind the first screen, the side modules not on demand. */
  prefetchSides(sides: NativePlayerConfig['runtime']['sides']): void;
  /** Warms the on-demand side modules once the App runs. */
  preloadSides(sides: NativePlayerConfig['runtime']['sides']): void;
  /** The engine panicked and takes no more calls. Not in NSH's documented
   * interface, which has no other way to tell a panic from an error. */
  trapped?: boolean;
};

type CreatePlayer = (
  element: HTMLElement,
  options: Record<string, unknown>,
) => Promise<Player>;

const DATA_DEPLOYMENT_HEADER = 'x-hatch-data-deployment';
/** How long one `hatch.data.events` call waits before answering "none". */
const DATA_EVENTS_WAIT_MS = 25_000;
/** How long an embedded page waits for its surface before starting alone. */
const SURFACE_WAIT_MS = 3_000;
const MAX_ROUTE_LENGTH = 4_096;
const MAX_TITLE_LENGTH = 256;
const MAX_REQUEST_ID_LENGTH = 128;
// A widget id (the manifest's `widgets[].id`).
const WIDGET_ID = /^[a-zA-Z0-9_-]+$/;
const SERVICE_NAME = /^[A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*$/;
const METHOD_NAME = /^[A-Za-z_]\w*$/;
// APP_SLUG_RE with APP_SLUG_MAX_LENGTH (64) in @hatch/manifest.
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
const ACCENT_STORAGE_KEY = 'hatch.accent';
/** The faces the player page declares (fonts.css) and the theme names. */
const PLAYER_FONT_FAMILIES = ['Nunito', 'JetBrains Mono'];
const FONT_WAIT_MS = 3_000;

function refuse(code: string, message: string): Answer {
  return { ok: false, code, message };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Connect code for an HTTP status the Data API answered with. */
function codeForStatus(status: number): string {
  if (status === 400) return 'invalid_argument';
  if (status === 401) return 'unauthenticated';
  if (status === 403) return 'permission_denied';
  if (status === 404) return 'not_found';
  if (status === 409) return 'already_exists';
  if (status === 429) return 'resource_exhausted';
  if (status === 503) return 'unavailable';
  if (status === 504) return 'deadline_exceeded';
  return status >= 500 ? 'internal' : 'unknown';
}

/**
 * Font assets for `readAsset`: text is measured with a font, so NSH reads it
 * before the code that registers it runs (the entry's fonts at start, a
 * chunk's in `prepareChunk`). Callers share one request per font; a failed
 * one (no answer, or not OK) is forgotten, so a chunk prepared later, after
 * a retried `import()`, fetches the font again.
 */
export function createFontLoader(
  urlOf: (font: string) => string | null,
  fetchFont: (url: string) => Promise<Response>,
): {
  fonts: Map<string, Uint8Array>;
  loadFont(font: string): Promise<void>;
} {
  const fonts = new Map<string, Uint8Array>();
  const loads = new Map<string, Promise<void>>();
  const loadFont = (font: string): Promise<void> => {
    const pending = loads.get(font);
    if (pending) return pending;
    const forget = () => {
      if (loads.get(font) === load) loads.delete(font);
    };
    const load = (async () => {
      const url = urlOf(font);
      if (!url) return;
      const response = await fetchFont(url);
      if (response.ok) {
        fonts.set(font, new Uint8Array(await response.arrayBuffer()));
      } else {
        forget();
      }
    })();
    void load.catch(forget);
    loads.set(font, load);
    return load;
  };
  return { fonts, loadFont };
}

/**
 * The App-scoped host. Every handler validates its arguments, reaches only
 * this App's own endpoints, and answers with an envelope (a rejected host
 * call would lose its code on the way to the App).
 */
export function createNativeHost(
  config: NativePlayerConfig,
  shell: {
    /** The NSH theme to answer `hatch.theme.get` with. */
    theme(): unknown;
    /** Whether the surface lets the App open another one now. */
    mayOpen(): boolean;
    post(message: PlayerMessage): boolean;
    setTitle(title: string | null): void;
    setRoute(route: string): void;
    /** Files, links and the clipboard; a widget has none. */
    device?: PlayerDevice;
    /** The App's Data Tables changed since this page's deployment. */
    stale?(): void;
  },
  fetchImpl: typeof fetch = fetch,
): { call(name: string, args: unknown): Promise<Answer> } {
  const deploymentHeader: Record<string, string> = config.deploymentId
    ? { [DATA_DEPLOYMENT_HEADER]: config.deploymentId }
    : {};
  const dataHeaders = {
    'content-type': 'application/json',
    ...deploymentHeader,
  };

  const noteStale = (response: Response) => {
    if (isStaleAnswer(response)) shell.stale?.();
  };

  async function rpc(args: Record<string, unknown>): Promise<Answer> {
    if (!config.rpc) return refuse('unimplemented', 'This App has no backend.');
    const { service, method, message } = args;
    if (
      typeof service !== 'string' ||
      !SERVICE_NAME.test(service) ||
      typeof method !== 'string' ||
      !METHOD_NAME.test(method) ||
      // Any JSON value: a message's JSON form need not be an object
      // (`google.protobuf.Value`, `Timestamp`, wrappers). The codecs and the
      // backend check its shape.
      message === undefined
    ) {
      return refuse(
        'invalid_argument',
        'hatch.rpc needs { service, method, message }.',
      );
    }
    if (!config.rpc.methods[service]?.includes(method)) {
      return refuse(
        'unimplemented',
        `${service}/${method} is not a unary method of this App.`,
      );
    }
    let response: Response;
    try {
      response = await fetchImpl(`${config.rpc.url}/${service}/${method}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'content-type': 'application/json',
          'connect-protocol-version': '1',
        },
        body: JSON.stringify(message),
      });
    } catch (error) {
      return refuse('unavailable', String(error));
    }
    const text = await response.text();
    let body: unknown;
    let parsed = true;
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      // A proxy error page; reported below.
      parsed = false;
    }
    if (!response.ok) {
      const failure = isRecord(body) ? body : {};
      return refuse(
        typeof failure.code === 'string'
          ? failure.code
          : codeForStatus(response.status),
        typeof failure.message === 'string'
          ? failure.message
          : `HTTP ${response.status}`,
      );
    }
    if (!parsed) {
      return refuse('internal', 'The backend answered with no JSON message.');
    }
    const header: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      header[key] = value;
    });
    return { ok: true, message: body, header };
  }

  async function data(
    action: 'query' | 'mutate',
    args: Record<string, unknown>,
  ): Promise<Answer> {
    if (!config.data) {
      return refuse('unimplemented', 'This App has no Data Tables.');
    }
    if (!isRecord(args.body)) {
      return refuse('invalid_argument', `hatch.data.${action} needs { body }.`);
    }
    let response: Response;
    try {
      response = await fetchImpl(`${config.data.url}/${action}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: dataHeaders,
        body: JSON.stringify(args.body),
      });
    } catch (error) {
      return refuse('unavailable', String(error));
    }
    const text = await response.text();
    if (!response.ok) {
      noteStale(response);
      return refuse(
        codeForStatus(response.status),
        text || `HTTP ${response.status}`,
      );
    }
    try {
      return { ok: true, result: JSON.parse(text) as unknown };
    } catch {
      return refuse('internal', 'The Data API answered with no JSON.');
    }
  }

  async function events(args: Record<string, unknown>): Promise<Answer> {
    if (!config.data) {
      return refuse('unimplemented', 'This App has no Data Tables.');
    }
    const { table, since } = args;
    if (
      typeof table !== 'string' ||
      !table ||
      typeof since !== 'number' ||
      !Number.isSafeInteger(since) ||
      since < 0
    ) {
      return refuse(
        'invalid_argument',
        'hatch.data.events needs { table, since }.',
      );
    }
    // A hidden App keeps getting change events like a shown one: the shell
    // stops an App that waits too long instead (see the Desk's running Apps).
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), DATA_EVENTS_WAIT_MS);
    const found: { revision?: number; reset: boolean }[] = [];
    try {
      const response = await fetchImpl(
        `${config.data.url}/events?since=${since}&table=${encodeURIComponent(table)}`,
        {
          credentials: 'same-origin',
          headers: deploymentHeader,
          signal: abort.signal,
        },
      );
      if (!response.ok) {
        noteStale(response);
        return refuse(
          codeForStatus(response.status),
          (await response.text()) || `HTTP ${response.status}`,
        );
      }
      const reader = response.body
        ?.pipeThrough(new TextDecoderStream())
        .getReader();
      let buffer = '';
      while (reader && found.length === 0) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += value;
        const blocks = buffer.split('\n\n');
        buffer = blocks.pop() ?? '';
        for (const block of blocks) {
          const lines = block.split('\n');
          const type = lines
            .find((line) => line.startsWith('event:'))
            ?.slice(6)
            .trim();
          if (!type) continue;
          const id = Number(
            lines
              .find((line) => line.startsWith('id:'))
              ?.slice(3)
              .trim(),
          );
          found.push({
            revision: Number.isSafeInteger(id) && id >= 0 ? id : undefined,
            reset: type === 'reset',
          });
        }
      }
      void reader?.cancel().catch(() => undefined);
    } catch (error) {
      if (!abort.signal.aborted) return refuse('unavailable', String(error));
    } finally {
      clearTimeout(timer);
      abort.abort();
    }
    return { ok: true, events: found };
  }

  return {
    async call(name, args): Promise<Answer> {
      const input = args === undefined || args === null ? {} : args;
      if (!isRecord(input)) {
        return refuse('invalid_argument', `${name} takes an object.`);
      }
      try {
        switch (name) {
          case 'hatch.rpc':
            return await rpc(input);
          case 'hatch.data.query':
            return await data('query', input);
          case 'hatch.data.mutate':
            return await data('mutate', input);
          case 'hatch.data.events':
            return await events(input);
          case 'hatch.theme.get':
            return { ok: true, theme: shell.theme() };
          case 'hatch.nav.setTitle': {
            const { title } = input;
            if (
              !(title === null || typeof title === 'string') ||
              (typeof title === 'string' && title.length > MAX_TITLE_LENGTH)
            ) {
              return refuse(
                'invalid_argument',
                `hatch.nav.setTitle needs { title } (a string of at most ${MAX_TITLE_LENGTH} characters, or null).`,
              );
            }
            shell.setTitle(title || null);
            return { ok: true };
          }
          case 'hatch.nav.setRoute': {
            const { route } = input;
            if (
              typeof route !== 'string' ||
              route.length > MAX_ROUTE_LENGTH ||
              route.startsWith('#')
            ) {
              return refuse(
                'invalid_argument',
                'hatch.nav.setRoute needs { route }: a fragment without "#".',
              );
            }
            shell.setRoute(route);
            return { ok: true };
          }
          case 'hatch.nav.open': {
            const { slug, route = '' } = input;
            if (
              typeof slug !== 'string' ||
              !SLUG.test(slug) ||
              typeof route !== 'string' ||
              route.length > MAX_ROUTE_LENGTH
            ) {
              return refuse(
                'invalid_argument',
                'hatch.nav.open needs { slug, route? }.',
              );
            }
            if (!shell.mayOpen())
              return refuse('not_in_front', 'The App is not on screen.');
            return shell.post({ type: 'open', slug, route })
              ? { ok: true }
              : refuse('unavailable', 'No shell is framing this App.');
          }
          case 'hatch.widget.refreshable': {
            const { supported } = input;
            if (typeof supported !== 'boolean') {
              return refuse(
                'invalid_argument',
                'hatch.widget.refreshable needs { supported }.',
              );
            }
            return shell.post({ type: 'widget-refreshable', supported })
              ? { ok: true }
              : refuse('unavailable', 'No Desk is showing this widget.');
          }
          case 'hatch.widget.refreshed': {
            const { requestId, ok } = input;
            if (
              typeof requestId !== 'string' ||
              !requestId ||
              requestId.length > MAX_REQUEST_ID_LENGTH ||
              typeof ok !== 'boolean'
            ) {
              return refuse(
                'invalid_argument',
                'hatch.widget.refreshed needs { requestId, ok }.',
              );
            }
            return shell.post({ type: 'widget-refreshed', requestId, ok })
              ? { ok: true }
              : refuse('unavailable', 'No Desk is showing this widget.');
          }
          case 'hatch.native.supports':
            // The web player provides no native capabilities.
            return {
              ok: true,
              capabilities: [],
              offered: [],
              granted: [],
              device: shell.device ? deviceFeatures() : [],
            };
          default:
            if (shell.device && isDeviceCall(name))
              return await shell.device.call(name, input);
            if (name.startsWith('hatch.native.'))
              return refuse(
                'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM',
                'Native capabilities are not available on the web.',
              );
            return refuse('unimplemented', `${name} is not a host function.`);
        }
      } catch (error) {
        return refuse('internal', String(error));
      }
    },
  };
}

function readConfig(): NativePlayerConfig {
  const element = document.getElementById('hatch-player');
  if (!element?.textContent) throw new Error('The player has no App.');
  return JSON.parse(element.textContent) as NativePlayerConfig;
}

function storedAccent(): string | null {
  try {
    return localStorage.getItem(ACCENT_STORAGE_KEY);
  } catch {
    return null;
  }
}

/**
 * The platforms a shell may name in the page's `platform` query parameter.
 * The Mobile app's WebView opens `/app/<slug>/embed/?platform=ios`, and the
 * macOS app's surfaces `?platform=macos`, so the App's components take that
 * platform's look (`@hatch/ui`); a browser names none and keeps the web's.
 * `windows` is for a Windows shell that hosts the player.
 */
const SHELL_PLATFORMS = ['ios', 'android', 'macos', 'windows'];

/** What the App reads as `host.params`. */
export type LaunchParams = {
  route: string;
  platform?: string;
  /**
   * The OS of the device a plain browser runs on, when the page can tell and
   * no shell names a platform: only `android` for now. The App keeps the
   * web's look (`platform` is absent); `@hatch/ui` follows the device's
   * keyboard habits from it (the Composer's send during a composition).
   */
  deviceOS?: 'android';
  packageBuild?: number;
  /** `widget:<id>` on a widget's surface; absent for the App itself. */
  surface?: string;
  /** A widget surface's grid units when it starts. */
  units?: WidgetUnits;
};

/**
 * The surface the page's `surface` query parameter names: `widget:<id>`
 * (the Desk shows one of the App's widgets) or `app`; anything else is the
 * App.
 */
export function surfaceParam(search: string): string | undefined {
  const surface = new URLSearchParams(search).get('surface');
  if (surface === 'app') return 'app';
  if (
    surface?.startsWith('widget:') &&
    WIDGET_ID.test(surface.slice('widget:'.length))
  )
    return surface;
  return undefined;
}

/** The widget reports (`NATIVE_WIDGET_HOST_CALLS` of the platform). */
const WIDGET_HOST_CALLS = [
  'hatch.widget.refreshable',
  'hatch.widget.refreshed',
];

/**
 * The grant the page's engine runs under: the App's (`config.grant`), less
 * the widget reports, or on a page that shows a widget
 * (`?surface=widget:<id>`) less files, links and the clipboard, as on a
 * shell, which grants each only to the engine it is for.
 */
export function surfaceGrant(grant: string, search: string): string {
  const widget = surfaceParam(search)?.startsWith('widget:') === true;
  const document = JSON.parse(grant) as { host?: unknown };
  if (!Array.isArray(document.host)) return grant;
  return JSON.stringify({
    ...document,
    host: document.host.filter(
      (name: unknown) =>
        !(widget
          ? isDeviceCall(name)
          : WIDGET_HOST_CALLS.includes(String(name))),
    ),
  });
}

/**
 * What the App reads as `host.params` when it starts. `packageBuild` is the
 * content of the page's package build `<meta>` (`NATIVE_PACKAGE_BUILD_META`),
 * passed on as a number when it is a build number (`packageBuild()`). On a
 * widget surface (`?surface=widget:<id>`) the App gets the surface and the
 * grid units its Desk started it with.
 */
export function launchParams(
  route: string,
  search: string,
  packageBuild?: string | null,
  units?: WidgetUnits,
  userAgent = '',
): LaunchParams {
  const params: LaunchParams = { route };
  const platform = new URLSearchParams(search).get('platform');
  if (platform !== null && SHELL_PLATFORMS.includes(platform))
    params.platform = platform;
  // A browser on an Android phone or tablet: its keyboards compose the word
  // being typed. A platform the shell names wins.
  else if (/\bAndroid\b/.test(userAgent)) params.deviceOS = 'android';
  const surface = surfaceParam(search);
  if (surface) params.surface = surface;
  if (surface?.startsWith('widget:') && units)
    params.units = { w: units.w, h: units.h };
  const build = /^[1-9]\d*$/.test(packageBuild ?? '')
    ? Number(packageBuild)
    : NaN;
  if (Number.isSafeInteger(build)) params.packageBuild = build;
  return params;
}

/**
 * What the page says about its App, on the page itself and to the surface (a
 * Desk widget shows its own error state): `failed` when it could not start,
 * `stopped` when its engine panicked later. Only the first of them counts.
 * An error a running App did not catch is neither: the engine goes on, as in
 * the native apps, and NSH has logged it.
 */
export function createLifeReport(
  post: (message: PlayerMessage) => void,
  show: (message: string) => void,
): {
  started: () => void;
  /** `panicked`: the engine takes no more calls. */
  error: (message: string, panicked: boolean) => void;
} {
  let state: 'starting' | 'running' | 'over' = 'starting';
  return {
    started() {
      if (state !== 'starting') return;
      state = 'running';
      post({ type: 'started' });
    },
    error(message, panicked) {
      if (state === 'over' || (state === 'running' && !panicked)) return;
      const type = state === 'starting' ? 'failed' : 'stopped';
      state = 'over';
      show(
        type === 'failed'
          ? `This App could not start: ${message}`
          : `This App stopped: ${message}`,
      );
      post({ type, message });
    },
  };
}

/**
 * A widget surface's grid units on their way to the App. A change before
 * the App runs becomes its launch units; a change while it starts is sent
 * once it has started, when its widget listens; later ones go at once.
 */
export function createUnitsRelay(
  initial: WidgetUnits | undefined,
  send: (units: WidgetUnits) => void,
): {
  update: (units: WidgetUnits) => void;
  launch: () => WidgetUnits | undefined;
  started: () => void;
} {
  let current = initial;
  let launched: WidgetUnits | undefined;
  let state: 'waiting' | 'starting' | 'running' = 'waiting';
  return {
    update(units) {
      current = { w: units.w, h: units.h };
      if (state === 'running') send(current);
    },
    launch() {
      state = 'starting';
      launched = current;
      return current;
    },
    started() {
      state = 'running';
      if (current && (current.w !== launched?.w || current.h !== launched?.h))
        send(current);
    },
  };
}

function pagePackageBuild(): string | null {
  return (
    document
      .querySelector(`meta[name="${NATIVE_PACKAGE_BUILD_META}"]`)
      ?.getAttribute('content') ?? null
  );
}

function rawHash(): string {
  return location.hash.replace(/^#/, '');
}

function showStatus(message: string): void {
  const status = document.getElementById('status');
  if (!status) return;
  status.hidden = false;
  status.textContent = message;
}

/**
 * Draw the page behind the App, and the message `showStatus` puts there, in a
 * theme. The page is served in the theme it starts with; this follows a
 * change. Set from script: the page's policy takes no inline styles.
 */
function paintPage(theme: unknown): void {
  if (
    !isRecord(theme) ||
    !isRecord(theme.cssVars) ||
    !isRecord(theme.cssVars.light)
  )
    return;
  const { background, foreground } = theme.cssVars.light;
  if (typeof background !== 'string' || typeof foreground !== 'string') return;
  document.documentElement.style.setProperty(
    '--hatch-player-background',
    background,
  );
  document.getElementById('status')?.style.setProperty('color', foreground);
}

/** Wait for the surface's port, or give up (the page was opened directly). */
function connectSurface(onMessage: (message: SurfaceMessage) => void): {
  ready: Promise<{ port: MessagePort | null; init: SurfaceMessage | null }>;
} {
  const embedded = window.parent !== window;
  const ready = new Promise<{
    port: MessagePort | null;
    init: SurfaceMessage | null;
  }>((resolve) => {
    if (!embedded) {
      resolve({ port: null, init: null });
      return;
    }
    let accepted: MessagePort | null = null;
    const timer = setTimeout(() => {
      removeEventListener('message', onConnect);
      // A port that never sent `init` is dropped, so the page runs
      // standalone and no late message reaches a half-started player.
      if (accepted) {
        accepted.onmessage = null;
        accepted.close();
      }
      resolve({ port: null, init: null });
    }, SURFACE_WAIT_MS);
    function onConnect(event: MessageEvent) {
      if (
        event.source !== window.parent ||
        event.origin !== location.origin ||
        !isRecord(event.data) ||
        event.data.protocol !== NATIVE_SURFACE_PROTOCOL ||
        event.data.type !== 'connect' ||
        !event.ports[0]
      ) {
        return;
      }
      event.stopImmediatePropagation();
      removeEventListener('message', onConnect);
      const port = event.ports[0];
      accepted = port;
      let started = false;
      port.onmessage = (message) => {
        const parsed = parseSurfaceMessage(message.data);
        if (!parsed) return;
        if (!started && parsed.type === 'init') {
          started = true;
          clearTimeout(timer);
          resolve({ port, init: parsed });
          return;
        }
        onMessage(parsed);
      };
      port.start();
    }
    addEventListener('message', onConnect);
  });
  return { ready };
}

/** The platform's answer for the App's theme for the viewing user. */
export type InstanceNativeTheme = { key: string; theme: unknown };

const THEME_URL = '/api/theme/native';

/** Waits before asking again after a failed theme refresh. */
export const THEME_RETRY_DELAYS_MS = [1_000, 4_000, 15_000];

/**
 * Keeps the player's theme current. Only the newest answer
 * applies. A refresh the platform does not answer stays pending: it is
 * retried after each of `THEME_RETRY_DELAYS_MS`, and `refreshIfStale` (the
 * App being shown) asks again after those run out, so one failed request
 * never leaves the App on an old theme.
 */
export function createThemeRefresher(options: {
  fetchTheme: () => Promise<InstanceNativeTheme | null>;
  /** The key of the theme drawn now. */
  current: () => string | undefined;
  apply: (theme: InstanceNativeTheme) => void;
}) {
  let request = 0;
  let stale = false;
  let failures = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const run = async () => {
    clearTimeout(retry);
    stale = true;
    const mine = ++request;
    const next = await options.fetchTheme();
    if (mine !== request) return;
    if (!next) {
      if (failures < THEME_RETRY_DELAYS_MS.length)
        retry = setTimeout(() => void run(), THEME_RETRY_DELAYS_MS[failures++]);
      return;
    }
    stale = false;
    failures = 0;
    if (next.key !== options.current()) options.apply(next);
  };
  return {
    /** Ask now, with a fresh set of retries. */
    refresh() {
      failures = 0;
      void run();
    },
    /** Ask again only when the last refresh never got an answer. */
    refreshIfStale() {
      if (!stale) return;
      failures = 0;
      void run();
    },
  };
}

/**
 * Read the App's theme for the viewing user. Null when the platform does not
 * answer with a theme (offline): the theme the page came with stays.
 */
export async function fetchInstanceTheme(
  appId: string,
  fetcher: typeof fetch = fetch,
): Promise<InstanceNativeTheme | null> {
  try {
    const url = `${THEME_URL}?app=${encodeURIComponent(appId)}`;
    const response = await fetcher(url, {
      credentials: 'same-origin',
      cache: 'no-store',
    });
    if (!response.ok) return null;
    const body: unknown = await response.json();
    if (
      !isRecord(body) ||
      typeof body.key !== 'string' ||
      !isRecord(body.theme) ||
      !isRecord(body.theme.cssVars) ||
      !isRecord(body.theme.cssVars.light)
    )
      return null;
    return { key: body.key, theme: body.theme };
  } catch {
    return null;
  }
}

/** Start the player page. */
export async function startNativePlayer(): Promise<void> {
  const config = readConfig();
  // A widget shows on its host's card: the page stays transparent (the
  // player page's CSS), so only the widget's own content draws.
  if (surfaceParam(location.search)?.startsWith('widget:'))
    document.documentElement.dataset.hatchSurface = 'widget';
  let accent = storedAccent() ?? config.defaultAccent;
  let player: Player | null = null;
  let port: MessagePort | null = null;
  const pending: SurfaceMessage[] = [];
  let unitsRelay: ReturnType<typeof createUnitsRelay> | undefined;

  const post = (message: PlayerMessage) => {
    if (!port) return false;
    port.postMessage(message);
    return true;
  };
  const life = createLifeReport(post, showStatus);
  /** What the surface said last (`may-open`). */
  let mayOpen = true;
  /** Whether the surface shows the App; one opened on its own always does. */
  let visible = true;
  // The App's theme for this user: the page comes with it, and the platform
  // answers with it later. A page without one has a theme per accent.
  let instance: InstanceNativeTheme | null = config.theme ?? null;
  let themeKey: string | undefined;
  const theme = () =>
    instance?.theme ??
    config.themes[accent] ??
    config.themes[config.defaultAccent];
  const drawTheme = () => {
    paintPage(theme());
    player?.hostEvent('hatch.theme', { theme: theme() });
  };
  const themes = createThemeRefresher({
    fetchTheme: () => fetchInstanceTheme(config.appId),
    current: () => instance?.key,
    apply: (next) => {
      instance = next;
      drawTheme();
    },
  });

  const apply = (message: SurfaceMessage) => {
    if (message.type === 'may-open') {
      mayOpen = message.allowed;
      return;
    }
    if (!player) {
      pending.push(message);
      return;
    }
    switch (message.type) {
      case 'navigate':
        // The surface sends every navigation (its route may be stale); the
        // App's live route decides whether it is a change.
        if (rawHash() === message.route) break;
        history.replaceState(history.state, '', `#${message.route}`);
        player.hostEvent('hatch.nav', { route: message.route });
        break;
      case 'theme': {
        const accentChanged = message.accent !== accent;
        const changed = accentChanged || message.themeKey !== themeKey;
        themeKey = message.themeKey;
        accent = message.accent;
        // Without the user's theme the accent alone recolours the App.
        if (accentChanged && !instance) drawTheme();
        if (changed) themes.refresh();
        break;
      }
      case 'visibility':
        visible = message.visible;
        if (message.visible) themes.refreshIfStale();
        player.hostEvent('hatch.visibility', { visible: message.visible });
        break;
      case 'update-available':
        player.hostEvent('hatch.update', {});
        break;
      case 'widget-units':
        unitsRelay?.update({ w: message.w, h: message.h });
        break;
      case 'widget-refresh':
        player.hostEvent('hatch.widget.refresh', {
          requestId: message.requestId,
        });
        break;
      case 'init':
        break;
    }
  };

  const surface = connectSurface(apply);
  const connected = await surface.ready;
  port = connected.port;
  let route = rawHash();
  let units: WidgetUnits | undefined;
  if (connected.init?.type === 'init') {
    route = connected.init.route;
    units = connected.init.units;
    accent = connected.init.accent;
    themeKey = connected.init.themeKey;
    visible = connected.init.visible;
    if (rawHash() !== route) {
      history.replaceState(history.state, '', `#${route}`);
    }
  }
  unitsRelay = createUnitsRelay(units, (next) =>
    player?.hostEvent('hatch.widget.units', next),
  );
  post({
    type: 'hello',
    appId: config.appId,
    deploymentId: config.deploymentId,
  });

  // Embedded, the surface reports every theme change. Opened on its own (the
  // mobile app's WebView), the page asks again when it returns to the
  // foreground.
  themes.refresh();
  if (!port) {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') themes.refresh();
    });
  }

  const host = createNativeHost(config, {
    theme,
    mayOpen: () => mayOpen,
    post,
    setTitle(title) {
      document.title = title ?? config.name;
      post({ type: 'title', title });
    },
    setRoute(next) {
      if (rawHash() !== next) {
        history.replaceState(history.state, '', `#${next}`);
      }
      post({ type: 'route', route: next });
    },
    // A surface loads its App again itself; `reloadStalePage` acts only in a
    // page opened on its own.
    stale: () => reloadStalePage(config.deploymentId),
    ...(!surfaceParam(location.search)?.startsWith('widget:') && {
      device: createPlayerDevice({
        appId: config.appId,
        onScreen: () =>
          visible && mayOpen && document.visibilityState === 'visible',
        send: (event, payload) => player?.hostEvent(event, payload),
      }),
    }),
  });

  const runtimeUrl = (file: string) =>
    new URL(file, new URL(config.runtime.base, location.href)).href;
  // Module, chunks and assets come from this page's own deployment, so an
  // activation while the App starts or runs cannot remove them.
  const appBase = config.deploymentId
    ? new URL(
        `_deployments/${encodeURIComponent(config.deploymentId)}/`,
        location.href,
      )
    : new URL(location.href);
  const appUrl = (file: string) => new URL(file, appBase).href;
  const mapValues = (
    record: Record<string, string>,
    resolve: (file: string) => string,
  ) =>
    Object.fromEntries(
      Object.entries(record).map(([key, file]) => [key, resolve(file)]),
    );

  const { fonts, loadFont } = createFontLoader(
    (font) => {
      const url = config.app.assets[font];
      return url ? appUrl(url) : null;
    },
    (url) => fetch(url),
  );
  const sides = Object.fromEntries(
    Object.entries(config.runtime.sides).map(([key, side]) => [
      key,
      { ...side, url: runtimeUrl(side.url) },
    ]),
  );
  // Set once `createPlayer` resolves; chunks are prepared only after that.
  let engine: Player | null = null;

  try {
    await Promise.all([
      ...config.app.fonts.map(loadFont),
      // The fonts of the chunks the entry imports statically.
      ...config.app.entryChunks.flatMap((id) =>
        (config.app.chunkFonts[id] ?? []).map(loadFont),
      ),
    ]);
    // The shared runtime's URL is known only from the page's config.
    // oxlint-disable-next-line local/no-dynamic-import
    const { createPlayer } = (await import(
      /* @vite-ignore */ runtimeUrl(config.runtime.module)
    )) as { createPlayer: CreatePlayer };
    // Surface messages stay queued (in order) until the player is ready:
    // `player` is set only after the font wait, just before the drain.
    const created = await createPlayer(document.getElementById('app')!, {
      wasm: runtimeUrl(config.runtime.wasm),
      data: mapValues(config.runtime.data, runtimeUrl),
      sides,
      assets: mapValues(config.app.assets, appUrl),
      readAsset: (uri: string) =>
        fonts.get(uri.replace(/^asset:\/+/, '')) ?? null,
      // A chunk (`import()`) runs once its fonts and the side modules of
      // the runtime it uses (`nsh/base` parts beyond the first screen) are
      // in; without them its components are missing from the engine.
      prepareChunk: (id: string) =>
        Promise.all([
          ...(config.app.chunkFonts[id] ?? []).map(loadFont),
          engine?.loadSides(config.app.chunkSides[id], sides),
        ]),
      history: false,
      overlay: false,
      host: { call: (name: string, args: unknown) => host.call(name, args) },
      // NSH reports a panic like any other error, with `trapped` set by then.
      onError: (message: string) =>
        life.error(message, engine?.trapped === true),
    });
    engine = created;
    // Side modules not marked on demand download behind the first screen
    // (`nsh package` marks every one it writes on demand; as NSH's page).
    created.prefetchSides(sides);
    // Text NSH draws before a face has loaded stays invisible until the next
    // repaint, so the Desk faces (player fonts.css) load first, briefly.
    await Promise.race([
      Promise.all(
        PLAYER_FONT_FAMILIES.map((family) =>
          document.fonts.load(`16px "${family}"`).catch(() => []),
        ),
      ),
      new Promise((resolve) => setTimeout(resolve, FONT_WAIT_MS)),
    ]);
    document.getElementById('status')?.setAttribute('hidden', '');
    created.hostEvent('hatch.theme', { theme: theme() });
    player = created;
    for (const message of pending.splice(0)) {
      // The App has not started: a navigation before it does is where it
      // starts (`initialRoute()`), not an event it would get first.
      if (message.type === 'navigate') {
        route = message.route;
        if (rawHash() !== route) {
          history.replaceState(history.state, '', `#${route}`);
        }
        continue;
      }
      apply(message);
    }
    await created.runModule(appUrl(config.app.code), {
      capabilities: surfaceGrant(config.grant, location.search),
      appId: config.nshAppId,
      chunks: mapValues(config.app.chunks, appUrl),
      nativeExports: config.app.nativeExports,
      linked: true,
      params: launchParams(
        route,
        location.search,
        pagePackageBuild(),
        unitsRelay?.launch(),
        navigator.userAgent,
      ),
    });
    unitsRelay?.started();
    life.started();
    created.preloadSides(sides);
  } catch (error) {
    life.error(error instanceof Error ? error.message : String(error), false);
  }
}
