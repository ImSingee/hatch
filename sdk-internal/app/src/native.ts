// @ts-self-types="./native.d.ts"
/**
 * @hatch/app/native — the shell bridge of an App whose frontend runs on the
 * native (NSH) runtime. The App holds no credentials and no network access:
 * every request goes through `host.call('hatch.*')`, which the shell (the web
 * player page or a native shell) performs with its own session, scoped to this
 * App. Connect RPC lives in `@hatch/app/native/rpc`.
 */
import { host, setTheme } from 'nsh';
import {
  createDataClient,
  DataRequestError,
  type DataClient,
  type DataSchema,
  type DataTransport,
} from './data.js';
import { callHost, HostCallError } from './native-bridge.js';

export { HostCallError } from './native-bridge.js';

/** How long one `hatch.data.events` call may wait for a change. */
const DATA_EVENTS_TIMEOUT_MS = 60_000;
/** An empty events answer faster than this ends the poll loop. */
const EMPTY_POLL_DISCONNECT_MS = 1_000;

/** Theme the shell resolved for this App: NSH's shadcn `cssVars` shape. */
export type ShellTheme = {
  cssVars: {
    theme?: Record<string, string | number>;
    light?: Record<string, string | number>;
    dark?: Record<string, string | number>;
  };
};

function themeOf(payload: unknown): ShellTheme | null {
  const theme = (payload as { theme?: unknown } | null)?.theme;
  return theme && typeof theme === 'object' && 'cssVars' in theme
    ? (theme as ShellTheme)
    : null;
}

/**
 * Apply the shell's theme now and whenever it changes (`hatch.theme`), so
 * the instance accent reaches the App without a redeploy. Call it once,
 * before the first render, which then draws in the theme the shell started
 * the App with, if it did. Returns a function that stops following.
 */
export function followShellTheme(): () => void {
  let stopped = false;
  const apply = (theme: ShellTheme | null) => {
    if (!stopped && theme) setTheme(theme);
  };
  if (host.available()) apply(themeOf(host.params));
  const stop = host.on('hatch.theme', (payload) => apply(themeOf(payload)));
  void callHost<{ theme: ShellTheme }>('hatch.theme.get', {}).then(
    (answer) => apply(themeOf(answer)),
    // The build-time theme from nsh.json stays in place.
    () => undefined,
  );
  return () => {
    stopped = true;
    stop();
  };
}

/**
 * The route the shell opened the App at: a raw, still percent-encoded
 * fragment without `#` (`''` is the App's home).
 */
export function initialRoute(): string {
  const route = host.params.route;
  return typeof route === 'string' ? route : '';
}

/**
 * The build number of the signed package this App runs: it grows with every
 * deploy and rollback (a rolled-back version is a newer build of older code).
 * The native shells pass the package's; the web player passes the build of
 * the activation that served its page, the same number. Null where the shell
 * does not say. Use it, not NSH's `appInfo().build`,
 * which is the build the bundle was compiled with and stays 1.
 */
export function packageBuild(): number | null {
  const build = host.params.packageBuild;
  return typeof build === 'number' && Number.isSafeInteger(build) && build > 0
    ? build
    : null;
}

/** Tell the shell the App's current route, so deep links and reloads work. */
export function setRoute(route: string): void {
  void callHost('hatch.nav.setRoute', { route }).catch(() => undefined);
}

/** Tell the shell the App's title; `null` clears it. */
export function setTitle(title: string | null): void {
  void callHost('hatch.nav.setTitle', { title }).catch(() => undefined);
}

/** The shell asks the App to show `route` (for example the host's back button). */
export function onNavigate(listener: (route: string) => void): () => void {
  return host.on('hatch.nav', (payload) => {
    const route = (payload as { route?: unknown } | null)?.route;
    if (typeof route === 'string') listener(route);
  });
}

