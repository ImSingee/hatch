/**
 * The pages of an App's versions and deployments, its API and its documents,
 * on an instance stubbed here.
 */
import { expect, open, test } from 'nsh/test';
import type { App, StubRequest, StubResponse } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';
const AT = '2026-12-07T09:00:00.000Z';
const COMMIT = 'c0ffee1'.padEnd(40, '0');

type Json = Record<string, unknown>;

/** The messages of a stream, each in its envelope. A stubbed body is text:
 * spaces make every byte of a length one that text can carry. */
function stream(messages: Json[], error?: Json): StubResponse {
  const framed = (message: Json, flags: number) => {
    let text = JSON.stringify(message);
    while (text.length % 256 > 127) text += ' ';
    const { length } = text;
    return `${String.fromCharCode(flags, 0, 0, length >> 8, length % 256)}${text}`;
  };
  return {
    headers: { 'content-type': 'application/connect+json' },
    body: [
      ...messages.map((message) => framed(message, 0)),
      framed(error ? { error } : {}, 2),
    ].join(''),
  };
}

const refusal = (
  code: string,
  connectCode = 'aborted',
  status = 409,
): StubResponse => ({
  status,
  body: {
    code: connectCode,
    message: code,
    details: [
      {
        type: 'hatch.platform.v1.PublicError',
        value: '',
        debug: { code, httpStatus: status },
      },
    ],
  } as StubResponse['body'],
});

const release = (version: number, more: Json = {}): Json => ({
  id: `d${version}`,
  version,
  status: 'deployed',
  createdAt: AT,
  message: `Change ${version}`,
  isCurrent: false,
  canRollback: true,
  rollbackBlockedCode: null,
  dataSchemaMismatch: false,
  sourceCommit: COMMIT,
  sourceTag: `v${version}`,
  sourceOnMaster: true,
  hasArtifact: true,
  hasBuildLog: false,
  compatibility: {
    version: 3,
    latestVersion: 3,
    isLatest: true,
    isSupported: true,
  },
  ...more,
});

const deployment = (id: string, status: string, more: Json = {}): Json => ({
  id,
  status,
  finished: ['ready', 'failed', 'canceled'].includes(status),
  message: `Deploy ${id}`,
  commit: COMMIT,
  build: 'builder',
  createdAt: AT,
  logSeq: 0,
  ...more,
});

function instance() {
  const calls: { method: string; body: Json }[] = [];
  const state = {
    releases: [
      release(3, { isCurrent: true, canRollback: false }),
      release(2, { dataSchemaMismatch: true, hasBuildLog: true }),
      release(1, { canRollback: false, rollbackBlockedCode: 'database' }),
    ],
    deployments: [] as Json[],
    /** What following a deployment answers, one time after the other. */
    streams: [] as (StubResponse | Promise<StubResponse>)[],
    builders: [
      { id: 'b1', online: true, concurrency: 1, running: 0 },
    ] as Json[],
    manifest: {} as Json,
    api: {} as Json,
    document: '# Events\n\nPost **JSON**. [More](https://docs.example.test/a)',
    log: 'vite build\ndone',
    /** Refuses a method, with what its answer says. */
    refused: {} as Record<string, StubResponse>,
    /** Methods whose work is done and whose answer is lost. */
    lost: [] as string[],
    slow: {} as Record<string, number>,
    /** Events for the next connection to `/api/events`. */
    events: '',
    gone: false,
  };
  const answer = (method: string, body: Json): Json => {
    switch (method) {
      case 'GetApp':
        return {
          resource: {
            id: 'a1',
            slug: 'garden',
            name: 'Garden',
            status: 'deployed',
            createdAt: AT,
            updatedAt: AT,
            view: {
              currentVersion: 3,
              capabilities: ['frontend', 'backend'],
              manifest: state.manifest,
              deployments: state.releases,
            },
          },
        };
      case 'ListAppDeployments':
        return { deployments: state.deployments };
      case 'GetServerInfo':
        return { builder: { configured: true, builders: state.builders } };
      case 'ListDeploymentQueue':
        return { deployments: [] };
      case 'RollbackApp':
        state.releases = state.releases.map((one) => ({
          ...one,
          isCurrent: one.version === body.version,
          canRollback: one.version !== body.version,
        }));
        return {
          restored: { version: body.version, dataSchemaMismatch: true },
        };
      case 'CreateAppDeployment':
        return { deployment: deployment('n1', 'queued') };
      case 'CancelAppDeployment':
        return {
          deployment: deployment(String(body.deploymentId), 'canceled'),
        };
      case 'GetAppReleaseBuildLog':
        return { log: state.log };
      case 'GetAppRpcReference':
        return state.api;
      case 'ListAppDocs':
        return { docs: state.manifest.docs };
      case 'GetAppDoc':
        return {
          doc: { id: body.docId, title: 'Sending events' },
          content: state.document,
        };
      default:
        return {};
    }
  };
  const network = {
    [`POST ${ORIGIN}/*`]: (
      request: StubRequest,
    ): StubResponse | Promise<StubResponse> => {
      const method = /\.v1\.\w+\/(\w+)$/.exec(request.url)?.[1] ?? '';
      const text = request.body ?? '{}';
      const body = JSON.parse(text.slice(text.indexOf('{'))) as Json;
      calls.push({ method, body });
      if (method === 'WatchAppDeploymentLogs')
        return state.streams.shift() ?? new Promise<StubResponse>(() => {});
      const refused =
        method === 'GetApp' && state.gone
          ? refusal('NOT_FOUND', 'not_found', 404)
          : state.refused[method];
      if (refused) return refused;
      const said = answer(method, body) as StubResponse['body'];
      if (state.lost.includes(method)) return { status: 502, body: 'gone' };
      return { body: said, delay: state.slow[method] ?? 0 };
    },
    [`GET ${ORIGIN}/api/events`]: () => {
      const body = state.events;
      state.events = '';
      return { headers: { 'content-type': 'text/event-stream' }, body };
    },
  };
  const sent = (method: string) =>
    calls.filter((call) => call.method === method).map(({ body }) => body);
  return { state, network, sent };
}

