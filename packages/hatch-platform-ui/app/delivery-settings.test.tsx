/**
 * The notification settings on an instance stubbed here, which keeps what it
 * is sent: destinations, groups, routes, response routes, channels and push
 * keys.
 */
import { expect, open, test } from 'nsh/test';
import type { App, StubRequest, StubResponse } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';

type Json = Record<string, unknown>;

function failure(status: number, code: string, publicCode?: string) {
  return {
    status,
    body: {
      code,
      message: 'No.',
      ...(publicCode
        ? {
            details: [
              {
                type: 'hatch.platform.v1.PublicError',
                debug: { code: publicCode },
              },
            ],
          }
        : {}),
    } as StubResponse['body'],
  };
}

function instance() {
  const calls: { method: string; body: Json }[] = [];
  const state: Record<string, Json[]> = {
    destinations: [
      {
        id: 'd1',
        type: 'device',
        name: 'Work phone',
        enabled: true,
        device: {
          platform: 'ios',
          environment: 'sandbox',
          userName: 'Avery',
          topic: 'com.example.todo',
          pushCredential: 'no_credential',
        },
      },
      {
        id: 'd2',
        type: 'webhook',
        name: 'House',
        enabled: true,
        webhook: { url: 'http://house.test/in' },
        acceptsResponses: true,
      },
      {
        id: 'd3',
        type: 'device',
        name: 'Garden app',
        enabled: true,
        device: {
          platform: 'android',
          environment: 'production',
          pushCredential: 'ready',
          onlyApp: { appId: 'a1', slug: 'garden', name: 'Garden' },
        },
      },
    ],
    groups: [
      {
        id: 'g1',
        name: 'Phones',
        destinationIds: ['d1'],
        autoAddDevices: true,
      },
    ],
    channels: [
      {
        id: 'c1',
        name: 'CI',
        kinds: [{ kind: 'build.failed', name: 'Build failed' }],
        enabled: true,
        pushUrl: `${ORIGIN}/api/channels/c1`,
      },
    ],
    routes: [
      {
        id: 'r1',
        sourceType: 'app',
        sourceId: 'a1',
        kind: 'due',
        targetType: 'group',
        targetId: 'g1',
        enabled: true,
      },
    ],
    responseRoutes: [],
    keys: [
      {
        id: 'k1',
        topic: 'com.example.todo',
        teamId: 'TEAM000001',
        keyId: 'KEY0000001',
        production: true,
        deviceCount: 2,
        devicesWithoutKey: 1,
      },
    ],
  };
  const fail: Record<string, StubResponse> = {};
  const answer = (method: string, body: Json): Json => {
    const change = (list: string) => {
      const { id, ...rest } = body;
      state[list] = state[list].map((one) =>
        one.id === id ? { ...one, ...rest } : one,
      );
      return {};
    };
    const remove = (list: string) => {
      state[list] = state[list].filter(({ id }) => id !== body.id);
      return {};
    };
    switch (method) {
      case 'ListDestinations':
        return { destinations: state.destinations };
      case 'ListGroups':
        return { groups: state.groups };
      case 'ListChannels':
        return { channels: state.channels };
      case 'ListRoutes':
        return { routes: state.routes };
      case 'ListResponseRoutes':
        return { routes: state.responseRoutes };
      case 'ListApnsCredentials':
        return {
          defaultCredential: {
            source: 'builtin',
            topic: 'app.hatch.ios',
            teamId: 'HATCHTEAM1',
            production: true,
          },
          credentials: state.keys,
        };
      case 'ListNotificationSources':
        return {
          apps: [
            {
              id: 'a1',
              slug: 'garden',
              name: 'Garden',
              kinds: [{ kind: 'due', name: 'Watering due' }],
            },
          ],
          channels: [{ id: 'c1', name: 'CI', kinds: state.channels[0]?.kinds }],
        };
      case 'CreateWebhook':
        state.destinations.push({
          id: 'd4',
          type: 'webhook',
          name: body.name,
          enabled: true,
          webhook: { url: body.url },
          acceptsResponses: true,
        });
        return { secret: 'whsec-1' };
      case 'UpdateDestination':
        return change('destinations');
      case 'DeleteDestination':
        return remove('destinations');
      case 'RotateWebhookSecret':
        return { secret: 'whsec-2' };
      case 'UpdateGroup':
        return change('groups');
      case 'CreateRoute':
        state.routes.push({ id: 'r2', enabled: true, ...body });
        return {};
      case 'UpdateRoute':
        return change('routes');
      case 'DeleteRoute':
        return remove('routes');
      case 'CreateResponseRoute':
        state.responseRoutes.push({
          id: 'q1',
          enabled: true,
          ...body,
          targetType: body.agent ? 'agent' : 'destination',
        });
        return {};
      case 'CreateChannel': {
        const channel = {
          id: 'c2',
          enabled: true,
          pushUrl: `${ORIGIN}/api/channels/c2`,
          name: body.name,
          kinds: (body.kinds as Json).kinds,
        };
        state.channels.push(channel);
        return { channel, token: 'chtok-1' };
      }
      case 'ReplaceApnsCredential':
        return change('keys');
      case 'DeleteApnsCredential':
        return remove('keys');
      default:
        return {};
    }
  };
  const network = {
    [`POST ${ORIGIN}/*`]: (request: StubRequest): StubResponse => {
      const method = /\.v1\.\w+\/(\w+)$/.exec(request.url)?.[1] ?? '';
      const body = JSON.parse(request.body ?? '{}') as Json;
      calls.push({ method, body });
      return (
        fail[method] ?? { body: answer(method, body) as StubResponse['body'] }
      );
    },
  };
  const sent = (method: string) =>
    calls.filter((call) => call.method === method).map(({ body }) => body);
  return { state, fail, network, sent };
}

