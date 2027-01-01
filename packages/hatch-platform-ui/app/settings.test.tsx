/**
 * The pages of the settings (`main.tsx`) on a host that plays the contract
 * and an instance stubbed here: the Apps' backends, the Builders with the
 * deployments that wait for them, the Agent Runners and what the instance
 * runs. Each opens from Me and from its address, follows the instance while
 * it is on screen, and says so when it cannot read it.
 */
import { expect, open, test } from 'nsh/test';
import type { App, OpenOptions, StubRequest, StubResponse } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';
const minutesAgo = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();

type Json = Record<string, unknown>;

const garden = (): Json => ({
  id: 'a1',
  slug: 'garden-desk',
  name: 'Garden desk',
  mode: 'long-running',
  runtimeSupported: true,
  runtime: {
    state: 'running',
    pid: 4312,
    port: 5001,
    startedAt: minutesAgo(5),
    keepAlive: true,
  },
});
const seeds = (): Json => ({
  id: 'a2',
  slug: 'seed-swap',
  name: 'Seed swap',
  mode: 'serverless',
  runtimeSupported: true,
  runtime: {
    state: 'stopped',
    stoppedAt: minutesAgo(120),
    lastExitCode: 3,
    lastError: 'Port 5002 is taken',
    restartCount: 2,
  },
});

function instance() {
  const calls: { method: string; body: Json }[] = [];
  const state = {
    /** The calls that fail, and with what. */
    fails: new Set<string>(),
    /** The calls that take a while, and how many milliseconds. */
    slow: new Map<string, number>(),
    backends: [garden(), seeds()],
    builder: {
      configured: true,
      builders: [
        {
          id: 'builder-1',
          concurrency: 2,
          running: 1,
          lastSeenAt: minutesAgo(1),
          online: true,
        },
      ],
    } as Json,
    queue: [
      {
        appSlug: 'garden-desk',
        appName: 'Garden desk',
        builderId: 'builder-1',
        deployment: {
          id: 'd1',
          appId: 'a1',
          commit: 'aaaaaaaaaaaa',
          message: 'Water the beds',
          build: 'builder',
          status: 'releasing',
          createdAt: minutesAgo(4),
        },
      },
      {
        appSlug: 'seed-swap',
        appName: 'Seed swap',
        queuePosition: 1,
        deployment: {
          id: 'd2',
          appId: 'a2',
          commit: 'bbbbbbbbbbbb',
          message: 'Sort the seeds',
          build: 'builder',
          status: 'queued',
          createdAt: minutesAgo(3),
        },
      },
    ],
    runner: {
      generatedAt: minutesAgo(0),
      state: 'connected',
      heartbeatIntervalMs: 10_000,
      leaseTtlMs: 60_000,
      runners: [
        {
          id: 'runner-1',
          protocolVersion: 7,
          activeRuns: 1,
          connectedAt: minutesAgo(60),
          lastSeenAt: minutesAgo(0),
        },
      ],
      activeRuns: [
        {
          runId: 'r1',
          sessionId: 'c1',
          sessionTitle: 'Plan the beds',
          status: 'running',
          runnerId: 'runner-1',
          runnerConnected: true,
          lease: 'live',
          startedAt: minutesAgo(2),
        },
      ],
    } as Json,
  };
  const change = (id: unknown, runtime: Json) => {
    const backend = state.backends.find((one) => one.id === id) as Json;
    backend.runtime = runtime;
    return { backend };
  };
  const answer = (method: string, body: Json): Json => {
    switch (method) {
      case 'GetStatus':
        return { session: { user: { id: 'u1', name: 'Avery Example' } } };
      case 'GetApp':
        return {
          resource: {
            id: 'a1',
            slug: 'garden-desk',
            name: 'Garden desk',
            status: 'deployed',
            createdAt: minutesAgo(60),
            updatedAt: minutesAgo(5),
            view: { deployments: [] },
          },
        };
      case 'GetServerInfo':
        return {
          server: {
            commit: '0123456789abcdef0123456789abcdef01234567',
            commitTime: '2026-12-01T10:00:00.000Z',
          },
          builder: state.builder,
        };
      case 'ListAppBackends':
        // One to a page: the UI reads them all.
        return body.cursor
          ? { backends: state.backends.slice(1) }
          : { backends: state.backends.slice(0, 1), nextCursor: 'n1' };
      case 'StartAppBackend':
        return change(body.id, { state: 'running', startedAt: minutesAgo(0) });
      case 'RestartAppBackend':
        return change(body.id, { state: 'starting' });
      case 'StopAppBackend':
        return change(body.id, {
          state: 'stopped',
          ...(body.force ? {} : { drainingInstances: 1 }),
        });
      case 'ListDeploymentQueue':
        return { entries: state.queue };
      case 'CancelAppDeployment':
        state.queue = state.queue.filter(
          (entry) => entry.deployment.id !== body.deploymentId,
        );
        return {};
      case 'GetAgentRunnerStatus':
        return state.runner;
      case 'GetSession':
        return { session: { id: 'c1', title: 'Plan the beds' } };
      case 'ListApps':
        return { resources: [] };
      case 'ListSessions':
        return {
          sessions: [
            {
              id: 'c1',
              title: 'Plan the beds',
              createdAt: minutesAgo(9),
              updatedAt: minutesAgo(2),
            },
          ],
        };
      case 'ListDashboards':
        return { dashboards: [] };
      case 'ListPins':
        return { appPins: [] };
      default:
        return {};
    }
  };
  const network: OpenOptions['network'] = {
    [`POST ${ORIGIN}/*`]: (request: StubRequest): StubResponse => {
      const method = /\.v1\.\w+\/(\w+)$/.exec(request.url)?.[1] ?? '';
      const text = request.body ?? '{}';
      // A stream's request comes in an envelope.
      const body = JSON.parse(text.slice(text.indexOf('{'))) as Json;
      calls.push({ method, body });
      return state.fails.has(method)
        ? { status: 503, body: { code: 'unavailable', message: 'Down.' } }
        : {
            body: answer(method, body) as StubResponse['body'],
            delay: state.slow.get(method),
          };
    },
    [`GET ${ORIGIN}/*`]: (): StubResponse => ({ status: 404, body: '' }),
  };
  const asked = (method: string) =>
    calls.filter((call) => call.method === method).map((call) => call.body);
  return { state, network, asked };
}

