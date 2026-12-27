/**
 * The account page of the settings (`main.tsx`) on a host that plays the
 * contract and an instance stubbed here: the user's picture and name, which Me
 * shows too, the homepage, how long Apps left keep running, the password,
 * passkeys, API keys and sessions. Each part reads, saves and fails on its
 * own; what the user typed outlives a failure and a read; a new key's value
 * shows once and only the page's own button closes it.
 */
import { expect, open, test } from 'nsh/test';
import type { App, OpenOptions, StubRequest, StubResponse } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';
const DAY_MS = 86_400_000;
const daysFromNow = (days: number) =>
  new Date(Date.now() + days * DAY_MS).toISOString();
const PIXEL =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

type Json = Record<string, unknown>;

const refusal = (connect: string, code: string): StubResponse => ({
  status: 409,
  body: {
    code: connect,
    message: 'Refused.',
    details: [{ type: 'hatch.platform.v1.PublicError', debug: { code } }],
  },
});

function instance() {
  const calls: { method: string; body: Json }[] = [];
  const state = {
    fails: new Map<string, StubResponse>(),
    slow: new Map<string, number>(),
    /** Calls that get no answer before the test lets them. */
    held: new Map<string, Promise<void>>(),
    name: 'Avery Example',
    picture: null as string | null,
    minutes: 60,
    homepage: { target: { page: 'dashboard' }, available: true } as Json,
    password: 'old-words-here',
    passkeys: [
      { id: 'p1', name: 'Laptop', createdAt: daysFromNow(-90) },
      { id: 'p2', authenticator: 'iCloud Keychain' },
    ] as Json[],
    keys: [
      {
        id: 'k1',
        name: 'Laptop CLI',
        start: 'hatch_ab',
        createdAt: '2026-03-04T12:00:00.000Z',
      },
      {
        id: 'k2',
        name: 'Old script',
        start: 'hatch_cd',
        expiresAt: daysFromNow(-2),
      },
      {
        id: 'k3',
        name: 'Nightly',
        start: 'hatch_ef',
        expiresAt: daysFromNow(3),
      },
    ] as Json[],
    sessions: [
      {
        id: 's2',
        updatedAt: daysFromNow(-1),
        userAgent:
          'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0',
      },
      {
        id: 's1',
        updatedAt: daysFromNow(-3),
        userAgent: 'hatch-android/2.4.0',
        current: true,
      },
    ] as Json[],
  };
  const answer = (method: string, body: Json): Json | StubResponse => {
    switch (method) {
      case 'GetStatus':
        return {
          session: {
            user: { id: 'u1', name: state.name, email: 'avery@example.test' },
          },
        };
      case 'SetName':
        state.name = String(body.name);
        return { name: state.name };
      case 'SetAvatar':
        state.picture = '/api/users/u1/avatar?v=01new';
        return { avatar: { path: state.picture } };
      case 'ClearAvatar':
        state.picture = null;
        return { avatar: {} };
      case 'GetAvatar':
        return { avatar: state.picture ? { path: state.picture } : {} };
      case 'GetHomepage':
        return {
          homepage: state.homepage,
          apps: [{ id: 'a1', name: 'Garden desk' }],
        };
      case 'SetHomepage':
        state.homepage = { target: body.target, available: true };
        return { homepage: state.homepage };
      case 'GetApp':
        return {
          resource: {
            view: {
              manifest: {
                app: { routes: [{ path: '/beds', description: 'Beds' }] },
              },
            },
          },
        };
      case 'GetDeskPreferences':
        return { preferences: { backgroundAppMinutes: state.minutes } };
      case 'UpdateDeskPreferences':
        state.minutes = Number(body.backgroundAppMinutes);
        return { preferences: { backgroundAppMinutes: state.minutes } };
      case 'ChangePassword':
        if (body.currentPassword !== state.password)
          return refusal('failed_precondition', 'PASSWORD_INCORRECT');
        state.sessions = state.sessions.filter((one) => one.current);
        return { signedOutSessions: 1 };
      case 'ListPasskeys':
        return { passkeys: state.passkeys };
      case 'RenamePasskey':
        state.passkeys = state.passkeys.map((one) =>
          one.id === body.passkeyId ? { ...one, name: body.name } : one,
        );
        return {};
      case 'DeletePasskey':
        state.passkeys = state.passkeys.filter(
          (one) => one.id !== body.passkeyId,
        );
        return {};
      case 'ListApiKeys':
        return { apiKeys: state.keys };
      case 'CreateApiKey': {
        const apiKey = {
          id: 'k9',
          name: body.name,
          start: 'hatch_zz',
          expiresAt: '2036-01-02T12:00:00.000Z',
        };
        state.keys = [apiKey, ...state.keys];
        return { apiKey, key: 'hatch_zz-the-whole-value' };
      }
      case 'RevokeApiKey':
        state.keys = state.keys.filter((one) => one.id !== body.apiKeyId);
        return {};
      case 'ListLoginSessions':
        return { sessions: state.sessions };
      case 'RevokeLoginSession':
        state.sessions = state.sessions.filter(
          (one) => one.id !== body.sessionId,
        );
        return {};
      case 'ListDashboards':
        return { dashboards: [{ id: 'd1', name: 'Greenhouse' }] };
      case 'ListApps':
        return { resources: [] };
      case 'ListPins':
        return { appPins: [] };
      default:
        return {};
    }
  };
  const network: OpenOptions['network'] = {
    [`POST ${ORIGIN}/*`]: async (
      request: StubRequest,
    ): Promise<StubResponse> => {
      const method = /\.v1\.\w+\/(\w+)$/.exec(request.url)?.[1] ?? '';
      const body = JSON.parse(request.body ?? '{}') as Json;
      calls.push({ method, body });
      await state.held.get(method);
      const delay = state.slow.get(method);
      const failure = state.fails.get(method);
      if (failure) return { ...failure, delay };
      const said = answer(method, body);
      return typeof (said as StubResponse).status === 'number'
        ? { ...(said as StubResponse), delay }
        : { body: said as StubResponse['body'], delay };
    },
    [`GET ${ORIGIN}/api/users/*`]: () =>
      state.fails.get('picture') ?? {
        headers: { 'content-type': 'image/png' },
        body: Uint8Array.from(atob(PIXEL), (one) => one.charCodeAt(0)),
      },
    [`GET ${ORIGIN}/*`]: { status: 404, body: '' },
  };
  const asked = (method: string) =>
    calls.filter((call) => call.method === method).map((call) => call.body);
  /** Leaves `method` without an answer until what it returns is called. */
  const hold = (method: string) => {
    let answerNow = () => undefined as void;
    state.held.set(
      method,
      new Promise((resolve) => {
        answerNow = resolve;
      }),
    );
    return () => answerNow();
  };
  return { state, network, asked, hold };
}

