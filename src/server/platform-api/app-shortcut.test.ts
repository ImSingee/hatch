/**
 * An App's home-screen page: managed by every credential type, readable by
 * anyone who has its address, and naming nothing once that address is gone.
 */
import { rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicApiContext } from './auth';

const fixture = vi.hoisted(() => {
  const dataDir = `${process.env.TMPDIR ?? '/tmp'}/hatch-shortcut-test-${process.pid}-${Date.now()}`;
  process.env.HATCH_DATA_DIR = dataDir;
  return { dataDir, credential: undefined as PublicApiContext | undefined };
});

vi.mock('~/db', async () => {
  const { createTestDb } = await import('~/db/test-db');
  return createTestDb();
});
vi.mock('./auth', async () => {
  const { publicApiError } = await import('./errors');
  return {
    authenticatePublicApi: async () => {
      if (!fixture.credential) throw publicApiError('UNAUTHORIZED');
      return fixture.credential;
    },
  };
});
vi.stubEnv('SECRET', 'app-shortcut-test-secret-at-least-32-characters');
vi.stubEnv('APP_URL', 'https://hatch.example.test');

const { db, schema } = await import('~/db');
const { handlePlatformApiRequest } = await import('./http');
const { handleShortcutRequest } = await import('~server/shortcut-page');
const { setAppIcon } = await import('~server/apps/icon');

const user = { id: 'u1', email: 'owner@example.test', name: 'Owner' };
const CREDENTIALS: Record<string, PublicApiContext> = {
  session: {
    run: null,
    session: { id: 's1', expiresAt: new Date(Date.now() + 60_000) },
    status: {
      authenticated: true,
      credentialType: 'session',
      authority: 'platform',
      expiresAt: null,
      user,
    },
  },
  'api-key': {
    run: null,
    status: {
      authenticated: true,
      credentialType: 'api-key',
      authority: 'platform',
      expiresAt: null,
      user,
      key: { id: 'k1', name: null },
    },
  },
  run: {
    run: { runId: 'r1', sessionId: 'as1', runnerId: 'rn1' },
  } as PublicApiContext,
};

type Shortcut = {
  enabled?: boolean;
  url?: string;
  iconSource: string;
  iconPath?: string;
};

async function call(method: string, body: object = { id: 'tracker' }) {
  const response = await handlePlatformApiRequest(
    new Request(
      `https://hatch.example.test/api/rpc/hatch.platform.v1.AppService/${method}`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'connect-protocol-version': '1',
        },
        body: JSON.stringify(body),
      },
    ),
  );
  const data = await response.json();
  return {
    status: response.status,
    shortcut: data.shortcut as Shortcut,
    code: (data.details as { debug?: { code?: string } }[] | undefined)?.[0]
      ?.debug?.code,
  };
}

/** Anonymous, and through another host than the configured one. */
async function visit(path: string, language = 'en') {
  const response = await handleShortcutRequest({
    request: new Request(
      new URL(
        new URL(path, 'https://hatch.example.test').pathname,
        'http://evil.example',
      ),
      { headers: { host: 'evil.example', 'accept-language': language } },
    ),
  });
  return response;
}
const text = async (path: string, language?: string) =>
  (await visit(path, language)).text();

async function enable(): Promise<Required<Shortcut>> {
  const { status, shortcut } = await call('EnableAppShortcut');
  expect(status).toBe(200);
  return shortcut as Required<Shortcut>;
}

const picture = (color: string, alpha = 1) =>
  sharp({
    create: {
      width: 80,
      height: 80,
      channels: 4,
      background: { ...rgb(color), alpha },
    },
  })
    .png()
    .toBuffer();
const rgb = (hex: string) => ({
  r: Number.parseInt(hex.slice(1, 3), 16),
  g: Number.parseInt(hex.slice(3, 5), 16),
  b: Number.parseInt(hex.slice(5, 7), 16),
});

/** Size and corner colour of the served picture. */
async function served(path: string) {
  const response = await visit(path);
  expect(response.status).toBe(200);
  const image = sharp(Buffer.from(await response.arrayBuffer()));
  const { width, height, hasAlpha } = await image.metadata();
  const [r, g, b] = await image.raw().toBuffer();
  return { width, height, hasAlpha, corner: [r, g, b] };
}

const OPENS_TRACKER =
  'opens hatch://app/tracker?instance=https%3A%2F%2Fhatch.example.test';

/** The page's own script, as iOS runs it for a page opened from its icon. */
async function launch(url: string, online = true) {
  const script = /<script[^>]*>([\s\S]*)<\/script>/.exec(await text(url))![1];
  const went: string[] = [];
  const listeners: [string, () => void][] = [];
  const timers = new Map<number, [() => void, number]>();
  const addEventListener = (type: string, listener: () => void) =>
    listeners.push([type, listener]);
  runInNewContext(script, {
    location: {
      search: '',
      get href() {
        return url;
      },
      set href(link: string) {
        went.push(`opens ${link}`);
      },
      reload: () => went.push('reloads'),
    },
    URLSearchParams,
    AbortSignal,
    setTimeout: (run: () => void, ms: number) => {
      const id = timers.size + 1;
      timers.set(id, [run, ms]);
      return id;
    },
    clearTimeout: (id: number) => timers.delete(id),
    navigator: { standalone: true, userAgent: 'iPhone', maxTouchPoints: 5 },
    addEventListener,
    fetch: async (address: string) => {
      if (!online) throw new TypeError('Load failed');
      return visit(address);
    },
    document: {
      hidden: false,
      documentElement: { classList: { add() {}, remove() {} } },
      querySelectorAll: () => [],
      addEventListener,
    },
  });
  return {
    went,
    fire(type: string) {
      for (const [name, listener] of listeners) if (name === type) listener();
    },
    /** What was set to run within `ms`. */
    runTimers(ms: number) {
      for (const [run, after] of timers.values()) if (after <= ms) run();
    },
  };
}

