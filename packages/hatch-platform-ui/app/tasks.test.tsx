/**
 * The pages about an App's tasks (`main.tsx`) on a host that plays the
 * contract and an instance stubbed here: what the App can run, one task with
 * its input, the runs, and one run. Each opens from its address, and follows
 * what goes on.
 */
import { expect, open, test } from 'nsh/test';
import type { App, OpenOptions, StubRequest, StubResponse } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';
const minutesAgo = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();

type Json = Record<string, unknown>;

const water = (): Json => ({
  name: 'water',
  method: 'waterBeds',
  title: 'Water the beds',
  description: 'Opens the valves of a bed',
  inputSchema: {
    type: 'object',
    required: ['bed'],
    'x-hatch-order': ['bed', 'litres', 'plan'],
    properties: {
      bed: { type: 'string', title: 'Bed' },
      litres: { type: 'number', title: 'Litres', default: 4 },
      plan: { type: 'object', title: 'Plan' },
    },
  },
  cron: [
    { name: 'dawn', schedule: '0 5 * * *', nextRun: '2026-12-09T05:00:00Z' },
  ],
  webhook: true,
  webhookPath: '/api/app/a1/tasks/water/webhook',
});
const run = (id: string, more: Json = {}): Json => ({
  id,
  task: 'water',
  trigger: 'manual',
  status: 'succeeded',
  version: 3,
  createdAt: minutesAgo(5),
  startedAt: minutesAgo(5),
  durationMs: '3200',
  stepCount: 1,
  ...more,
});

function instance() {
  const calls: { method: string; body: Json }[] = [];
  const state = {
    app: {} as Json,
    view: {} as Json,
    tasks: { available: true, concurrency: 1, tasks: [water()] } as Json,
    runs: [run('r1')],
    /** What `GetAppTaskRun` says beside the summary. */
    details: {} as Json,
    fails: new Set<string>(),
    /** The secret the App's webhooks take now. */
    secret: 'whs_0ld' as string | null,
    /** Lists answer their first page only. */
    noNextPage: false,
    /** What a method answers instead, though it did what was asked. */
    says: {} as Record<string, StubResponse>,
    /** How long a method takes, in milliseconds. */
    takes: {} as Record<string, number>,
  };
  const answer = (method: string, body: Json): Json | null => {
    switch (method) {
      case 'GetApp':
        return ['a1', 'garden', 'old-garden'].includes(String(body.id))
          ? {
              resource: {
                id: 'a1',
                slug: 'garden',
                name: 'Garden',
                description: 'Beds and valves',
                status: 'deployed',
                ...state.app,
                view: {
                  currentVersion: 3,
                  capabilities: ['tasks'],
                  ...state.view,
                },
              },
            }
          : null;
      case 'ListApps':
        return {
          resources: [
            {
              id: 'a1',
              slug: 'garden',
              name: 'Garden',
              status: 'deployed',
              view: { currentVersion: 3, capabilities: ['tasks'] },
            },
          ],
        };
      case 'ListAppTasks':
        return state.tasks;
      case 'ListAppTaskRuns': {
        const of = state.runs.filter(
          (one) => !body.task || one.task === body.task,
        );
        const from = Number(body.cursor ?? 0);
        const to = from + Number(body.limit);
        return {
          runs: of.slice(from, to),
          ...(to < of.length ? { nextCursor: String(to) } : {}),
        };
      }
      case 'ListTaskRuns': {
        const from = Number(body.cursor ?? 0);
        const to = from + Number(body.limit);
        return {
          runs: state.runs.slice(from, to).map((one) => ({
            appId: 'a1',
            appSlug: 'garden',
            appName: 'Garden',
            run: one,
          })),
          ...(to < state.runs.length ? { nextCursor: String(to) } : {}),
        };
      }
      case 'RunAppTask': {
        const input = body.input as Json;
        const status = input.bed === 'nowhere' ? 'failed' : 'queued';
        state.runs = [
          run('r2', {
            status,
            createdAt: minutesAgo(0),
            startedAt: undefined,
            durationMs: undefined,
            stepCount: 0,
            ...(status === 'failed' ? { error: 'bed: unknown' } : {}),
          }),
          ...state.runs,
        ];
        state.details = {
          input,
          ...(status === 'queued' ? { queuePosition: 2 } : {}),
        };
        return { runId: 'r2', status };
      }
      case 'GetAppTaskRun': {
        const summary = state.runs.find((one) => one.id === body.runId);
        return summary ? { run: { summary, ...state.details } } : null;
      }
      case 'CancelAppTaskRun': {
        const active = state.runs.some(
          (one) =>
            one.id === body.runId &&
            (one.status === 'queued' || one.status === 'running'),
        );
        state.runs = state.runs.map((one) =>
          one.id === body.runId && active
            ? { ...one, status: 'canceled', error: 'Canceled' }
            : one,
        );
        return active ? { canceled: true } : {};
      }
      case 'GetAppWebhookSecret':
        return state.secret
          ? { appId: 'a1', state: 'set', secret: state.secret }
          : { appId: 'a1', state: 'missing' };
      case 'RotateAppWebhookSecret':
        state.secret = 'whs_n3w';
        return { appId: 'a1', secret: state.secret };
      default:
        return null;
    }
  };
  const network: OpenOptions['network'] = {
    [`POST ${ORIGIN}/*`]: (request: StubRequest): StubResponse => {
      const method = request.url.split('/').pop() ?? '';
      const body = JSON.parse(request.body ?? '{}') as Json;
      calls.push({ method, body });
      if (state.fails.has(method) || (state.noNextPage && body.cursor))
        return { status: 503, body: { code: 'unavailable' } };
      const body_ = answer(method, body);
      const delay = state.takes[method];
      if (state.says[method]) return { ...state.says[method], delay };
      return body_
        ? { body: body_ as StubResponse['body'], delay }
        : { status: 404, body: { code: 'not_found' }, delay };
    },
    [`GET ${ORIGIN}/*`]: (): StubResponse => ({ status: 404, body: '' }),
  };
  const asked = (method: string) =>
    calls.filter((call) => call.method === method).map((call) => call.body);
  return { state, network, asked };
}