/** What a reverse proxy says of an instance that did not answer it. */
const PROXY: StubResponse = { status: 502, body: '<h1>Bad gateway</h1>' };
const DOWN: StubResponse = {
  status: 503,
  body: { code: 'unavailable', message: 'Down.' },
};

const host = (
  capabilities: readonly string[] = [],
): NonNullable<OpenOptions['host']> => ({
  handlers: {
    'hatch.host.hello': {
      contract: { min: 1, max: 1 },
      host: { name: 'Hatch', version: '2.4.0', platform: 'android' },
      capabilities: ['url.open', 'links', 'commands', ...capabilities],
    },
    'hatch.host.session.get': {
      origin: ORIGIN,
      token: 't0k3n',
      user: { id: 'u1', name: 'Avery', email: null },
    },
    'hatch.host.url.open': { opened: true },
  },
});

async function openAccount(
  server: ReturnType<typeof instance>,
  options: OpenOptions = {},
): Promise<App> {
  const app = await open('./main.tsx', {
    platform: 'android',
    width: 412,
    height: 4000,
    network: server.network,
    host: host(),
    ...options,
  });
  await app.waitFor('label:Me');
  await app.host.send('hatch.host.link.open', { path: '/settings/account' });
  await app.waitFor('text:Active sessions');
  return app;
}

