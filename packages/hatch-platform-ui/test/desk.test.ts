/**
 * What the Desk reads from the public API, and the sign-in handoff its web
 * widgets use: entries the UI cannot use are left out, every widget gets a
 * place at every width, and a handoff never leaves the instance.
 */
import { describe, expect, it } from 'vitest';
import {
  breakpointOf,
  placesAt,
  readDashboardDetail,
  readDashboardList,
  readPins,
  shownDashboard,
  shownPins,
} from '../app/core/desk';
import {
  handoffCompleted,
  handoffPage,
  readHandoff,
} from '../app/core/handoff';

const ORIGIN = 'https://hatch.example.test';

const widget = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  appId: 'a1',
  appSlug: 'garden-weather',
  appName: 'Garden weather',
  widgetId: 'forecast',
  name: 'Forecast',
  runtime: 'native',
  ...extra,
});

describe('Desk data', () => {
  it('lists dashboards in order, and shows the picked, else the first pinned one', () => {
    const list = readDashboardList({
      dashboards: [
        { id: 'd1', name: 'Beds', pinned: false, autoRefreshSeconds: 0 },
        { id: '../d2', name: 'Bad' },
        { id: 'd3', name: 'Greenhouse', pinned: true, autoRefreshSeconds: 60 },
      ],
    });
    expect(list.map((entry) => entry.id)).toEqual(['d1', 'd3']);
    expect(shownDashboard(list, null)?.id).toBe('d3');
    expect(shownDashboard(list, 'd1')?.id).toBe('d1');
    // A pick that left the list falls back.
    expect(shownDashboard(list, 'gone')?.id).toBe('d3');
    expect(shownDashboard([], null)).toBeNull();
    expect(readDashboardList({})).toEqual([]);
    expect(() => readDashboardList({ dashboards: 'd1' })).toThrow(
      'The instance sent no dashboards.',
    );
  });

  it('places every widget at every width, those the layout misses below the rest', () => {
    const detail = readDashboardDetail({
      detail: {
        dashboard: { id: 'd1', name: 'Beds', pinned: true },
        widgets: [
          widget('p1'),
          widget('p2', { runtime: 'web' }),
          widget('p3', { runtime: 'flash' }),
          widget('p1'),
          widget('p4', { widgetId: '../x' }),
        ],
        layouts: {
          desktop: [
            { id: 'p1', x: 10, y: 0, w: 6, h: 2 },
            { id: 'p2', x: 0, y: 2, w: 4, h: 1 },
            { id: 'p3', x: 4, y: 2, w: 4, h: 300 },
          ],
          mobile: [{ id: 'p1', x: 0, y: 0, w: 4, h: 2 }],
        },
        revision: 3,
      },
    });
    expect(detail.widgets.map((entry) => [entry.id, entry.runtime])).toEqual([
      ['p1', 'native'],
      ['p2', 'web'],
      ['p3', null],
    ]);
    // A wide placement is moved back onto the grid, and a tall one cut;
    // the others rise as far as it lets them.
    expect(placesAt(detail, 'desktop').map(({ place }) => place)).toEqual([
      { x: 6, y: 0, w: 6, h: 2 },
      { x: 0, y: 0, w: 4, h: 1 },
      { x: 4, y: 2, w: 4, h: 100 },
    ]);
    expect(
      placesAt(detail, 'mobile').map(({ widget: entry, place }) => [
        entry.id,
        place,
      ]),
    ).toEqual([
      ['p1', { x: 0, y: 0, w: 4, h: 2 }],
      ['p2', { x: 0, y: 2, w: 4, h: 2 }],
      ['p3', { x: 0, y: 4, w: 4, h: 2 }],
    ]);
    expect(breakpointOf(1200)).toBe('desktop');
    expect(breakpointOf(700)).toBe('tablet');
    expect(breakpointOf(390)).toBe('mobile');
  });

  // A stored layout keeps the rows of widgets it no longer shows (removed,
  // or of an App that is gone); the Web closes the gaps, and so does the
  // Desk.
  it('closes the gaps widgets left above the others, as the Web does', () => {
    const detail = readDashboardDetail({
      detail: {
        dashboard: { id: 'd1', name: 'Beds', pinned: true },
        widgets: [widget('b'), widget('c'), widget('d')],
        layouts: {
          desktop: [
            { id: 'a', x: 0, y: 0, w: 12, h: 3 },
            { id: 'b', x: 0, y: 3, w: 12, h: 3 },
            { id: 'c', x: 0, y: 8, w: 6, h: 2 },
            { id: 'd', x: 6, y: 9, w: 6, h: 2 },
          ],
        },
        revision: 1,
      },
    });
    expect(
      placesAt(detail, 'desktop').map(({ widget: entry, place }) => [
        entry.id,
        place,
      ]),
    ).toEqual([
      ['b', { x: 0, y: 0, w: 12, h: 3 }],
      ['c', { x: 0, y: 3, w: 6, h: 2 }],
      ['d', { x: 6, y: 3, w: 6, h: 2 }],
    ]);
  });

  it('shows pins without those of archived Apps, each with its route', () => {
    expect(
      shownPins(
        readPins({
          appPins: [
            {
              id: 'n1',
              appId: 'a1',
              appSlug: 'harvest-log',
              label: 'Harvest',
              entryHash: '#/beds',
              appStatus: 'deployed',
            },
            {
              id: 'n2',
              appId: 'a2',
              appSlug: 'old',
              label: 'Old',
              appStatus: 'archived',
            },
            { id: 'n3', appId: 'a3', appSlug: 'bad slug', label: 'Bad' },
          ],
        }),
      ),
    ).toEqual([
      {
        id: 'n1',
        appId: 'a1',
        appSlug: 'harvest-log',
        label: 'Harvest',
        route: '/beds',
        appStatus: 'deployed',
      },
    ]);
  });
});

