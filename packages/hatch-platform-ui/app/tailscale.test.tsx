/**
 * The Tailscale page of the settings, on an instance stubbed here: what each
 * state asks of the user, and what connecting sends.
 */
import { expect, open, test } from 'nsh/test';
import type { App, OpenOptions, StubRequest, StubResponse } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';
const PRIVATE = 'https://hatch.tail1234.ts.net';

type Json = Record<string, unknown>;

const OFF: Json = { hostname: 'hatch', available: true, state: 'disconnected' };
const ON: Json = { ...OFF, enabled: true };

function instance(status: Json) {
  const calls: { method: string; body: Json }[] = [];
  const state = {
    status,
    fails: new Map<string, StubResponse>(),
    /** What connecting answers. */
    connected: { ...ON, state: 'starting' } as Json,
  };
  const answer = (method: string): Json => {
    switch (method) {
      case 'GetTailscaleStatus':
        return { status: state.status };
      case 'ConnectTailscale':
        state.status = state.connected;
        return { status: state.status };
      case 'DisconnectTailscale':
        state.status = OFF;
        return { status: state.status };
      default:
        return {};
    }
  };
  const network: OpenOptions['network'] = {
    'POST *': (request: StubRequest): StubResponse => {
      const method = /\.v1\.\w+\/(\w+)$/.exec(request.url)?.[1] ?? '';
      calls.push({ method, body: JSON.parse(request.body ?? '{}') as Json });
      return state.fails.get(method) ?? { body: answer(method) };
    },
    'GET *': { status: 404, body: '' },
  };
  const asked = (method: string) =>
    calls.filter((call) => call.method === method).map((call) => call.body);
  return { state, network, asked };
}

async function openPage(
  server: ReturnType<typeof instance>,
  origin = ORIGIN,
  locale?: string,
): Promise<App> {
  const app = await open('./main.tsx', {
    platform: 'android',
    width: 412,
    height: 2000,
    network: server.network,
    ...(locale ? { locale } : {}),
    host: {
      handlers: {
        'hatch.host.hello': {
          contract: { min: 1, max: 1 },
          host: { name: 'Hatch', version: '2.4.0', platform: 'android' },
          capabilities: ['url.open', 'links'],
        },
        'hatch.host.session.get': {
          origin,
          token: 't0k3n',
          user: { id: 'u1', name: 'Avery', email: null },
        },
        'hatch.host.url.open': { opened: true },
      },
    },
  });
  await app.waitFor(locale ? 'label:我' : 'label:Me');
  await app.host.send('hatch.host.link.open', { path: '/settings/tailscale' });
  await app.waitFor(
    locale
      ? 'text:/^Hatch 重启后/'
      : 'text:/^Hatch restores this connection after a restart/',
  );
  return app;
}

const opened = (app: App) =>
  app.host
    .calls()
    .filter((call) => call.name === 'hatch.host.url.open')
    .map((call) => (call.data as { url: string }).url);

test('connects under a new name, and leads to the sign-in once it has a link', async () => {
  const server = instance(OFF);
  const app = await openPage(server);
  await app.clear('label:Device name');
  await app.type('label:Device name', 'Desk!');
  await app.waitFor('text:/^Use lowercase letters/');
  expect(app.enabled('label:Connect Tailscale')).toBe(false);
  await app.clear('label:Device name');
  await app.type('label:Device name', 'desk');
  await app.press('label:Connect Tailscale');
  await app.waitFor('text:Connecting');
  expect(server.asked('ConnectTailscale')).toEqual([{ hostname: 'desk' }]);
  expect(app.shows('label:Device name')).toBe(false);
  server.state.status = { ...ON, state: 'needs-login' };
  await app.waitFor('text:Tailscale is preparing the link.');
  const loginUrl = 'https://login.tailscale.com/a/0123';
  server.state.status = { ...server.state.status, loginUrl };
  await app.waitFor('label:Sign in at Tailscale');
  await app.press('label:Sign in at Tailscale');
  expect(opened(app)).toEqual([loginUrl]);
  server.state.status = { ...ON, state: 'connected', origin: PRIVATE };
  await app.waitFor(`text:${PRIVATE}`);
  expect(app.shows('text:Finish signing in to Tailscale')).toBe(false);
  expect(app.shows('label:Reconnect')).toBe(false);
});

