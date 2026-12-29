import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  APP_SURFACE_COMPONENT,
  GRANTED_HOST_CALLS,
  HOST_CALLS,
  HOST_EVENTS,
  type AppsOpenResponse,
  readAppsAttach,
  readAppsClosed,
  readAppsRoute,
  readHello,
  readSession,
  readSessionSignOut,
  readUrlOpen,
  readWidgetRefreshable,
  readWidgetRefreshed,
  readWidgetStarted,
} from '../../../packages/hatch-platform-ui/app/host/contract';
import { passAppSteps } from '../src/app-steps';
import { createApps } from '../src/apps';
import { CAPABILITIES, createHost, type WebHost } from '../src/host';
import { readFirstPaint } from '../src/first-paint';
import type { NativeComponentView } from '../src/player';

type Sent = { name: string; payload: unknown };

const OWNER = { id: 'u1', name: 'Owner', email: 'owner@example.test' };
const STATUS = '/api/rpc/hatch.platform.v1.AuthService/GetStatus';
const THEME = {
  appearance: 'dark',
  key: 'k1',
  theme: { cssVars: { light: { background: '#101010' } } },
};

let host: WebHost;
let sent: Sent[];
let left: (string | null)[];
let view: () => NativeComponentView;
/** What the instance answers, by path. */
let answers: Record<string, () => Response>;

const json =
  (body: unknown, status = 200) =>
  () =>
    new Response(JSON.stringify(body), { status });

/** A laid-out view of the UI with its id. */
function mount(viewId: string, make = view): NativeComponentView {
  const made = make();
  Object.assign(made.element.style, {
    position: 'relative',
    width: '300px',
    height: '200px',
  });
  document.body.append(made.element);
  made.setProp('viewId', viewId);
  return made;
}

const app = <T extends object>(slug: string, more: T = {} as T) => ({
  appId: `id-${slug}`,
  slug,
  name: `App ${slug}`,
  runtime: slug.startsWith('native-') ? 'native' : 'web',
  surface: 'app',
  route: '',
  ...more,
});

async function open(request: object): Promise<string> {
  const answer = (await host.call(
    HOST_CALLS.appsOpen,
    request,
  )) as AppsOpenResponse;
  if ('error' in answer) throw new Error(answer.error.code);
  return answer.sessionId;
}

const frameOf = (slug: string) =>
  document.querySelector<HTMLIFrameElement>(
    `iframe[src^="/app/${slug}/embed/"]`,
  );

type PlayerWindow = Window & {
  received: { type: string; [key: string]: unknown }[];
  surfacePort: MessagePort;
};
const playerOf = (slug: string) =>
  frameOf(slug)?.contentWindow as PlayerWindow | undefined;

const events = (name: string) =>
  sent.filter((one) => one.name === name).map((one) => one.payload);

beforeEach(() => {
  sent = [];
  left = [];
  answers = {
    [STATUS]: json({ session: { user: OWNER } }),
    '/api/auth/sign-out': json({ success: true }),
    '/api/theme/native': json(THEME),
  };
  vi.stubGlobal('fetch', async (path: string) => {
    const answer = answers[path];
    if (!answer) throw new TypeError(`offline: ${path}`);
    return answer();
  });
  host = createHost(
    {
      hostEvent: (name, payload) => void sent.push({ name, payload }),
      registerComponent(name, factory) {
        if (name === APP_SURFACE_COMPONENT)
          view = () => factory({ emit: () => undefined });
      },
    },
    (address) => void left.push(address),
  );
});

afterEach(() => {
  host.dispose();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
  document.body.replaceChildren();
});

test('answers the calls its capabilities promise and refuses the rest', () => {
  const refused = GRANTED_HOST_CALLS.filter(
    (name) => !host.calls.includes(name),
  );
  // A call added to the contract lands here until this host decides on it.
  expect(refused.map((name) => name.replace('hatch.host.', '')).sort()).toEqual(
    [
      'actions.list',
      'actions.pin',
      'camera.capture',
      // The UI copies with the page's own clipboard.
      'clipboard.write',
      'consents.list',
      'consents.withdraw',
      'instances.add',
      'instances.choose',
      'instances.list',
      'instances.remove',
      'instances.select',
      'licenses.show',
      'menuBar.get',
      'menuBar.openAtLogin',
      'menuBar.set',
      'notifications.deleted',
      'push.get',
      'push.openSettings',
      'push.set',
      'servers.stop',
      'signIn.begin',
      'signIn.cancel',
      'standalone.create',
      'standalone.get',
      'standalone.open',
      'standalone.remove',
    ],
  );
  // What `hello` promises, as the UI reads it, is there to call.
  const { capabilities } = readHello(host.call(HOST_CALLS.hello, null));
  const promised: Record<string, string[]> = {
    'chat.text': [],
    downloads: [HOST_CALLS.urlOpen],
    language: [HOST_CALLS.languageChanged],
    links: [],
    'apps.route': [],
    'widgets.web': [HOST_CALLS.widgetsUnits],
    theme: ['hatch.theme.get', HOST_CALLS.themeChanged],
    appThemes: [HOST_CALLS.themeShown],
    widgets: [HOST_CALLS.widgetsUnits, HOST_CALLS.widgetsRefresh],
  };
  expect([...capabilities].sort()).toEqual([...CAPABILITIES].sort());
  for (const capability of capabilities)
    for (const name of promised[capability] ?? [`hatch.host.${capability}`])
      expect(host.calls).toContain(name);
  expect(() => host.call(HOST_CALLS.pushGet, {})).toThrow('push.get');
  expect(() => host.call('toString', {})).toThrow('toString');
});

