/**
 * The instance picker of the built-in bundle (`main.tsx`) on a host that
 * plays contract 1.5's picker engine (`instances`): adding an instance
 * the host checks first, signing in through the host's device login with
 * the approval page opened in the browser, every way a sign-in ends,
 * switching to an instance, removing one, a session that ended, and the
 * way to the picker from a signed-out engine.
 */
import { expect, open, test } from 'nsh/test';
import type { App, OpenOptions } from 'nsh/test';

const A = 'https://a.example.test';
const B = 'https://b.example.test';
const AVERY = { id: 'u1', name: 'Avery Example', email: 'avery@example.test' };

type Saved = {
  origin: string;
  user: typeof AVERY | null;
  expired?: boolean;
};

const page = (origin: string, code = 'ABCD-EFGH') =>
  `${origin}/cli/authorize?user_code=${code}`;

/** A host that started this engine as its instance picker. */
function picker(
  saved: { instances: Saved[]; current: string | null },
  handlers: Record<string, unknown> = {},
): OpenOptions['host'] {
  let attempts = 0;
  return {
    handlers: {
      'hatch.host.hello': {
        contract: { min: 1, max: 1 },
        host: { name: 'Hatch for Mac', version: '2.5.0', platform: 'macos' },
        capabilities: ['url.open', 'instances'],
      },
      'hatch.host.session.get': null,
      'hatch.host.session.expired': null,
      'hatch.host.url.open': { opened: true },
      'hatch.host.instances.list': () => ({
        instances: saved.instances,
        current: saved.current,
      }),
      'hatch.host.instances.remove': (data: unknown) => {
        const { origin } = data as { origin: string };
        saved.instances = saved.instances.filter(
          (instance) => instance.origin !== origin,
        );
        return { removed: true };
      },
      'hatch.host.instances.select': { selected: true },
      'hatch.host.signIn.begin': (data: unknown) => {
        const { origin } = data as { origin: string };
        return {
          attemptId: `a${++attempts}`,
          userCode: 'ABCD-EFGH',
          verificationUrl: page(origin),
          expiresAt: Date.now() + 10 * 60_000,
        };
      },
      'hatch.host.signIn.cancel': null,
      ...handlers,
    },
  };
}

const calls = (app: App, name: string) =>
  app.host.calls().filter((call) => call.name === `hatch.host.${name}`);
const posts = (app: App, name: string) =>
  app.host.posts().filter((post) => post.name === `hatch.host.${name}`);

const ended = (app: App, attemptId: string, outcome: string) =>
  app.host.send('hatch.host.signIn.ended', { attemptId, outcome });

async function openPicker(host: OpenOptions['host']): Promise<App> {
  return open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 800,
    host,
  });
}

test('adds the first instance once the host checked it, then signs in through the browser', async () => {
  let checks = 0;
  const saved = { instances: [] as Saved[], current: null };
  const app = await openPicker(
    picker(saved, {
      'hatch.host.instances.add': (data: unknown) => {
        const { origin } = data as { origin: string };
        const check = ++checks;
        if (check === 1) return { error: { code: 'not_hatch', message: '' } };
        if (check === 2)
          return { error: { code: 'unreachable', message: 'No answer.' } };
        saved.instances.push({ origin, user: null });
        return { instance: { origin, user: null } };
      },
    }),
  );
  // Nothing saved yet: the address comes first.
  await app.waitFor('text:Instance address');
  await app.type('label:Instance address', 'not an address');
  await app.press('text:Continue');
  await app.waitFor(
    'text:Enter an address like https://hatch.example.com, without a path.',
  );
  expect(calls(app, 'instances.add')).toEqual([]);

  await app.clear('label:Instance address');
  await app.type('label:Instance address', 'A.example.test');
  await app.press('text:Continue');
  await app.waitFor('text:Not a Hatch instance');
  // The host gets the origin as `instanceOrigin` writes it.
  expect(calls(app, 'instances.add')[0].data).toEqual({ origin: A });
  await app.press('text:Continue');
  await app.waitFor('text:Could not reach the instance');
  await app.press('text:Continue');

  await app.waitFor('text:Sign in with the browser');
  await app.press('text:Sign in with the browser');
  await app.waitFor('text:ABCD-EFGH');
  expect(calls(app, 'signIn.begin')[0].data).toEqual({ origin: A });
  // The approval page opens in the browser at once, and again on request.
  await app.waitUntil(() => calls(app, 'url.open').length === 1);
  expect(calls(app, 'url.open')[0].data).toEqual({
    url: page(A),
    mode: 'browser',
  });
  await app.press('text:Open the approval page again');
  await app.waitUntil(() => calls(app, 'url.open').length === 2);

  await ended(app, 'a1', 'signed_in');
  await app.waitFor('text:Signed in. Opening a.example.test…');
  // Back on the list, the new instance shows.
  await app.back();
  await app.waitFor('text:a.example.test');
});