const host = (): OpenOptions['host'] => ({
  handlers: {
    'hatch.host.hello': {
      contract: { min: 1, max: 1 },
      host: { name: 'Hatch', version: '2.4.0', platform: 'android' },
      capabilities: ['url.open', 'links', 'commands'],
    },
    'hatch.host.session.get': {
      origin: ORIGIN,
      token: 't0k3n',
      user: { id: 'u1', name: 'Avery', email: null },
    },
    'hatch.host.url.open': { opened: true },
  },
});

const link = (app: App, path: string) =>
  app.host.send('hatch.host.link.open', { path });

async function openAt(
  path: string,
  server: ReturnType<typeof instance>,
  options: OpenOptions = {},
): Promise<App> {
  const app = await open('./main.tsx', {
    platform: 'android',
    width: 412,
    height: 892,
    network: server.network,
    host: host(),
    ...options,
  });
  await app.waitFor('label:Me');
  await link(app, path);
  return app;
}

const opened = (app: App) =>
  app.host
    .calls()
    .filter((call) => call.name === 'hatch.host.url.open')
    .map((call) => (call.data as { url: string }).url);

test('opens a page of the settings from Me and from its address', async () => {
  const server = instance();
  const app = await openAt('/settings', server);
  await app.waitFor('text:Avery Example');
  await app.press('text:Backends');
  await app.waitFor('text:Garden desk');
  // What the browser is asked for is the same page.
  await app.host.send('hatch.host.command', { command: 'openInBrowser' });
  await app.waitUntil(() => opened(app).length === 1);
  expect(opened(app)).toEqual([`${ORIGIN}/settings/backends`]);
  // Another address takes its place; Back leads to Me, not to the first.
  await link(app, '/settings/about');
  await app.waitFor('text:0123456789abcdef0123456789abcdef01234567');
  await app.back();
  await app.waitFor('text:Avery Example');
  expect(app.shows('text:Garden desk')).toBe(false);
});