test('a native App answers its open when it started, and keeps running', async () => {
  localStorage.setItem('hatch.accent', 'teal');
  const answer = host.call(
    HOST_CALLS.appsOpen,
    app('native-a'),
  ) as Promise<unknown>;
  let answered = false;
  void answer.then(() => {
    answered = true;
  });
  await vi.waitFor(() =>
    expect(playerOf('native-a')?.received?.[0]).toMatchObject({
      type: 'init',
      route: '',
      accent: 'teal',
      visible: false,
    }),
  );
  expect(answered).toBe(false);
  playerOf('native-a')?.surfacePort.postMessage({ type: 'started' });
  const { sessionId } = (await answer) as { sessionId: string };

  const first = mount('v1');
  expect(
    await host.call(HOST_CALLS.appsAttach, { sessionId, viewId: 'v1' }),
  ).toEqual({ attached: true });
  expect(first.element.contains(frameOf('native-a'))).toBe(true);
  const running = playerOf('native-a')!;
  await vi.waitFor(() =>
    expect(running.received.at(-1)).toEqual({
      type: 'visibility',
      visible: true,
    }),
  );
  await vi.waitFor(() => expect(document.title).toBe('Native home'));

  // The view goes; the App does not start again.
  host.call('hatch.nav.setTitle', { title: 'Apps' });
  first.destroy?.();
  first.element.remove();
  await vi.waitFor(() =>
    expect(running.received.at(-1)).toEqual({
      type: 'visibility',
      visible: false,
    }),
  );
  expect(document.title).toBe('Apps');
  expect(await open(app('native-a', { route: 'notes/1' }))).toBe(sessionId);
  await vi.waitFor(() =>
    expect(running.received.at(-1)).toEqual({
      type: 'navigate',
      route: 'notes/1',
    }),
  );
  mount('v2');
  await host.call(HOST_CALLS.appsAttach, { sessionId, viewId: 'v2' });
  expect(playerOf('native-a')).toBe(running);
  expect(running.received.filter(({ type }) => type === 'init')).toHaveLength(
    1,
  );
});

test('an App in a section that hides is no longer on screen', async () => {
  host.call('hatch.nav.setTitle', { title: 'Agent' });
  const sessionId = await open(app('plain'));
  const { element } = mount('s1');
  await host.call(HOST_CALLS.appsAttach, { sessionId, viewId: 's1' });
  await vi.waitFor(() => expect(document.title).toBe('Embedded app'));
  // How the UI hides a section it keeps: the view stays, without a size.
  Object.assign(element.style, { width: '0', height: '0' });
  await vi.waitFor(() => expect(document.title).toBe('Agent'));
  Object.assign(element.style, { width: '300px', height: '200px' });
  await vi.waitFor(() => expect(document.title).toBe('Embedded app'));
});

test('an App beside a screen leaves the title to it', async () => {
  host.call('hatch.nav.setTitle', { title: 'Water the beds' });
  const sessionId = await open(app('plain'));
  mount('b1');
  await host.call(HOST_CALLS.appsAttach, {
    sessionId,
    viewId: 'b1',
    beside: true,
  });
  const frame = frameOf('plain');
  await vi.waitFor(() =>
    expect(frame!.contentDocument?.title).toBe('Embedded app'),
  );
  // Another one in front has the title while it shows.
  const front = await openStarted(app('native-a'));
  const { element } = mount('b2');
  await host.call(HOST_CALLS.appsAttach, { sessionId: front, viewId: 'b2' });
  await vi.waitFor(() => expect(document.title).toBe('Native home'));
  Object.assign(element.style, { width: '0', height: '0' });
  await vi.waitFor(() => expect(document.title).toBe('Water the beds'));
  // Taken from beside to the front, its own title names the tab.
  mount('b3');
  await host.call(HOST_CALLS.appsAttach, { sessionId, viewId: 'b3' });
  await vi.waitFor(() => expect(document.title).toBe('Embedded app'));
});

test('an attach waits for its view, and says when the session is gone', async () => {
  const sessionId = await open(app('plain'));
  const attached = host.call(HOST_CALLS.appsAttach, {
    sessionId,
    viewId: 'late',
  });
  mount('late');
  expect(await attached).toEqual({ attached: true });
  // The session ends before the view of another attach comes.
  const never = host.call(HOST_CALLS.appsAttach, { sessionId, viewId: 'none' });
  host.call(HOST_CALLS.appsClose, { sessionId });
  expect(await never).toEqual({ attached: false });
  expect(frameOf('plain')).toBeNull();
  expect(events(HOST_EVENTS.appsClosed)).toEqual([]);
  expect(
    await host.call(HOST_CALLS.appsAttach, { sessionId, viewId: 'late' }),
  ).toEqual({ attached: false });
});

/** Opens `request` with a player that says it started. */
async function openStarted(request: { slug: string }): Promise<string> {
  const opening = open(request);
  await vi.waitFor(() =>
    expect(playerOf(request.slug)?.surfacePort).toBeTruthy(),
  );
  playerOf(request.slug)!.surfacePort.postMessage({ type: 'started' });
  return opening;
}

