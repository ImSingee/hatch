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

const PHONE: Json = {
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
};

function instance() {
  const calls: { method: string; body: Json }[] = [];
  /** The one the app runs on. */
  const thisDevice = { id: 'd1' };
  const state: Record<string, Json[]> = {
    destinations: [
      { ...PHONE },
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
  /** How long a method takes to answer. */
  const slow: Record<string, number> = {};
  /** Calls answered only once this resolves. */
  const held: Record<string, Promise<void>> = {};
  const answer = (method: string, body: Json): Json => {
    const change = (list: string, changes = body) => {
      const { id, ...rest } = changes;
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
      case 'GetCurrentDevice':
        return {
          destination: state.destinations.find(
            ({ id }) => id === thisDevice.id,
          ),
        };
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
      case 'UpdateGroup': {
        const {
          addDestinationIds: added = [],
          removeDestinationIds: removed = [],
          ...rest
        } = body as Json & Record<`${string}DestinationIds`, string[]>;
        const had = state.groups.find(({ id }) => id === body.id)
          ?.destinationIds as string[];
        return change('groups', {
          ...rest,
          destinationIds: [...new Set([...had, ...added])].filter(
            (id) => !removed.includes(id),
          ),
        });
      }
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
      case 'RotateChannelToken':
        return {
          channel: state.channels[0],
          token: `chtok-${1 + sent(method).length}`,
        };
      case 'ReplaceApnsCredential':
        return change('keys');
      case 'DeleteApnsCredential':
        return remove('keys');
      default:
        return {};
    }
  };
  const network = {
    [`POST ${ORIGIN}/*`]: async (
      request: StubRequest,
    ): Promise<StubResponse> => {
      const method = /\.v1\.\w+\/(\w+)$/.exec(request.url)?.[1] ?? '';
      const body = JSON.parse(request.body ?? '{}') as Json;
      calls.push({ method, body });
      const response = {
        ...(fail[method] ?? {
          body: answer(method, body) as StubResponse['body'],
        }),
        delay: slow[method] ?? 0,
      };
      await held[method];
      return response;
    },
  };
  const sent = (method: string) =>
    calls.filter((call) => call.method === method).map(({ body }) => body);
  return { state, thisDevice, fail, slow, held, network, sent };
}

async function openSettings(
  server: ReturnType<typeof instance>,
  platform: 'android' | 'macos' | 'web' = 'macos',
  /** The device's own push, on a host that has it: on or off. */
  push?: { enabled: boolean },
  /** What the host does with a text to copy, when it can. */
  copy?: (request: unknown) => unknown,
): Promise<App> {
  const web = platform === 'web';
  const app = await open(web ? './dev/web-page.tsx' : './main.tsx', {
    platform,
    width: platform === 'android' ? 412 : 1200,
    height: 3600,
    network: server.network,
    host: {
      ...(web
        ? { params: { address: `${ORIGIN}/settings/notifications` } }
        : {}),
      handlers: {
        'hatch.host.hello': {
          contract: { min: 1, max: 1 },
          host: { name: 'Hatch', version: '2.4.0', platform },
          capabilities: [
            'url.open',
            'links',
            ...(push ? ['push'] : []),
            ...(copy ? ['clipboard.write'] : []),
          ],
        },
        ...(copy ? { 'hatch.host.clipboard.write': copy } : {}),
        'hatch.host.push.get': () => ({ permission: 'granted', ...push }),
        'hatch.host.push.set': (request: unknown) => {
          const { enabled } = request as { enabled: boolean };
          if (push) push.enabled = enabled;
          // The host registers the device, or has it turned off.
          const others = server.state.destinations.filter(
            ({ id }) => id !== 'd1',
          );
          server.state.destinations = [{ ...PHONE, enabled }, ...others];
          return { permission: 'granted', enabled };
        },
        'hatch.host.session.get': {
          origin: ORIGIN,
          token: web ? null : 't0k3n',
          user: { id: 'u1', name: 'Avery', email: null },
        },
      },
    },
  });
  if (!web) {
    await app.waitFor('label:Apps');
    await app.host.send('hatch.host.link.open', {
      path: '/settings/notifications',
    });
  }
  await app.waitFor('text:House');
  return app;
}

/** What a screen reader says of a switch. */
const switchedOn = (app: App, name: string) => {
  const node = app.accessibility(name) as {
    checked?: unknown;
    state?: { checked?: unknown };
  } | null;
  return String(node?.checked ?? node?.state?.checked) === 'true';
};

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
  await app.press('label:Enable House');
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
  await act(app, 'House', 'Rotate secret');
  await app.press('role:alertdialog >> label:Rotate secret');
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
  await app.press('label:Enable Work phone');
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
  await app.press('label:Choose the .p8 file');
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
  expect(server.sent('UpdateGroup')).toEqual([
    { id: 'g1', removeDestinationIds: ['d1'] },
  ]);
});