async function openAt(
  path: string,
  server: ReturnType<typeof instance>,
  options: OpenOptions = {},
): Promise<App> {
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1200,
    height: 2000,
    network: server.network,
    host: {
      handlers: {
        'hatch.host.hello': {
          contract: { min: 1, max: 1 },
          host: { name: 'Hatch', version: '2.4.0', platform: 'macos' },
          capabilities: ['url.open', 'links', 'commands', 'clipboard.write'],
        },
        'hatch.host.session.get': {
          origin: ORIGIN,
          token: 't0k3n',
          user: { id: 'u1', name: 'Avery', email: null },
        },
        'hatch.host.url.open': { opened: true },
        'hatch.host.clipboard.write': { copied: true },
      },
    },
    ...options,
  });
  await app.waitFor('label:Apps');
  await link(app, path);
  return app;
}

const link = (app: App, path: string) =>
  app.host.send('hatch.host.link.open', { path });

const copies = (app: App) =>
  app.host
    .calls()
    .filter((call) => call.name === 'hatch.host.clipboard.write')
    .map((call) => (call.data as { text: string }).text);

/** The address the browser is asked for: that of the page on screen. */
async function address(app: App): Promise<string> {
  const opened = () =>
    app.host
      .calls()
      .filter((call) => call.name === 'hatch.host.url.open')
      .map((call) => (call.data as { url: string }).url);
  const before = opened().length;
  await app.host.send('hatch.host.command', { command: 'openInBrowser' });
  await app.waitUntil(() => opened().length > before);
  return opened()[before].slice(ORIGIN.length);
}