/** Long enough for a message to arrive that should not. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 100));

test('an App ends when it cannot start or its engine stops, and on no other error', async () => {
  const failing = host.call(HOST_CALLS.appsOpen, app('native-b'));
  await vi.waitFor(() =>
    expect(playerOf('native-b')?.surfacePort).toBeTruthy(),
  );
  playerOf('native-b')?.surfacePort.postMessage({
    type: 'failed',
    message: 'no',
  });
  expect(await failing).toMatchObject({ error: { code: 'start_failed' } });
  expect(frameOf('native-b')).toBeNull();
  expect(events(HOST_EVENTS.appsClosed)).toEqual([]);

  const sessionId = await openStarted(app('native-b'));
  const port = playerOf('native-b')!.surfacePort;
  // An App built with an earlier player says this of any error.
  port.postMessage({ type: 'failed', message: 'a handler threw' });
  await settled();
  expect(frameOf('native-b')).not.toBeNull();
  expect(events(HOST_EVENTS.appsClosed)).toEqual([]);
  port.postMessage({ type: 'stopped', message: 'the engine panicked' });
  await vi.waitFor(() =>
    expect(events(HOST_EVENTS.appsClosed)).toEqual([
      { sessionId, reason: 'crashed' },
    ]),
  );
});

test.each(['app', 'widget:clock'])(
  'only a surface the user sees opens another App (%s)',
  async (surface) => {
    const widget = surface !== 'app';
    const request = app('native-n', {
      surface,
      ...(widget
        ? { widget: { instanceId: 'i1', units: { w: 2, h: 1 } } }
        : {}),
    });
    const sessionId = await openStarted(request);
    const player = playerOf('native-n')!;
    const ask = (slug: string) =>
      player.surfacePort.postMessage({ type: 'open', slug, route: '' });
    const opened = () =>
      events(HOST_EVENTS.appsNavigate).map(
        (payload) => (payload as { slug: string }).slug,
      );
    const mayOpen = () =>
      player.received.filter(({ type }) => type === 'may-open').at(-1)?.allowed;

    // Before it was ever shown: an App may move on as it opens.
    ask('first');
    await settled();
    expect(opened()).toEqual(widget ? [] : ['first']);
    expect(mayOpen()).toBe(!widget);

    const { element } = mount('n1');
    await host.call(HOST_CALLS.appsAttach, { sessionId, viewId: 'n1' });
    await vi.waitFor(() => expect(mayOpen()).toBe(true));
    ask('seen');
    await vi.waitFor(() => expect(opened()).toContain('seen'));

    // Its section hides; it goes on running.
    Object.assign(element.style, { width: '0', height: '0' });
    await vi.waitFor(() => expect(mayOpen()).toBe(false));
    ask('unseen');
    await settled();
    expect(opened()).not.toContain('unseen');
  },
);

test('a widget runs in the sandbox it has on the React Desk', async () => {
  await openStarted(
    app('native-w', {
      surface: 'widget:clock',
      widget: { instanceId: 'i1', units: { w: 2, h: 1 } },
    }),
  );
  expect(frameOf('native-w')?.getAttribute('sandbox')).toBe(
    'allow-scripts allow-same-origin',
  );
  await openStarted(app('native-a'));
  expect(frameOf('native-a')?.hasAttribute('sandbox')).toBe(false);
});

test('a web App whose page went to another site at once stays open', async () => {
  const opening = open(app('plain'));
  frameOf('plain')!.src = 'data:text/html,elsewhere';
  await opening;
  expect(document.querySelectorAll('iframe')).toHaveLength(1);

  // A native App's page never does: it did not arrive.
  const native = open(app('native-a'));
  frameOf('native-a')!.src = 'data:text/html,elsewhere';
  await expect(native).rejects.toThrow('package_unavailable');
});

test('only the first answer for an App says that it cannot open', async () => {
  const refused = open(app('plain'));
  frameOf('plain')!.src = '/app/plain/embed/404';
  await expect(refused).rejects.toThrow('not_deployed');

  await open(app('plain'));
  const frame = frameOf('plain')!;
  for (const status of [404, 500, 401]) {
    const loaded = new Promise((resolve) => {
      frame.addEventListener('load', resolve, { once: true });
    });
    frame.contentWindow!.location.href = `/app/plain/embed/${status}`;
    await loaded;
    await settled();
    expect(frame.isConnected).toBe(true);
  }
  expect(events(HOST_EVENTS.appsClosed)).toEqual([]);
});

test('an App on its way to another site can still be opened at a route', async () => {
  const sessionId = await open(app('plain'));
  const frame = frameOf('plain')!;
  // The other page is there, but has not loaded.
  frame.addEventListener('load', (event) => event.stopImmediatePropagation(), {
    capture: true,
    once: true,
  });
  frame.contentWindow!.location.href = 'data:text/html,elsewhere';
  await vi.waitFor(() => expect(frame.contentDocument).toBeNull());
  expect(await open(app('plain', { route: 'notes/1' }))).toBe(sessionId);
});

test("takes an App's place back from another site, at the route asked for", async () => {
  const start = () =>
    vi.waitFor(() => {
      const port = playerOf('native-app')?.surfacePort;
      if (!port) throw new Error('The player is not there yet.');
      port.postMessage({ type: 'started' });
    });
  /** Where the App was told to be, or is. */
  const routeOf = (slug: string) =>
    slug === 'plain'
      ? frameOf(slug)!.contentWindow!.location.hash.slice(1)
      : playerOf(slug)!.received[0].route;
  for (const slug of ['plain', 'native-app']) {
    const answer = open(app(slug, { route: 'notes/1' }));
    if (slug === 'native-app') await start();
    const sessionId = await answer;
    const frame = frameOf(slug)!;
    const loads = () =>
      new Promise((resolve) => {
        frame.addEventListener('load', resolve, { once: true });
      });
    let loaded = loads();
    frame.contentWindow!.location.href = 'data:text/html,elsewhere';
    await loaded;
    expect(frame.contentDocument).toBeNull();
    // Shown where it is: nothing else was asked for.
    expect(await open(app(slug))).toBe(sessionId);
    await settled();
    expect(frame.contentDocument).toBeNull();
    const entries = history.length;
    loaded = loads();
    // Also the route it was at.
    expect(await open(app(slug, { route: 'notes/1' }))).toBe(sessionId);
    await loaded;
    expect(frame.contentWindow!.location.pathname).toBe(`/app/${slug}/embed/`);
    await vi.waitFor(() => expect(routeOf(slug)).toBe('notes/1'));
    expect(history.length).toBe(entries);
  }
  expect(events(HOST_EVENTS.appsClosed)).toEqual([]);
});

