/**
 * Theme and pin RPCs: personal to the acting user, open to every credential
 * type, validated at the edge.
 */
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { THEME_PRESETS } from '../../../packages/hatch-design-tokens/src';
import type { PublicApiContext } from './auth';

const fixture = vi.hoisted(() => ({
  credential: undefined as PublicApiContext | undefined,
}));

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
vi.stubEnv('SECRET', 'theme-pins-test-secret-at-least-32-characters');
vi.stubEnv('APP_URL', 'https://hatch.example.test');

const { db, schema } = await import('~/db');
const { handlePlatformApiRequest } = await import('./http');

const APP_CAPABILITIES = {
  database: false,
  frontend: false,
  widgets: false,
  backend: false,
  cron: false,
  webhook: false,
  kv: false,
};
const user = { id: 'u1', email: 'owner@example.test', name: 'Owner' };
const other = { id: 'u2', email: 'other@example.test', name: 'Other' };
const OTHER_SESSION: PublicApiContext = {
  run: null,
  session: { id: 's2', expiresAt: new Date(Date.now() + 60_000) },
  status: {
    authenticated: true,
    credentialType: 'session',
    authority: 'platform',
    expiresAt: null,
    user: other,
  },
};
/** A Run credential whose run no user prompted. */
const USERLESS_RUN = {
  run: { runId: 'r0', sessionId: 'as0', runnerId: 'rn1' },
} as PublicApiContext;
/** Every credential type, each acting for `user`. */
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