async function openAt(
  server: ReturnType<typeof instance>,
  path: string,
): Promise<{ app: App; opened: string[] }> {
  const opened: string[] = [];
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1200,
    height: 2400,
    network: server.network,
    host: {
      handlers: {
        'hatch.host.hello': {
          contract: { min: 1, max: 1 },
          host: { name: 'Hatch', version: '2.4.0', platform: 'macos' },
          capabilities: ['url.open', 'links'],
        },
        'hatch.host.session.get': {
          origin: ORIGIN,
          token: 't0k3n',
          user: { id: 'u1', name: 'Avery', email: null },
        },
        'hatch.host.url.open': (input: unknown) => {
          opened.push((input as { url: string }).url);
          return { opened: true };
        },
      },
    },
  });
  await app.waitFor('label:Apps');
  await app.host.send('hatch.host.link.open', { path });
  return { app, opened };
}

async function openPart(
  server: ReturnType<typeof instance>,
  row: string,
  shows: string,
) {
  const page = await openAt(server, '/app/garden/manage');
  await page.app.waitFor(`text:${row}`);
  await page.app.press(`text:${row}`);
  await page.app.waitFor(shows);
  return page;
}

const VERSIONS = 'Versions and deployments';

test('restores a version once the user knows its tables stay', async () => {
  const server = instance();
  const { app } = await openPart(server, VERSIONS, 'text:Version 2');
  await app.press('text:Version 2');
  await app.waitFor('text:vite build\ndone');
  await app.press('label:Restore');
  await app.waitFor('text:/^Restore version 2 of Garden/');
  expect(server.sent('RollbackApp')).toEqual([]);
  await app.press('role:alertdialog >> label:Restore the code');
  await app.waitFor('text:Restored version 2');
  expect(server.sent('RollbackApp')).toEqual([{ id: 'a1', version: 2 }]);
  await app.waitFor('text:Live');
});

/** A version page on screen when another version went live. */
test('asks about the tables as they are when the user restores', async () => {
  const server = instance();
  server.state.releases[1].dataSchemaMismatch = false;
  const { app } = await openPart(server, VERSIONS, 'text:Version 2');
  await app.press('text:Version 2');
  await app.waitFor('label:Restore');
  server.state.releases[1].dataSchemaMismatch = true;
  await app.press('label:Restore');
  await app.waitFor('text:/^Restore version 2 of Garden/');
  expect(server.sent('RollbackApp')).toEqual([]);
});