test('takes an App that runs home where that is asked for, else shows it where it is', async () => {
  const sessionId = await open(app('plain', { route: 'notes/1' }));
  const { location } = frameOf('plain')!.contentWindow!;
  await open(app('plain'));
  expect(location.hash).toBe('#notes/1');
  expect(await open(app('plain', { home: true }))).toBe(sessionId);
  expect(location.hash).toBe('');
});

/** Apps in a browser that loads a frame again when it moves. */
const reloading = () =>
  createApps({
    event: () => undefined,
    theme: () => ({ accent: '' }),
    onTitle: () => undefined,
    onPress: () => undefined,
    onRefused: () => undefined,
    keepsFrames: false,
  });

test("says where an App went, also with the browser's Back", async () => {
  const sessionId = await open(app('plain', { route: 'start' }));
  const win = frameOf('plain')!.contentWindow!;
  // WebKit's Navigation API says nothing of Back in a frame.
  win.navigation?.addEventListener(
    'currententrychange',
    (event) => {
      if ((event as { navigationType?: string }).navigationType === 'traverse')
        event.stopImmediatePropagation();
    },
    { capture: true },
  );
  const said = () => events(HOST_EVENTS.appsRoute).map(readAppsRoute);
  win.history.pushState(null, '', '#notes/1?a=b c');
  await vi.waitFor(() =>
    expect(said()).toEqual([{ sessionId, route: 'notes/1?a=b%20c' }]),
  );
  win.history.back();
  await vi.waitFor(() =>
    expect(said().at(-1)).toEqual({ sessionId, route: 'start' }),
  );
  // Longer than a link may be: the App stays there, and no link names it.
  win.location.hash = 'a'.repeat(3000);
  await vi.waitFor(() =>
    expect(said().at(-1)).toEqual({ sessionId, route: '' }),
  );
  // Taken to a route by the UI, it says nothing the UI does not know.
  const before = said().length;
  expect(await open(app('plain', { route: 'notes/2' }))).toBe(sessionId);
  await vi.waitFor(() => expect(win.location.hash).toBe('#notes/2'));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(said()).toHaveLength(before);
});

test("a page loaded again passes the App's own steps by, and says where they led", async () => {
  /** What the page passes by when the browser loaded it as `type` says. */
  const loaded = (type: string) => {
    const go = vi.spyOn(history, 'go').mockImplementation(() => undefined);
    const entries = vi
      .spyOn(performance, 'getEntriesByType')
      .mockReturnValue([{ type } as unknown as PerformanceEntry]);
    passAppSteps();
    const by = go.mock.calls.map(([delta]) => delta);
    go.mockRestore();
    entries.mockRestore();
    const routes = window.hatchAppSteps;
    delete window.hatchAppSteps;
    return { by, routes };
  };
  const leave = () => window.dispatchEvent(new PageTransitionEvent('pagehide'));

  mount('v1');
  const attach = async (sessionId: string) =>
    host.call(HOST_CALLS.appsAttach, { sessionId, viewId: 'v1' });
  await attach(await open(app('plain')));
  const win = frameOf('plain')!.contentWindow!;
  // The App counts once it is on screen.
  await new Promise((resolve) => setTimeout(resolve, 100));
  leave();
  expect(loaded('reload')).toEqual({ by: [], routes: undefined });

  win.history.pushState(null, '', '#beds');
  win.history.pushState(null, '', '#beds/3');
  leave();
  expect(loaded('reload')).toEqual({ by: [-2], routes: ['', 'beds'] });
  // Once, and only after a reload.
  expect(loaded('reload').by).toEqual([]);
  leave();
  expect(loaded('back_forward').by).toEqual([]);

  // Where the App went back to, not where it had been.
  win.history.back();
  await vi.waitFor(() => expect(win.location.hash).toBe('#beds'));
  leave();
  expect(loaded('reload')).toEqual({ by: [-1], routes: [''] });

  // On to another place, which drops the step it went back from.
  win.history.pushState(null, '', '#beds/4');
  leave();
  expect(loaded('reload')).toEqual({ by: [-2], routes: ['', 'beds'] });

  // Steps over an earlier entry of the page are not the last ones.
  history.pushState(null, '', location.href);
  leave();
  expect(loaded('reload').by).toEqual([]);
});