test('says why a sign-in did not get the user in, and gives up one they leave', async () => {
  const app = await openPicker(
    picker({ instances: [{ origin: A, user: null }], current: null }),
  );
  await app.press('text:a.example.test');
  await app.waitFor('text:Sign in with the browser');

  const outcomes: [string, string][] = [
    ['denied', 'Sign-in declined'],
    ['expired', 'Sign-in expired'],
    ['too_new', 'Update the app'],
    ['too_old', 'Update the instance'],
    // An outcome to come is a failure.
    ['passkey_required', 'Could not sign in'],
  ];
  let attempt = 0;
  for (const [outcome, title] of outcomes) {
    await app.press('text:Sign in with the browser');
    await app.waitFor('text:ABCD-EFGH');
    await ended(app, `a${++attempt}`, outcome);
    await app.waitFor(`text:${title}`);
  }

  // Cancelled here: the host is told, and a late answer changes nothing.
  await app.press('text:Sign in with the browser');
  await app.waitFor('text:Cancel sign-in');
  await app.press('text:Cancel sign-in');
  await app.waitFor('text:Sign-in cancelled');
  expect(posts(app, 'signIn.cancel').at(-1)?.data).toEqual({
    attemptId: `a${++attempt}`,
  });
  await ended(app, `a${attempt}`, 'signed_in');
  await app.wait(50);
  expect(app.shows('text:Signed in. Opening a.example.test…')).toBe(false);

  // Leaving the page gives the request up.
  await app.press('text:Sign in with the browser');
  await app.waitFor('text:Cancel sign-in');
  await app.back();
  await app.waitUntil(() => posts(app, 'signIn.cancel').length === 2);
  expect(posts(app, 'signIn.cancel').at(-1)?.data).toEqual({
    attemptId: `a${++attempt}`,
  });
});

test("opens no sign-in page but the instance's own, and says when one cannot start", async () => {
  let begins = 0;
  const app = await openPicker(
    picker(
      { instances: [{ origin: A, user: null }], current: null },
      {
        'hatch.host.signIn.begin': () =>
          ++begins === 1
            ? {
                attemptId: 'a1',
                userCode: 'ABCD-EFGH',
                verificationUrl: page(B),
                expiresAt: Date.now() + 60_000,
              }
            : { error: { code: 'refused', message: 'Unknown client.' } },
      },
    ),
  );
  await app.press('text:a.example.test');
  await app.press('text:Sign in with the browser');
  await app.waitFor('text:Could not sign in');
  await app.press('text:Sign in with the browser');
  await app.waitFor('text:Sign-in not available');
  expect(calls(app, 'url.open')).toEqual([]);
});

test('switches to an instance signed in, signs in to another, and removes one', async () => {
  const saved = {
    instances: [
      { origin: A, user: AVERY },
      { origin: B, user: null },
    ],
    current: A,
  };
  const app = await openPicker(picker(saved));
  await app.waitFor('text:Avery Example');
  await app.waitFor('text:Current');
  await app.waitFor('text:Not signed in');

  // Not signed in there: the sign-in page, not a switch.
  await app.press('text:b.example.test');
  await app.waitFor('text:Sign in with the browser');
  await app.back();
  expect(calls(app, 'instances.select')).toEqual([]);

  await app.rightClick('text:b.example.test');
  await app.press('label:Remove');
  await app.waitFor('text:Remove b.example.test?');
  await app.waitUntil(() => !app.shows('label:Sign in'));
  await app.press('text:Remove');
  await app.waitUntil(() => !app.shows('text:b.example.test'));
  expect(calls(app, 'instances.remove')[0].data).toEqual({ origin: B });

  await app.press('text:a.example.test');
  await app.waitUntil(() => calls(app, 'instances.select').length === 1);
  expect(calls(app, 'instances.select')[0].data).toEqual({ origin: A });
});

test('asks to sign in again where the session ended', async () => {
  const app = await openPicker(
    picker({
      instances: [{ origin: A, user: null, expired: true }],
      current: A,
    }),
  );
  await app.waitFor('text:Your session ended');
  await app.waitFor('text:Sign in with the browser');
  await app.back();
  await app.waitFor('text:Session ended');
});

test('a signed-out engine that is not the picker offers the way to it', async () => {
  const app = await open('./main.tsx', {
    platform: 'macos',
    width: 1100,
    height: 800,
    host: {
      handlers: {
        'hatch.host.hello': {
          contract: { min: 1, max: 1 },
          host: { name: 'Hatch for Mac', version: '2.5.0', platform: 'macos' },
          // The instance copy: never `instances`.
          capabilities: ['url.open', 'instances.choose'],
        },
        'hatch.host.session.get': null,
        'hatch.host.instances.choose': { opened: true },
      },
    },
  });
  await app.press('text:Choose an instance');
  await app.waitUntil(() => calls(app, 'instances.choose').length === 1);
});