test('sends an auth key once and forgets it', async () => {
  const server = instance(OFF);
  server.state.connected = {
    ...ON,
    state: 'error',
    problem: 'auth-key-rejected',
    message: 'No.',
  };
  const app = await openPage(server);
  await app.press('text:Auth key');
  await app.type('label:Auth key', 'tskey with spaces');
  await app.waitFor('text:/^Enter the key exactly/');
  expect(app.enabled('label:Connect Tailscale')).toBe(false);
  await app.clear('label:Auth key');
  await app.type('label:Auth key', ' tskey-auth-1 ');
  await app.press('label:Connect Tailscale');
  await app.waitFor('text:/^Signing in with the auth key failed/');
  expect(server.asked('ConnectTailscale')).toEqual([
    { hostname: 'hatch', authKey: 'tskey-auth-1' },
  ]);
  expect(app.value('label:Auth key')).toBe('');
  expect(app.enabled('label:Reconnect')).toBe(false);
});

for (const [name, status, shows, hides] of [
  [
    'a network without MagicDNS leads to its settings and keeps the device',
    {
      problem: 'magic-dns-disabled',
      magicDnsEnabled: false,
      httpsCertificatesEnabled: true,
    },
    [
      'text:/^Turn on MagicDNS in/',
      'text:MagicDNS: off',
      'text:HTTPS certificates: on',
      'label:Open Tailscale DNS settings',
      'label:Reconnect',
    ],
    ['text:How to sign the device in'],
  ],
  [
    'a limit of the certificate provider only passes with time',
    {
      problem: 'rate-limited',
      https: { phase: 'rate-limited', retryAt: '2026-12-28T10:00:00Z' },
    },
    ['text:/^Next automatic try/'],
    ['label:Reconnect', 'label:Open Tailscale DNS settings'],
  ],
  [
    "a problem without a name shows the instance's words",
    { message: 'The moon is wrong.' },
    ['text:The moon is wrong.', 'label:Reconnect'],
    ['label:Open Tailscale DNS settings'],
  ],
  [
    'a problem without a name that tells of the settings keeps the device',
    { message: 'Look at your DNS.', magicDnsEnabled: false },
    [
      'text:Look at your DNS.',
      'text:MagicDNS: off',
      'label:Open Tailscale DNS settings',
    ],
    ['text:How to sign the device in'],
  ],
] as const)
  test(name, async () => {
    const app = await openPage(instance({ ...ON, state: 'error', ...status }));
    for (const one of shows) await app.waitFor(one);
    for (const one of hides) expect(app.shows(one)).toBe(false);
  });

test('asks before it closes the address in use, and only then', async () => {
  const status = { ...ON, state: 'connected', origin: PRIVATE };
  const here = instance(status);
  const app = await openPage(here, PRIVATE);
  app.onDialog(() => 'Cancel');
  await app.press('label:Disconnect');
  expect(app.dialogs()[0]).toMatchObject({
    title: 'Disconnect this address?',
  });
  expect(here.asked('DisconnectTailscale')).toEqual([]);

  const elsewhere = instance(status);
  const other = await openPage(elsewhere);
  await other.press('label:Disconnect');
  await other.waitFor('text:Not connected');
  expect(elsewhere.asked('DisconnectTailscale')).toHaveLength(1);
});

test('says that the address in use is closed, though its answer never comes', async () => {
  const server = instance({ ...ON, state: 'connected', origin: PRIVATE });
  const app = await openPage(server, PRIVATE);
  // The connection that carries the answer is what closes.
  for (const method of ['DisconnectTailscale', 'GetTailscaleStatus'])
    server.state.fails.set(method, { error: 'connection closed' });
  app.onDialog(() => 'Disconnect');
  await app.press('label:Disconnect');
  await app.waitFor('text:This address is closed');
  expect(app.shows('text:Could not update the connection')).toBe(false);
  expect(app.shows('text:Connected')).toBe(false);
  expect(app.shows(`text:${PRIVATE}`)).toBe(false);
  // It was not closed after all: the page says what is so.
  server.state.fails.clear();
  await app.waitFor(`text:${PRIVATE}`);
  expect(app.shows('text:This address is closed')).toBe(false);
});

test('does not offer to open the address the page is at', async () => {
  const status = { ...ON, state: 'connected', origin: PRIVATE };
  const here = await openPage(instance(status), PRIVATE);
  await here.waitFor(`text:${PRIVATE}`);
  expect(here.shows('label:Open Hatch there')).toBe(false);
  const elsewhere = await openPage(instance(status));
  await elsewhere.waitFor('label:Open Hatch there');
});

test('a problem without a name is not told in English in another language', async () => {
  const status = { ...ON, state: 'error', message: 'The moon is wrong.' };
  const app = await openPage(instance(status), ORIGIN, 'zh-CN');
  await app.waitFor('text:Tailscale 报告此连接出现问题。');
  expect(app.shows('text:The moon is wrong.')).toBe(false);
});

test('an instance without the program cannot connect', async () => {
  const app = await openPage(instance({ ...OFF, available: false }));
  await app.waitFor('text:Tailscale is not installed');
  expect(app.enabled('label:Connect Tailscale')).toBe(false);
});