test('follows what goes live elsewhere while a version is open', async () => {
  const server = instance();
  const { app } = await openPart(server, VERSIONS, 'text:Version 2');
  await app.press('text:Version 2');
  await app.waitFor('label:Restore');
  expect(app.enabled('label:Restore')).toBe(true);
  server.state.releases = server.state.releases.map((one) => ({
    ...one,
    isCurrent: one.version === 2,
    canRollback: one.version === 3,
  }));
  server.state.events = `event: platform\ndata: ${JSON.stringify({ type: 'app.deployment.activated', appId: 'a1', deploymentId: 'd2' })}\n\n`;
  await app.waitUntil(() => !app.shows('label:Restore'), { timeout: 15000 });
});

test('asks nothing about a version over the page the user has gone to', async () => {
  const server = instance();
  const { app } = await openPart(server, VERSIONS, 'text:Version 2');
  await app.press('text:Version 2');
  await app.waitFor('label:Restore');
  server.state.slow.GetApp = 700;
  await app.press('label:Restore');
  await app.press('label:Back');
  await app.wait(1200);
  expect(app.shows('role:alertdialog')).toBe(false);
  expect(server.sent('RollbackApp')).toEqual([]);
});

test('finds out whether a version is live when the answer was lost', async () => {
  const server = instance();
  server.state.releases[1].dataSchemaMismatch = false;
  server.state.lost = ['RollbackApp'];
  const { app } = await openPart(server, VERSIONS, 'text:Version 2');
  await app.press('text:Version 2');
  await app.press('label:Restore');
  await app.waitFor('text:Restored version 2');
  await app.waitFor('text:Live');
});

test('does not call a restore failed that may still be under way', async () => {
  const server = instance();
  server.state.releases[1].dataSchemaMismatch = false;
  server.state.refused.RollbackApp = { status: 502, body: 'gone' };
  const { app } = await openPart(server, VERSIONS, 'text:Version 2');
  await app.press('text:Version 2');
  await app.press('label:Restore');
  await app.waitFor('text:/may still be under way/');
  expect(app.shows('text:Could not restore the version')).toBe(false);
});

test('says why the instance refuses to restore a version', async () => {
  const server = instance();
  server.state.releases[1].dataSchemaMismatch = false;
  server.state.refused.RollbackApp = refusal('DEPLOYMENT_APP_NAME_TOO_LONG');
  const { app } = await openPart(server, VERSIONS, 'text:Version 2');
  await app.press('text:Version 2');
  await app.press('label:Restore');
  await app.waitFor('text:/is longer than Hatch takes now/');
});

test('opens no deployment over the page the user has gone to', async () => {
  const server = instance();
  server.state.slow.CreateAppDeployment = 400;
  const { app } = await openPart(server, VERSIONS, 'text:Version 1');
  await app.press('text:Version 1');
  await app.press('label:Redeploy');
  await app.press('label:Back');
  await app.waitFor('text:Version 1 is queued to be built again');
  await app.wait(200);
  expect(server.sent('WatchAppDeploymentLogs')).toEqual([]);
});

test('says why a version cannot be restored, and redeploys its commit', async () => {
  const server = instance();
  server.state.streams = [stream([{ deployment: deployment('n1', 'queued') }])];
  const { app } = await openPart(server, VERSIONS, 'text:Version 1');
  await app.press('text:Version 1');
  await app.waitFor('text:/database was permanently deleted/');
  await app.press('label:Redeploy');
  await app.waitFor('text:Built on a Builder');
  expect(server.sent('CreateAppDeployment')).toEqual([
    {
      id: 'a1',
      commit: COMMIT,
      message: 'Redeploy v1',
      generation: AT,
      build: 'builder',
      notify: true,
    },
  ]);
});

test('leaves a version the platform does not run to the Agent', async () => {
  const server = instance();
  server.state.releases = [
    release(2, {
      compatibility: {
        version: 1,
        latestVersion: 3,
        isLatest: false,
        isSupported: false,
      },
    }),
  ];
  const { app } = await openPart(server, VERSIONS, 'text:Version 2');
  await app.press('text:Version 2');
  await app.waitFor('label:Use Agent');
  expect(app.shows('label:Restore')).toBe(false);
  expect(app.shows('label:Redeploy')).toBe(false);
});