describe('Web widget handoff', () => {
  const answer = {
    url: `${ORIGIN}/api/auth/handoffs/consume`,
    ticket: 'abc_DEF-123',
    expiresAt: '2026-12-08T00:01:00.000Z',
    completionUrl: `${ORIGIN}/api/auth/handoffs/complete`,
  };

  it('posts the ticket on the instance, never in an address', () => {
    const handoff = readHandoff(answer, ORIGIN);
    const page = handoffPage(handoff);
    expect(page).toContain(
      `action="${ORIGIN}/api/auth/handoffs/consume" enctype="application/x-www-form-urlencoded"`,
    );
    expect(page).toContain('name="ticket" value="abc_DEF-123"');
    // `no-referrer` would send `Origin: null`, which the instance refuses.
    expect(page).toContain('<meta name="referrer" content="same-origin">');
    expect(handoffCompleted(`${answer.completionUrl}?x=1`, handoff)).toBe(true);
    expect(handoffCompleted(`${ORIGIN}/login`, handoff)).toBe(false);
  });

  // Android's WebView folds a navigation begun while the page still loads
  // into that load and reports no load for the completion page, so the
  // widget never left the handoff (seen on the Android client).
  it('posts the ticket only once the handoff page has loaded', () => {
    const page = handoffPage(readHandoff(answer, ORIGIN));
    const script = /<script>([\s\S]*)<\/script>/.exec(page)?.[1];
    expect(script).toBeDefined();
    const listeners: Record<string, (() => void)[]> = {};
    let submitted = 0;
    new Function('addEventListener', 'document', script ?? '')(
      (type: string, listener: () => void) => {
        (listeners[type] ??= []).push(listener);
      },
      { forms: [{ submit: () => (submitted += 1) }] },
    );
    expect(submitted).toBe(0);
    for (const listener of listeners.load ?? []) listener();
    expect(submitted).toBe(1);
  });

  it('refuses a handoff that would leave the instance or hide markup', () => {
    for (const bad of [
      {
        ...answer,
        url: 'https://elsewhere.example.test/api/auth/handoffs/consume',
      },
      { ...answer, url: `${ORIGIN}/api/auth/handoffs/consume?ticket=x` },
      { ...answer, url: `${ORIGIN}/login` },
      { ...answer, completionUrl: 'https://elsewhere.example.test/done' },
      { ...answer, ticket: '"><script>alert(1)</script>' },
      { ...answer, ticket: '' },
    ])
      expect(() => readHandoff(bad, ORIGIN)).toThrow(
        'The instance sent no handoff.',
      );
  });
});