test('runs a task from the list, with its input, and follows the run', async () => {
  const server = instance();
  const app = await openAt('/app/garden/tasks', server);
  await app.waitFor('text:Garden · Tasks');
  await app.waitFor('text:Water the beds');
  expect(await address(app)).toBe('/app/garden/tasks');

  await app.press('text:Water the beds >> nth=0');
  await app.waitFor('label:Bed');
  expect(await address(app)).toBe('/app/garden/tasks/water');
  await app.type('label:Bed', 'North');
  await app.press('label:Run now');
  await app.waitFor('text:1 run ahead');
  expect(server.asked('RunAppTask')).toEqual([
    { id: 'a1', task: 'water', input: { bed: 'North', litres: 4 } },
  ]);
  expect(await address(app)).toBe('/app/garden/tasks/runs/r2');

  // It starts, and then ends, without the user.
  server.state.runs[0] = {
    ...server.state.runs[0],
    status: 'running',
    startedAt: minutesAgo(0),
  };
  server.state.details = {
    steps: [{ name: 'Open the valve', status: 'running' }],
  };
  await app.waitFor('text:Open the valve');
  server.state.runs[0] = {
    ...server.state.runs[0],
    status: 'succeeded',
    durationMs: '900',
  };
  server.state.details = {
    output: { litres: 4 },
    steps: [{ name: 'Open the valve', status: 'succeeded' }],
  };
  await app.waitUntil(() => !app.shows('label:Cancel run'));
  await app.waitFor('text:900ms');
});

test('keeps what is written while the page reads the task again', async () => {
  const server = instance();
  const app = await openAt('/app/garden/tasks/water', server, {
    clock: {},
  });
  await app.waitFor('label:Bed');
  await app.type('label:Bed', 'South');
  const before = server.asked('ListAppTasks').length;
  server.state.tasks = { ...server.state.tasks, running: 1 };
  await app.clock?.runFor(20_000);
  await app.waitUntil(() => server.asked('ListAppTasks').length > before + 1);
  expect(app.value('label:Bed')).toBe('South');
  // JSON that is broken is not sent.
  await app.type('label:Plan', '{');
  await app.press('label:Run now');
  await app.waitFor('text:This is not valid JSON.');
  expect(server.asked('RunAppTask')).toEqual([]);
});

test('does not say that a run did not start when nobody knows', async () => {
  const server = instance();
  const app = await openAt('/app/garden/tasks/water', server, { clock: {} });
  await app.waitFor('label:Bed');
  await app.type('label:Bed', 'North');
  app.clock?.pause();
  const reads = server.asked('ListAppTaskRuns').length;
  // It started, and a proxy lost the answer.
  server.state.says.RunAppTask = { status: 502, body: 'Bad gateway' };
  await app.press('label:Run now');
  await app.waitFor('text:/^The run may have started/');
  expect(app.shows('text:Could not start the run')).toBe(false);
  // The latest runs tell, at once.
  await app.waitUntil(() => server.asked('ListAppTaskRuns').length > reads);
  await app.waitFor('text:Queued');
});

test('says why the instance refused a run', async () => {
  const server = instance();
  const app = await openAt('/app/garden/tasks/water', server);
  await app.waitFor('label:Bed');
  await app.type('label:Bed', 'North');
  for (const [code, said] of [
    ['TOO_MANY_REQUESTS', 'text:/^Too many runs of this App are waiting/'],
    ['PAYLOAD_TOO_LARGE', 'text:The input is too large.'],
  ] as const) {
    server.state.says.RunAppTask = {
      status: 429,
      body: {
        code: 'resource_exhausted',
        details: [{ type: 'hatch.platform.v1.PublicError', debug: { code } }],
      },
    };
    await app.press('label:Run now');
    await app.waitFor(said);
  }
  await app.waitFor('text:Could not start the run >> nth=0');
});

test('starts a task by its button alone, and names the field that is wrong', async () => {
  const server = instance();
  const app = await openAt('/app/garden/tasks/water', server);
  await app.waitFor('label:Bed');
  await app.type('label:Bed', 'North');
  await app.submit('label:Bed');
  await app.wait(100);
  expect(server.asked('RunAppTask')).toEqual([]);
  await app.type('label:Plan', '{');
  await app.press('label:Run now');
  await app.waitFor('text:Plan: This is not valid JSON.');
  await app.type('label:Plan', '}');
  expect(app.shows('text:Plan: This is not valid JSON.')).toBe(false);
});