/** The shell hid or showed the App; a hidden App keeps running. */
export function onVisibilityChange(
  listener: (visible: boolean) => void,
): () => void {
  return host.on('hatch.visibility', (payload) => {
    const visible = (payload as { visible?: unknown } | null)?.visible;
    if (typeof visible === 'boolean') listener(visible);
  });
}

/** A newer deployment of this App is live; reloading the App loads it. */
export function onUpdateAvailable(listener: () => void): () => void {
  return host.on('hatch.update', () => listener());
}

/** Ask the shell to open another App by its slug, optionally at a route. */
export async function openApp(slug: string, route = ''): Promise<void> {
  await callHost('hatch.nav.open', { slug, route });
}

/**
 * What the running shell says about native capabilities: those the App can
 * use here (`capabilities`: offered by the shell and granted to the App),
 * each set alone, and the shell's capability catalog version. The web
 * player offers none.
 */
export type NativeSupport = {
  capabilities: string[];
  offered: string[];
  granted: string[];
  catalogVersion: number | null;
};

/** The shell's answer is fixed while the App runs (its grant is). */
let supportAnswer: Promise<NativeSupport> | undefined;

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

/** The shell's native capability answer (`hatch.native.supports`). */
export function nativeSupport(): Promise<NativeSupport> {
  supportAnswer ??= callHost<Record<string, unknown>>(
    'hatch.native.supports',
    {},
  ).then(
    (answer) => ({
      capabilities: strings(answer.capabilities),
      offered: strings(answer.offered),
      granted: strings(answer.granted),
      catalogVersion:
        typeof answer.catalogVersion === 'number'
          ? answer.catalogVersion
          : null,
    }),
    // A shell that cannot answer offers nothing for now; the next check
    // asks again.
    () => {
      supportAnswer = undefined;
      return {
        capabilities: [],
        offered: [],
        granted: [],
        catalogVersion: null,
      };
    },
  );
  return supportAnswer;
}

/**
 * Native capabilities the App can use in this shell: offered by the shell
 * and granted to the App (none on the web player).
 */
export async function nativeSupports(): Promise<string[]> {
  return (await nativeSupport()).capabilities;
}

/** Where a glance button was tapped, or a menu bar item's row chosen. */
export type GlanceActionSource =
  | { kind: 'widget'; widgetId: string }
  | { kind: 'activity'; activityId: string }
  | { kind: 'menu-bar' };

/**
 * A tap on a widget's or Live Activity's button, or a choice in the menu of
 * the App's menu bar item (`@hatch/app/glance`).
 */
export type GlanceAction = {
  requestId: string;
  /** The button's or the menu item's `action`. */
  actionId: string;
  source: GlanceActionSource;
};

const GLANCE_ACTION = 'glance-action';

const GLANCE_SOURCE_CAPABILITIES = {
  widget: 'widget',
  activity: 'live-activity',
  'menu-bar': 'menu-bar',
} as const satisfies Record<GlanceActionSource['kind'], string>;

function glanceSource(value: unknown): GlanceActionSource | null {
  const source = value as Record<string, unknown> | null;
  if (source?.kind === 'widget' && typeof source.widgetId === 'string')
    return { kind: 'widget', widgetId: source.widgetId };
  if (source?.kind === 'activity' && typeof source.activityId === 'string')
    return { kind: 'activity', activityId: source.activityId };
  if (source?.kind === 'menu-bar') return { kind: 'menu-bar' };
  return null;
}

function readGlanceAction(value: unknown): GlanceAction | null {
  const action = value as Record<string, unknown> | null;
  const source = glanceSource(action?.source);
  return action &&
    typeof action.requestId === 'string' &&
    typeof action.actionId === 'string' &&
    source
    ? { requestId: action.requestId, actionId: action.actionId, source }
    : null;
}

/**
 * The action this engine was started for, or `null`. The shell starts an
 * engine without a window for an action while the App is not open.
 */
export function glanceAction(): GlanceAction | null {
  return host.params.surface === GLANCE_ACTION
    ? readGlanceAction(host.params.glanceAction)
    : null;
}