test('keeps what others changed in a group while it is edited', async () => {
  const server = instance();
  const app = await openSettings(server);
  await app.press('text:Phones');
  await app.press('role:dialog >> label:House');
  await app.type('role:dialog >> label:Name', ' at home');
  // Meanwhile a device joined, and the webhook the user picks went away.
  server.state.groups[0].destinationIds = ['d1', 'd3'];
  server.state.groups[0].description = 'Everyone';
  server.state.destinations = server.state.destinations.filter(
    ({ id }) => id !== 'd2',
  );
  await app.press('label:Save');
  await app.waitUntil(() => server.sent('UpdateGroup').length === 1);
  expect(server.sent('UpdateGroup')).toEqual([
    { id: 'g1', name: 'Phones at home' },
  ]);
});

test('says so when an older instance leaves the members as they were', async () => {
  const server = instance();
  server.fail.UpdateGroup = {
    body: { group: { id: 'g1', name: 'Phones', destinationIds: ['d1'] } },
  };
  const app = await openSettings(server);
  await app.press('text:Phones');
  await app.press('role:dialog >> label:House');
  await app.type('role:dialog >> label:Name', ' at home');
  await app.press('label:Save');
  await app.waitUntil(() => server.sent('UpdateGroup').length === 1);
  await app.waitUntil(() => app.enabled('role:dialog >> label:Cancel'));
  expect(app.layout('role:dialog')).not.toBeNull();
  // It took the name, so putting that back is a change too.
  await app.press('role:dialog >> label:House');
  await app.clear('role:dialog >> label:Name');
  await app.type('role:dialog >> label:Name', 'Phones');
  await app.press('label:Save');
  await app.waitUntil(() => app.layout('role:dialog') === null);
  expect(server.sent('UpdateGroup')[1]).toEqual({
    id: 'g1',
    name: 'Phones',
    removeDestinationIds: ['d2'],
  });
});

test('sends of a webhook only what was changed', async () => {
  const server = instance();
  // From before the instance refused such an address.
  server.state.destinations[1].webhook = { url: 'http://house.test/a|b' };
  const app = await openSettings(server);
  await act(app, 'House', 'Edit');
  await app.type('role:dialog >> label:Name', ' lights');
  await app.press('label:Save');
  await app.waitUntil(() => server.sent('UpdateDestination').length === 1);
  await app.waitUntil(() => app.layout('role:dialog') === null);
  await act(app, 'House lights', 'Edit');
  await app.clear('label:URL');
  await app.type('label:URL', 'http://house.test/100%');
  await app.press('label:Save');
  await app.waitFor('text:/characters an address cannot have/');
  await app.clear('label:URL');
  await app.type('label:URL', 'http://HOUSE.test/the hall');
  await app.press('label:Save');
  await app.waitUntil(() => server.sent('UpdateDestination').length === 2);
  expect(server.sent('UpdateDestination')).toEqual([
    { id: 'd2', name: 'House lights' },
    { id: 'd2', url: 'http://house.test/the%20hall' },
  ]);
});

test('puts back what a save without an answer may have changed', async () => {
  const server = instance();
  const lost = { status: 502, body: 'Bad gateway' };
  const app = await openSettings(server);
  server.fail.UpdateDestination = lost;
  await act(app, 'House', 'Edit');
  await app.type('role:dialog >> label:Name', ' lights');
  await app.press('label:Save');
  await app.waitUntil(() => server.sent('UpdateDestination').length === 1);
  await app.waitUntil(() => app.enabled('role:dialog >> label:Cancel'));
  delete server.fail.UpdateDestination;
  await app.clear('role:dialog >> label:Name');
  await app.type('role:dialog >> label:Name', 'House');
  await app.press('label:Save');
  await app.waitUntil(() => app.layout('role:dialog') === null);
  expect(server.sent('UpdateDestination')).toEqual([
    { id: 'd2', name: 'House lights' },
    { id: 'd2', name: 'House' },
  ]);

  server.fail.UpdateGroup = lost;
  await app.press('text:Phones');
  await app.press('role:dialog >> label:House');
  await app.press('label:Save');
  await app.waitUntil(() => server.sent('UpdateGroup').length === 1);
  await app.waitUntil(() => app.enabled('role:dialog >> label:Cancel'));
  delete server.fail.UpdateGroup;
  // It was done, and another added a device since.
  server.state.groups[0].destinationIds = ['d1', 'd2', 'd3'];
  await app.press('role:dialog >> label:House');
  await app.press('label:Save');
  await app.waitUntil(() => app.layout('role:dialog') === null);
  expect(server.sent('UpdateGroup')).toEqual([
    { id: 'g1', addDestinationIds: ['d2'] },
    { id: 'g1', removeDestinationIds: ['d2'] },
  ]);
});