/** The same page in a browser, as the instance serves it. */
async function openInBrowser(
  server: ReturnType<typeof instance>,
): Promise<App> {
  const base = host();
  const app = await open('./dev/web-page.tsx', {
    platform: 'web',
    width: 1100,
    height: 4000,
    network: server.network,
    host: {
      params: { address: `${ORIGIN}/settings/account` },
      handlers: {
        ...base.handlers,
        'hatch.host.hello': {
          contract: { min: 1, max: 1 },
          host: { name: 'Hatch', version: '1.0.0', platform: 'web' },
          capabilities: ['url.open'],
        },
        'hatch.host.session.get': {
          origin: ORIGIN,
          token: null,
          user: { id: 'u1', name: 'Avery', email: null },
        },
        'hatch.host.session.expired': null,
      },
    },
  });
  await app.waitFor('text:Active sessions');
  return app;
}

test('saves a name, which Me shows too', async () => {
  const server = instance();
  const app = await openAccount(server);
  await app.waitUntil(() => app.texts('label:Nickname')[0] !== 'Avery');
  expect(app.enabled('label:Save nickname')).toBe(false);
  await app.clear('label:Nickname');
  await app.type('label:Nickname', '  ');
  await app.waitFor('text:Enter a nickname');
  expect(app.enabled('label:Save nickname')).toBe(false);
  await app.clear('label:Nickname');
  await app.type('label:Nickname', 'Ash');
  await app.press('label:Save nickname');
  await app.waitFor('text:Saved');
  expect(server.asked('SetName')).toEqual([{ name: 'Ash' }]);
  await app.back();
  await app.waitFor('text:Ash');
});

test('keeps what was typed when it could not be saved', async () => {
  const server = instance();
  server.state.fails.set('UpdateDeskPreferences', DOWN);
  const app = await openAccount(server);
  await app.waitFor('label:Keep running for');
  await app.clear('label:Keep running for');
  await app.waitFor('text:/whole number of minutes from 1 to 1440/');
  await app.type('label:Keep running for', '90');
  await app.press('label:Save time');
  await app.waitFor('text:/The instance did not answer/');
  expect(app.enabled('label:Save time')).toBe(true);
  server.state.fails.clear();
  await app.press('label:Save time');
  await app.waitFor('text:Saved');
  expect(app.shows('text:/The instance did not answer/')).toBe(false);
  expect(server.asked('UpdateDeskPreferences').at(-1)).toEqual({
    backgroundAppMinutes: 90,
  });
});

test('uploads a picture and removes it', async () => {
  const server = instance();
  const app = await openAccount(server);
  app.onPick(() => [
    {
      name: 'me.png',
      type: 'image/png',
      data: Uint8Array.from(atob(PIXEL), (one) => one.charCodeAt(0)),
    },
  ]);
  await app.press('text:Upload a picture');
  await app.waitFor('text:Replace the picture');
  expect(server.asked('SetAvatar')).toHaveLength(1);
  await app.press('text:Remove');
  await app.waitFor('text:Upload a picture');
  expect(server.asked('ClearAvatar')).toHaveLength(1);
});

// The name and email come with the one, the picture with the other.
for (const method of ['GetStatus', 'GetAvatar'])
  test(`says that ${method} failed, and reads the profile again`, async () => {
    const server = instance();
    server.state.picture = '/api/users/u1/avatar?v=01old';
    server.state.fails.set(method, DOWN);
    const app = await openAccount(server);
    await app.waitFor('text:Could not load your profile');
    await app.type('label:Nickname', ' the second');
    server.state.fails.clear();
    await app.press('text:Try again');
    await app.waitUntil(() => !app.shows('text:Could not load your profile'));
    await app.waitFor('text:Replace the picture');
    expect(app.value('label:Nickname')).toContain('the second');
  });