/**
 * Runs `handler` for each action a user chose outside the App: a button of
 * its widgets and Live Activities, a row of its menu bar item. Call it once,
 * first thing in the App's entry, and skip rendering when it returns `true`:
 * this engine was then started for one action and stops after it.
 *
 * While the App is open the action may come to its own engine instead: it
 * returns `false`, the App renders, and `handler` runs beside the screen,
 * which can follow what it changed.
 *
 * `handler` has 25 seconds. One that throws reports the action as failed. In
 * an engine started for something else (a Desk widget, a background task) it
 * does nothing and returns `false`.
 */
export function onGlanceAction(
  handler: (action: GlanceAction) => void | Promise<void>,
): boolean {
  const run = async (action: GlanceAction) => {
    let ok = true;
    try {
      // Not before this module has run: it may define what the handler uses.
      await Promise.resolve().then(() => handler(action));
    } catch (error) {
      ok = false;
      console.error(`Glance action ${action.actionId} failed:`, error);
    }
    const capability = GLANCE_SOURCE_CAPABILITIES[action.source.kind];
    await callHost(`hatch.native.${capability}.actionDone`, {
      requestId: action.requestId,
      ok,
    }).catch(() => undefined);
  };
  const started = glanceAction();
  if (started) {
    void run(started);
    return true;
  }
  // The App itself names no surface, or `app`.
  const { surface } = host.params;
  if (surface === undefined || surface === 'app')
    host.on('hatch.glance-action', (payload) => {
      const action = readGlanceAction(payload);
      if (action) void run(action);
    });
  return false;
}

/** Where the user ran an action: a shortcut or Siri, or the client's icon. */
export type AppActionRun = {
  name: string;
  source: 'shortcuts' | 'launcher';
};

/** What an action answers. */
export type AppActionAnswer = {
  /** Shown and spoken: one or two sentences, cut after 300 characters. */
  say?: string;
  /**
   * What the next step of the shortcut receives, as text: a string as it
   * is, anything else as JSON, at most 64 KiB. Without it that is `say`.
   */
  value?: unknown;
};

/**
 * `values` holds every input the action declares (`app.actions`), by name:
 * a number for `number`, a string for the others. A `date` is RFC 3339, such
 * as `2026-12-26T09:30:00+08:00`, with the offset it was given in, which need
 * not be the user's: read it as an instant (`new Date(value)`).
 */
export type AppActionHandler = (
  // Each action has its own inputs, which only its handler can name.
  // oxlint-disable-next-line typescript/no-explicit-any
  values: any,
  run: AppActionRun,
) => AppActionAnswer | void | Promise<AppActionAnswer | void>;

/**
 * An error whose message the user reads. Any other error an action throws
 * tells them only that the App could not do it.
 */
export class ActionError extends Error {
  override name = 'ActionError';
}

const APP_ACTION = 'app-action';
const ACTION_SAY_MAX_LENGTH = 300;
const ACTION_VALUE_MAX_BYTES = 64 * 1024;

type AppActionRequest = AppActionRun & {
  requestId: string;
  values: Record<string, string | number>;
};

function readAppAction(value: unknown): AppActionRequest | null {
  const request = value as Record<string, unknown> | null | undefined;
  if (
    typeof request?.requestId !== 'string' ||
    typeof request.name !== 'string'
  )
    return null;
  const { requestId, name, values, source } = request;
  return {
    requestId,
    name,
    values: (values ?? {}) as AppActionRequest['values'],
    source: source === 'launcher' ? 'launcher' : 'shortcuts',
  };
}

/** The first `max` characters, never half of one. */
function cut(text: string, max: number): string {
  const characters = [...text];
  return characters.length > max ? characters.slice(0, max).join('') : text;
}

