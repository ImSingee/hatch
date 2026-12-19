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
  // Plain HTTP on another device: the apps reach it over HTTPS only.
  await app.clear('label:Instance address');
  await app.type('label:Instance address', 'http://192.168.1.20:3000');
  await app.press('text:Continue');
  await app.waitFor(
    'text:Plain http:// works only for an instance on this device (localhost). Use the https:// address of your instance.',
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
  // `send` resolves once the app is quiet, so the answer was handled.
  await ended(app, `a${attempt}`, 'signed_in');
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
  // The host started that sign-in: it is told to stop polling.
  expect(posts(app, 'signIn.cancel').map((post) => post.data)).toEqual([
    { attemptId: 'a1' },
  ]);
  await app.press('text:Sign in with the browser');
  await app.waitFor('text:Sign-in not available');
  expect(calls(app, 'url.open')).toEqual([]);
  expect(posts(app, 'signIn.cancel')).toHaveLength(1);
});

test('hints at http:// for this device typed without a scheme', async () => {
  const app = await openPicker(
    picker(
      { instances: [], current: null },
      {
        'hatch.host.instances.add': {
          error: { code: 'unreachable', message: '' },
        },
      },
    ),
  );
  await app.type('label:Instance address', 'localhost:3000');
  await app.press('text:Continue');
  await app.waitFor('text:Could not reach the instance');
  expect(calls(app, 'instances.add')[0].data).toEqual({
    origin: 'https://localhost:3000',
  });
  await app.waitFor(
    'text:If it serves plain HTTP on this device, type http://localhost:3000.',
  );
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

test('offers to read the list again when the host could not', async () => {
  let reads = 0;
  const app = await openPicker(
    picker(
      { instances: [], current: null },
      {
        'hatch.host.instances.list': () => {
          if (++reads === 1) throw new Error('The host is busy.');
          return { instances: [{ origin: A, user: AVERY }], current: A };
        },
      },
    ),
  );
  await app.waitFor('text:Try again');
  await app.press('text:Try again');
  await app.waitFor('text:Avery Example');
  expect(app.shows('text:Try again')).toBe(false);
});

test('shows the newest list when an older read answers last', async () => {
  const C = 'https://c.example.test';
  const saved = {
    instances: [
      { origin: A, user: AVERY },
      { origin: B, user: null },
      { origin: C, user: null },
    ] as Saved[],
    current: A,
  };
  let reads = 0;
  let releaseSecond: () => void = () => undefined;
  const app = await openPicker(
    picker(saved, {
      'hatch.host.instances.list': () => {
        const snapshot = { instances: [...saved.instances], current: A };
        // The read after the first removal answers only after the next.
        if (++reads !== 2) return snapshot;
        return new Promise((resolve) => {
          releaseSecond = () => resolve(snapshot);
        });
      },
    }),
  );
  await app.waitFor('text:c.example.test');
  /** Confirms the removal; the step resolves once the app is quiet,
   * which waits for the host's answers. */
  const removeRow = async (label: string) => {
    await app.rightClick(`text:${label}`);
    await app.press('label:Remove');
    await app.waitFor(`text:Remove ${label}?`);
    await app.waitUntil(() => !app.shows('label:Sign in'));
    return { confirmed: app.press('text:Remove') };
  };
  // Removing b reads the list again; that read waits.
  const first = await removeRow('b.example.test');
  await app.waitUntil(() => reads === 2);
  await (
    await removeRow('c.example.test')
  ).confirmed;
  await app.waitUntil(() => !app.shows('text:c.example.test'));
  // The older read, from before the second removal, comes back last.
  releaseSecond();
  await first.confirmed;
  // `send` resolves once the app is quiet: the late answer was handled.
  await ended(app, 'none', 'failed');
  expect(app.shows('text:c.example.test')).toBe(false);
  expect(app.shows('text:b.example.test')).toBe(false);
});

test('keeps the instance it switches to, and its list, usable', async () => {
  let answer: (value: unknown) => void = () => undefined;
  let selects = 0;
  const app = await openPicker(
    picker(
      { instances: [{ origin: A, user: AVERY }], current: A },
      {
        // The first switch waits for the test; later ones answer at once.
        'hatch.host.instances.select': () =>
          ++selects > 1
            ? { selected: true }
            : new Promise((resolve) => {
                answer = resolve;
              }),
      },
    ),
  );
  // The step resolves once the host answered: look while it waits.
  const pressed = app.press('text:a.example.test');
  await app.waitUntil(() => calls(app, 'instances.select').length === 1);
  // Switching to it: it cannot be removed meanwhile.
  const menu = app.rightClick('text:a.example.test');
  await app.waitUntil(() => app.shows('label:Remove'));
  expect(app.enabled('label:Remove')).toBe(false);
  answer({ selected: true });
  await pressed;
  await menu;
  await app.back();
  // A host that keeps the picker shown over the instance: the list works
  // again, and the same instance can be chosen again.
  await app.press('text:a.example.test');
  await app.waitUntil(() => calls(app, 'instances.select').length === 2);
});

test('an instance being removed cannot be chosen', async () => {
  let answer: (value: unknown) => void = () => undefined;
  const app = await openPicker(
    picker(
      {
        instances: [
          { origin: A, user: AVERY },
          { origin: B, user: AVERY },
        ],
        current: A,
      },
      {
        'hatch.host.instances.remove': () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
      },
    ),
  );
  await app.rightClick('text:b.example.test');
  await app.press('label:Remove');
  await app.waitFor('text:Remove b.example.test?');
  // The row's menu has closed: only the dialog's button is left.
  await app.waitUntil(() => app.count('text:Remove') === 1);
  // The step resolves once the host answered: look while it signs out.
  const removed = app.press('text:Remove');
  await app.waitUntil(() => calls(app, 'instances.remove').length === 1);
  await expect(app.press('text:b.example.test')).rejects.toMatchObject({
    code: 'ERR_NSH_TEST_DISABLED',
  });
  answer({ removed: true });
  await removed;
  expect(calls(app, 'instances.select')).toEqual([]);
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