test('goes on with the log of a deployment where the connection broke', async () => {
  const server = instance();
  server.state.deployments = [deployment('b1', 'building')];
  let finish: (last: StubResponse) => void = () => {};
  const broken = stream([
    {
      deployment: deployment('b1', 'building'),
      lines: [{ seq: 1, text: 'installing' }],
    },
  ]);
  server.state.streams = [
    // It stops without its last envelope.
    { ...broken, body: String(broken.body).slice(0, -7) },
    new Promise((resolve) => {
      finish = resolve;
    }),
  ];
  const { app } = await openPart(server, VERSIONS, 'text:Deploy b1');
  await app.press('text:Deploy b1');
  await app.waitFor('text:installing');
  await app.waitUntil(() => server.sent('WatchAppDeploymentLogs').length === 2);
  expect(server.sent('WatchAppDeploymentLogs')[1]).toEqual({
    id: 'a1',
    deploymentId: 'b1',
    afterSeq: 1,
  });
  finish(
    stream([
      {
        deployment: deployment('b1', 'ready', {
          deployment: { deploymentId: 'd4', version: 4 },
        }),
        lines: [
          { seq: 1, text: 'installing' },
          { seq: 2, text: 'released' },
        ],
      },
    ]),
  );
  await app.waitFor('text:Released version 4');
  await app.waitFor('text:installing\nreleased');
  expect(app.shows('label:Cancel the deployment')).toBe(false);
});

test('goes on after an answer of a proxy while the instance starts again', async () => {
  const server = instance();
  server.state.deployments = [deployment('b1', 'building')];
  const first = stream([{ deployment: deployment('b1', 'building') }]);
  server.state.streams = [
    { ...first, body: String(first.body).slice(0, -7) },
    { status: 502, body: '<html>Bad gateway</html>' },
    stream([
      {
        deployment: deployment('b1', 'failed'),
        lines: [{ seq: 1, text: 'no space left' }],
      },
    ]),
  ];
  const { app } = await openPart(server, VERSIONS, 'text:Deploy b1');
  await app.press('text:Deploy b1');
  await app.waitFor('text:no space left');
});

test('keeps the end of the log in view, also of the lines it finished with', async () => {
  const server = instance();
  server.state.deployments = [deployment('b1', 'building')];
  const lines = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, at) => ({
      seq: from + at,
      text: `line ${from + at}`,
    }));
  const steps = [
    { deployment: deployment('b1', 'building'), lines: lines(1, 40) },
    { deployment: deployment('b1', 'failed'), lines: lines(40, 60) },
  ];
  server.state.streams = [stream(steps)];
  const { app } = await openPart(server, VERSIONS, 'text:Deploy b1');
  await app.press('text:Deploy b1');
  await app.waitFor('text:/line 59$/');
  await app.waitUntil(() => {
    const { y, height } = app.layout('text:/line 59$/')!;
    // The box is no taller than 256 points, below its name.
    return y + height < app.layout('text:Build log')!.y + 300;
  });
});

test('leaves a growing log where the user reads it', async () => {
  const server = instance();
  server.state.deployments = [deployment('b1', 'building')];
  const lines = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, at) => ({
      seq: from + at,
      text: `line ${from + at}`,
    }));
  const first = stream([
    { deployment: deployment('b1', 'building'), lines: lines(1, 60) },
  ]);
  let more: (last: StubResponse) => void = () => {};
  server.state.streams = [
    { ...first, body: String(first.body).slice(0, -7) },
    new Promise((resolve) => {
      more = resolve;
    }),
  ];
  const { app } = await openPart(server, VERSIONS, 'text:Deploy b1');
  await app.press('text:Deploy b1');
  await app.waitFor('text:/line 59$/');
  const end = () => {
    const { y, height } = app.layout('text:/line 1\\n/')!;
    return y + height;
  };
  const box = () => app.layout('text:Build log')!.y + 300;
  await app.waitUntil(() => end() < box());
  await app.scroll('text:/line 1\\n/', -200);
  await app.waitUntil(() => end() > box());
  // From the box's name: what is above it may go.
  const at = () =>
    app.layout('text:/line 1\\n/')!.y - app.layout('text:Build log')!.y;
  const before = at();
  await app.waitUntil(() => server.sent('WatchAppDeploymentLogs').length === 2);
  more(
    stream([{ deployment: deployment('b1', 'failed'), lines: lines(60, 80) }]),
  );
  await app.waitFor('text:/line 79$/');
  expect(at()).toBe(before);
});