/** The answer as the shell takes it (`docs/app-actions.md`). */
function appActionDone(answer: AppActionAnswer | void): object {
  const { say, value } = answer ?? {};
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (
    text !== undefined &&
    new TextEncoder().encode(text).length > ACTION_VALUE_MAX_BYTES
  )
    return { ok: false, error: { code: 'value_too_large' } };
  return {
    ok: true,
    ...(say ? { say: cut(String(say), ACTION_SAY_MAX_LENGTH) } : {}),
    ...(text === undefined ? {} : { value: text }),
  };
}

/**
 * Runs the App's actions (`app.actions` in the manifest) when the user
 * starts one from a shortcut, with Siri or from the client's icon: `handlers`
 * by action name. Call it once, first thing in the App's entry, and skip
 * rendering when it returns `true`: this engine was then started, without a
 * window, for one action and stops after it.
 *
 * While the App is open the action comes to its own engine instead: this
 * returns `false`, the App renders, and the handler runs beside the screen.
 *
 * A handler has 25 seconds. One that is slower may still finish what it
 * does, although the user reads that it took too long, and the user may
 * then run it again: make it safe to repeat.
 */
export function onAppAction(
  handlers: Record<string, AppActionHandler>,
): boolean {
  const run = async ({ requestId, values, name, source }: AppActionRequest) => {
    let done: object;
    try {
      // Not before this module has run: it may define what a handler uses.
      await Promise.resolve();
      done = Object.hasOwn(handlers, name)
        ? appActionDone(await handlers[name](values, { name, source }))
        : { ok: false, error: { code: 'unknown_action' } };
    } catch (error) {
      console.error(`Action ${name} failed:`, error);
      done = {
        ok: false,
        error: {
          code: 'failed',
          ...(error instanceof ActionError && error.message
            ? { message: cut(error.message, ACTION_SAY_MAX_LENGTH) }
            : {}),
        },
      };
    }
    await callHost('hatch.native.actions.actionDone', {
      requestId,
      ...done,
    }).catch(() => undefined);
  };
  const { surface } = host.params;
  if (surface === APP_ACTION) {
    const started = readAppAction(host.params.appAction);
    if (started) void run(started);
    return true;
  }
  // The App itself names no surface, or `app`.
  if (surface === undefined || surface === 'app')
    host.on('hatch.app-action', (payload) => {
      const request = readAppAction(payload);
      if (request) void run(request);
    });
  return false;
}

/** NSH's code for a feature this platform does not provide. */
export const FEATURE_UNAVAILABLE = 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM';

/**
 * Codes of a capability call refused because the App does not hold the
 * capability (NSH or the shell: `ERR_ACCESS_DENIED`) or the shell does not
 * offer it. Anything else, such as NSH's `ERR_NSH_HOST_ERROR` for an unknown
 * method (no handler of that name) or a handler's own error, is the App's to
 * see.
 */
const UNAVAILABLE = new Set(['ERR_ACCESS_DENIED', FEATURE_UNAVAILABLE]);

/**
 * Native capabilities (`app.native` in the manifest). A capability works
 * where the running shell offers it and the App holds the platform's grant;
 * `supports` says whether both hold. Sensitive capabilities also ask the
 * device's user the first time.
 */
export const native = {
  /** Whether capability `id` can be used here. Always false on the web. */
  async supports(id: string): Promise<boolean> {
    return (await nativeSupport()).capabilities.includes(id);
  },

  /**
   * Calls `method` of capability `id` (`hatch.native.<id>.<method>`).
   * Rejects with a `HostCallError` whose code is
   * `ERR_FEATURE_UNAVAILABLE_ON_PLATFORM` when `supports(id)` is false or
   * the shell refused the call as not held or not offered; other failures
   * (`ERR_NSH_HOST_ERROR` for an unknown method, the handler's own error)
   * keep their code.
   */
  async call<T extends object>(
    id: string,
    method: string,
    args: unknown = {},
    timeout?: number,
  ): Promise<T> {
    const unavailable = () =>
      new HostCallError(
        `The native capability ${id} is not available here.`,
        FEATURE_UNAVAILABLE,
      );
    if (!(await native.supports(id))) throw unavailable();
    try {
      return await callHost<T>(`hatch.native.${id}.${method}`, args, timeout);
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (typeof code === 'string' && UNAVAILABLE.has(code))
        throw unavailable();
      throw error;
    }
  },
};