test('says so when the picture is none the instance takes', async () => {
  const server = instance();
  server.state.fails.set('SetAvatar', {
    status: 400,
    body: { code: 'invalid_argument', message: 'No.' },
  });
  const app = await openAccount(server);
  app.onPick(() => [
    { name: 'me.png', type: 'image/png', data: new Uint8Array([1, 2]) },
  ]);
  await app.press('text:Upload a picture');
  await app.waitFor('text:Could not change the picture');
});

test('keeps a stored picture that could not be read back yet', async () => {
  const server = instance();
  const app = await openAccount(server);
  app.onPick(() => [
    { name: 'me.png', type: 'image/png', data: new Uint8Array([1, 2]) },
  ]);
  server.state.fails.set('picture', DOWN);
  await app.press('text:Upload a picture');
  await app.waitUntil(() => server.asked('GetAvatar').length > 1);
  await app.waitUntil(() => app.enabled('label:Upload a picture'));
  expect(app.shows('text:Could not change the picture')).toBe(false);
  server.state.fails.clear();
  await app.setLifecycle('background');
  await app.setLifecycle('active');
  await app.waitFor('text:Replace the picture');
});

test("makes a page of an App the homepage, with the App's own suggestions", async () => {
  const server = instance();
  const app = await openAccount(server);
  await app.press('label:/^Open Hatch to/');
  await app.press('text:Garden desk');
  await app.waitFor('label:/^Pages the App names/');
  for (const key of '/set') {
    await app.type('label:Page of the App', key);
    expect(app.shows('label:/^Pages the App names/')).toBe(true);
  }
  expect(server.asked('GetApp')).toHaveLength(1);
  await app.press('label:/^Pages the App names/');
  await app.press('text:/beds');
  await app.press('label:Save homepage');
  await app.waitFor('text:Saved');
  expect(server.asked('SetHomepage')).toEqual([
    { target: { app: { appId: 'a1', entryHash: '/beds' } } },
  ]);
});

test('names a saved homepage that is gone, and takes another', async () => {
  const server = instance();
  server.state.homepage = { target: { dashboardId: 'gone' } };
  const app = await openAccount(server);
  await app.waitFor('text:Your saved homepage is unavailable');
  await app.waitFor('text:Previously chosen homepage (unavailable)');
  expect(app.enabled('label:Save homepage')).toBe(false);
  await app.press('label:/^Open Hatch to/');
  await app.press('text:Greenhouse');
  await app.press('label:Save homepage');
  await app.waitUntil(
    () => !app.shows('text:Your saved homepage is unavailable'),
  );
  expect(server.asked('SetHomepage')).toEqual([
    { target: { dashboardId: 'd1' } },
  ]);
});

test('changes the password, and shows who that signed out', async () => {
  const server = instance();
  const app = await openAccount(server);
  await app.waitFor('text:Firefox on Linux');
  await app.press('text:Change password');
  await app.waitFor('label:Current password');
  await app.type('label:Current password', 'wrong-words');
  await app.type('label:New password', 'short');
  await app.type('label:New password again', 'shorter');
  const submit = () => app.submit('label:New password again');
  await submit();
  await app.waitFor('text:Use at least 8 characters');
  await app.waitFor('text:The passwords do not match');
  expect(server.asked('ChangePassword')).toEqual([]);
  for (const field of ['New password', 'New password again']) {
    await app.clear(`label:${field}`);
    await app.type(`label:${field}`, 'new-words-here');
  }
  await submit();
  await app.waitFor('text:That is not your current password.');
  await app.clear('label:Current password');
  await app.type('label:Current password', server.state.password);
  // Closed meanwhile, its answer would act on the one opened next.
  const answerNow = server.hold('ChangePassword');
  await submit();
  await app.back();
  expect(app.shows('label:Current password')).toBe(true);
  answerNow();
  await app.waitFor('text:Password changed');
  await app.waitUntil(() => !app.shows('text:Firefox on Linux'));
});

