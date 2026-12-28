import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { answerWebUi, nshFilesIfChosen, serveWebUiFile } from './web-ui';

const env = vi.hoisted(() => ({ webUi: 'react' as 'react' | 'nsh' }));
vi.mock('~/env', async (load) => ({
  ...(await load<typeof import('~/env')>()),
  getPlatformEnv: () => env,
}));

const account = vi.hoisted(() => ({
  userId: null as string | null,
  homepage: '/dashboard',
  fails: false,
  renewed: false,
}));
vi.mock('~auth/server', () => ({
  auth: {
    api: {
      getSession: async (asked: { query?: { disableRefresh?: boolean } }) => {
        account.renewed ||= !asked.query?.disableRefresh;
        return account.userId ? { user: { id: account.userId } } : null;
      },
    },
  },
}));
vi.mock('./homepage-store', () => ({
  homepageState: async (userId: string) => {
    if (account.fails) throw new Error('no database');
    return { path: userId === account.userId ? account.homepage : '' };
  },
}));

const ORIGIN = 'https://hatch.test';
const NSH = `<html>NSH<script type="application/json" id="nsh-app">${JSON.stringify(
  {
    wasm: '/f/nsh.wasm',
    code: '/f/app.js',
    runtime: '/f/nsh.js',
    host: '/f/host.js',
    chunks: { 'Desk.js': '/f/app.1.js', 'Button.js': '/f/app.2.js' },
    entryChunks: ['Button.js'],
  },
)}</script></html>`;
let dir: string;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'web-ui-'));
  await fs.mkdir(path.join(dir, 'web/files/facades'), { recursive: true });
  await fs.writeFile(path.join(dir, 'web/index.html'), NSH);
  await fs.writeFile(path.join(dir, 'web/files/facades/a.0123456789.js'), '1');
  await fs.writeFile(path.join(dir, 'web/files/a~b.0123456789.wasm'), '2');
  await fs.writeFile(path.join(dir, 'secret.txt'), 'secret');
  vi.stubEnv('HATCH_PLATFORM_UI_DIR', dir);
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await fs.rm(dir, { recursive: true, force: true });
});
beforeEach(() => {
  env.webUi = 'react';
  Object.assign(account, {
    userId: null,
    homepage: '/dashboard',
    fails: false,
  });
});

function ask(address: string, headers: Record<string, string> = {}) {
  return answerWebUi(new Request(`${ORIGIN}${address}`, { headers }));
}
/** Which UI answers; `null` from `answerWebUi` is React or a route. */
async function shown(address: string, headers?: Record<string, string>) {
  const answer = await ask(address, headers);
  return answer ? await answer.text() : 'as before';
}
const chose = (ui: string) => ({ cookie: `a=1; hatch_web_ui=${ui}; b=2` });