test('leaves the user where they went while Run was answered', async () => {
  const server = instance();
  const app = await openAt('/app/garden/tasks/water', server);
  await app.waitFor('label:Bed');
  await app.type('label:Bed', 'North');
  server.state.takes.RunAppTask = 300;
  // A press ends with the answers it waits for: the user goes before.
  const pressed = app.press('label:Run now');
  await link(app, '/app/garden/manage');
  await pressed;
  await app.waitFor('text:Run queued');
  await app.wait(300);
  expect(await address(app)).toBe('/app/garden/manage');
});

test('shows a long log without its middle, all of it, and copies it', async () => {
  const server = instance();
  const line = (index: number) => `line ${index} ${'.'.repeat(40)}`;
  const log = Array.from({ length: 1000 }, (_, index) => line(index)).join(
    '\n',
  );
  server.state.details = { log };
  const app = await openAt('/app/garden/tasks/runs/r1', server);
  const middle = 'text:/line 500 /';
  await app.waitFor('text:/line 999 /');
  expect(app.shows(middle)).toBe(false);
  await app.press('label:Copy all');
  await app.waitFor('text:Copied');
  expect(copies(app)).toEqual([log]);
  await app.press('label:Show all');
  await app.waitUntil(() => app.count(middle) > 0);
});

test('stays where the user reads in the log of a run that goes on', async () => {
  const server = instance();
  const lines = (from: number, to: number) =>
    Array.from(
      { length: to - from },
      (_, index) => `line ${from + index} ${'.'.repeat(40)}\n`,
    ).join('');
  server.state.runs = [run('r1', { status: 'running' })];
  server.state.details = { log: lines(0, 401) };
  const app = await openAt('/app/garden/tasks/runs/r1', server);
  await app.waitFor('text:/line 400 /');
  /** The first line after what is left out. */
  const from = Array.from({ length: 401 }, (_, index) => index).find((index) =>
    app.shows(`text:/^line ${index} [\\s\\S]*line 400 /`),
  )!;
  expect(from).toBeGreaterThan(100);
  const place = () =>
    app.layout(`text:/^line ${from} /`)!.y - app.layout('text:Log')!.y;
  const end = place();
  await app.scroll(`text:/^line ${from} /`, -200);
  await app.waitUntil(() => place() > end);
  const before = place();
  server.state.details = { log: lines(0, 460) };
  await app.waitFor('text:/line 459 /');
  expect(app.shows(`text:/^line ${from} /`)).toBe(true);
  expect(place()).toBe(before);
});

test('shows each attempt of a step, with why the first one failed', async () => {
  const server = instance();
  server.state.runs = [run('r1', { stepCount: 2 })];
  server.state.details = {
    log: 'valve 3 opened',
    steps: [
      {
        name: 'Open the valve',
        attempt: 1,
        status: 'failed',
        error: 'valve 3 is stuck',
      },
      { name: 'Open the valve', attempt: 2, status: 'succeeded' },
    ],
  };
  const app = await openAt('/app/garden/tasks/runs/r1', server);
  // The failed one starts open.
  await app.waitFor('text:valve 3 is stuck');
  await app.waitFor('text:/attempt 2/');
  expect(app.count('text:Open the valve')).toBe(2);
  await app.waitFor('text:valve 3 opened');
});

test('asks slowly for a run it cannot read, and not again for one that is gone', async () => {
  const server = instance();
  const app = await openAt('/app/garden/tasks/runs/gone', server, {
    clock: {},
  });
  await app.waitFor('text:Could not load the run');
  const reads = () => server.asked('GetAppTaskRun').length;
  const before = reads();
  await app.clock?.runFor(120_000);
  expect(reads()).toBe(before);

  server.state.fails.add('GetAppTaskRun');
  await link(app, '/app/garden/tasks/runs/r1');
  await app.waitFor('text:Could not load the run');
  const failed = reads();
  await app.clock?.runFor(20_000);
  expect(reads() - failed).toBeLessThanOrEqual(2);
  server.state.fails.clear();
  await app.clock?.runFor(20_000);
  await app.waitFor('text:Succeeded');
});

