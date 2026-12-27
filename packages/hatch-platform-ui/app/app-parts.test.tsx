/**
 * The pages of what an App declares besides its data, on an instance stubbed
 * here: its scheduled jobs, webhook, keys, AI roles, device features and the
 * Apps it works with.
 */
import { expect, open, test } from 'nsh/test';
import type { App, StubRequest, StubResponse } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';
const AT = '2026-12-07T09:00:00.000Z';

type Json = Record<string, unknown>;

function instance() {
  const calls: { method: string; body: Json }[] = [];
  const models = [
    { id: 'm1', providerName: 'House', modelId: 'large', name: 'Large' },
    { id: 'm2', providerName: 'House', modelId: 'small', name: 'Small' },
  ];
  const state = {
    ops: {
      cron: {
        enabled: true,
        jobs: [
          { name: 'tidy', schedule: '0 3 * * *', path: '/tidy', nextRun: AT },
        ],
      },
      webhook: { enabled: true, url: '/api/app/a1/hook', auth: 'platform' },
      kv: { enabled: true, entryCount: 2 },
      appAccess: {
        outgoing: [
          {
            appId: 'a2',
            alias: 'shed',
            slug: 'shed',
            name: 'Shed',
            targetStatus: 'ready',
            dataTables: {
              read: [
                { name: 'notes', present: true },
                { name: 'gone', present: false },
              ],
            },
          },
        ],
        incoming: [],
      },
    } as Json,
    manifest: {
      ai: { roles: [{ name: 'summarize', kind: 'chat' }] },
      notifications: { kinds: [{ kind: 'late', name: 'Order late' }] },
      app: { native: [{ id: 'health', params: {} }] },
    } as Json,
    runs: Array.from({ length: 3 }, (_, n) => ({
      id: `r${3 - n}`,
      job: 'tidy',
      trigger: 'scheduled',
      ok: true,
      status: 200,
      detail: `run ${3 - n}`,
      durationMs: '12',
      createdAt: AT,
    })) as Json[],
    /** What a run now answers. */
    run: { ok: true, status: 200 } as Json,
    keys: [
      { key: 'greeting', value: 'hello', updatedAt: AT },
      { key: 'token', secret: true, updatedAt: AT },
    ] as Json[],
    picked: null as string | null,
    capabilities: [
      {
        capability: 'health',
        state: 'ungranted',
        declared: true,
        sensitive: true,
        declaredParams: [{ name: 'read', values: ['sleep', 'steps'] }],
      },
    ] as Json[],
  };
  const kv = (input: Json): Json => {
    const at = state.keys.findIndex(({ key }) => key === input.key);
    switch (input.action) {
      case 'list':
        return { items: state.keys, nextCursor: null };
      case 'get':
        return { record: state.keys[at] ?? null };
      case 'set': {
        const { key, value, secret } = input;
        const entry = { key, value: secret ? null : value, secret };
        state.keys.splice(at < 0 ? state.keys.length : at, at < 0 ? 0 : 1, {
          ...entry,
          updatedAt: AT,
        });
        return {};
      }
      default:
        state.keys.splice(at, 1);
        return {};
    }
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
              currentVersion: 1,
              capabilities: ['frontend', 'backend'],
              ops: state.ops,
              manifest: state.manifest,
            },
          },
        };
      case 'ListAppCronRuns': {
        const from = Number(body.cursor ?? 0);
        const more = from + 2 < state.runs.length;
        return {
          runs: state.runs.slice(from, from + 2),
          ...(more ? { nextCursor: String(from + 2) } : {}),
        };
      }
      case 'RunAppCronJob': {
        const run = {
          id: `r${state.runs.length + 1}`,
          job: body.job,
          trigger: 'manual',
          createdAt: AT,
          ...state.run,
        };
        state.runs.unshift(run);
        return { run };
      }
      case 'RotateAppWebhookSecret':
        return { secret: 'n3w' };
      case 'QueryAppKv':
        return { result: kv(body.input as Json) };
      case 'GetAppAi':
        return {
          ai: {
            roles: [
              {
                name: 'summarize',
                kind: 'chat',
                needs: ['reasoning'],
                model: models.find(({ id }) => id === (state.picked ?? 'm1')),
                bound: state.picked !== null,
                missingNeeds: state.picked === 'm2' ? [] : ['reasoning'],
                defaultSource: 'order',
              },
            ],
            chatModels: models,
          },
        };
      case 'SetAppAiRoleModel':
        state.picked = (body.model as string | undefined) ?? null;
        return {};
      case 'ListNativeGrants':
        return { grants: { capabilities: state.capabilities } };
      case 'GrantNativeCapability':
        state.capabilities = state.capabilities.map((one) => ({
          ...one,
          state: 'granted',
          grant: {
            params: one.declaredParams,
            effectiveParams: one.declaredParams,
            grantedAt: AT,
            grantedBy: 'agent',
          },
        }));
        return {};
      case 'RevokeNativeCapability':
        state.capabilities = [];
        return {};
      default:
        return {};
    }
  };
  const network = {
    [`POST ${ORIGIN}/*`]: (request: StubRequest): StubResponse => {
      const method = /\.v1\.\w+\/(\w+)$/.exec(request.url)?.[1] ?? '';
      const body = JSON.parse(request.body ?? '{}') as Json;
      calls.push({ method, body });
      return { body: answer(method, body) as StubResponse['body'] };
    },
  };
  const sent = (method: string) =>
    calls.filter((call) => call.method === method).map(({ body }) => body);
  const keyChanges = () =>
    sent('QueryAppKv')
      .map(({ input }) => input as Json)
      .filter(({ action }) => action === 'set' || action === 'delete');
  return { state, network, sent, keyChanges };
}