test('copies the commit on a phone, where it is wider than the screen', async () => {
  const base = host();
  const hello = base?.handlers?.['hatch.host.hello'] as {
    capabilities: string[];
  };
  const app = await openAt('/settings/about', instance(), {
    width: 390,
    height: 844,
    host: {
      handlers: {
        ...base?.handlers,
        'hatch.host.hello': {
          ...hello,
          capabilities: [...hello.capabilities, 'clipboard.write'],
        },
        'hatch.host.clipboard.write': { copied: true },
      },
    },
  });
  await app.waitFor('label:Copy the commit');
  const { x, width } = app.layout('label:Copy the commit')!;
  expect(x + width).toBeLessThanOrEqual(390);
  await app.press('label:Copy the commit');
  await app.waitFor('text:Commit SHA copied');
});

test('follows the backends while they are on screen, and only then', async () => {
  const server = instance();
  const app = await openAt('/settings/backends', server, { clock: {} });
  await app.waitFor('text:Seed swap');
  await app.waitFor('text:Port 5002 is taken');
  server.state.backends[0].runtime = { state: 'stopped', keepAlive: true };
  await app.clock?.runFor(2_500);
  await app.waitFor('text:Restarting');
  await link(app, '/apps');
  await app.waitUntil(() => !app.shows('text:Restarting'));
  const reads = server.asked('ListAppBackends').length;
  await app.clock?.runFor(10_000);
  expect(server.asked('ListAppBackends')).toHaveLength(reads);
});

test('stops a backend, ends what still drains, and starts it again', async () => {
  const server = instance();
  const app = await openAt('/settings/backends', server);
  await app.press('text:Garden desk');
  await app.waitFor('text:4312 · :5001');
  await app.press('text:Stop');
  await app.waitFor('text:/1 earlier instance/');
  await app.press('text:Force stop');
  await app.waitUntil(() => !app.shows('text:/1 earlier instance/'));
  expect(server.asked('StopAppBackend')).toEqual([
    { id: 'a1', force: false },
    { id: 'a1', force: true },
  ]);
  await app.press('text:Start');
  await app.waitUntil(() => server.asked('StartAppBackend').length === 1);
});

test('reads a backend again when it could not change it', async () => {
  const server = instance();
  // The clock stands: only the failure can have it read again.
  const app = await openAt('/settings/backends', server, { clock: {} });
  await app.press('text:Garden desk');
  await app.waitFor('text:4312 · :5001');
  server.state.fails.add('RestartAppBackend');
  server.state.backends[0].runtime = { state: 'stopped' };
  await app.press('text:Restart');
  await app.waitFor('text:Could not change the backend of Garden desk');
  await app.waitUntil(() => !app.shows('text:4312 · :5001'));
});

test('lists the backends by name, each with its state in its name', async () => {
  const server = instance();
  server.state.backends[0].name = 'Tool shed';
  const app = await openAt('/settings/backends', server);
  await app.waitFor('label:/^Tool shed, .*Running/');
  await app.waitFor('label:/^Seed swap, .*Stopped/');
  expect(app.texts('text:/^(Tool shed|Seed swap)$/')).toEqual([
    'Seed swap',
    'Tool shed',
  ]);
});

test('changes one backend while another still starts', async () => {
  const server = instance();
  server.state.slow.set('StartAppBackend', 60_000);
  const app = await openAt('/settings/backends', server);
  await app.press('text:Seed swap');
  await app.press('text:Start');
  await app.waitUntil(() => server.asked('StartAppBackend').length === 1);
  await app.back();
  // The dialog leaves over a moment, and covers the list until then.
  await app.waitUntil(() => !app.shows('text:Last exit'));
  await app.press('text:Garden desk');
  await app.waitFor('text:4312 · :5001');
  await app.press('text:Stop');
  await app.waitUntil(() => server.asked('StopAppBackend').length === 1);
  expect(server.asked('StopAppBackend')).toEqual([{ id: 'a1', force: false }]);
});