test('shows the run that says why the input was refused', async () => {
  const server = instance();
  const app = await openAt('/app/garden/tasks/water', server);
  await app.waitFor('label:Bed');
  await app.type('label:Bed', 'nowhere');
  await app.press('label:Run now');
  await app.waitFor('text:The task did not take this input');
  await app.waitFor('text:bed: unknown');
});

test('cancels a run, and says when it had ended before', async () => {
  const server = instance();
  server.state.runs = [run('r1', { status: 'running', durationMs: undefined })];
  const app = await openAt('/app/garden/tasks/runs/r1', server, { clock: {} });
  await app.waitFor('label:Cancel run');
  await app.press('label:Cancel run');
  await app.waitFor('text:Run canceled');
  await app.waitUntil(() => !app.shows('label:Cancel run'));
  expect(server.asked('CancelAppTaskRun')).toEqual([{ id: 'a1', runId: 'r1' }]);

  // One that ends as the user asks, before the page reads it again.
  server.state.runs = [run('r2', { status: 'running', durationMs: undefined })];
  await link(app, '/app/garden/tasks/runs/r2');
  await app.waitFor('label:Cancel run');
  app.clock?.pause();
  server.state.runs = [run('r2')];
  await app.press('label:Cancel run');
  await app.waitFor('text:The run had ended already');
  await app.waitFor('text:Succeeded');
});

test('lists the runs of one task or of all, a page at a time', async () => {
  const server = instance();
  server.state.tasks = {
    available: true,
    concurrency: 2,
    tasks: [water(), { name: 'weigh', title: 'Weigh the harvest' }],
  };
  server.state.runs = [
    run('w1', { task: 'weigh' }),
    ...Array.from({ length: 58 }, (_, index) => run(`r${index}`)),
    run('last', { task: 'prune' }),
  ];
  const app = await openAt('/app/garden/tasks/runs?task=weigh', server);
  await app.waitFor('text:Garden · Runs');
  await app.waitFor('text:Weigh the harvest');
  expect(server.asked('ListAppTaskRuns')[0]).toEqual({
    id: 'a1',
    task: 'weigh',
    limit: 50,
  });
  expect(await address(app)).toBe('/app/garden/tasks/runs?task=weigh');

  // Those of every task instead: the next page follows at the end.
  server.state.noNextPage = true;
  await link(app, '/app/garden/tasks/runs');
  await app.waitFor('text:Weigh the harvest');
  await app.waitFor('text:Water the beds');
  await app.scroll('text:Water the beds >> nth=0', 99_999);
  // One that failed is asked for again by the user.
  await app.waitFor('text:Could not load more');
  server.state.noNextPage = false;
  await app.press('label:Try again');
  await app.waitUntil(() => !app.shows('text:Could not load more'));
  await app.scroll('text:Water the beds >> nth=0', 99_999);
  await app.waitFor('text:/^prune/');
});

test('follows a run the filter brought, without the wait of the list before', async () => {
  const server = instance();
  server.state.tasks = {
    available: true,
    concurrency: 2,
    tasks: [water(), { name: 'weigh', title: 'Weigh the harvest' }],
  };
  server.state.runs = [
    run('w1', { task: 'weigh' }),
    run('r1', { status: 'running', durationMs: undefined }),
  ];
  const app = await openAt('/app/garden/tasks/runs?task=weigh', server, {
    clock: {},
  });
  await app.waitFor('text:Succeeded');
  await app.press('label:Task');
  await app.press('text:Water the beds');
  await app.waitFor('text:Running');
  expect(server.asked('ListAppTaskRuns').at(-1)).toMatchObject({
    task: 'water',
  });
  expect(await address(app)).toBe('/app/garden/tasks/runs?task=water');
  server.state.runs = [run('r1')];
  await app.clock?.runFor(3000);
  await app.waitFor('text:Succeeded', { timeout: 500 });
});