async function openSettings(
  server: ReturnType<typeof instance>,
  platform: 'android' | 'macos' = 'macos',
): Promise<App> {
  const app = await open('./main.tsx', {
    platform,
    width: platform === 'macos' ? 1200 : 412,
    height: 3600,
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
  await app.host.send('hatch.host.link.open', {
    path: '/settings/notifications',
  });
  await app.waitFor('text:House');
  return app;
}

/** An entry of a row's menu. */
async function act(app: App, name: string, entry: string) {
  await app.press(`label:Actions for ${name}`);
  await app.press(`text:${entry}`);
}

/** Picks an option of a select. */
async function choose(app: App, select: string, option: string) {
  await app.press(select);
  await app.press(`text:${option}`);
}

test('shows where notifications go, and what keeps one from arriving', async () => {
  const server = instance();
  const app = await openSettings(server);
  await app.waitFor(
    'text:/No push key for com.example.todo[\\s\\S]*Avery · iOS · development build/',
  );
  await app.waitFor('text:/An app made for Garden/');
  await app.waitFor('text:→ Phones');
  await app.waitFor('text:/Work phone[\\s\\S]*Adds new devices automatically/');
  await app.waitFor('text:/Built into Hatch · production · 0 devices/');
  // Off for one, and the page shows what the instance has then.
  await app.press('label:Use House');
  await app.waitUntil(() => server.sent('UpdateDestination').length === 1);
  expect(server.sent('UpdateDestination')).toEqual([
    { id: 'd2', enabled: false },
  ]);
  await app.waitUntil(() => server.sent('ListDestinations').length > 1);
});

test('shows the secret of a new webhook once, over every page', async () => {
  const server = instance();
  const app = await openSettings(server);
  await app.press('label:Add webhook');
  await app.type('label:Name', 'Lights');
  await app.type('label:URL', 'lights.test');
  await app.press('role:dialog >> label:Add webhook');
  await app.waitFor('text:/starts with http/');
  expect(server.sent('CreateWebhook')).toEqual([]);
  await app.clear('label:URL');
  await app.type('label:URL', 'http://lights.test/in');
  await app.press('role:dialog >> label:Add webhook');
  await app.waitFor('text:whsec-1');
  expect(server.sent('CreateWebhook')).toEqual([
    { name: 'Lights', url: 'http://lights.test/in', lifecycleEvents: false },
  ]);
  // Leaving the page does not lose it.
  await app.host.send('hatch.host.link.open', { path: '/apps' });
  expect(app.shows('text:whsec-1')).toBe(true);
  await app.press('label:Done');
  await app.waitUntil(() => !app.shows('text:whsec-1'));
});

test('says so when a secret may have been replaced', async () => {
  const server = instance();
  server.fail.RotateWebhookSecret = failure(502, 'unavailable');
  const app = await openSettings(server);
  await act(app, 'House', 'Replace secret');
  await app.press('role:alertdialog >> label:Replace secret');
  await app.waitFor('text:The secret may have been replaced');
});

test('says why a device cannot be turned on from here', async () => {
  const server = instance();
  server.state.destinations[0].enabled = false;
  server.fail.UpdateDestination = failure(
    409,
    'aborted',
    'NOTIFICATION_DEVICE_PUSH_OFF',
  );
  const app = await openSettings(server);
  await app.press('label:Use Work phone');
  await app.waitFor('text:/Turn it back on in its Hatch app/');
});

test('leaves a form that would lose something only by its Cancel', async () => {
  const server = instance();
  const app = await openSettings(server);
  await act(app, 'com.example.todo', 'Replace key');
  app.onPick(() => [
    {
      name: 'AuthKey_NEWKEY0001.p8',
      type: '',
      data: new TextEncoder().encode('-----BEGIN PRIVATE KEY-----'),
    },
  ]);
  await app.press('label:Choose the file');
  await app.waitFor('text:AuthKey_NEWKEY0001.p8');
  await app.keyboard.press('escape');
  expect(app.shows('text:AuthKey_NEWKEY0001.p8')).toBe(true);
  await app.press('role:dialog >> label:Cancel');
  await app.waitUntil(() => !app.shows('text:AuthKey_NEWKEY0001.p8'));
  expect(server.sent('ReplaceApnsCredential')).toEqual([]);
});

test('empties a group', async () => {
  const server = instance();
  const app = await openSettings(server);
  await app.press('text:Phones');
  await app.waitFor('text:Edit group');
  await app.press('role:dialog >> label:Work phone');
  await app.press('label:Save');
  await app.waitUntil(() => server.sent('UpdateGroup').length === 1);
  expect(server.sent('UpdateGroup')[0]).toMatchObject({
    id: 'g1',
    destinationIds: { ids: [] },
    autoAddDevices: true,
  });
});

test('sends what an App says to a webhook', async () => {
  const server = instance();
  const app = await openSettings(server);
  await app.press('label:New route');
  await choose(app, 'label:When a notification comes from', 'An App');
  await choose(app, 'label:App', 'Garden');
  await choose(app, 'label:Kind', 'Watering due · due');
  await choose(app, 'label:Send it to', 'House');
  await app.press('label:Create route');
  await app.waitFor('text:→ House');
  expect(server.sent('CreateRoute')).toEqual([
    {
      sourceType: 'app',
      sourceId: 'a1',
      kind: 'due',
      targetType: 'destination',
      targetId: 'd2',
    },
  ]);
});

test('gives answers to the Agent, and says when it has no model', async () => {
  const server = instance();
  server.fail.CreateResponseRoute = failure(
    409,
    'aborted',
    'NOTIFICATION_AGENT_NO_MODEL',
  );
  const app = await openSettings(server);
  await app.press('label:New response route');
  await app.press('label:The Agent');
  await app.type('label:What should the Agent do?', 'Water them');
  await app.press('label:Create response route');
  await app.waitFor('text:/Add an AI provider with a model/');
  delete server.fail.CreateResponseRoute;
  await app.press('label:Create response route');
  await app.waitFor('text:/a chat per notification[\\s\\S]*Water them/');
});

test('makes a channel and shows how to send through it', async () => {
  const server = instance();
  const app = await openSettings(server);
  await app.press('label:New channel');
  await app.type('label:Name', 'Doors');
  await app.type('label:Kind ID', 'Door Open');
  await app.type('label:Kind name', 'Door open');
  await app.press('label:Create channel');
  await app.waitFor('text:/Use lowercase letters/');
  expect(server.sent('CreateChannel')).toEqual([]);
  await app.clear('label:Kind ID');
  await app.type('label:Kind ID', 'Door.Open');
  await app.press('label:Create channel');
  await app.waitFor('text:chtok-1');
  await app.waitFor(
    'text:/x-hatch-secret: chtok-1[\\s\\S]*"kind":"door.open"/',
  );
  expect(server.sent('CreateChannel')).toEqual([
    {
      name: 'Doors',
      description: '',
      kinds: { kinds: [{ kind: 'door.open', name: 'Door open' }] },
    },
  ]);
});

test('replaces a push key with the file Apple gives', async () => {
  const server = instance();
  const app = await openSettings(server);
  const pem = '-----BEGIN PRIVATE KEY-----\nMIG\n-----END PRIVATE KEY-----\n';
  await act(app, 'com.example.todo', 'Replace key');
  await app.press('role:dialog >> label:Replace key');
  await app.waitFor('text:Choose the .p8 file from Apple.');
  app.onPick(() => [
    {
      name: 'AuthKey_NEWKEY0001.p8',
      type: '',
      data: new TextEncoder().encode(pem),
    },
  ]);
  await app.press('label:Choose the file');
  await app.waitFor('text:AuthKey_NEWKEY0001.p8');
  await app.press('role:dialog >> label:Replace key');
  await app.waitUntil(() => server.sent('ReplaceApnsCredential').length === 1);
  expect(server.sent('ReplaceApnsCredential')).toEqual([
    {
      id: 'k1',
      teamId: 'TEAM000001',
      keyId: 'NEWKEY0001',
      privateKey: pem,
      production: true,
      sandbox: false,
    },
  ]);
});

test('says what deleting a push key does to its devices', async () => {
  const server = instance();
  const app = await openSettings(server);
  await act(app, 'com.example.todo', 'Delete key');
  await app.waitFor(
    'text:/1 of the 2 devices that use this key gets no pushes/',
  );
  await app.press('role:alertdialog >> label:Delete key');
  await app.waitUntil(() => !app.shows('text:com.example.todo'));
});

test('fits a phone', async () => {
  const app = await openSettings(instance(), 'android');
  for (const name of ['House', 'Phones', 'CI', 'com.example.todo']) {
    const at = app.layout(`label:Actions for ${name}`);
    expect(at !== null && at.x + at.width <= 412).toBe(true);
  }
});