describe('which web UI answers a page', () => {
  it.each([
    '/',
    '/dashboard',
    '/dashboard/default',
    '/apps',
    '/app/notes',
    '/app/notes/tasks',
    '/app/notes/tasks/sync',
    '/app/notes/tasks/runs?task=sync',
    '/app/notes/tasks/runs/0199-ab',
    '/agent',
    '/agent?prompt=hello&appId=a1',
    '/agent/0199-ab',
    '/notifications',
    '/notifications/log/0199-ab',
    '/settings',
    '/settings/backends',
    '/settings/builder',
    '/settings/agent-runner',
    '/settings/about',
    '/settings/account',
    '/settings/appearance',
    '/executions',
    '/settings/providers',
    '/settings/tailscale',
    '/settings/users',
    '/app/notes/manage',
    '/APP/notes/Manage/',
  ])('%s: the browser’s choice, else the instance’s', async (address) => {
    expect(await shown(address)).toBe('as before');
    expect(await shown(address, chose('nsh'))).toBe(NSH);
    expect(await shown(address, chose('other'))).toBe('as before');
    env.webUi = 'nsh';
    expect(await shown(address)).toBe(NSH);
    expect(await shown(address, chose('react'))).toBe('as before');
  });

  it.each([
    '/settings/notifications',
    '/app/notes/tasks/sync/x',
    '/executions/x',
    '/no-such-page',
    '/login',
    '/login?redirect=%2F',
    '/cli/authorize?user_code=1',
    '/passkeys/add',
    '/mobile/widget/a/b',
    '/s/notes',
    '/app/notes/embed',
    '/app/notes/embed/',
    `/agent?prompt=${'x'.repeat(4096)}`,
    '/api/theme/native',
    '/api/platform-ui/none.js',
    '/.well-known/webauthn',
  ])('%s: never the NSH UI', async (address) => {
    env.webUi = 'nsh';
    expect(await shown(address, chose('nsh'))).toBe('as before');
  });

  it('leads from `/` to the homepage of who is signed in, as React does', async () => {
    const leads = async (address: string, headers = chose('nsh')) => {
      const answer = await ask(address, headers);
      return answer?.status === 302 ? answer.headers.get('location') : null;
    };
    // Signed out: the page itself leads to the sign-in.
    expect(await leads('/')).toBeNull();
    expect(await shown('/', chose('nsh'))).toBe(NSH);

    account.userId = 'u1';
    // An App's page, and one that is React's.
    for (const homepage of [
      '/dashboard',
      '/app/garden#/beds',
      '/passkeys/add',
    ]) {
      account.homepage = homepage;
      expect(await leads('/')).toBe(homepage);
    }
    expect((await ask('/', chose('nsh')))?.headers.get('cache-control')).toBe(
      'no-store',
    );
    // Any other address is where the user wants to go; React has its own way.
    expect(await leads('/dashboard')).toBeNull();
    expect(await leads('/', chose('react'))).toBeNull();
    expect(await leads('/?web-ui=nsh', chose('react'))).toBe('/');

    // The browser would not hear of a session renewed here.
    expect(account.renewed).toBe(false);

    account.fails = true;
    vi.spyOn(console, 'warn').mockImplementationOnce(() => {});
    expect(await shown('/', chose('nsh'))).toBe(NSH);
  });

  it('answers a frame, a script’s request and a form with React’s side', async () => {
    env.webUi = 'nsh';
    expect(await shown('/', { 'sec-fetch-dest': 'document' })).toBe(NSH);
    for (const destination of ['iframe', 'empty', 'image'])
      expect(await shown('/', { 'sec-fetch-dest': destination })).toBe(
        'as before',
      );
    expect(
      await answerWebUi(new Request(`${ORIGIN}/`, { method: 'POST' })),
    ).toBeNull();
  });

  it('keeps the choice an address names and leads on without it', async () => {
    const answers = [
      ['/?web-ui=nsh', '/', 'hatch_web_ui=nsh;', 'Max-Age=31536000'],
      [
        '/agent/1?a=x%20y&web-ui=react&b',
        '/agent/1?a=x%20y&b',
        'hatch_web_ui=react;',
        'Max-Age=31536000',
      ],
      ['/settings?web-ui=default', '/settings', 'hatch_web_ui=;', 'Max-Age=0'],
      ['//evil.test/?web-ui=nsh', '/evil.test/', 'hatch_web_ui=nsh;', 'Path=/'],
    ];
    for (const [address, location, cookie, attribute] of answers) {
      const answer = await ask(address, chose('react'));
      expect(answer?.status).toBe(302);
      expect(answer?.headers.get('location')).toBe(location);
      expect(answer?.headers.get('set-cookie')).toContain(cookie);
      expect(answer?.headers.get('set-cookie')).toContain(attribute);
      expect(answer?.headers.get('cache-control')).toBe('no-store');
    }
    expect(await ask('/?web-ui=other')).toBeNull();
    expect(await ask('/api/theme/native?web-ui=nsh')).toBeNull();
    expect(await ask('/login?web-ui=nsh')).toBeNull();
  });

  it('keeps a choice only when the user went to the address', async () => {
    const address = '/dashboard?web-ui=nsh';
    const kept = async (site?: string, destination?: string) => {
      const answer = await ask(address, {
        ...(site ? { 'sec-fetch-site': site } : {}),
        ...(destination ? { 'sec-fetch-dest': destination } : {}),
      });
      return answer?.headers.has('set-cookie') ?? false;
    };
    // Typed, followed on the instance, and over plain HTTP, where a browser
    // says nothing.
    expect(await kept('none', 'document')).toBe(true);
    expect(await kept('same-origin', 'document')).toBe(true);
    expect(await kept()).toBe(true);
    // Led there by another site, or asked for by a page.
    expect(await kept('cross-site', 'document')).toBe(false);
    expect(await kept('same-origin', 'image')).toBe(false);
    expect(await kept('same-origin', 'empty')).toBe(false);
    expect(await kept('same-origin', 'iframe')).toBe(false);
    // Another site's link does not leave it in the address either, where a
    // reload would be the user's own.
    const led = await ask(address, {
      'sec-fetch-site': 'cross-site',
      'sec-fetch-dest': 'document',
    });
    expect(led?.headers.get('location')).toBe('/dashboard');
  });

  it('is React’s where the NSH UI is not built', async () => {
    env.webUi = 'nsh';
    const settings = new Request(`${ORIGIN}/settings`);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubEnv('HATCH_PLATFORM_UI_DIR', path.join(dir, 'none'));
    try {
      expect(await ask('/')).toBeNull();
      expect(await nshFilesIfChosen(settings)).toBeNull();
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      vi.stubEnv('HATCH_PLATFORM_UI_DIR', dir);
      warn.mockRestore();
    }
    // Without the screens, which load as they are shown.
    expect(await nshFilesIfChosen(settings)).toEqual([
      '/f/nsh.wasm',
      '/f/app.js',
      '/f/nsh.js',
      '/f/host.js',
      '/f/app.2.js',
    ]);
  });
});

it('serves only the files of the build', async () => {
  for (const name of ['facades/a.0123456789.js', 'a~b.0123456789.wasm']) {
    const file = await serveWebUiFile(name, null);
    expect(file.status).toBe(200);
    expect(file.headers.get('cache-control')).toContain('immutable');
  }
  for (const name of [
    '',
    'none.0123456789.js',
    'facades',
    '../index.html',
    '../../secret.txt',
    'facades/../../index.html',
    '/etc/hosts',
  ]) {
    const answer = await serveWebUiFile(name, null);
    expect(answer.status).toBe(404);
    expect(await answer.text()).toBe('Not found');
  }
});