test('lists the runs of all Apps, a page at a time, and opens one', async () => {
  const server = instance();
  server.state.runs = Array.from({ length: 60 }, (_, index) =>
    run(`r${index}`, { task: `task-${index}` }),
  );
  const app = await openAt('/executions', server);
  await app.waitFor('text:/^task-0 · /');
  expect(await address(app)).toBe('/executions');
  expect(server.asked('ListTaskRuns')[0]).toEqual({ limit: 50 });
  await app.scroll('text:/^task-0 · /', 99_999);
  await app.waitUntil(() =>
    server.asked('ListTaskRuns').some((body) => body.cursor === '50'),
  );

  await link(app, '/executions');
  await app.press('text:/^task-1 · /');
  await app.waitFor('text:Garden · Run');
  expect(server.asked('GetAppTaskRun')[0]).toEqual({ id: 'a1', runId: 'r1' });
  expect(await address(app)).toBe('/app/garden/tasks/runs/r1');
  await app.press('label:Back');
  await app.waitFor('text:/^task-0 · /');
  expect(await address(app)).toBe('/executions');
});

test('says so when nothing has run, and when it cannot be read', async () => {
  const server = instance();
  server.state.runs = [];
  const app = await openAt('/apps', server);
  await app.press('label:Executions');
  await app.waitFor('text:Nothing has run yet');
  await app.press('label:Browse Apps');
  await app.waitUntil(() => !app.shows('text:Nothing has run yet'));
  expect(await address(app)).toBe('/apps');

  server.state.fails.add('ListTaskRuns');
  await link(app, '/executions');
  await app.waitFor('text:Could not load the runs');
  server.state.fails.clear();
  await app.press('label:Try again');
  await app.waitFor('text:Nothing has run yet');
});

test('shows what ran today beside a wide Desk', async () => {
  const server = instance();
  server.state.runs = [
    ...Array.from({ length: 9 }, (_, index) =>
      run(`r${index}`, { task: `task-${index}`, createdAt: minutesAgo(0) }),
    ),
    run('old', { task: 'old', createdAt: minutesAgo(60 * 24) }),
  ];
  // As wide as many a screen, with the sections beside the Desk.
  const app = await openAt('/dashboard', server, { width: 1920, height: 1080 });
  await app.waitFor('text:9 runs');
  expect(app.shows('text:/^task-7 · /')).toBe(true);
  expect(app.shows('text:/^task-8 · /')).toBe(false);
  expect(app.shows('text:/^old · /')).toBe(false);
  await app.press('text:/^task-2 · /');
  await app.waitFor('text:Garden · Run');
  expect(await address(app)).toBe('/app/garden/tasks/runs/r2');
  await link(app, '/dashboard');
  await app.press('label:Executions');
  await app.waitFor('text:/^old · /');

  // No room, no question.
  const narrow = instance();
  const small = await openAt('/dashboard', narrow, { width: 1500 });
  await small.waitUntil(() => narrow.asked('ListApps').length > 0);
  await small.wait(300);
  expect(narrow.asked('ListTaskRuns')).toEqual([]);
});

test('says why the App runs no tasks', async () => {
  const server = instance();
  server.state.tasks = {};
  server.state.app = { status: 'archived' };
  const app = await openAt('/app/garden/tasks', server);
  await app.waitFor('text:This App is archived');
  server.state.app = {};
  server.state.view = {
    compatibility: { isSupported: false, version: 1, latestVersion: 9 },
  };
  await link(app, '/app/garden/tasks/water');
  await app.waitFor('text:This App needs an update');
});

const HOOK = `${ORIGIN}/api/app/a1/tasks/water/webhook`;

async function replaceSecret(app: App) {
  await app.waitFor('label:New secret');
  await app.press('label:New secret');
  await app.waitFor('text:Replace the webhook secret?');
  await app.press('label:New secret >> nth=0');
}