/** What a background task is told of its run. */
export type BackgroundTaskRun = {
  name: string;
  /** When the device ends the run at the latest, in Unix milliseconds. */
  deadline: number;
};

export type BackgroundTask = {
  /**
   * The least time between two runs: 15 to 10080 whole minutes. The device
   * decides when it really runs, often much later.
   */
  everyMinutes: number;
  /**
   * Await everything it does, `Storage` writes included. It may run in the
   * App the user has open, or comes back to: it must not navigate or show a
   * dialog or a toast.
   */
  run: (run: BackgroundTaskRun) => void | Promise<void>;
};

const BACKGROUND_TASK = 'background-task';

function backgroundTaskRequest(
  value: unknown,
): (BackgroundTaskRun & { requestId: string }) | null {
  const request = value as Record<string, unknown> | null | undefined;
  return typeof request?.requestId === 'string' &&
    typeof request.name === 'string' &&
    typeof request.deadline === 'number'
    ? {
        requestId: request.requestId,
        name: request.name,
        deadline: request.deadline,
      }
    : null;
}

/**
 * The App's background tasks on this device, by name (letters, digits, `-`
 * and `_`; at most 8): its whole list, which replaces the one before. Call
 * it once, first thing at startup, and skip rendering when it returns
 * `true`: the device started this engine, without a window, for a task. An
 * App that is open when a task is due runs it where it is.
 *
 * Needs the native capability `background-task`; elsewhere (the web player)
 * it does nothing and returns `false`. A device may end a run at any time,
 * also after a request left and before the App noted it: see
 * "Background tasks on the device" in the building-apps references.
 */
export function backgroundTasks(
  tasks: Record<string, BackgroundTask>,
): boolean {
  const surface = host.params.surface;
  const started = surface === BACKGROUND_TASK;
  // A Desk widget's engine or a glance button's: neither runs tasks.
  if (!started && surface !== undefined && surface !== 'app') return false;

  const list = {
    tasks: Object.entries(tasks).map(([name, { everyMinutes }]) => ({
      name,
      triggers: [{ kind: 'interval', everyMinutes }],
    })),
  };
  const set = () =>
    callHost('hatch.native.background-task.set', list).then(
      () => true,
      (error) => {
        console.warn('Background tasks were not registered:', error);
        return false;
      },
    );
  const run = async (value: unknown, listed: Promise<boolean>) => {
    const request = backgroundTaskRequest(value);
    if (!request) return;
    const { requestId, name, deadline } = request;
    const tell = (method: string, args: object) =>
      callHost(`hatch.native.background-task.${method}`, args).then(
        () => true,
        () => false,
      );
    // Refused: the shell gave this run up, and sends the task again.
    if (!(await tell('started', { requestId }))) return;
    const known = Object.hasOwn(tasks, name);
    let ok = true;
    try {
      if (known) await tasks[name].run({ name, deadline });
    } catch (error) {
      ok = false;
      console.error(`Background task ${name} failed:`, error);
    }
    // One the App no longer has is off the device's list with the new list;
    // where that was refused, the run did nothing.
    if (!(await listed) && !known) ok = false;
    await tell('done', { requestId, ok });
  };

  if (started) {
    void run(host.params.backgroundTask, set());
    return true;
  }
  // One at a time: a run the device ended may still go on here. A request
  // that waits too long for it is refused when its turn comes.
  let last = Promise.resolve();
  const listed = native
    .supports(BACKGROUND_TASK)
    .then((offered) => offered && set());
  host.on('hatch.background-task', (payload) => {
    last = last.then(() => run(payload, listed)).catch(() => undefined);
  });
  return false;
}