async function call(method: string, body: unknown = {}) {
  const response = await handlePlatformApiRequest(
    new Request(
      `https://hatch.example.test/api/rpc/hatch.platform.v1.${method}`,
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
  return { status: response.status, data: await response.json() };
}

/** The caller's dashboards in their order; JSON leaves out a false flag. */
async function dashboardPins() {
  const { data } = await call('DashboardService/ListDashboards');
  return (data.dashboards as { id: string; pinned?: boolean }[]).map(
    ({ id, pinned }) => ({ id, pinned: pinned ?? false }),
  );
}

beforeEach(async () => {
  fixture.credential = CREDENTIALS.session;
  await db.delete(schema.themes);
  await db.delete(schema.sidebarItems);
  await db.delete(schema.dashboards);
  await db.delete(schema.apps);
  await db.delete(schema.agentSessions);
  await db.delete(schema.user);
  await db.insert(schema.user).values([user, other]);
  await db
    .insert(schema.apps)
    .values({ id: 'app-notes', slug: 'notes', name: 'Notes' });
  await db.insert(schema.agentSessions).values([{ id: 'as1' }, { id: 'as0' }]);
  await db.insert(schema.agentRuns).values(
    [
      { id: 'r1', sessionId: 'as1', userId: user.id },
      { id: 'r0', sessionId: 'as0', userId: null },
    ].map((run) => ({
      ...run,
      providerId: 'fixture',
      modelId: 'fixture',
      input: { text: 'fixture' },
    })),
  );
});

describe('theme and pin RPCs', () => {
  it('give every credential type the same authority', async () => {
    for (const [type, credential] of Object.entries(CREDENTIALS)) {
      fixture.credential = credential;
      const set = await call('ThemeService/SetTheme', { accent: 'teal' });
      expect({ type, status: set.status }).toEqual({ type, status: 200 });
      expect(set.data.theme.accent).toBe('teal');
      expect((await call('ThemeService/GetTheme')).data.theme).toMatchObject({
        accent: 'teal',
        defaultAccent: 'indigo',
      });
      // Dock names change on their own; the accent is kept.
      const labels = await call('ThemeService/SetTheme', { dockLabels: true });
      expect({ type, status: labels.status }).toEqual({ type, status: 200 });
      expect(labels.data.theme).toMatchObject({
        accent: 'teal',
        dockLabels: true,
      });
      // Presence counts, not the value: false is a change of its own.
      const hidden = await call('ThemeService/SetTheme', { dockLabels: false });
      expect({ type, status: hidden.status }).toEqual({ type, status: 200 });
      expect(hidden.data.theme.dockLabels ?? false).toBe(false);
      const pinned = await call('PinService/PinApp', { app: 'notes' });
      expect({ type, status: pinned.status }).toEqual({ type, status: 200 });
      const listed = await call('PinService/ListPins');
      expect({ type, status: listed.status }).toEqual({ type, status: 200 });
      expect(listed.data.appPins).toHaveLength(1);
      expect(
        (await call('PinService/UnpinApp', { pinId: pinned.data.pin.id })).data,
      ).toEqual({ removedPinIds: [pinned.data.pin.id] });
    }
    fixture.credential = undefined;
    expect((await call('ThemeService/GetTheme')).status).toBe(401);
    expect((await call('PinService/ListPins')).status).toBe(401);
  });

  it('keep every user’s theme and pins to that user, for every credential', async () => {
    await db.insert(schema.dashboards).values([
      { id: 'd1', name: 'Home', createdAt: new Date('2026-01-01') },
      { id: 'd2', name: 'Ops', createdAt: new Date('2026-01-02') },
    ]);
    fixture.credential = OTHER_SESSION;
    const theirs = (await call('PinService/PinApp', { app: 'notes' })).data.pin;
    await call('PinService/SetDashboardPinned', {
      dashboardId: 'd1',
      pinned: true,
    });
    for (const [type, credential] of Object.entries(CREDENTIALS)) {
      fixture.credential = credential;
      const changes = [
        await call('ThemeService/SetTheme', { accent: 'teal' }),
        await call('PinService/PinApp', { app: 'notes', label: type }),
        await call('PinService/ReorderDashboards', { dashboardIds: ['d2'] }),
        await call('PinService/SetDashboardPinned', {
          dashboardId: 'd2',
          pinned: true,
        }),
      ];
      expect({
        type,
        statuses: changes.map((change) => change.status),
      }).toEqual({ type, statuses: [200, 200, 200, 200] });
      // Another user's pin is not found, and stays as it was.
      for (const [method, body] of [
        ['PinService/UpdateAppPin', { id: theirs.id, label: 'Taken' }],
        ['PinService/UnpinApp', { pinId: theirs.id }],
        ['PinService/ReorderAppPins', { pinIds: [theirs.id] }],
      ] as const)
        expect({
          type,
          method,
          status: (await call(method, body)).status,
        }).toEqual({ type, method, status: 404 });
    }
    fixture.credential = CREDENTIALS['api-key'];
    expect((await call('PinService/ListPins')).data).toMatchObject({
      appPins: [{ label: 'session' }, { label: 'api-key' }, { label: 'run' }],
      // d1, the oldest, was pinned on the user's first visit.
      dashboards: [{ id: 'd2' }, { id: 'd1' }],
    });
    expect(await dashboardPins()).toEqual([
      { id: 'd2', pinned: true },
      { id: 'd1', pinned: true },
    ]);

    fixture.credential = OTHER_SESSION;
    // Still the new user's default: no accent.
    expect((await call('ThemeService/GetTheme')).data.theme.accent ?? '').toBe(
      '',
    );
    expect((await call('PinService/ListPins')).data).toMatchObject({
      appPins: [{ id: theirs.id, label: 'Notes' }],
      dashboards: [{ id: 'd1' }],
    });
    expect(await dashboardPins()).toEqual([
      { id: 'd1', pinned: true },
      { id: 'd2', pinned: false },
    ]);
  });

  it('pin a new dashboard for the user who created it', async () => {
    // Older than any dashboard created here, so it is the default one.
    await db
      .insert(schema.dashboards)
      .values({ id: 'd1', name: 'Home', createdAt: new Date('2026-01-01') });
    fixture.credential = CREDENTIALS.run;
    const created = await call('DashboardService/CreateDashboard', {
      name: 'Mine',
    });
    expect(created.data.dashboard).toMatchObject({ pinned: true });
    fixture.credential = OTHER_SESSION;
    expect(
      (
        await call('DashboardService/GetDashboard', {
          id: created.data.dashboard.id,
        })
      ).data.detail.dashboard.pinned ?? false,
    ).toBe(false);
  });

  it('activate a theme for the caller only, and fall others back when it is deleted', async () => {
    const created = await call('ThemeService/CreateTheme', {
      document: { ...THEME_PRESETS.desk.document, name: 'Shared' },
    });
    const id = created.data.theme.id;
    for (const credential of Object.values(CREDENTIALS)) {
      fixture.credential = credential;
      await call('ThemeService/SetTheme', { theme: 'desk-dark' });
    }
    fixture.credential = OTHER_SESSION;
    await call('ThemeService/SetTheme', { theme: id });
    const active = async (credential: PublicApiContext) => {
      fixture.credential = credential;
      return (await call('ThemeService/GetTheme')).data.theme.theme.id;
    };
    expect(await active(CREDENTIALS['api-key'])).toBe('desk-dark');
    expect(await active(OTHER_SESSION)).toBe(id);
    // The library is shared: another user deletes the theme bob uses.
    fixture.credential = CREDENTIALS.run;
    expect((await call('ThemeService/DeleteTheme', { id })).status).toBe(200);
    expect(await active(OTHER_SESSION)).toBe('desk');
    expect(await active(CREDENTIALS.session)).toBe('desk-dark');
  });

  it('say why a theme cannot be saved or deleted', async () => {
    const document = { ...THEME_PRESETS.desk.document, name: 'Moss' };
    const refusal = async (method: string, body: unknown) => {
      const { status, data } = await call(`ThemeService/${method}`, body);
      return { status, code: data.details?.[0]?.debug?.code };
    };
    const { id } = (await call('ThemeService/CreateTheme', { document })).data
      .theme;
    const taken = { status: 409, code: 'THEME_NAME_TAKEN' };
    expect(
      await refusal('CreateTheme', { document: { ...document, name: 'moss' } }),
    ).toEqual(taken);
    expect(
      await refusal('UpdateTheme', {
        id,
        document: { ...document, name: 'Desk' },
      }),
    ).toEqual(taken);
    await call('ThemeService/SetTheme', { theme: id });
    expect(await refusal('DeleteTheme', { id })).toEqual({
      status: 409,
      code: 'THEME_ACTIVE',
    });

    await call('ThemeService/SetTheme', { theme: 'desk' });
    await db.insert(schema.apps).values({
      id: 'app-moss',
      slug: 'moss',
      name: 'Moss',
      status: 'deployed',
      capabilities: { ...APP_CAPABILITIES, frontend: true },
      currentDeploymentId: 'moss-1',
    });
    await db.insert(schema.deployments).values({
      id: 'moss-1',
      appId: 'app-moss',
      version: 1,
      status: 'deployed',
      manifestNormalized: {
        app: { url: '/app/moss', routes: [], runtime: 'native' },
        widgets: [],
      },
    });
    await call('ThemeService/SetAppTheme', { app: 'moss', theme: id });
    expect(await refusal('DeleteTheme', { id })).toEqual({
      status: 409,
      code: 'THEME_USED_BY_APP',
    });

    const [row] = await db.select().from(schema.themes);
    await db.insert(schema.themes).values(
      Array.from({ length: 99 }, (_, index) => ({
        ...row,
        id: `full-${index}`,
        name: `Full ${index}`,
      })),
    );
    expect(
      await refusal('CreateTheme', { document: { ...document, name: 'More' } }),
    ).toEqual({ status: 409, code: 'THEME_LIBRARY_FULL' });
  });

  it('give one App a theme of its own, for the caller only and with every credential', async () => {
    const frontend = { ...APP_CAPABILITIES, frontend: true };
    await db.insert(schema.apps).values(
      ['native', 'web'].map((runtime) => ({
        id: `app-${runtime}`,
        slug: runtime,
        name: runtime,
        status: 'deployed' as const,
        capabilities: frontend,
      })),
    );
    for (const runtime of ['native', 'web']) {
      const id = `${runtime}-1`;
      await db.insert(schema.deployments).values({
        id,
        appId: `app-${runtime}`,
        version: 1,
        status: 'deployed',
        manifestNormalized: {
          app: { url: `/app/${runtime}`, routes: [], runtime },
          widgets: [],
        },
      });
      await db
        .update(schema.apps)
        .set({ currentDeploymentId: id })
        .where(eq(schema.apps.id, `app-${runtime}`));
    }
    for (const [type, credential] of Object.entries(CREDENTIALS)) {
      fixture.credential = credential;
      const set = await call('ThemeService/SetAppTheme', {
        app: 'native',
        theme: 'desk-dark',
      });
      expect({ type, status: set.status }).toEqual({ type, status: 200 });
      expect(set.data.theme).toMatchObject({
        appId: 'app-native',
        appSlug: 'native',
        chosenTheme: { id: 'desk-dark' },
        theme: { id: 'desk-dark' },
      });
      // The platform theme is another setting.
      expect((await call('ThemeService/GetTheme')).data.theme.theme.id).toBe(
        'desk',
      );
      const listed = await call('ThemeService/ListAppThemes');
      expect(
        listed.data.themes.map((theme: { appId: string }) => theme.appId),
      ).toEqual(['app-native']);
      const drawn = await call('ThemeService/GetAppTheme', {
        app: 'app-native',
        resolve: true,
      });
      expect(drawn.data.resolved.appearance).toBe('dark');

      fixture.credential = OTHER_SESSION;
      const theirs = await call('ThemeService/GetAppTheme', { app: 'native' });
      expect(theirs.data.theme).toMatchObject({ theme: { id: 'desk' } });
      expect(theirs.data.theme.chosenTheme).toBeUndefined();
      expect(
        (await call('ThemeService/ListAppThemes')).data.themes ?? [],
      ).toEqual([]);

      fixture.credential = credential;
      const reset = await call('ThemeService/ResetAppTheme', { app: 'native' });
      expect(reset.data.theme.theme.id).toBe('desk');
      expect(reset.data.theme.chosenTheme).toBeUndefined();
    }

    fixture.credential = CREDENTIALS.session;
    for (const [app, body, status, message] of [
      ['web', { theme: 'desk-dark' }, 409, 'draws its own web pages'],
      ['notes', { accent: 'teal' }, 409, 'no deployed interface'],
      ['missing', { accent: 'teal' }, 404, 'not found'],
      ['native', {}, 400, 'invalid request'],
      ['native', { theme: 'desk', clearTheme: true }, 400, 'invalid request'],
      ['native', { accent: 'teal', clearAccent: true }, 400, 'invalid request'],
    ] as const) {
      const { status: got, data } = await call('ThemeService/SetAppTheme', {
        app,
        ...body,
      });
      expect({ app, body, status: got, message: data.message }).toEqual({
        app,
        body,
        status,
        message: expect.stringMatching(new RegExp(message, 'i')),
      });
    }
    fixture.credential = USERLESS_RUN;
    for (const method of ['GetAppTheme', 'ResetAppTheme', 'ListAppThemes'])
      expect({
        method,
        status: (await call(`ThemeService/${method}`, { app: 'native' }))
          .status,
      }).toEqual({ method, status: 409 });
  });

  it('give a Run no user prompted shared dashboards and themes but no personal settings', async () => {
    fixture.credential = USERLESS_RUN;
    for (const [method, body] of [
      ['ThemeService/GetTheme', {}],
      ['ThemeService/SetTheme', { accent: 'teal' }],
      ['ThemeService/ResetTheme', {}],
      ['PinService/ListPins', {}],
    ] as const)
      expect({ method, status: (await call(method, body)).status }).toEqual({
        method,
        status: 409,
      });
    // The library is not personal.
    const document = { ...THEME_PRESETS.desk.document, name: 'Run theme' };
    const made = await call('ThemeService/CreateTheme', { document });
    expect(made.status).toBe(200);
    expect((await call('ThemeService/ListThemes')).status).toBe(200);
    const checked = await call('ThemeService/ValidateTheme', {
      document,
      withCurrentAccent: true,
    });
    expect({ status: checked.status, ok: checked.data.ok }).toEqual({
      status: 200,
      ok: true,
    });
    expect(
      (await call('ThemeService/DeleteTheme', { id: made.data.theme.id }))
        .status,
    ).toBe(200);
    const listed = await call('DashboardService/ListDashboards');
    expect(listed.status).toBe(200);
    const created = await call('DashboardService/CreateDashboard', {
      name: 'Shared',
    });
    expect(created.status).toBe(200);
    expect(created.data.dashboard.pinned ?? false).toBe(false);
    expect(
      (
        await call('DashboardService/UpdateDashboard', {
          id: created.data.dashboard.id,
          name: 'Renamed',
        })
      ).status,
    ).toBe(200);
  });

  it('reject malformed and unknown input without changing state', async () => {
    for (const [method, body] of [
      ['ThemeService/SetTheme', {}],
      ['ThemeService/SetTheme', { accent: 'Teal!' }],
      // Well-formed, but not an accent of this instance.
      ['ThemeService/SetTheme', { accent: 'orange' }],
      ['PinService/PinApp', {}],
      ['PinService/PinApp', { app: 'notes', ifAbsent: true, label: 'Inbox' }],
      ['PinService/UpdateAppPin', { id: 'p1' }],
      ['PinService/UnpinApp', {}],
      ['PinService/ReorderAppPins', { pinIds: [] }],
      ['PinService/ReorderAppPins', { pinIds: ['a', 'a'] }],
      ['PinService/ReorderDashboards', { dashboardIds: [] }],
      ['PinService/MoveDashboard', { dashboardId: 'd1' }],
      ['PinService/MoveDashboard', { beforeId: 'd1' }],
      ['PinService/ListPins', { limit: 101 }],
      ['PinService/ListPins', { cursor: 'next' }],
    ] as const)
      expect({
        method,
        body,
        status: (await call(method, body)).status,
      }).toEqual({ method, body, status: 400 });
    expect((await call('PinService/PinApp', { app: 'nope' })).status).toBe(404);
    // Still the fresh state: no accent.
    expect((await call('ThemeService/GetTheme')).data.theme.accent ?? '').toBe(
      '',
    );
    expect((await call('PinService/ListPins')).data.appPins ?? []).toEqual([]);
  });

  it('give every credential type the same authority over the theme library', async () => {
    const meadow = {
      name: 'Meadow',
      appearance: 'light',
      colors: {
        background: '#F3F6EF',
        foreground: '#1C2A1F',
        card: '#FFFFFF',
        primary: '#2F6B3A',
        secondary: '#E8EFE3',
        muted: '#E8EFE3',
        'muted-foreground': '#4B5B4E',
        border: '#D9E3D3',
        destructive: '#B91C1C',
      },
    };
    for (const [type, credential] of Object.entries(CREDENTIALS)) {
      fixture.credential = credential;
      const ok = (result: { status: number }) =>
        expect({ type, status: result.status }).toEqual({ type, status: 200 });
      const created = await call('ThemeService/CreateTheme', {
        document: meadow,
      });
      ok(created);
      const id = created.data.theme.id;
      expect(created.data.theme).toMatchObject({
        name: 'Meadow',
        source: 'custom',
        valid: true,
      });
      const listed = await call('ThemeService/ListThemes', { limit: 2 });
      ok(listed);
      expect(
        listed.data.themes.map((theme: { id: string }) => theme.id),
      ).toEqual(['desk', 'desk-dark']);
      expect(listed.data.nextCursor).toBe('2');
      const rest = await call('ThemeService/ListThemes', { cursor: '2' });
      expect(rest.data.themes[0].id).toBe(id);
      const dark = await call('ThemeService/SetTheme', {
        theme: 'desk-dark',
        clearAccent: true,
      });
      ok(dark);
      expect(dark.data.theme.theme).toMatchObject({
        id: 'desk-dark',
        appearance: 'dark',
      });
      const activated = await call('ThemeService/SetTheme', { theme: id });
      ok(activated);
      const resolved = await call('ThemeService/GetTheme', { resolve: true });
      ok(resolved);
      expect(resolved.data.resolved.colors.primary).toBe('#2F6B3A');
      expect(resolved.data.resolved.ramps.primary.shades).toHaveLength(10);
      const updated = await call('ThemeService/UpdateTheme', {
        id,
        document: { ...meadow, name: 'Meadow two' },
      });
      ok(updated);
      expect(updated.data.theme.name).toBe('Meadow two');
      const busy = await call('ThemeService/DeleteTheme', { id });
      expect({ type, status: busy.status }).toEqual({ type, status: 409 });
      const check = await call('ThemeService/ValidateTheme', {
        document: {
          ...meadow,
          colors: { ...meadow.colors, 'muted-foreground': '#B0B8B2' },
        },
      });
      ok(check);
      expect(check.data.ok ?? false).toBe(false);
      expect(check.data.problems[0]).toMatchObject({
        code: 'low_contrast',
        foreground: 'muted-foreground',
        background: 'background',
        requiredRatio: 4.5,
      });
      const rejected = await call('ThemeService/CreateTheme', {
        document: { ...meadow, colors: { ...meadow.colors, card: 'cream' } },
      });
      expect(rejected.status).toBe(400);
      expect(rejected.data.message).toContain(
        'colors.card is not an opaque colour',
      );
      const reset = await call('ThemeService/ResetTheme');
      ok(reset);
      expect(reset.data.theme.theme).toMatchObject({
        id: 'desk',
        primary: '#3F51C7',
      });
      expect(reset.data.theme.accent ?? '').toBe('');
      const removed = await call('ThemeService/DeleteTheme', { id });
      ok(removed);
    }
  });

  it('reject malformed theme requests at the edge', async () => {
    for (const [method, body] of [
      ['ThemeService/SetTheme', { accent: 'teal', clearAccent: true }],
      ['ThemeService/SetTheme', { theme: 'Not An Id' }],
      ['ThemeService/ListThemes', { limit: 500 }],
      ['ThemeService/ListThemes', { cursor: 'next' }],
      ['ThemeService/CreateTheme', {}],
      ['ThemeService/UpdateTheme', { id: 'x' }],
      ['ThemeService/DeleteTheme', {}],
      ['ThemeService/ValidateTheme', {}],
    ] as const)
      expect({
        method,
        body,
        status: (await call(method, body)).status,
      }).toEqual({ method, body, status: 400 });
    expect(
      (await call('ThemeService/SetTheme', { theme: 'missing' })).status,
    ).toBe(404);
    expect((await call('ThemeService/GetTheme')).data.theme.theme.id).toBe(
      'desk',
    );
  });

  it('page one sequence of App pins and dashboards', async () => {
    for (const label of ['Inbox', 'Archive', 'Drafts'])
      await call('PinService/PinApp', { app: 'notes', label });
    const whole = (await call('PinService/ListPins')).data;
    expect(whole.nextCursor).toBeUndefined();
    const flat = (data: typeof whole) => [
      ...(data.appPins ?? []).map((pin: { id: string }) => pin.id),
      ...(data.dashboards ?? []).map((pin: { id: string }) => pin.id),
    ];
    // Three App pins and the default dashboard.
    expect(flat(whole)).toHaveLength(4);
    const paged: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const { data } = await call('PinService/ListPins', { limit: 2, cursor });
      paged.push(...flat(data));
      cursor = data.nextCursor;
      pages += 1;
    } while (cursor);
    expect({ pages, paged }).toEqual({ pages: 2, paged: flat(whole) });
  });

  it('clear a pin entry point only when the field is sent empty', async () => {
    const { data } = await call('PinService/PinApp', {
      app: 'notes',
      entryHash: '#/inbox',
    });
    expect(data.pin.entryHash).toBe('/inbox');
    const renamed = await call('PinService/UpdateAppPin', {
      id: data.pin.id,
      label: 'Inbox',
    });
    expect(renamed.data.pin).toMatchObject({
      label: 'Inbox',
      entryHash: '/inbox',
    });
    const cleared = await call('PinService/UpdateAppPin', {
      id: data.pin.id,
      entryHash: '',
    });
    expect(cleared.data.pin.label).toBe('Inbox');
    expect(cleared.data.pin.entryHash).toBeUndefined();
  });
});
