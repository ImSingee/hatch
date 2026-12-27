/** The users' page of the settings, on an instance stubbed here. */
import { expect, open, test } from 'nsh/test';
import type { App, OpenOptions, StubRequest, StubResponse } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';
const PIXEL =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const DOWN: StubResponse = {
  status: 503,
  body: { code: 'unavailable', message: 'Down.' },
};

type Json = Record<string, unknown>;

function instance() {
  const calls: { method: string; body: Json }[] = [];
  const pictures: string[] = [];
  const state = {
    fails: new Map<string, StubResponse>(),
    /** Methods that do their work, but whose answer is lost. */
    lost: new Set<string>(),
    open: false,
    users: [
      {
        id: 'u1',
        name: 'Avery',
        email: 'avery@example.test',
        createdAt: '2026-03-04T12:00:00.000Z',
      },
      {
        id: 'u2',
        name: 'Robin',
        email: 'robin@example.test',
        emailVerified: true,
        image: '/api/users/u2/avatar?v=01picture',
        createdAt: '2026-05-06T12:00:00.000Z',
      },
      // Not a picture of the instance: nothing is fetched from there.
      {
        id: 'u3',
        name: '',
        email: 'sam@example.test',
        image: 'https://elsewhere.example/sam.png',
      },
    ] as Json[],
  };
  const answer = (method: string, body: Json): Json => {
    switch (method) {
      case 'ListUsers':
        return { users: state.users, currentUserId: 'u1' };
      case 'GetSignupSettings':
        return { settings: { allowSignup: state.open } };
      case 'UpdateSignupSettings':
        state.open = body.allowSignup === true;
        return { settings: { allowSignup: state.open } };
      case 'DeleteUser':
        state.users = state.users.filter((user) => user.id !== body.id);
        return {};
      default:
        return {};
    }
  };
  const network: OpenOptions['network'] = {
    [`POST ${ORIGIN}/*`]: (request: StubRequest): StubResponse => {
      const method = /\.v1\.\w+\/(\w+)$/.exec(request.url)?.[1] ?? '';
      const body = JSON.parse(request.body ?? '{}') as Json;
      calls.push({ method, body });
      const failed = state.fails.get(method);
      if (failed) return failed;
      const answered = { body: answer(method, body) };
      return state.lost.has(method) ? DOWN : answered;
    },
    'GET *': (request: StubRequest) => {
      if (!request.url.includes('avatar') && !request.url.includes('.png'))
        return { status: 404, body: '' };
      pictures.push(request.url);
      return {
        headers: { 'content-type': 'image/png' },
        body: Uint8Array.from(atob(PIXEL), (one) => one.charCodeAt(0)),
      };
    },
  };
  const asked = (method: string) =>
    calls.filter((call) => call.method === method).map((call) => call.body);
  return { state, network, asked, pictures };
}

/** What a screen reader says of the switch. */
const switchedOn = (app: App) => {
  const node = app.accessibility('label:Allow sign-up') as {
    checked?: unknown;
    state?: { checked?: unknown };
  } | null;
  return String(node?.checked ?? node?.state?.checked) === 'true';
};

async function openUsers(server: ReturnType<typeof instance>): Promise<App> {
  const app = await open('./main.tsx', {
    platform: 'android',
    width: 412,
    height: 1600,
    network: server.network,
    host: {
      handlers: {
        'hatch.host.hello': {
          contract: { min: 1, max: 1 },
          host: { name: 'Hatch', version: '2.4.0', platform: 'android' },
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
  await app.waitFor('label:Me');
  await app.host.send('hatch.host.link.open', { path: '/settings/users' });
  await app.waitFor('text:Allow sign-up');
  return app;
}

test('opens sign-up, and puts the switch back when the instance refuses', async () => {
  const server = instance();
  const app = await openUsers(server);
  await app.press('label:Allow sign-up');
  await app.waitUntil(() => server.state.open);
  await app.waitUntil(() => app.enabled('label:Allow sign-up'));
  expect(server.asked('UpdateSignupSettings')).toEqual([{ allowSignup: true }]);
  expect(switchedOn(app)).toBe(true);
  server.state.fails.set('UpdateSignupSettings', DOWN);
  await app.press('label:Allow sign-up');
  await app.waitFor('text:Could not change sign-up');
  await app.waitUntil(() => app.enabled('label:Allow sign-up'));
  expect(switchedOn(app)).toBe(true);
});

test('shows sign-up open when it is, though the answer was lost', async () => {
  const server = instance();
  const app = await openUsers(server);
  server.state.lost.add('UpdateSignupSettings');
  await app.press('label:Allow sign-up');
  await app.waitFor('text:Could not change sign-up');
  await app.waitUntil(() => app.enabled('label:Allow sign-up'));
  expect(server.state.open).toBe(true);
  expect(switchedOn(app)).toBe(true);
});

test("deletes another's account once that is confirmed, never one's own", async () => {
  const server = instance();
  const app = await openUsers(server);
  expect(app.shows('text:You')).toBe(true);
  expect(app.shows('label:Delete avery@example.test')).toBe(false);
  app.onDialog(() => 'Cancel');
  await app.press('label:Delete robin@example.test');
  expect(app.dialogs()[0]).toMatchObject({ title: 'Delete Robin?' });
  expect(server.asked('DeleteUser')).toEqual([]);
  app.onDialog(() => 'Delete user');
  await app.press('label:Delete robin@example.test');
  await app.waitFor('text:User deleted');
  expect(server.asked('DeleteUser')).toEqual([{ id: 'u2' }]);
  await app.waitUntil(() => !app.shows('text:Robin'));
});

test('one that was deleted elsewhere leaves the list with the failure', async () => {
  const server = instance();
  const app = await openUsers(server);
  server.state.users = server.state.users.slice(0, 1);
  server.state.fails.set('DeleteUser', {
    status: 404,
    body: { code: 'not_found', message: 'No.' },
  });
  app.onDialog(() => 'Delete user');
  await app.press('label:Delete sam@example.test');
  await app.waitFor('text:Could not delete the user');
  await app.waitUntil(() => !app.shows('text:sam@example.test'));
});

test('shows only pictures the instance has', async () => {
  const server = instance();
  const app = await openUsers(server);
  await app.waitUntil(() =>
    server.pictures.some((url) => url.includes('/u2/')),
  );
  expect(server.pictures.filter((url) => !url.includes('/u1/'))).toEqual([
    `${ORIGIN}/api/users/u2/avatar?v=01picture&size=64`,
  ]);
});