async function openDetails(
  server: ReturnType<typeof instance>,
  platform: 'android' | 'macos' = 'macos',
): Promise<App> {
  const app = await open('./main.tsx', {
    platform,
    width: platform === 'macos' ? 1200 : 412,
    height: 2600,
    network: server.network,
    host: {
      handlers: {
        'hatch.host.hello': {
          contract: { min: 1, max: 1 },
          host: { name: 'Hatch', version: '2.4.0', platform },
          capabilities: ['url.open', 'links'],
        },
        'hatch.host.session.get': {
          origin: ORIGIN,
          token: 't0k3n',
          user: { id: 'u1', name: 'Avery', email: null },
        },
      },
    },
  });
  await app.waitFor('label:Apps');
  await app.host.send('hatch.host.link.open', { path: '/app/garden/manage' });
  await app.waitFor('text:At a glance');
  return app;
}

async function openPart(
  server: ReturnType<typeof instance>,
  row: string,
  shows: string,
  platform?: 'android',
) {
  const app = await openDetails(server, platform);
  await app.press(`text:${row}`);
  await app.waitFor(shows);
  return app;
}

test('lists only what the App has', async () => {
  const server = instance();
  server.state.ops = {};
  server.state.manifest = {};
  server.state.capabilities = [];
  const app = await openDetails(server);
  await app.waitFor('text:Manage on the web');
  for (const part of [
    'Scheduled jobs',
    'Webhook',
    'Keys and values',
    'Other Apps',
    'Device features',
  ])
    expect(app.shows(`text:${part}`)).toBe(false);
});

test('runs a job now, says how it went, and shows the run', async () => {
  const server = instance();
  const app = await openPart(server, 'Scheduled jobs', 'text:/run 3/');
  await app.press('label:Run now');
  await app.waitFor('text:tidy ran');
  server.state.run = { status: 503, detail: 'The shelf is empty' };
  await app.press('label:Run now');
  await app.waitFor('text:tidy failed');
  await app.waitFor('text:/status 503 .*The shelf is empty/');
  expect(server.sent('RunAppCronJob')).toEqual([
    { id: 'a1', job: 'tidy' },
    { id: 'a1', job: 'tidy' },
  ]);
});

test('keeps the older runs shown when it reads again', async () => {
  const server = instance();
  const app = await openPart(server, 'Scheduled jobs', 'text:/run 3/');
  expect(app.shows('text:/run 1/')).toBe(false);
  await app.press('label:Show older');
  await app.waitFor('text:/run 1/');
  await app.press('label:Run now');
  await app.waitFor('text:/by hand/');
  // Four by now, on two pages.
  await app.waitFor('text:/run 1/');
});

test('makes a new secret only once confirmed, and shows it here alone', async () => {
  const server = instance();
  const app = await openPart(
    server,
    'Webhook',
    `text:${ORIGIN}/api/app/a1/hook`,
  );
  await app.press('label:Make a new secret');
  await app.waitFor('role:alertdialog');
  expect(app.shows('text:/stops working at once/')).toBe(true);
  await app.press('label:Cancel');
  await app.waitUntil(() => !app.shows('role:alertdialog'));
  expect(server.sent('RotateAppWebhookSecret')).toEqual([]);
  await app.press('label:Make a new secret');
  await app.waitFor('role:alertdialog');
  await app.press('role:alertdialog >> label:Make a new secret');
  await app.waitFor(`text:${ORIGIN}/api/app/a1/hook?secret=n3w`);
});