test('names the device the user named, not one that took its place', async () => {
  const server = instance();
  const app = await openSettings(server, 'macos', { enabled: true });
  await app.press('text:Name on the instance');
  await app.type('role:dialog >> label:Name', ' two');
  server.state.destinations.push({ ...PHONE, id: 'd9', name: 'New phone' });
  server.thisDevice.id = 'd9';
  await app.host.send('hatch.host.push.changed', {
    enabled: true,
    permission: 'granted',
  });
  await app.waitFor('text:New phone');
  await app.press('role:dialog >> label:Save');
  await app.waitUntil(() => server.sent('UpdateDestination').length === 1);
  expect(server.sent('UpdateDestination')).toEqual([
    { id: 'd1', name: 'Work phone two' },
  ]);
});

test('takes a name of spaces for none', async () => {
  const server = instance();
  const app = await openSettings(server);
  await app.press('label:New group');
  await app.type('role:dialog >> label:Name', '  ');
  await app.press('label:Create group');
  await app.waitFor('text:Fill in this field.');
  expect(server.sent('CreateGroup')).toEqual([]);
});

test('keeps what was typed when the user presses Escape', async () => {
  const server = instance();
  const app = await openSettings(server);
  const typed = async (name: string) => {
    await app.keyboard.press('escape');
    expect(app.layout('role:dialog') !== null).toBe(true);
    expect(app.shows(`text:${name}`)).toBe(true);
    await app.press('role:dialog >> label:Cancel');
    await app.waitUntil(() => app.layout('role:dialog') === null);
  };
  await app.press('label:Add webhook');
  await app.type('role:dialog >> label:Name', 'Lights');
  await typed('Lights');
  await act(app, 'Work phone', 'Rename');
  await app.type('role:dialog >> label:Name', ' two');
  await typed('Work phone two');
  await app.press('label:New route');
  await choose(app, 'label:When a notification comes from', 'An App');
  await typed('An App');
});

test('is not left while it is being sent', async () => {
  const server = instance();
  server.slow.CreateRoute = 2000;
  const app = await openSettings(server);
  await app.press('label:New route');
  await choose(app, 'label:Deliver to', 'House');
  await app.press('label:Create route');
  await app.keyboard.press('escape');
  expect(app.layout('role:dialog') !== null).toBe(true);
  expect(app.enabled('role:dialog >> label:Cancel')).toBe(false);
  expect(app.enabled('role:dialog >> label:/^Deliver to/')).toBe(false);
  await app.waitUntil(() => app.layout('role:dialog') === null);
  expect(server.sent('CreateRoute').length).toBe(1);
});

test('keeps the parts of a form as they are while it is being sent', async () => {
  const server = instance();
  server.slow.UpdateChannel = 2000;
  const app = await openSettings(server);
  await act(app, 'CI', 'Edit');
  await app.press('label:Add kind');
  await app.press('role:dialog >> label:Remove kind >> nth=1');
  await app.type('role:dialog >> label:Name', ' two');
  await app.press('label:Save');
  await app.waitUntil(() => server.sent('UpdateChannel').length === 1);
  expect(app.enabled('role:dialog >> label:Add kind')).toBe(false);
  await app.waitUntil(() => app.layout('role:dialog') === null);
});

