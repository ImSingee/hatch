/** Whose theme `/api/theme/native` answers, and of which App. */
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getSession: vi.fn<(options: unknown) => Promise<unknown>>(),
  viewerNativeTheme:
    vi.fn<(userId: string | null, appId?: string | null) => Promise<unknown>>(),
}));

vi.mock('~/db', () => ({ db: {} }));
vi.mock('~auth/server', () => ({
  auth: { api: { getSession: mocks.getSession } },
}));
vi.mock('~server/apps/access', () => ({
  appIdForSlug: async (slug: string) => (slug === 'my-notes' ? 'app-1' : null),
}));
vi.mock('~server/apps/native/viewer-theme', () => ({
  viewerNativeTheme: mocks.viewerNativeTheme,
}));

import { handle } from './native';

const ORIGIN = 'https://hatch.example.test';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: 'user-1' } });
  mocks.viewerNativeTheme.mockResolvedValue({ key: 'k', theme: {} });
});

async function askedFor(query: string, referer?: string) {
  const response = await handle({
    request: new Request(`${ORIGIN}/api/theme/native${query}`, {
      headers: referer ? { referer } : {},
    }),
  });
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  return mocks.viewerNativeTheme.mock.lastCall;
}

it('answers the App a host names, and the platform theme without one', async () => {
  expect(await askedFor('?app=app-7')).toEqual(['user-1', 'app-7']);
  expect(await askedFor('')).toEqual(['user-1', null]);
  expect(await askedFor('?app=')).toEqual(['user-1', null]);
  mocks.getSession.mockResolvedValue(null);
  expect(await askedFor('?app=app-7')).toEqual([null, 'app-7']);
});

it('knows the App of an older player, which names none, by its page', async () => {
  const page = `${ORIGIN}/app/my-notes/embed/?surface=widget:list`;
  expect(await askedFor('', page)).toEqual(['user-1', 'app-1']);
  expect(await askedFor('?app=app-7', page)).toEqual(['user-1', 'app-7']);
  for (const other of [
    `${ORIGIN}/app/my-notes`,
    `${ORIGIN}/app/gone/embed/`,
    `${ORIGIN}/app/%E0%A4%A/embed/`,
    ORIGIN,
    'not a url',
  ])
    expect(await askedFor('', other)).toEqual(['user-1', null]);
});