test('opens the browser to add a passkey, and reads them again after', async () => {
  const server = instance();
  const app = await openAccount(server);
  await app.waitFor('text:iCloud Keychain');
  await app.press('text:Add passkey');
  await app.waitUntil(() =>
    app.host.calls().some((call) => call.name === 'hatch.host.url.open'),
  );
  const [opened] = app.host
    .calls()
    .filter((call) => call.name === 'hatch.host.url.open');
  expect(opened.data).toMatchObject({ url: `${ORIGIN}/passkeys/add` });
  await app.setLifecycle('background');
  server.state.passkeys.push({ id: 'p3', name: 'Phone' });
  await app.setLifecycle('active');
  await app.waitFor('text:Phone');
});

test('reads again what changed elsewhere when the user is back', async () => {
  const server = instance();
  const app = await openAccount(server);
  await app.waitFor('text:Laptop CLI');
  await app.waitFor('text:Firefox on Linux');
  await app.clear('label:Keep running for');
  await app.type('label:Keep running for', '90');
  await app.setLifecycle('background');
  server.state.keys = [{ id: 'k8', name: 'From the CLI', start: 'hatch_gh' }];
  server.state.sessions = server.state.sessions.filter((one) => one.current);
  server.state.homepage = { target: { page: 'agent' }, available: true };
  server.state.minutes = 5;
  await app.setLifecycle('active');
  await app.waitFor('text:From the CLI');
  await app.waitUntil(() => !app.shows('text:Firefox on Linux'));
  await app.waitUntil(() => !app.shows('text:Default dashboard'));
  // What they typed is still theirs.
  expect(app.value('label:Keep running for')).toBe('90');
});

test('adds a passkey in a tab of its own, so nothing typed is lost', async () => {
  const server = instance();
  const app = await openInBrowser(server);
  await app.clear('label:Nickname');
  await app.type('label:Nickname', 'Ash');
  await app.press('text:Add passkey');
  await app.waitUntil(() =>
    app.host.posts().some((post) => post.name === 'hatch.host.url.open'),
  );
  const opened = app.host
    .posts()
    .filter((post) => post.name === 'hatch.host.url.open')
    .at(-1);
  expect(opened?.data).toEqual({
    url: `${ORIGIN}/passkeys/add`,
    target: '_blank',
  });
  expect(app.value('label:Nickname')).toBe('Ash');
});

test('renames a passkey and deletes one', async () => {
  const server = instance();
  const app = await openAccount(server);
  await app.press('label:Rename iCloud Keychain');
  await app.waitFor('label:Name');
  await app.clear('label:Name');
  await app.type('label:Name', 'Everywhere');
  const answerNow = server.hold('RenamePasskey');
  await app.press('role:button >> text:Rename passkey');
  await app.back();
  expect(app.shows('label:Name')).toBe(true);
  answerNow();
  await app.waitFor('text:Everywhere');
  // The dialog lies over the page until it is out of sight.
  await app.waitUntil(() => !app.shows('role:dialog'));
  expect(server.asked('RenamePasskey')).toEqual([
    { passkeyId: 'p2', name: 'Everywhere' },
  ]);
  app.onDialog(() => 'Delete passkey');
  await app.press('label:Delete Laptop');
  await app.waitUntil(() => !app.shows('text:Laptop'));
  expect(server.asked('DeletePasskey')).toEqual([{ passkeyId: 'p1' }]);
});

test("shows a new key's value once, which only Done closes", async () => {
  const server = instance();
  server.state.slow.set('CreateApiKey', 200);
  const app = await openAccount(server);
  await app.waitFor('text:Expired');
  await app.waitFor('text:Expires soon');
  await app.waitFor('text:/hatch_ab.*Created Mar 4, 2026/');
  await app.press('text:Create API key');
  await app.waitFor('label:Name');
  await app.type('label:Name', 'Robot');
  await app.press('text:Create key');
  await app.back();
  await app.waitFor('text:hatch_zz-the-whole-value');
  await app.waitFor('text:Robot');
  await app.waitFor('text:Expires Jan 2, 2036');
  expect(server.asked('CreateApiKey')).toEqual([
    { name: 'Robot', expiresInSeconds: 30 * 86_400 },
  ]);
  await app.back();
  expect(app.shows('text:hatch_zz-the-whole-value')).toBe(true);
  await app.press('text:I have saved it');
  await app.waitUntil(() => !app.shows('text:hatch_zz-the-whole-value'));
  await app.waitFor('text:Robot');
  await app.press('text:Create API key');
  await app.waitFor('label:Name');
  expect(app.shows('text:hatch_zz-the-whole-value')).toBe(false);
});