test('says that something new may be there when no answer came', async () => {
  const server = instance();
  for (const method of ['CreateWebhook', 'CreateChannel', 'CreateRoute'])
    server.fail[method] = { status: 502, body: 'Bad gateway' };
  const app = await openSettings(server);
  await app.press('label:Add webhook');
  await app.type('role:dialog >> label:Name', 'Lights');
  await app.type('label:URL', 'http://lights.test/in');
  await app.press('role:dialog >> label:Add webhook');
  await app.waitFor('text:/the webhook may have been added/');
  await app.press('role:dialog >> label:Cancel');
  await app.press('label:New channel');
  await app.type('role:dialog >> label:Name', 'Doors');
  await app.type('label:Kind id', 'door.open');
  await app.type('label:Kind name', 'Door open');
  await app.press('label:Create channel');
  await app.waitFor('text:/the channel may have been created/');
  await app.press('role:dialog >> label:Cancel');
  await app.press('label:New route');
  await choose(app, 'label:Deliver to', 'House');
  await app.press('label:Create route');
  await app.waitFor('text:/it may have been added/');
});

test('shows one secret after another', async () => {
  const server = instance();
  // No answer comes before both are asked for: the first secret would cover
  // the page.
  let answerSecret = () => {};
  server.held.RotateWebhookSecret = new Promise((answer) => {
    answerSecret = answer;
  });
  server.slow.RotateChannelToken = 300;
  const app = await openSettings(server);
  await act(app, 'House', 'Rotate secret');
  await app.press('role:alertdialog >> label:Rotate secret');
  await act(app, 'CI', 'Rotate token');
  await app.press('role:alertdialog >> label:Rotate token');
  answerSecret();
  await app.waitFor('text:whsec-2');
  await app.waitFor('text:Signing secret of House');
  await app.waitUntil(() => server.sent('RotateChannelToken').length === 1);
  await app.waitUntil(() => server.sent('ListChannels').length > 2);
  expect(app.shows('text:whsec-2')).toBe(true);
  await app.press('label:Done');
  await app.waitFor('text:/x-hatch-secret: chtok-2/');
});

test('shows one secret after another on a desk', async () => {
  const server = instance();
  server.state.channels.push({
    ...server.state.channels[0],
    id: 'c2',
    name: 'Doors',
  });
  let answerTokens = () => {};
  server.held.RotateChannelToken = new Promise((answer) => {
    answerTokens = answer;
  });
  const app = await openSettings(server, 'web');
  for (const name of ['CI', 'Doors']) {
    await act(app, name, 'Rotate token');
    await app.press('role:alertdialog >> label:Rotate token');
  }
  await app.waitUntil(() => server.sent('RotateChannelToken').length === 2);
  answerTokens();
  await app.waitFor('text:/chtok-2/');
  await app.press('label:Done');
  await app.waitFor('text:/chtok-3/');
  expect(app.shows('text:/chtok-2/')).toBe(false);
});

test('says of each secret whether that one was copied', async () => {
  const server = instance();
  // Two channels, as a row does one thing at a time. No answer comes before
  // both are asked for: the first secret would cover the page.
  server.state.channels.push({
    ...server.state.channels[0],
    id: 'c2',
    name: 'Doors',
  });
  let answerTokens = () => {};
  server.held.RotateChannelToken = new Promise((answer) => {
    answerTokens = answer;
  });
  const copies: (() => void)[] = [];
  const app = await openSettings(
    server,
    'macos',
    undefined,
    () =>
      new Promise((answer) => {
        copies.push(() => answer({ copied: true }));
      }),
  );
  await act(app, 'CI', 'Rotate token');
  await app.press('role:alertdialog >> label:Rotate token');
  await act(app, 'Doors', 'Rotate token');
  await app.press('role:alertdialog >> label:Rotate token');
  await app.waitUntil(() => server.sent('RotateChannelToken').length === 2);
  answerTokens();
  await app.waitFor('text:/x-hatch-secret: chtok-2/');
  await app.waitUntil(() => server.sent('ListChannels').length > 2);
  await app.press('role:dialog >> label:Copy Example');
  await app.waitUntil(() => copies.length === 1);
  copies[0]();
  await app.waitFor('role:dialog >> label:Example copied');
  await app.press('role:dialog >> label:Copy token');
  await app.waitUntil(() => copies.length === 2);
  await app.press('label:Done');
  await app.waitFor('text:/x-hatch-secret: chtok-3/');
  copies[1]();
  await app.waitFor('role:dialog >> label:Copy Example');
  await app.waitFor('role:dialog >> label:Copy token');
});