test('shows and copies the webhook address with the secret in use', async () => {
  const server = instance();
  const app = await openAt('/app/garden/tasks/water', server, { clock: {} });
  await app.waitFor(`text:${HOOK}?secret=whs_0ld`);
  await app.press('label:Copy address');
  await app.waitFor('label:Address copied');
  await app.press('label:New secret');
  await app.waitFor('text:Replace the webhook secret?');
  await app.press('label:Cancel');
  await app.waitUntil(() => !app.shows('text:Replace the webhook secret?'));
  expect(server.asked('RotateAppWebhookSecret')).toEqual([]);
  await replaceSecret(app);
  await app.waitFor(`text:${HOOK}?secret=whs_n3w`);
  expect(app.shows('text:/whs_0ld/')).toBe(false);
  await app.press('label:Copy address');
  await app.waitUntil(() => copies(app).length === 2);
  expect(copies(app)).toEqual([
    `${HOOK}?secret=whs_0ld`,
    `${HOOK}?secret=whs_n3w`,
  ]);
  // Replaced with the CLI or on another device.
  server.state.secret = 'whs_&else';
  await app.clock?.runFor(15_000);
  await app.waitFor(`text:${HOOK}?secret=whs_%26else`);
});

test('shows no webhook address while its secret is not known', async () => {
  const server = instance();
  server.state.fails.add('GetAppWebhookSecret');
  const app = await openAt('/app/garden/tasks/water', server);
  await app.waitFor('text:/^Could not read the secret/');
  expect(app.shows('text:/tasks.water.webhook/')).toBe(false);
  await expect(app.press('label:Copy address')).rejects.toThrow('disabled');
  server.state.fails.delete('GetAppWebhookSecret');
  await app.press('label:Try again');
  await app.waitFor(`text:${HOOK}?secret=whs_0ld`);

  // Not the old one either, from the moment it is being replaced.
  server.state.takes.RotateAppWebhookSecret = 300;
  await replaceSecret(app);
  await app.waitUntil(
    () => server.asked('RotateAppWebhookSecret').length === 1,
  );
  expect(app.shows('text:/secret=/')).toBe(false);
  await expect(app.press('label:Copy address')).rejects.toThrow('disabled');
  await app.waitFor(`text:${HOOK}?secret=whs_n3w`);
});

test('says when the App has no webhook secret, and makes one', async () => {
  const server = instance();
  server.state.secret = null;
  const app = await openAt('/app/garden/tasks/water', server);
  await app.waitFor('text:/^This App has no webhook secret in use/');
  expect(app.shows('text:/tasks.water.webhook/')).toBe(false);
  await replaceSecret(app);
  await app.waitFor(`text:${HOOK}?secret=whs_n3w`);
});

test('shows the secret in use when no answer to replacing it came', async () => {
  const server = instance();
  const app = await openAt('/app/garden/tasks/water', server);
  await app.waitFor(`text:${HOOK}?secret=whs_0ld`);
  server.state.says.RotateAppWebhookSecret = {
    status: 502,
    body: 'Bad gateway',
  };
  await replaceSecret(app);
  await app.waitFor('text:The secret may have been replaced');
  await app.waitFor(`text:${HOOK}?secret=whs_n3w`);
});

test('opens by an address the App had before, and says when a read fails', async () => {
  const server = instance();
  const app = await openAt('/app/old-garden/tasks/runs/r1', server);
  await app.waitFor('text:Garden · Run');
  // The address is the one it has now.
  expect(await address(app)).toBe('/app/garden/tasks/runs/r1');
  await link(app, '/app/garden/tasks/runs/gone');
  await app.waitFor('text:Could not load the run');
});

test('leads from an App to its tasks and back', async () => {
  const server = instance();
  const app = await openAt('/app/garden/manage', server);
  await app.waitFor('text:Run them, and see how their runs went');
  await app.press('text:Run them, and see how their runs went');
  await app.waitFor('text:Garden · Tasks');
  await app.press('label:App details');
  await app.waitFor('text:Run them, and see how their runs went');
});