test('keeps what a long log leaves out while the user reads in it', async () => {
  const server = instance();
  server.state.deployments = [deployment('b1', 'building')];
  const lines = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, at) => ({
      seq: from + at,
      text: `line ${from + at} `.padEnd(50, '.'),
    }));
  const cut = (body: StubResponse): StubResponse => ({
    ...body,
    body: String(body.body).slice(0, -7),
  });
  const building = deployment('b1', 'building');
  const more: ((next: StubResponse) => void)[] = [];
  const later = () =>
    new Promise<StubResponse>((resolve) => void more.push(resolve));
  server.state.streams = [
    cut(stream([{ deployment: building, lines: lines(1, 401) }])),
    later(),
  ];
  const { app } = await openPart(server, VERSIONS, 'text:Deploy b1');
  await app.press('text:Deploy b1');
  await app.waitFor('text:/line 400 \\.+$/');
  /** The first line after what is left out. */
  const first = () =>
    Array.from({ length: 401 }, (_, at) => at).find((at) =>
      app.shows(`text:/^line ${at} [\\s\\S]*line 400 /`),
    );
  const from = first()!;
  expect(from).toBeGreaterThan(100);
  const place = () =>
    app.layout(`text:/^line ${from} /`)!.y - app.layout('text:Build log')!.y;
  const end = place();
  await app.scroll(`text:/^line ${from} /`, -200);
  await app.waitUntil(() => place() > end);
  const before = place();
  await app.waitUntil(() => more.length === 1);
  more[0](
    stream([
      { deployment: deployment('b1', 'failed'), lines: lines(401, 460) },
    ]),
  );
  await app.waitFor('text:/line 459 /');
  expect(app.shows(`text:/^line ${from} /`)).toBe(true);
  expect(place()).toBe(before);
  // At the end again, no more is laid out than of any other log.
  await app.scroll(`text:/^line ${from} /`, 5000);
  await app.waitUntil(() => !app.shows(`text:/^line ${from} /`));
});

test('shows all of a long log', async () => {
  const server = instance();
  server.state.log = Array.from({ length: 2000 }, (_, at) => `line ${at}`).join(
    '\n',
  );
  const { app } = await openPart(server, VERSIONS, 'text:Version 2');
  await app.press('text:Version 2');
  await app.waitFor('label:Show all');
  expect(app.shows('text:/line 1000\\n/')).toBe(false);
  await app.press('label:Show all');
  await app.waitFor('text:/line 1000\\n/');
  expect(app.shows('label:Show all')).toBe(false);
});

test('cancels a deployment that waits', async () => {
  const server = instance();
  server.state.deployments = [deployment('q1', 'queued')];
  server.state.streams = [stream([{ deployment: deployment('q1', 'queued') }])];
  const { app } = await openPart(server, VERSIONS, 'text:Deploy q1');
  await app.press('text:Deploy q1');
  await app.press('label:Cancel the deployment');
  await app.waitFor('text:Deployment canceled');
  expect(server.sent('CancelAppDeployment')).toEqual([
    { id: 'a1', deploymentId: 'q1' },
  ]);
});

test('shows a method with the fields it takes', async () => {
  const server = instance();
  server.state.manifest = { rpc: { url: '/rpc', service: 'garden.v1.Beds' } };
  server.state.api = {
    services: [
      {
        name: 'garden.v1.Beds',
        methods: [
          {
            name: 'AddBed',
            description: 'Adds a bed.',
            inputType: 'garden.v1.AddBedRequest',
            outputType: 'google.protobuf.Empty',
            idempotency: 'idempotent',
          },
        ],
      },
    ],
    types: {
      messages: [
        {
          name: 'garden.v1.AddBedRequest',
          fields: [
            {
              name: 'bed_name',
              jsonName: 'bedName',
              type: 'string',
              description: 'What **people** call it.',
            },
            { name: 'tags', type: 'string', label: 'repeated' },
          ],
        },
      ],
    },
    protoFiles: [{ path: 'garden.proto', content: 'syntax = "proto3";' }],
  };
  const { app } = await openPart(server, 'API', 'text:AddBed');
  await app.waitFor('text:AddBedRequest → Empty');
  await app.press('text:AddBed');
  await app.waitFor('text:Adds a bed.');
  await app.waitFor('text:bedName');
  await app.waitFor('text:What people call it.');
  await app.waitFor('text:repeated string');
});