/** What the device says about this App's background tasks. */
export type BackgroundTaskStatus = {
  /** Whether the device runs background tasks now. */
  available: boolean;
  /**
   * Why not: this shell or grant has none (`unsupported`), the user turned
   * background refresh off for Hatch (`refresh-off`) or may not turn it on
   * (`restricted`), or Low Power Mode pauses it (`low-power`).
   */
  reason: 'unsupported' | 'refresh-off' | 'restricted' | 'low-power' | null;
  tasks: {
    name: string;
    everyMinutes: number;
    /** When it may run next, in Unix milliseconds; the device picks later. */
    dueAt: number;
    /** Failed runs in a row; from 3 on it runs less often. */
    failures: number;
    /** The last run the App did. One the device cut short is not here. */
    lastRun: {
      startedAt: number;
      endedAt: number;
      outcome: 'done' | 'failed' | 'timedOut';
    } | null;
  }[];
};

/** Whether this App's background tasks run here, and how the last ones went. */
export async function backgroundTaskStatus(): Promise<BackgroundTaskStatus> {
  if (!(await native.supports(BACKGROUND_TASK)))
    return { available: false, reason: 'unsupported', tasks: [] };
  const { available, reason, tasks } = await native.call<BackgroundTaskStatus>(
    BACKGROUND_TASK,
    'status',
  );
  return { available, reason, tasks };
}

/** Map a refused bridge call to the HTTP-style status the data client uses. */
function dataError(error: unknown): unknown {
  if (!(error instanceof HostCallError)) return error;
  const status =
    {
      invalid_argument: 400,
      failed_precondition: 400,
      out_of_range: 400,
      unauthenticated: 401,
      permission_denied: 403,
      not_found: 404,
      already_exists: 409,
      aborted: 409,
      resource_exhausted: 429,
      unavailable: 503,
      deadline_exceeded: 504,
    }[error.code] ?? 500;
  return new DataRequestError(error.message, status);
}

const hostDataTransport: DataTransport = {
  async post<T>(action: 'query' | 'mutate', body: unknown): Promise<T> {
    try {
      const answer = await callHost<{ result: T }>(`hatch.data.${action}`, {
        body,
      });
      return answer.result;
    } catch (error) {
      throw dataError(error);
    }
  },
  async changes(table, since, signal, onChange) {
    let cursor = since;
    while (!signal.aborted) {
      let answer: {
        events: { revision?: number; reset?: boolean }[];
      };
      const asked = Date.now();
      try {
        answer = await callHost(
          'hatch.data.events',
          { table, since: cursor },
          DATA_EVENTS_TIMEOUT_MS + 5_000,
        );
      } catch (error) {
        throw dataError(error);
      }
      // The bridge cannot cancel a call; drop what arrives after a stop.
      if (signal.aborted) return;
      for (const event of answer.events) {
        const reset = event.reset === true;
        const revision =
          typeof event.revision === 'number' &&
          Number.isSafeInteger(event.revision) &&
          event.revision >= 0
            ? event.revision
            : undefined;
        if (revision !== undefined) {
          cursor = reset ? revision : Math.max(cursor, revision);
        }
        onChange({ revision, reset });
      }
      // A long poll that comes back empty at once is a dropped stream (an
      // empty proxy response, say). End this connection so the watch loop
      // backs off before asking again, as it does for an HTTP stream.
      if (
        answer.events.length === 0 &&
        Date.now() - asked < EMPTY_POLL_DISCONNECT_MS
      ) {
        return;
      }
    }
  },
};

/**
 * The App's Data Tables, through the shell. Same API as `createDataClient`;
 * the shell scopes every request to this App and its live deployment.
 */
export function createAppDataClient<
  TSchema extends DataSchema,
>(): DataClient<TSchema> {
  return createDataClient<TSchema>({
    transport: hostDataTransport,
    cacheNamespace: JSON.stringify(['native']),
  });
}
