/** Dashboard RPCs: every credential type, the shared domain service, live events. */
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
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
vi.stubEnv('SECRET', 'dashboard-rpc-test-secret-at-least-32-characters');
vi.stubEnv('APP_URL', 'https://hatch.example.test');

const { db, schema } = await import('~/db');
const { handlePlatformApiRequest } = await import('./http');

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

const { subscribePlatformEvents } = await import('~server/platform-events');

const capabilities = {
  database: false,
  frontend: true,
  widgets: true,
  backend: false,
  cron: false,
  webhook: false,
  kv: false,
};
const widget = (id: string, sizes: { w: number; h: number }[] = []) => ({
  id,
  name: id,
  url: `/api/apps/app-notes/widgets/${id}`,
  defaultSize: sizes[0] ?? { w: 4, h: 3 },
  supportedSizes: sizes,
});

beforeEach(async () => {
  fixture.credential = CREDENTIALS.session;
  await db.delete(schema.dashboards);
  await db.delete(schema.apps);
  await db.delete(schema.user);
  await db.insert(schema.user).values(user);
  await db.insert(schema.apps).values({
    id: 'app-notes',
    slug: 'notes',
    name: 'Notes',
    status: 'deployed',
    capabilities,
  });
  await db.insert(schema.deployments).values({
    id: 'deployment-notes',
    appId: 'app-notes',
    status: 'deployed',
    compatibilityVersion: 2,
    manifestNormalized: {
      name: 'Notes',
      app: { url: '/app/notes', routes: [] },
      keyboard: { reserve: ['mod+k'] },
      widgets: [
        widget('summary'),
        {
          // Rendered by the App's native bundle (`runtime: 'native'`).
          ...widget('streak', [
            { w: 2, h: 2 },
            { w: 4, h: 2 },
          ]),
          runtime: 'native',
        },
      ],
    },
  });
  await db
    .update(schema.apps)
    .set({ currentDeploymentId: 'deployment-notes' })
    .where(eq(schema.apps.id, 'app-notes'));
  await db.insert(schema.dashboards).values({ id: 'home', name: 'Home' });
});

type Layout = { id: string; x?: number; y?: number; w: number; h: number };
/** Proto JSON leaves zero numbers out. */
const at = (layout: Layout[], id: string) => {
  const item = layout.find((candidate) => candidate.id === id);
  return item && { x: item.x ?? 0, y: item.y ?? 0, w: item.w, h: item.h };
};