test('names Force stop only where it is offered', async () => {
  const server = instance();
  server.state.backends[0].runtime = {
    ...(server.state.backends[0].runtime as Json),
    drainingInstances: 1,
  };
  const app = await openAt('/settings/backends', server);
  await app.press('text:Garden desk');
  await app.waitFor('text:/1 earlier instance/');
  expect(app.shows('text:/Force stop/')).toBe(false);
});

test('closes the dialog of a backend that is gone, for good', async () => {
  const server = instance();
  const app = await openAt('/settings/backends', server, { clock: {} });
  await app.press('text:Garden desk');
  await app.waitFor('text:4312 · :5001');
  const [gone] = server.state.backends.splice(0, 1);
  await app.clock?.runFor(5_000);
  await app.waitUntil(() => !app.shows('text:4312 · :5001'));
  server.state.backends.unshift(gone);
  await app.clock?.runFor(5_000);
  await app.waitFor('text:Garden desk');
  expect(app.shows('text:4312 · :5001')).toBe(false);
});

test('only stops a backend this version of Hatch cannot run', async () => {
  const server = instance();
  server.state.backends[0].runtimeSupported = false;
  const app = await openAt('/settings/backends', server);
  await app.press('text:Garden desk');
  await app.waitFor('text:/does not run on this version/');
  await app.press('text:Restart').catch(() => undefined);
  expect(server.asked('RestartAppBackend')).toEqual([]);
  await app.press('text:Stop');
  await app.waitUntil(() => server.asked('StopAppBackend').length === 1);
});

test('cancels a deployment that waits, not one that is releasing', async () => {
  const server = instance();
  const app = await openAt('/settings/builder', server);
  await app.waitFor('text:builder-1');
  await app.waitFor('text:/Sort the seeds/');
  expect(app.shows('label:Cancel the deployment of Garden desk')).toBe(false);
  await app.press('label:Cancel the deployment of Seed swap');
  await app.waitUntil(() => !app.shows('text:/Sort the seeds/'));
  expect(server.asked('CancelAppDeployment')).toEqual([
    { id: 'a2', deploymentId: 'd2' },
  ]);
  // The rest of the row leads to the App.
  await app.press('text:Garden desk');
  await app.waitUntil(() => server.asked('WatchAppDeploymentLogs').length > 0);
  expect(server.asked('WatchAppDeploymentLogs')[0]).toMatchObject({
    id: 'a1',
    deploymentId: 'd1',
  });
  expect(opened(app)).toEqual([]);
});

test('says when nothing can build', async () => {
  const server = instance();
  server.state.builder = {};
  server.state.queue = [];
  const app = await openAt('/settings/builder', server);
  await app.waitFor('text:This instance has no Builder');
  await app.waitFor('text:No deployment is waiting or in progress.');
});

test("leads from an Agent's run to its chat", async () => {
  const server = instance();
  const app = await openAt('/settings/agent-runner', server);
  await app.waitFor('text:runner-1');
  await app.press('text:Plan the beds');
  await app.waitUntil(() =>
    server.asked('GetSession').some((body) => body.id === 'c1'),
  );
});

test('offers to read a page again, and keeps what it showed when that fails', async () => {
  const server = instance();
  server.state.fails.add('GetAgentRunnerStatus');
  const app = await openAt('/settings/agent-runner', server, { clock: {} });
  await app.waitFor("text:Couldn't load Agent Runner status");
  server.state.fails.clear();
  await app.press('text:Try again');
  await app.waitFor('text:runner-1');
  server.state.fails.add('GetAgentRunnerStatus');
  await app.clock?.runFor(6_000);
  await app.waitFor('text:/Could not refresh/');
  expect(app.shows('text:runner-1')).toBe(true);
  // What it still shows grows old.
  await app.clock?.runFor(180_000);
  await app.waitFor('text:/^Updated [3-9] minutes ago$/');
});