test('has no secret to make where the App itself checks who calls', async () => {
  const server = instance();
  server.state.ops = {
    webhook: { enabled: true, url: '/api/app/a1/hook', auth: 'none' },
  };
  const app = await openPart(server, 'Webhook', 'text:/must check who calls/');
  expect(app.shows('label:Make a new secret')).toBe(false);
});

test('adds a key, but never over one that is there', async () => {
  const server = instance();
  const app = await openPart(server, 'Keys and values', 'text:greeting');
  await app.press('label:Add a key');
  await app.waitFor('label:Key');
  await app.type('label:Key', 'token');
  await app.type('label:Value', 'other');
  await app.press('label:Add');
  await app.waitFor('text:/there already/');
  expect(server.keyChanges()).toEqual([]);
  await app.clear('label:Key');
  await app.type('label:Key', 'color');
  await app.press('label:Add');
  await app.waitFor('text:color');
  expect(server.keyChanges()).toEqual([
    { action: 'set', key: 'color', value: 'other', secret: false },
  ]);
});

test('replaces a secret value only with one that was entered', async () => {
  const server = instance();
  const app = await openPart(
    server,
    'Keys and values',
    'text:/Hidden value/',
    'android',
  );
  await app.press('text:token');
  await app.waitFor('label:New value');
  expect(app.value('label:New value')).toBe('');
  await app.press('label:Save');
  await app.waitFor('text:Enter the new value.');
  expect(server.keyChanges()).toEqual([]);
  await app.type('label:New value', 's3cret');
  await app.press('label:Save');
  await app.waitUntil(() => server.keyChanges().length === 1);
  expect(server.keyChanges()).toEqual([
    { action: 'set', key: 'token', value: 's3cret', secret: true },
  ]);
});

test('deletes a key only once confirmed', async () => {
  const server = instance();
  const app = await openPart(server, 'Keys and values', 'text:greeting');
  await app.press('text:greeting');
  await app.press('label:Delete the key');
  await app.waitFor('role:alertdialog');
  expect(server.keyChanges()).toEqual([]);
  await app.press('role:alertdialog >> label:Delete the key');
  await app.waitUntil(() => !app.shows('text:greeting'));
  expect(server.keyChanges()).toEqual([{ action: 'delete', key: 'greeting' }]);
});

test('picks a model for a role, and gives it back to the default', async () => {
  const server = instance();
  const app = await openPart(server, 'AI', 'text:/needs a model that reasons/');
  expect(app.shows('text:First model · Large · House')).toBe(true);
  await app.press('label:Model');
  await app.press('text:Small · House');
  await app.waitUntil(() => !app.shows('text:/needs a model that reasons/'));
  await app.press('label:Clear');
  await app.waitFor('text:First model · Large · House');
  expect(server.sent('SetAppAiRoleModel')).toEqual([
    { id: 'a1', role: 'summarize', model: 'm2' },
    { id: 'a1', role: 'summarize' },
  ]);
});

test('grants all a feature declares, and takes it back', async () => {
  const server = instance();
  const app = await openPart(
    server,
    'Device features',
    'text:Can read: Sleep, Steps',
  );
  await app.press('label:Grant Health data');
  await app.waitFor('text:/Granted by the Agent/');
  await app.press('label:Revoke Health data');
  await app.waitFor('text:This App uses no device features');
  expect(server.sent('GrantNativeCapability')).toEqual([
    { id: 'a1', capability: 'health' },
  ]);
  expect(server.sent('RevokeNativeCapability')).toEqual([
    { id: 'a1', capability: 'health' },
  ]);
});

test('still lists a grant the live version declares no longer', async () => {
  const server = instance();
  server.state.manifest = {};
  const [health] = server.state.capabilities;
  server.state.capabilities = [
    {
      ...health,
      state: 'undeclared',
      declared: false,
      declaredParams: [],
      grant: {
        params: [{ name: 'read', values: ['sleep'] }],
        effectiveParams: [],
        grantedAt: AT,
      },
    },
  ];
  const app = await openPart(server, 'Device features', 'text:No longer used');
  expect(app.shows('text:Can read: Sleep')).toBe(true);
  expect(app.shows('label:Grant Health data')).toBe(false);
  expect(app.shows('label:Revoke Health data')).toBe(true);
});

test('names what another App no longer has', async () => {
  const app = await openPart(instance(), 'Other Apps', 'text:Shed');
  expect(
    app.shows('text:Reads tables: notes, gone (not in the live version)'),
  ).toBe(true);
});