describe('dashboard RPCs', () => {
  it('give every credential type the same authority', async () => {
    for (const [type, credential] of Object.entries(CREDENTIALS)) {
      fixture.credential = credential;
      const created = await call('DashboardService/CreateDashboard', {
        name: `Board ${type}`,
      });
      expect({ type, status: created.status }).toEqual({ type, status: 200 });
      const id = created.data.dashboard.id;
      const added = await call('DashboardService/AddDashboardWidget', {
        dashboardId: id,
        app: 'notes',
        widgetId: 'summary',
      });
      expect({ type, status: added.status }).toEqual({ type, status: 200 });
      // A client that shows the widget leaves these chords to it.
      expect(
        (await call('DashboardService/GetDashboard', { id })).data.detail
          .widgets,
      ).toMatchObject([{ widgetId: 'summary', reservedShortcuts: ['mod+k'] }]);
      expect(
        (await call('DashboardService/DeleteDashboard', { id })).status,
      ).toBe(200);
    }
    fixture.credential = undefined;
    expect((await call('DashboardService/ListDashboards')).status).toBe(401);
  });

  it('cover every editor operation and publish each change', async () => {
    const events: unknown[] = [];
    const stop = subscribePlatformEvents((event) => events.push(event));
    try {
      const updated = await call('DashboardService/UpdateDashboard', {
        id: 'home',
        name: 'Today',
        description: 'Morning view',
        autoRefreshSeconds: 60,
      });
      expect(updated.data.dashboard).toMatchObject({
        name: 'Today',
        description: 'Morning view',
        autoRefreshSeconds: 60,
      });
      // Present but empty clears; absent leaves unchanged.
      const cleared = await call('DashboardService/UpdateDashboard', {
        id: 'home',
        description: '',
      });
      expect(cleared.data.dashboard.description).toBeUndefined();
      expect(cleared.data.dashboard.name).toBe('Today');

      const available = await call('DashboardService/ListAvailableWidgets');
      expect(
        available.data.widgets.map(
          (item: { widgetId: string }) => item.widgetId,
        ),
      ).toEqual(['summary', 'streak']);
      // A widget recorded without a runtime (every older one) is web.
      expect(
        available.data.widgets.map((item: { runtime: string }) => item.runtime),
      ).toEqual(['web', 'native']);
      expect(available.data.widgets[0].reservedShortcuts).toEqual(['mod+k']);
      const firstPage = await call('DashboardService/ListAvailableWidgets', {
        limit: 1,
      });
      expect(firstPage.data.nextCursor).toBe('1');
      const lastPage = await call('DashboardService/ListAvailableWidgets', {
        limit: 1,
        cursor: firstPage.data.nextCursor,
      });
      expect(lastPage.data.nextCursor).toBeUndefined();
      expect(
        [...firstPage.data.widgets, ...lastPage.data.widgets].map(
          (item: { widgetId: string }) => item.widgetId,
        ),
      ).toEqual(['summary', 'streak']);

      const first = await call('DashboardService/AddDashboardWidget', {
        dashboardId: 'home',
        app: 'notes',
        widgetId: 'summary',
      });
      const second = await call('DashboardService/AddDashboardWidget', {
        dashboardId: 'home',
        app: 'app-notes',
        widgetId: 'streak',
        position: { breakpoint: 'desktop', x: 0, y: 0, w: 4, h: 2 },
      });
      const streak = second.data.placementId;
      const summary = first.data.placementId;
      // The widget placed at the top pushes the one it lands on down, and
      // every breakpoint holds both widgets.
      const desktop = second.data.detail.layouts.desktop;
      expect(at(desktop, streak)).toEqual({ x: 0, y: 0, w: 4, h: 2 });
      expect(at(desktop, summary)?.y).toBe(2);
      for (const breakpoint of ['desktop', 'tablet', 'mobile'])
        expect(second.data.detail.layouts[breakpoint]).toHaveLength(2);
      expect(
        Object.fromEntries(
          second.data.detail.widgets.map(
            (item: { widgetId: string; runtime: string }) => [
              item.widgetId,
              item.runtime,
            ],
          ),
        ),
      ).toEqual({ summary: 'web', streak: 'native' });

      // A widget can be placed once; a size it does not declare is refused.
      expect(
        (
          await call('DashboardService/AddDashboardWidget', {
            dashboardId: 'home',
            app: 'notes',
            widgetId: 'summary',
          })
        ).status,
      ).toBe(409);
      const badSize = await call('DashboardService/SetDashboardWidgetLayout', {
        dashboardId: 'home',
        placementId: streak,
        position: { breakpoint: 'desktop', w: 3 },
      });
      expect(badSize.status).toBe(400);
      expect(badSize.data.message).toContain('2x2, 4x2');

      const moved = await call('DashboardService/SetDashboardWidgetLayout', {
        dashboardId: 'home',
        placementId: summary,
        position: { breakpoint: 'tablet', x: 4, w: 4 },
      });
      expect(at(moved.data.detail.layouts.tablet, summary)).toMatchObject({
        x: 4,
        w: 4,
      });

      const removed = await call('DashboardService/RemoveDashboardWidget', {
        dashboardId: 'home',
        placementId: streak,
      });
      expect(
        removed.data.detail.widgets.map((item: { id: string }) => item.id),
      ).toEqual([summary]);
      expect(removed.data.detail.revision).toBe(4);

      expect(
        events.filter(
          (event) => (event as { type: string }).type === 'dashboards.updated',
        ),
      ).toHaveLength(6);
    } finally {
      stop();
    }
  });

  describe('SaveDashboardLayout', () => {
    type Detail = {
      revision?: number;
      widgets?: { id: string; appId: string; widgetId: string }[];
      layouts: Record<'desktop' | 'tablet' | 'mobile', Layout[]>;
    };
    const read = async (id = 'home') =>
      (await call('DashboardService/GetDashboard', { id })).data
        .detail as Detail;
    const save = (body: Record<string, unknown>) =>
      call('DashboardService/SaveDashboardLayout', {
        dashboardId: 'home',
        ...body,
      });
    const everywhere = (items: Layout[]) => ({
      desktop: items,
      tablet: items,
      mobile: items,
    });
    const summary = { id: 'new-1', appId: 'app-notes', widgetId: 'summary' };
    const streak = { id: 'new-2', appId: 'app-notes', widgetId: 'streak' };
    const both = {
      expectedRevision: 0,
      widgets: [summary, streak],
      layouts: everywhere([
        { id: 'new-1', x: 0, y: 2, w: 4, h: 3 },
        { id: 'new-2', x: 0, y: 0, w: 4, h: 2 },
      ]),
    };
    const code = (result: { data: { details: unknown } }) =>
      JSON.stringify(result.data.details);

    it.each(Object.keys(CREDENTIALS))(
      'adds, moves and removes in one change with a %s credential',
      async (type) => {
        fixture.credential = CREDENTIALS[type];
        const events: unknown[] = [];
        const stop = subscribePlatformEvents((event) => events.push(event));
        const added = await save({ ...both, exact: true });
        expect(added.status).toBe(200);
        const detail = added.data.detail as Detail;
        expect(detail.revision).toBe(1);
        const [first, second] = detail.widgets!;
        // In reading order, under placement ids of the platform's own.
        expect([first.widgetId, second.widgetId]).toEqual([
          'streak',
          'summary',
        ]);
        expect([first.id, second.id]).not.toContain('new-1');
        expect(at(detail.layouts.mobile, second.id)).toEqual({
          x: 0,
          y: 2,
          w: 4,
          h: 3,
        });
        expect(await read()).toEqual(detail);

        const next = await save({
          expectedRevision: 1,
          widgets: [second],
          removedPlacementIds: [first.id],
          layouts: everywhere([{ id: second.id, x: 0, y: 0, w: 4, h: 4 }]),
        });
        expect(next.data.detail.widgets).toHaveLength(1);
        expect(at(next.data.detail.layouts.desktop, second.id)?.h).toBe(4);
        stop();
        expect(events).toEqual([
          { type: 'dashboards.updated', dashboardId: 'home' },
          { type: 'dashboards.updated', dashboardId: 'home' },
        ]);
      },
    );

    it('saves nothing when the dashboard changed since the draft', async () => {
      await save(both);
      const before = await read();
      const events: unknown[] = [];
      const stop = subscribePlatformEvents((event) => events.push(event));
      const stale = await save({
        expectedRevision: 0,
        widgets: [],
        removedPlacementIds: before.widgets!.map((item) => item.id),
        layouts: everywhere([]),
      });
      stop();
      expect(stale.status).toBe(409);
      expect(code(stale)).toContain('DASHBOARD_CHANGED');
      expect(events).toEqual([]);
      expect(await read()).toEqual(before);
      // Left out it would read as 0 and pass for a dashboard nobody edited.
      expect(
        (await save({ ...both, expectedRevision: undefined })).status,
      ).toBe(400);
    });

    it('names a widget its App no longer offers, not a changed dashboard', async () => {
      const saved = (await save(both)).data.detail as Detail;
      await db
        .update(schema.apps)
        .set({ status: 'archived' })
        .where(eq(schema.apps.id, 'app-notes'));
      const draft = {
        expectedRevision: saved.revision,
        widgets: saved.widgets,
        layouts: saved.layouts,
      };
      const ids = saved.widgets!.map((widget) => widget.id);
      const refused = await save(draft);
      expect(refused.status).toBe(409);
      expect(code(refused)).toContain('"DASHBOARD_WIDGET_UNAVAILABLE"');
      // Every one of them, so that they can be taken out at once.
      for (const id of ids) expect(refused.data.message).toContain(id);
      expect(refused.data.details).toContainEqual(
        expect.objectContaining({
          type: 'hatch.platform.v1.DashboardWidgetsUnavailable',
          debug: { widgetIds: ids },
        }),
      );
      // One that changed as well is read again first.
      expect(code(await save({ ...draft, expectedRevision: 0 }))).toContain(
        'DASHBOARD_CHANGED',
      );
      expect((await read()).revision).toBe(saved.revision);
    });

    it('fits what the dashboard cannot take, or refuses it when exact', async () => {
      const odd = {
        ...both,
        layouts: everywhere([
          { id: 'new-1', x: 0, y: 0, w: 4, h: 3 },
          { id: 'new-2', x: 0, y: 0, w: 3, h: 2 },
        ]),
      };
      const refused = await save({ ...odd, exact: true });
      expect(refused.status).toBe(400);
      expect(refused.data.message).toMatch(/new-2.*2x2, 4x2/);
      expect((await read()).widgets ?? []).toEqual([]);
      const fitted = await save(odd);
      const placed = fitted.data.detail.layouts.mobile as Layout[];
      expect(placed.map((item) => item.y ?? 0)).toEqual([0, 3]);
    });

    it('keeps placements the draft does not mention', async () => {
      const saved = (await save(both)).data.detail as Detail;
      await db.insert(schema.dashboards).values({ id: 'other', name: 'Other' });
      const elsewhere = (await save({ ...both, dashboardId: 'other' })).data
        .detail as Detail;
      await db
        .update(schema.apps)
        .set({ status: 'archived' })
        .where(eq(schema.apps.id, 'app-notes'));
      const hidden = await read();
      expect(hidden.widgets ?? []).toEqual([]);
      const empty = await save({
        expectedRevision: hidden.revision,
        // A placement of another dashboard is none of this one's.
        removedPlacementIds: [elsewhere.widgets![0].id],
        layouts: everywhere([]),
      });
      expect(empty.status).toBe(200);
      await db
        .update(schema.apps)
        .set({ status: 'deployed' })
        .where(eq(schema.apps.id, 'app-notes'));
      expect((await read()).layouts).toEqual(saved.layouts);
      expect((await read('other')).widgets).toEqual(elsewhere.widgets);
    });

    it('answers with the widgets it kept, too, and refuses to guess when exact', async () => {
      const [first, second] = ((await save(both)).data.detail as Detail)
        .widgets!;
      const partial = {
        expectedRevision: 1,
        widgets: [second],
        layouts: everywhere([{ id: second.id, x: 0, y: 2, w: 4, h: 4 }]),
      };
      const refused = await save({ ...partial, exact: true });
      expect(refused.status).toBe(400);
      expect(refused.data.message).toContain(first.id);
      const saved = await save(partial);
      expect(saved.data.detail.widgets).toHaveLength(2);
      expect(await read()).toEqual(saved.data.detail);
    });

    it('refuses an overlap at the bottom of the grid when exact', async () => {
      // No row is left to move to, so fitting the layout changes nothing.
      const refused = await save({
        ...both,
        layouts: {
          ...both.layouts,
          mobile: [
            { id: 'new-1', x: 0, y: 10_000, w: 4, h: 2 },
            { id: 'new-2', x: 0, y: 10_000, w: 4, h: 2 },
          ],
        },
        exact: true,
      });
      expect(refused.status).toBe(400);
      expect(refused.data.message).toMatch(/overlap on mobile/);
      expect((await read()).widgets ?? []).toEqual([]);
    });

    it('refuses a draft that contradicts itself', async () => {
      const [placed] = ((await save(both)).data.detail as Detail).widgets!;
      const before = await read();
      const one = everywhere([{ id: placed.id, x: 0, y: 0, w: 4, h: 2 }]);
      for (const body of [
        // Kept and removed at once; without a place on one breakpoint; twice;
        // another widget under the id of a placement.
        {
          widgets: [placed],
          removedPlacementIds: [placed.id],
          layouts: one,
        },
        { widgets: [placed], layouts: { ...one, mobile: [] } },
        {
          widgets: [placed, { ...placed, id: 'again' }],
          layouts: one,
        },
        { widgets: [{ ...summary, id: placed.id }], layouts: one },
        { widgets: [placed] },
      ])
        expect({
          body,
          status: (await save({ expectedRevision: 1, ...body })).status,
        }).toEqual({ body, status: 400 });
      expect(
        (
          await save({
            expectedRevision: 1,
            widgets: [{ ...summary, widgetId: 'gone' }],
            layouts: everywhere([{ id: 'new-1', x: 0, y: 0, w: 4, h: 3 }]),
          })
        ).status,
      ).toBe(409);
      expect(await read()).toEqual(before);
    });

    it('takes a draft larger than an ordinary request', async () => {
      const many = Array.from({ length: 200 }, (_, index) => ({
        id: `new-${index}`,
        appId: 'app-notes',
        widgetId: `w${index}`,
      }));
      const [row] = await db.query.deployments.findMany();
      const manifest = row.manifestNormalized as { widgets: unknown };
      await db.update(schema.deployments).set({
        manifestNormalized: {
          ...manifest,
          widgets: many.map((item) => widget(item.widgetId)),
        } as typeof row.manifestNormalized,
      });
      const saved = await save({
        expectedRevision: 0,
        widgets: many,
        layouts: everywhere(
          many.map(({ id }, index) => ({ id, x: 0, y: index * 2, w: 4, h: 2 })),
        ),
        exact: true,
      });
      expect(saved.status).toBe(200);
      expect(saved.data.detail.widgets).toHaveLength(200);
    });
  });

  it('page the dashboard list in order', async () => {
    for (const name of ['Weekend', 'Travel'])
      await call('DashboardService/CreateDashboard', { name });
    const ids = (data: { dashboards?: { id: string }[] }) =>
      (data.dashboards ?? []).map((item) => item.id);
    const whole = (await call('DashboardService/ListDashboards')).data;
    expect(whole.nextCursor).toBeUndefined();
    expect(ids(whole)).toHaveLength(3);
    const first = (await call('DashboardService/ListDashboards', { limit: 2 }))
      .data;
    expect(first.nextCursor).toBe('2');
    const rest = (
      await call('DashboardService/ListDashboards', {
        limit: 2,
        cursor: first.nextCursor,
      })
    ).data;
    expect(rest.nextCursor).toBeUndefined();
    expect([...ids(first), ...ids(rest)]).toEqual(ids(whole));
  });

  it('reject malformed and unknown input without changing state', async () => {
    for (const [method, body, status] of [
      ['DashboardService/CreateDashboard', {}, 400],
      ['DashboardService/ListDashboards', { limit: 101 }, 400],
      ['DashboardService/ListDashboards', { cursor: '-1' }, 400],
      ['DashboardService/ListAvailableWidgets', { limit: 101 }, 400],
      ['DashboardService/CreateDashboard', { name: '   ' }, 400],
      ['DashboardService/UpdateDashboard', { id: 'home' }, 400],
      [
        'DashboardService/UpdateDashboard',
        { id: 'home', autoRefreshSeconds: 3601 },
        400,
      ],
      ['DashboardService/UpdateDashboard', { id: 'nope', name: 'X' }, 404],
      ['DashboardService/GetDashboard', { id: 'nope' }, 404],
      [
        'DashboardService/AddDashboardWidget',
        { dashboardId: 'home', app: 'notes', widgetId: 'nope' },
        404,
      ],
      [
        'DashboardService/AddDashboardWidget',
        { dashboardId: 'home', app: 'nope', widgetId: 'summary' },
        404,
      ],
      [
        'DashboardService/AddDashboardWidget',
        {
          dashboardId: 'home',
          app: 'notes',
          widgetId: 'summary',
          position: { breakpoint: 'watch' },
        },
        400,
      ],
      [
        'DashboardService/AddDashboardWidget',
        {
          dashboardId: 'home',
          app: 'notes',
          widgetId: 'summary',
          position: { breakpoint: 'mobile', x: 2, w: 4 },
        },
        400,
      ],
      [
        'DashboardService/SetDashboardWidgetLayout',
        { dashboardId: 'home', placementId: 'p' },
        400,
      ],
      [
        'DashboardService/SetDashboardWidgetLayout',
        {
          dashboardId: 'home',
          placementId: 'p',
          position: { breakpoint: 'desktop', x: 1 },
        },
        404,
      ],
      [
        'DashboardService/RemoveDashboardWidget',
        { dashboardId: 'home', placementId: 'p' },
        404,
      ],
      // The last dashboard is kept.
      ['DashboardService/DeleteDashboard', { id: 'home' }, 409],
    ] as const)
      expect({
        method,
        body,
        status: (await call(method, body)).status,
      }).toEqual({ method, body, status });
    const detail = (await call('DashboardService/GetDashboard', { id: 'home' }))
      .data.detail;
    expect(detail.widgets ?? []).toEqual([]);
    expect(detail.revision ?? 0).toBe(0);
  });
});