beforeEach(async () => {
  fixture.credential = CREDENTIALS.session;
  await db.delete(schema.apps);
  await db
    .insert(schema.apps)
    .values({ id: 'app-tracker', slug: 'tracker', name: 'Tracker' });
});
afterAll(async () => {
  await db.$client.close();
  await rm(fixture.dataDir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

describe('App home-screen page', () => {
  it.each(Object.keys(CREDENTIALS))(
    'lets a %s turn it on, renew it and turn it off',
    async (credential) => {
      fixture.credential = CREDENTIALS[credential];
      expect((await call('GetAppShortcut')).shortcut.url).toBeUndefined();
      expect((await call('RotateAppShortcut')).code).toBe('APP_SHORTCUT_OFF');

      const first = await enable();
      expect(first.url).toMatch(
        /^https:\/\/hatch\.example\.test\/s\/[\w-]{22}$/,
      );
      // Turning on what is on must not break icons already added.
      expect((await enable()).url).toBe(first.url);
      expect((await visit(first.url)).status).toBe(200);

      const second = (await call('RotateAppShortcut')).shortcut.url!;
      expect((await visit(first.url)).status).toBe(404);
      expect((await visit(second)).status).toBe(200);

      expect((await call('DisableAppShortcut')).shortcut.url).toBeUndefined();
      expect((await visit(second)).status).toBe(404);
      expect((await visit(`${second}/icon.png`)).status).toBe(404);
      expect((await enable()).url).not.toBe(second);
    },
  );

  it('names nothing at an address that is gone, whatever it was', async () => {
    const { url } = await enable();
    await db.delete(schema.apps);
    const plain = (page: string) => page.replace(/nonce="[^"]*"/g, '');
    const gone = plain(await text(url));
    expect(gone).not.toMatch(/tracker/i);
    expect(gone).toBe(plain(await text(`/s/${'x'.repeat(22)}`)));
    expect(gone).toBe(plain(await text('/s/short')));
  });

  it('opens the App at its current slug on the configured origin', async () => {
    const { url } = await enable();
    await db
      .update(schema.apps)
      .set({ slug: 'habits' })
      .where(eq(schema.apps.id, 'app-tracker'));
    const page = await text(url);
    expect(page).toContain(
      'hatch://app/habits?instance=https%3A%2F%2Fhatch.example.test',
    );
    expect(page).toContain('href="https://hatch.example.test/app/habits"');
    expect(page).not.toContain('evil.example');
    expect(page).not.toContain('app-tracker');
  });

  it('goes to the App from its icon though the picture never arrives', async () => {
    const page = await launch((await enable()).url);
    page.fire('DOMContentLoaded');
    page.runTimers(1000);
    expect(page.went).toEqual([OPENS_TRACKER]);
    page.fire('load');
    expect(page.went).toHaveLength(1);
  });

  // iOS shows the same page again for the next press, so what it was loaded
  // with may be old by then.
  it.each([
    ['nothing changed', async () => {}, OPENS_TRACKER],
    [
      'the App was renamed',
      () => db.update(schema.apps).set({ slug: 'habits' }),
      'reloads',
    ],
    ['the page was turned off', () => call('DisableAppShortcut'), 'reloads'],
    ['the instance does not answer', null, OPENS_TRACKER],
  ])('goes to the App again when %s', async (_case, change, expected) => {
    const page = await launch((await enable()).url, change !== null);
    await change?.();
    page.fire('visibilitychange');
    while (page.went.length === 0) await delay(5);
    expect(page.went).toEqual([expected]);
  });

  it('shows a name with markup as text, in the browser language', async () => {
    await db
      .update(schema.apps)
      .set({ name: `</title><script>alert(1)</script>"'&` });
    const { url } = await enable();
    const response = await visit(url, 'zh-TW,zh;q=0.9');
    const page = await response.text();
    expect(page.match(/<script/g)).toHaveLength(1);
    expect(page).toContain('<html lang="zh-CN">');
    expect(response.headers.get('content-security-policy')).toMatch(
      /^default-src 'none'; script-src 'nonce-[^']+';/,
    );
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it("shows its own picture, else the App's icon, else a monogram", async () => {
    const monogram = await enable();
    expect(monogram.iconSource).toBe('monogram');
    const tile = await served(monogram.iconPath);
    expect(tile).toMatchObject({ width: 256, height: 256 });

    await setAppIcon('app-tracker', await picture('#2f9e68'));
    const app = (await call('GetAppShortcut')).shortcut;
    expect(app.iconSource).toBe('app');
    expect((await served(app.iconPath!)).corner).toEqual([0x2f, 0x9e, 0x68]);

    // iOS puts a transparent icon on black, so it is served on white.
    const own = await call('SetAppShortcutIcon', {
      id: 'tracker',
      image: (await picture('#112233', 0)).toString('base64'),
    });
    expect(own.shortcut.iconSource).toBe('shortcut');
    expect(own.shortcut.iconPath).not.toBe(app.iconPath);
    expect(await served(own.shortcut.iconPath!)).toMatchObject({
      hasAlpha: false,
      corner: [255, 255, 255],
    });

    const cleared = await call('ClearAppShortcutIcon');
    expect(cleared.shortcut.iconPath).toBe(app.iconPath);
  });
});