test('gives a new key the focus on Copy in a browser', async () => {
  const server = instance();
  const app = await openInBrowser(server);
  await app.press('text:Create API key');
  await app.waitFor('label:Name');
  await app.type('label:Name', 'Robot');
  await app.press('text:Create key');
  await app.waitFor('text:hatch_zz-the-whole-value');
  await app.keyboard.press('enter');
  await app.waitFor('text:API key copied');
  expect(
    app.host
      .posts()
      .filter((post) => post.name === 'hatch.host.url.open')
      .at(-1)?.data,
  ).toEqual({ copied: 'hatch_zz-the-whole-value' });
});

test('copies a new key through the app, where it can', async () => {
  for (const [capabilities, copied, said] of [
    [['clipboard.write'], true, 'text:API key copied'],
    [['clipboard.write'], false, 'text:/^Could not copy the key/'],
    [[], false, null],
  ] as const) {
    const server = instance();
    const on = host(capabilities);
    const app = await openAccount(server, {
      host: {
        handlers: {
          ...on.handlers,
          'hatch.host.clipboard.write': { copied },
        },
      },
    });
    await app.press('text:Create API key');
    await app.waitFor('label:Name');
    await app.type('label:Name', 'Robot');
    await app.press('text:Create key');
    await app.waitFor('text:hatch_zz-the-whole-value');
    expect(app.shows('text:Copy key')).toBe(said !== null);
    if (said === null) continue;
    await app.press('text:Copy key');
    await app.waitFor(said);
    expect(
      app.host
        .calls()
        .filter((call) => call.name === 'hatch.host.clipboard.write')
        .map((call) => call.data),
    ).toEqual([{ text: 'hatch_zz-the-whole-value' }]);
  }
});

test('says that a key may be there when nothing confirmed it', async () => {
  for (const failure of [DOWN, PROXY]) {
    const server = instance();
    server.state.fails.set('CreateApiKey', failure);
    const app = await openAccount(server);
    await app.waitFor('text:Laptop CLI');
    const reads = server.asked('ListApiKeys').length;
    await app.press('text:Create API key');
    await app.waitFor('label:Name');
    await app.type('label:Name', 'Robot');
    await app.press('text:Create key');
    await app.waitFor('text:/did not confirm the key/');
    await app.waitUntil(() => server.asked('ListApiKeys').length > reads);
  }
});

test('revokes a key and signs another session out, not this one', async () => {
  const server = instance();
  const app = await openAccount(server);
  app.onDialog(() => 'Revoke key');
  await app.press('label:Revoke Laptop CLI');
  await app.waitUntil(() => !app.shows('text:Laptop CLI'));
  expect(server.asked('RevokeApiKey')).toEqual([{ apiKeyId: 'k1' }]);
  expect(app.texts('text:/^(hatch-android.*|Firefox on Linux)$/')).toEqual([
    'hatch-android/2.4.0',
    'Firefox on Linux',
  ]);
  expect(app.shows('label:/^Sign out hatch-android/')).toBe(false);
  app.onDialog(() => 'Sign out session');
  await app.press('label:/^Sign out Firefox on Linux/');
  await app.waitUntil(() => !app.shows('text:Firefox on Linux'));
  expect(server.asked('RevokeLoginSession')).toEqual([{ sessionId: 's2' }]);
});

test('offers one part again when only that could not be read', async () => {
  const server = instance();
  server.state.fails.set('ListPasskeys', DOWN);
  const app = await openAccount(server);
  await app.waitFor('text:Could not load your passkeys');
  await app.waitFor('text:Laptop CLI');
  server.state.fails.clear();
  await app.press('label:/Could not load your passkeys, Try again|Try again/');
  await app.waitFor('text:iCloud Keychain');
});