test('shows a switch as set until the page has read again', async () => {
  const server = instance();
  const app = await openSettings(server);
  server.slow.UpdateDestination = 200;
  server.slow.ListDestinations = 400;
  await app.press('label:Enable House');
  await app.waitUntil(() => !app.enabled('label:Enable House'));
  expect(switchedOn(app, 'label:Enable House')).toBe(false);
  await app.waitUntil(() => app.enabled('label:Enable House'));
  expect(switchedOn(app, 'label:Enable House')).toBe(false);
  expect(server.sent('ListDestinations').length > 1).toBe(true);
});

test('has the switch of the device and the list say the same', async () => {
  const server = instance();
  server.state.destinations = server.state.destinations.filter(
    ({ id }) => id !== 'd1',
  );
  const push = { enabled: false };
  const app = await openSettings(server, 'macos', push);
  expect(app.shows('text:Work phone')).toBe(false);
  await app.press('label:Push notifications from this instance');
  await app.waitFor('label:Actions for Work phone');
  await app.waitFor('text:Name on the instance');
  // Renamed in the list.
  await act(app, 'Work phone', 'Rename');
  await app.type('role:dialog >> label:Name', ' two');
  await app.press('role:dialog >> label:Save');
  await app.waitUntil(
    () => app.texts().filter((text) => text === 'Work phone two').length === 2,
  );
  // Off at the switch, and on again.
  await app.press('label:Push notifications from this instance');
  await app.waitUntil(() => !switchedOn(app, 'label:Enable Work phone'));
  await app.press('label:Push notifications from this instance');
  await app.waitUntil(() => switchedOn(app, 'label:Enable Work phone'));
  // Turned off in the list.
  await app.press('label:Enable Work phone');
  await app.waitFor(
    'text:This device was turned off for notifications on the instance.',
  );
  // Removed on another device, which Refresh tells.
  server.state.destinations = server.state.destinations.filter(
    ({ id }) => id !== 'd1',
  );
  await app.press('label:Refresh');
  await app.waitFor('text:This instance has not registered this device yet.');
  await app.waitUntil(() => !app.shows('label:Actions for Work phone'));
});

test('sends what an App says to a webhook', async () => {
  const server = instance();
  const app = await openSettings(server);
  await app.press('label:New route');
  await choose(app, 'label:When a notification comes from', 'An App');
  await choose(app, 'label:App', 'Garden');
  await choose(app, 'label:Kind', 'Watering due · due');
  await choose(app, 'label:Deliver to', 'House');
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
  await app.type('label:Kind id', 'Door Open');
  await app.type('label:Kind name', 'Door open');
  await app.press('label:Create channel');
  await app.waitFor('text:/Use lowercase letters/');
  expect(server.sent('CreateChannel')).toEqual([]);
  await app.clear('label:Kind id');
  await app.type('label:Kind id', 'Door.Open');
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
  await app.press('label:Choose the .p8 file');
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
  await act(app, 'com.example.todo', 'Delete');
  await app.waitFor(
    'text:/1 of the 2 devices using this key stays registered/',
  );
  await app.press('role:alertdialog >> label:Delete');
  await app.waitUntil(() => !app.shows('text:com.example.todo'));
});

test('leaves a form whose change is made, whatever the next read does', async () => {
  const server = instance();
  const app = await openSettings(server);
  server.fail.ListDestinations = failure(500, 'internal');
  await act(app, 'House', 'Edit');
  await app.type('role:dialog >> label:Name', ' lights');
  await app.press('label:Save');
  await app.waitUntil(() => app.layout('role:dialog') === null);
  await app.press('label:Enable House');
  await app.waitUntil(() => server.sent('UpdateDestination').length === 2);
  await app.waitUntil(() => app.enabled('label:Enable House'));
  expect(switchedOn(app, 'label:Enable House')).toBe(false);
  expect(app.shows("text:Couldn't change it")).toBe(false);
});

test('leaves a form with nothing in it by Escape', async () => {
  const app = await openSettings(instance());
  for (const form of ['New route', 'New response route', 'New channel']) {
    await app.press(`label:${form}`);
    await app.waitUntil(() => app.layout('role:dialog') !== null);
    await app.keyboard.press('escape');
    await app.waitUntil(() => app.layout('role:dialog') === null);
  }
});

test('fits a phone', async () => {
  const app = await openSettings(instance(), 'android');
  for (const name of ['House', 'Phones', 'CI', 'com.example.todo']) {
    const at = app.layout(`label:Actions for ${name}`);
    expect(at !== null && at.x + at.width <= 412).toBe(true);
  }
});