test('shows a document and opens its links', async () => {
  const server = instance();
  server.state.manifest = { docs: [{ id: 'events', title: 'Sending events' }] };
  const { app, opened } = await openPart(
    server,
    'Documents',
    'text:Sending events',
  );
  await app.press('text:Sending events');
  await app.waitFor('text:hatch app docs get garden events');
  await app.press('text:More');
  await app.waitUntil(() => opened.length === 1);
  expect(opened).toEqual(['https://docs.example.test/a']);
});

test('opens mail and pages of the instance from a document, and says what it does not', async () => {
  const server = instance();
  server.state.manifest = { docs: [{ id: 'events', title: 'Sending events' }] };
  server.state.document =
    '[Mail](mailto:ops@example.test)\n\n[Sign in](https://hatch.example.test/api/auth/handoffs/consume)\n\n[Tasks](hatch://app/garden/tasks)';
  const { app, opened } = await openPart(
    server,
    'Documents',
    'text:Sending events',
  );
  await app.press('text:Sending events');
  await app.press('text:Mail');
  await app.waitUntil(() => opened.length === 1);
  expect(opened).toEqual(['mailto:ops@example.test']);
  await app.press('text:Sign in');
  await app.waitFor("text:This link can't be opened.");
  await app.press('text:Tasks');
  await app.waitUntil(() => server.sent('ListAppTasks').length > 0);
  expect(opened.length).toBe(1);
});

test('says why an App without a live version has no API and no documents', async () => {
  const server = instance();
  server.state.refused = {
    GetAppRpcReference: refusal('CONFLICT', 'aborted', 409),
    ListAppDocs: refusal('CONFLICT', 'aborted', 409),
  };
  const { app } = await openAt(server, '/app/garden/manage#docs');
  await app.waitFor('text:Restore or deploy the App to see it');
  expect(app.shows('label:Retry')).toBe(false);
  await app.host.send('hatch.host.link.open', {
    path: '/app/garden/manage#api',
  });
  await app.waitFor('text:Restore or deploy the App to see it');
  server.state.refused.GetAppRpcReference = refusal(
    'NOT_FOUND',
    'not_found',
    404,
  );
  await app.press('label:Refresh');
  await app.waitFor('text:The live version has no API');
});

test('does not say that a deleted App has no API', async () => {
  const server = instance();
  server.state.refused.GetAppRpcReference = refusal(
    'NOT_FOUND',
    'not_found',
    404,
  );
  const { app } = await openAt(server, '/app/garden/manage#api');
  await app.waitFor('text:The live version has no API');
  server.state.gone = true;
  await app.press('label:Refresh');
  await app.waitFor('text:/no longer exists/');
});

test('names what a method takes when its fields were not kept', async () => {
  const server = instance();
  server.state.api = {
    services: [
      {
        name: 'garden.v1.Beds',
        methods: [
          {
            name: 'AddBed',
            inputType: 'garden.v1.AddBedRequest',
            outputType: 'garden.v1.Bed',
          },
        ],
      },
    ],
    protoFiles: [],
  };
  const { app } = await openAt(
    server,
    `/app/garden/manage#api/${encodeURIComponent('garden.v1.Beds/AddBed')}`,
  );
  await app.waitFor('text:/garden.v1.AddBedRequest$/');
  await app.waitFor('text:/garden.v1.Bed$/');
  await app.waitFor('text:/before the platform kept the fields/');
});

test('opens the part a link names, over the details of the App', async () => {
  const server = instance();
  const { app } = await openAt(server, '/app/garden/manage#deployments/d2');
  await app.waitFor('text:vite build\ndone');
  // The link has the App's slug; its parts are asked for by its id.
  expect(server.sent('GetAppReleaseBuildLog')).toEqual([
    { id: 'a1', deploymentId: 'd2' },
  ]);
  // Back leads through the list the thing is in.
  await app.press('label:Back');
  await app.waitFor('text:Versions and deployments');
  await app.press('label:Back');
  await app.waitFor('text:At a glance');
});
