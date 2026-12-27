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
        return { log: 'vite build\ndone' };
      case 'GetAppRpcReference':
        return state.api;
      case 'ListAppDocs':
        return { docs: state.manifest.docs };
      case 'GetAppDoc':
        return {
          doc: { id: body.docId, title: 'Sending events' },
          content:
            '# Events\n\nPost **JSON**. [More](https://docs.example.test/a)',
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
      return { body: answer(method, body) as StubResponse['body'] };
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
  await app.waitFor('text:Restore code made for other data tables?');
  expect(server.sent('RollbackApp')).toEqual([]);
  await app.press('role:alertdialog >> label:Restore the code');
  await app.waitFor('text:Restored version 2');
  expect(server.sent('RollbackApp')).toEqual([{ id: 'a1', version: 2 }]);
  await app.waitFor('text:Live');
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
            { name: 'bed_name', jsonName: 'bedName', type: 'string' },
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