test('a browser that reloads moved frames goes on at the same route', async () => {
  const apps = reloading();
  const make = apps.view;
  const answer = await apps.open(app('native-c') as never);
  const { sessionId } = answer as { sessionId: string };
  // Nothing loads before a view shows it: it would load twice.
  expect(frameOf('native-c')).toBeNull();
  const first = mount('w1', make);
  await apps.attach(sessionId, 'w1');
  await vi.waitFor(() =>
    expect(playerOf('native-c')?.surfacePort).toBeTruthy(),
  );
  playerOf('native-c')?.surfacePort.postMessage({
    type: 'route',
    route: 'deep/2',
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  first.destroy?.();
  first.element.remove();
  mount('w2', make);
  await apps.attach(sessionId, 'w2');
  await vi.waitFor(() =>
    expect(playerOf('native-c')?.received?.[0]).toMatchObject({
      type: 'init',
      route: 'deep/2',
    }),
  );
});

test('a moved web App goes on where the user left it', async () => {
  const apps = reloading();
  const { sessionId } = (await apps.open(app('plain') as never)) as {
    sessionId: string;
  };
  const first = mount('m1', apps.view);
  await apps.attach(sessionId, 'm1');
  const frame = frameOf('plain')!;
  // A browser without the Navigation API reports no `pushState`.
  Object.defineProperty(frame.contentWindow, 'navigation', {
    value: undefined,
  });
  await vi.waitFor(() =>
    expect(frame.contentDocument?.title).toBe('Embedded app'),
  );
  expect(frame.contentWindow?.navigation).toBeUndefined();
  frame.contentWindow!.history.pushState(null, '', '#deep/3');
  first.destroy?.();
  first.element.remove();
  mount('m2', apps.view);
  await apps.attach(sessionId, 'm2');
  await vi.waitFor(() =>
    expect(frame.contentWindow?.location.hash).toBe('#deep/3'),
  );
});

test.each([true, false])(
  'an App that went to another site still leaves its view (Navigation API: %s)',
  async (navigationApi) => {
    const apps = reloading();
    const { sessionId } = (await apps.open(
      app('plain', { route: 'start' }) as never,
    )) as { sessionId: string };
    const first = mount('x1', apps.view);
    await apps.attach(sessionId, 'x1');
    const frame = frameOf('plain')!;
    if (!navigationApi)
      Object.defineProperty(frame.contentWindow, 'navigation', {
        value: undefined,
      });
    await vi.waitFor(() =>
      expect(frame.contentWindow?.location.hash).toBe('#start'),
    );
    // Before the other page has loaded, the host has heard of nothing.
    frame.addEventListener(
      'load',
      (event) => event.stopImmediatePropagation(),
      {
        capture: true,
        once: true,
      },
    );
    frame.contentWindow!.location.href = 'data:text/html,elsewhere';
    await vi.waitFor(() => expect(frame.contentDocument).toBeNull());
    first.destroy?.();
    first.element.remove();
    expect(frameOf('plain')).toBeNull();
    mount('x2', apps.view);
    await apps.attach(sessionId, 'x2');
    await vi.waitFor(() =>
      expect(frame.contentWindow?.location.hash).toBe('#start'),
    );
    // Once it has loaded, ending the App works as well.
    frame.contentWindow!.location.href = 'data:text/html,elsewhere';
    await vi.waitFor(() => expect(frame.contentDocument).toBeNull());
    apps.close(sessionId);
    expect(frame.isConnected).toBe(false);
  },
);

test('a web widget reads the theme again when it changed', async () => {
  await open(
    app('plain', {
      surface: 'widget:clock',
      widget: { instanceId: 'i1', dashboardId: 'd1', units: { w: 2, h: 1 } },
    }),
  );
  const heard = vi.fn<() => void>();
  const win = document.querySelector<HTMLIFrameElement>(
    'iframe[src*="/mobile/widget/"]',
  )!.contentWindow!;
  win.addEventListener('hatch:widget-theme', heard);
  await host.call('hatch.theme.get', {});
  heard.mockClear();
  answers['/api/theme/native'] = json({ ...THEME, key: 'k2' });
  await host.call(HOST_CALLS.themeChanged, {});
  expect(heard).toHaveBeenCalledOnce();
});

test('a moved web widget comes back at its size', async () => {
  const apps = reloading();
  const { sessionId } = (await apps.open(
    app('plain', {
      surface: 'widget:clock',
      widget: { instanceId: 'i1', dashboardId: 'd1', units: { w: 2, h: 1 } },
    }) as never,
  )) as { sessionId: string };
  const first = mount('u1', apps.view);
  await apps.attach(sessionId, 'u1');
  apps.units(sessionId, { w: 4, h: 3 });
  first.destroy?.();
  first.element.remove();
  const { element } = mount('u2', apps.view);
  await apps.attach(sessionId, 'u2');
  expect(element.querySelector('iframe')?.src).toMatch(/#w=4&h=3$/);
});

test('a widget reports after its open, with the refreshes it was asked for', async () => {
  const sessionId = await open(
    app('native-w', {
      surface: 'widget:clock',
      widget: { instanceId: 'i1', units: { w: 2, h: 1 } },
    }),
  );
  await vi.waitFor(() =>
    expect(playerOf('native-w')?.received?.[0]).toMatchObject({
      type: 'init',
      visible: true,
      units: { w: 2, h: 1 },
    }),
  );
  const { surfacePort } = playerOf('native-w')!;
  surfacePort.postMessage({ type: 'started' });
  surfacePort.postMessage({ type: 'widget-refreshable', supported: true });
  await vi.waitFor(() => {
    expect(events(HOST_EVENTS.widgetsStarted)).toEqual([{ sessionId }]);
    expect(events(HOST_EVENTS.widgetsRefreshable)).toEqual([
      { sessionId, supported: true },
    ]);
  });
  host.call(HOST_CALLS.widgetsUnits, { sessionId, units: { w: 4, h: 2 } });
  host.call(HOST_CALLS.widgetsRefresh, { sessionId, requestId: 'r1' });
  await vi.waitFor(() =>
    expect(playerOf('native-w')?.received.slice(-2)).toEqual([
      { type: 'widget-units', w: 4, h: 2 },
      { type: 'widget-refresh', requestId: 'r1' },
    ]),
  );
  surfacePort.postMessage({
    type: 'widget-refreshed',
    requestId: 'r1',
    ok: false,
  });
  await vi.waitFor(() =>
    expect(events(HOST_EVENTS.widgetsRefreshed)).toEqual([
      { sessionId, requestId: 'r1', ok: false },
    ]),
  );
});

test('a web widget runs in the page of its placement', async () => {
  const request = app('plain', {
    surface: 'widget:clock',
    widget: { instanceId: 'i1', units: { w: 2, h: 1 } },
  });
  await expect(open(request)).rejects.toThrow('not_found');
  const sessionId = await open({
    ...request,
    widget: { ...request.widget, dashboardId: 'd1' },
  });
  const page = document.querySelector<HTMLIFrameElement>(
    'iframe[src="/mobile/widget/d1/i1#w=2&h=1"]',
  )!.contentWindow as Window & typeof globalThis;
  const units: unknown[] = [];
  page.addEventListener('hatch:widget-units', (event) => {
    units.push((event as CustomEvent).detail);
  });
  const say = (refreshing: boolean) =>
    page.dispatchEvent(
      new page.CustomEvent('hatch:widget-state', {
        detail: { status: 'ready', refreshable: true, refreshing },
      }),
    );
  // The page takes no units before it is ready, and the UI sends them once.
  host.call(HOST_CALLS.widgetsUnits, { sessionId, units: { w: 4, h: 2 } });
  units.length = 0;
  say(false);
  expect(units).toEqual([{ w: 4, h: 2 }]);
  await vi.waitFor(() => {
    expect(events(HOST_EVENTS.widgetsStarted)).toEqual([{ sessionId }]);
    expect(events(HOST_EVENTS.widgetsRefreshable)).toEqual([
      { sessionId, supported: true },
    ]);
  });
  host.call(HOST_CALLS.widgetsRefresh, { sessionId, requestId: 'r1' });
  say(false);
  say(true);
  say(false);
  await vi.waitFor(() =>
    expect(events(HOST_EVENTS.widgetsRefreshed)).toEqual([
      { sessionId, requestId: 'r1', ok: true },
    ]),
  );
});

test('the UI can read the answers and events', async () => {
  const session = await host.call(HOST_CALLS.sessionGet, null);
  // The UI does not take `token: null` yet.
  expect(readSession({ ...(session as object), token: 't' })).toMatchObject({
    user: OWNER,
  });
  const sessionId = await open(
    app('native-w', {
      surface: 'widget:clock',
      widget: { instanceId: 'i1', units: { w: 2, h: 1 } },
    }),
  );
  mount('r1');
  expect(
    readAppsAttach(
      await host.call(HOST_CALLS.appsAttach, { sessionId, viewId: 'r1' }),
    ),
  ).toEqual({ attached: true });
  await vi.waitFor(() =>
    expect(playerOf('native-w')?.surfacePort).toBeTruthy(),
  );
  const { surfacePort } = playerOf('native-w')!;
  surfacePort.postMessage({ type: 'started' });
  surfacePort.postMessage({ type: 'widget-refreshable', supported: true });
  surfacePort.postMessage({
    type: 'widget-refreshed',
    requestId: 'r',
    ok: true,
  });
  await vi.waitFor(() =>
    expect(events(HOST_EVENTS.widgetsRefreshed)).toHaveLength(1),
  );
  const first = (name: string) => events(name)[0];
  expect(readWidgetStarted(first(HOST_EVENTS.widgetsStarted))).not.toBeNull();
  expect(
    readWidgetRefreshable(first(HOST_EVENTS.widgetsRefreshable)),
  ).not.toBeNull();
  expect(
    readWidgetRefreshed(first(HOST_EVENTS.widgetsRefreshed)),
  ).not.toBeNull();
  expect(
    readUrlOpen(
      host.call(HOST_CALLS.urlOpen, { url: location.href.split('#')[0] }),
    ),
  ).toEqual({ opened: false });
  answers['/api/auth/sign-out'] = json({}, 500);
  expect(
    readSessionSignOut(await host.call(HOST_CALLS.sessionSignOut, null)),
  ).toEqual({ signedOut: false });
  answers['/api/auth/sign-out'] = json({ success: true });
  expect(
    readSessionSignOut(await host.call(HOST_CALLS.sessionSignOut, null)),
  ).toEqual({ signedOut: true });
  expect(readAppsClosed(first(HOST_EVENTS.appsClosed))).toEqual({
    sessionId,
    reason: 'signed_out',
  });
});

test('only the instance ends a session', async () => {
  expect(await host.call(HOST_CALLS.sessionGet, {})).toEqual({
    origin: location.origin,
    token: null,
    user: OWNER,
  });
  const sessionId = await open(app('plain'));

  // An old refusal while the user is signed in, a proxy's refusal, a failure,
  // no answer.
  for (const answer of [
    answers[STATUS],
    json('Sign in to the proxy', 401),
    json({ code: 'unavailable' }, 503),
    json({ code: 'unauthenticated' }, 500),
    json({}),
    undefined,
  ]) {
    if (answer) answers[STATUS] = answer;
    else delete answers[STATUS];
    host.call(HOST_CALLS.sessionExpired, {});
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  expect(left).toEqual([]);

  answers[STATUS] = json({ code: 'unauthenticated' }, 401);
  host.call(HOST_CALLS.sessionExpired, {});
  await vi.waitFor(() => expect(left).toHaveLength(1));
  const { pathname, search, hash } = location;
  expect(left[0]).toBe(
    `/login?redirect=${encodeURIComponent(pathname + search + hash)}`,
  );
  expect(events(HOST_EVENTS.appsClosed)).toEqual([
    { sessionId, reason: 'signed_out' },
  ]);
  expect(events(HOST_EVENTS.sessionChanged)).toEqual([null]);
});

test('another user in this browser loads the page again', async () => {
  await host.call(HOST_CALLS.sessionGet, {});
  answers[STATUS] = json({ session: { user: { ...OWNER, id: 'u2' } } });
  host.call(HOST_CALLS.sessionExpired, {});
  await vi.waitFor(() => expect(left).toEqual([null]));
});

/** Another tab of this browser: its own page over the same storage. */
async function otherTab(): Promise<Window & typeof globalThis> {
  const frame = document.createElement('iframe');
  frame.src = '/app/plain/embed/';
  const loaded = new Promise((resolve) => {
    frame.addEventListener('load', resolve);
  });
  document.body.append(frame);
  await loaded;
  return frame.contentWindow as Window & typeof globalThis;
}

test('signs out once the instance has, and tells the other tabs of both UIs', async () => {
  // How the React UI hears of it: Better Auth's own message.
  const told: unknown[] = [];
  (await otherTab()).addEventListener('storage', ({ key, newValue }) => {
    if (key === 'better-auth.message') told.push(JSON.parse(newValue!));
  });
  answers['/api/auth/sign-out'] = json({}, 500);
  expect(await host.call(HOST_CALLS.sessionSignOut, {})).toEqual({
    signedOut: false,
  });
  expect(left).toEqual([]);
  answers['/api/auth/sign-out'] = json({ success: true });
  expect(await host.call(HOST_CALLS.sessionSignOut, {})).toEqual({
    signedOut: true,
  });
  expect(left).toEqual(['/login']);
  await vi.waitFor(() =>
    expect(told).toMatchObject([
      { event: 'session', data: { trigger: 'signout' } },
    ]),
  );
});

test('follows a sign-in the React UI announces', async () => {
  await host.call(HOST_CALLS.sessionGet, {});
  answers[STATUS] = json({ session: { user: { ...OWNER, id: 'u2' } } });
  (await otherTab()).localStorage.setItem(
    'better-auth.message',
    JSON.stringify({ event: 'session', data: { trigger: 'getSession' } }),
  );
  await vi.waitFor(() => expect(left).toEqual([null]));
});

test('a sign-in while the host asks makes it ask again', async () => {
  await host.call(HOST_CALLS.sessionGet, {});
  const other = await otherTab();
  // Asked before the sign-in, answered after it.
  const asked: ((answer: Response) => void)[] = [];
  const usual = globalThis.fetch;
  vi.stubGlobal('fetch', (path: string) =>
    path === STATUS && asked.length === 0
      ? new Promise<Response>((resolve) => asked.push(resolve))
      : usual(path),
  );
  host.call(HOST_CALLS.sessionExpired, {});
  expect(asked).toHaveLength(1);
  answers[STATUS] = json({ session: { user: { ...OWNER, id: 'u2' } } });
  const heard = new Promise((resolve) => {
    window.addEventListener('storage', resolve, { once: true });
  });
  other.localStorage.setItem('better-auth.message', 'signed in');
  await heard;
  // Nobody was signed in then, which is no reason to leave for `/login`.
  asked[0](json({ code: 'unauthenticated' }, 401)());
  await vi.waitFor(() => expect(left).toEqual([null]));
});

test('a theme read that a later one overtook answers with the later theme', async () => {
  const slow: ((answer: Response) => void)[] = [];
  const usual = globalThis.fetch;
  vi.stubGlobal('fetch', (path: string) =>
    slow.length === 0
      ? new Promise<Response>((resolve) => slow.push(resolve))
      : usual(path),
  );
  const first = host.call('hatch.theme.get', {});
  answers['/api/theme/native'] = json({ ...THEME, key: 'k2' });
  await host.call(HOST_CALLS.themeChanged, {});
  slow[0](json(THEME)());
  expect(await first).toMatchObject({ key: 'k2' });
});

test('the page names the language the UI shows', () => {
  const pick = (language: string | null) =>
    host.call(HOST_CALLS.languageChanged, { language });
  vi.stubGlobal('navigator', { languages: ['en-GB'] });
  pick('zh-CN');
  expect(document.documentElement.lang).toBe('zh-CN');
  // None picked: the browser's own again.
  pick(null);
  expect(document.documentElement.lang).toBe('en');
});

test('running Apps read the theme again when it changed', async () => {
  const opening = host.call(HOST_CALLS.appsOpen, app('native-t'));
  await vi.waitFor(() =>
    expect(playerOf('native-t')?.surfacePort).toBeTruthy(),
  );
  expect(await host.call('hatch.theme.get', {})).toEqual(THEME);
  const told = () => {
    const last = playerOf('native-t')?.received.at(-1);
    return last?.type === 'theme' ? String(last.themeKey) : '';
  };
  answers['/api/theme/native'] = json({ ...THEME, key: 'k2' });
  await host.call(HOST_CALLS.themeChanged, {});
  expect(events('hatch.theme')).toMatchObject([{ key: 'k2' }]);
  await vi.waitFor(() => expect(told()).toContain('k2'));
  // The theme of one App: the user's stays, and the App reads its own again.
  const before = told();
  await host.call(HOST_CALLS.themeChanged, {});
  await vi.waitFor(() => expect(told()).not.toBe(before));
  // Also while the user's own does not read.
  const known = told();
  answers['/api/theme/native'] = () => new Response(null, { status: 503 });
  await expect(host.call(HOST_CALLS.themeChanged, {})).rejects.toThrow('503');
  await vi.waitFor(() => expect(told()).not.toBe(known));
  playerOf('native-t')?.surfacePort.postMessage({ type: 'started' });
  await opening;
});

test('the browser draws around the App that has the whole page', async () => {
  const drawn = () => [
    document.documentElement.style.colorScheme,
    document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
      ?.content,
  ];
  const paper = (background: string) =>
    json({
      appearance: 'light',
      key: background,
      theme: { cssVars: { light: { background } } },
    });
  await host.call('hatch.theme.get', {});
  answers['/api/theme/native?app=a1'] = paper('#fdf6e3');
  await host.call(HOST_CALLS.themeShown, { appId: 'a1' });
  expect(drawn()).toEqual(['light', '#fdf6e3']);
  answers['/api/theme/native?app=a1'] = paper('#ffffff');
  await host.call(HOST_CALLS.themeChanged, null);
  expect(drawn()).toEqual(['light', '#ffffff']);
  // The next page starts in the user's own theme, not in this App's.
  expect(readFirstPaint()?.background).toBe('#101010');
  await host.call(HOST_CALLS.themeShown, { appId: null });
  expect(drawn()).toEqual(['dark', '#101010']);
});

test('opens only what is safe to open, each in a tab of its own', () => {
  const opened: (string | null)[][] = [];
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, 'click')
    .mockImplementation(function (this: HTMLAnchorElement) {
      opened.push([this.href, this.target, this.rel]);
    });
  const call = (url: string, mode?: string) =>
    host.call(HOST_CALLS.urlOpen, { url, mode });
  expect(() => call('javascript:alert(1)')).toThrow('javascript:');
  expect(() => call('https://elsewhere.test/f.zip', 'download')).toThrow(
    'this instance',
  );
  // A mail link too: with a web mail in charge, this page would go for it.
  const urls = ['https://elsewhere.test/', 'mailto:a@example.test', 'tel:123'];
  vi.stubGlobal('navigator', { userActivation: { isActive: false } });
  for (const url of urls) expect(call(url)).toEqual({ opened: false });
  expect(opened).toEqual([]);
  vi.stubGlobal('navigator', { userActivation: { isActive: true } });
  for (const url of urls) expect(call(url)).toEqual({ opened: true });
  expect(opened).toEqual(
    urls.map((url) => [url, '_blank', 'noopener noreferrer']),
  );
  click.mockRestore();
});

test('does not load the page it came with again and again', () => {
  // The instance answered this address with this very page.
  expect(
    host.call(HOST_CALLS.urlOpen, {
      url: `${location.href.split('#')[0]}#elsewhere`,
    }),
  ).toEqual({ opened: false });
});

test('a press inside a frame reaches the page as one on its view', async () => {
  const sessionId = await open(app('plain'));
  const { element } = mount('p1');
  await host.call(HOST_CALLS.appsAttach, { sessionId, viewId: 'p1' });
  const pressed: EventTarget[] = [];
  const listen = (event: Event) => void pressed.push(event.target!);
  document.addEventListener('pointerdown', listen);
  const inside = frameOf('plain')!.contentWindow as Window & typeof globalThis;
  inside.document.documentElement.dispatchEvent(
    new inside.PointerEvent('pointerdown', { bubbles: true, pointerId: 1 }),
  );
  expect(pressed).toEqual([element]);

  // A web widget runs in a frame of its page's own.
  const nested = inside.document.createElement('iframe');
  const loaded = new Promise((resolve) => {
    nested.addEventListener('load', resolve);
  });
  nested.srcdoc = '<p>widget</p>';
  inside.document.body.append(nested);
  await loaded;
  nested.contentDocument!.body.dispatchEvent(
    new inside.PointerEvent('pointerdown', { bubbles: true, pointerId: 1 }),
  );
  document.removeEventListener('pointerdown', listen);
  expect(pressed).toEqual([element, element]);
});

test("a UI's shortcut pressed inside an App reaches the UI, unless the App keeps it", async () => {
  const mac = /mac/i.test(navigator.platform);
  const chord = (more: KeyboardEventInit = {}): KeyboardEventInit => ({
    key: 'k',
    code: 'KeyK',
    metaKey: mac,
    ctrlKey: !mac,
    bubbles: true,
    cancelable: true,
    ...more,
  });
  /** Each press the page heard, on what; the UI takes them while `takes`. */
  const heard: EventTarget[] = [];
  let takes = true;
  const listen = (event: Event) => {
    heard.push(event.target!);
    if (takes) event.preventDefault();
  };
  document.addEventListener('keydown', listen);
  const start = async (slug: string, reserved?: string[]) => {
    const sessionId = await open(app(slug, { reserved }));
    const viewId = `view-${slug}`;
    const { element } = mount(viewId);
    await host.call(HOST_CALLS.appsAttach, { sessionId, viewId });
    const win = frameOf(slug)!.contentWindow as Window & typeof globalThis;
    /** Whether the App heard the press. */
    const press = (init: KeyboardEventInit, on = win) => {
      let reached = false;
      const mark = () => {
        reached = true;
      };
      on.addEventListener('keydown', mark, { once: true });
      on.document.body.dispatchEvent(
        new (on as typeof win).KeyboardEvent('keydown', init),
      );
      on.removeEventListener('keydown', mark);
      return reached;
    };
    return { element, win, press };
  };

  const plain = await start('plain');
  expect(plain.press(chord())).toBe(false);
  expect(heard).toEqual([plain.element]);
  // Other keys, and those an input method has, are the App's.
  expect(plain.press(chord({ key: 'j', code: 'KeyJ' }))).toBe(true);
  expect(plain.press(chord({ shiftKey: true }))).toBe(true);
  expect(plain.press(chord({ isComposing: true }))).toBe(true);
  expect(heard).toHaveLength(1);
  // The UI did not take it: it listens for this one no longer.
  takes = false;
  expect(plain.press(chord())).toBe(true);
  takes = true;

  // A widget runs in a frame of its page's own.
  const nested = plain.win.document.createElement('iframe');
  const loaded = new Promise((resolve) => {
    nested.addEventListener('load', resolve);
  });
  nested.srcdoc = '<p>widget</p>';
  plain.win.document.body.append(nested);
  await loaded;
  heard.length = 0;
  expect(
    plain.press(chord(), nested.contentWindow as Window & typeof globalThis),
  ).toBe(false);
  expect(heard).toEqual([plain.element]);

  // The page it loads next has another document in the same frame.
  const again = new Promise((resolve) => {
    nested.addEventListener('load', resolve, { once: true });
  });
  nested.srcdoc = '<p>the widget, reloaded</p>';
  await again;
  heard.length = 0;
  expect(
    plain.press(chord(), nested.contentWindow as Window & typeof globalThis),
  ).toBe(false);
  expect(heard).toEqual([plain.element]);

  heard.length = 0;
  const keeps = await start('keeps', ['mod+k']);
  expect(keeps.press(chord())).toBe(true);
  expect(heard).toEqual([]);

  // Deployed again while it runs, an App keeps others.
  await open(app('plain', { reserved: ['mod+k'] }));
  expect(plain.press(chord())).toBe(true);
  await open(app('keeps'));
  expect(keeps.press(chord())).toBe(false);
  expect(heard).toEqual([keeps.element]);
  document.removeEventListener('keydown', listen);
});
