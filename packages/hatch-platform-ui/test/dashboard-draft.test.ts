/**
 * The draft of a dashboard's widgets: what a change keeps, and the request
 * that saves it.
 */
import { describe, expect, it } from 'vitest';
import {
  addWidget,
  draftOf,
  dropWidget,
  layoutRequest,
  moveWidget,
  removeWidget,
  resizeWidget,
  sameDraft,
  shownLayout,
} from '../app/core/dashboard-draft';
import type { DashboardDraft } from '../app/core/dashboard-draft';
import { readAvailableWidgets, readDashboardDetail } from '../app/core/desk';
import type { Breakpoint } from '../app/core/desk';

const offered = (
  widgetId: string,
  supportedSizes: { w: number; h: number }[] = [],
) => ({
  appId: 'beds',
  appSlug: 'beds',
  appName: 'Beds',
  widgetId,
  name: widgetId,
  runtime: 'web',
  defaultSize: { w: 4, h: 3 },
  supportedSizes,
});

type Place = { id: string; x: number; y: number; w: number; h: number };
const row = (w: number): Place[] => [
  { id: 'p1', x: 0, y: 0, w, h: 2 },
  { id: 'p2', x: w, y: 0, w, h: 2 },
];

const detail = (
  layouts: Record<string, Place[]> = {
    desktop: row(4),
    tablet: row(4),
    mobile: row(2),
  },
  widgets: object[] = [
    { id: 'p1', ...offered('today') },
    { id: 'p2', ...offered('harvest') },
  ],
) =>
  readDashboardDetail({
    detail: {
      dashboard: { id: 'd1', name: 'Garden', pinned: true },
      widgets,
      layouts,
      revision: 4,
    },
  });

const BREAKPOINTS = ['desktop', 'tablet', 'mobile'] as const;
const place = (
  draft: DashboardDraft,
  id: string,
  at: Breakpoint = 'desktop',
) => {
  const item = shownLayout(draft, at).find((entry) => entry.id === id);
  return item && [item.x, item.y, item.w, item.h];
};
const changed = (draft: DashboardDraft | null): DashboardDraft => {
  if (!draft) throw new Error('nothing changed');
  return draft;
};

describe('a dashboard draft', () => {
  it('has every widget in every layout, also one the instance left out', () => {
    const draft = draftOf(
      detail({ desktop: row(4), tablet: row(4).slice(0, 1), mobile: [] }),
    );
    for (const breakpoint of BREAKPOINTS)
      expect(draft.layouts[breakpoint].map((entry) => entry.id).sort()).toEqual(
        ['p1', 'p2'],
      );
  });

  it('drops a widget where it is dragged, past the one below it', () => {
    const column = [
      { id: 'p1', x: 0, y: 0, w: 4, h: 2 },
      { id: 'p2', x: 0, y: 2, w: 4, h: 4 },
    ];
    const draft = draftOf(
      detail({ desktop: column, tablet: column, mobile: column }),
    );
    // Less than half of the one below is covered: nothing moves.
    expect(dropWidget(draft, 'desktop', 'p1', { x: 0, y: 1 })).toBeNull();
    const below = changed(dropWidget(draft, 'desktop', 'p1', { x: 0, y: 2 }));
    expect(place(below, 'p1')).toEqual([0, 4, 4, 2]);
    expect(place(below, 'p2')).toEqual([0, 0, 4, 4]);
    expect(place(below, 'p1', 'tablet')).toEqual([0, 0, 4, 2]);
    // Onto the one above: that one moves down.
    const above = changed(dropWidget(draft, 'desktop', 'p2', { x: 0, y: 0 }));
    expect(place(above, 'p1')).toEqual([0, 4, 4, 2]);
    // Beyond the last column it stays inside; it rises to the top there.
    const beside = changed(dropWidget(draft, 'desktop', 'p2', { x: 20, y: 9 }));
    expect(place(beside, 'p2')).toEqual([8, 0, 4, 4]);
    expect(dropWidget(draft, 'desktop', 'p1', { x: -3, y: -1 })).toBeNull();
    expect(dropWidget(draft, 'desktop', 'gone', { x: 0, y: 0 })).toBeNull();
  });

  it('adds a widget below the others at its size, once', () => {
    const [today, tank] = readAvailableWidgets({
      widgets: [
        offered('today'),
        offered('tank', [
          { w: 3, h: 2 },
          { w: 6, h: 4 },
        ]),
      ],
    });
    const draft = draftOf(detail());
    expect(addWidget(draft, today, 'new-1')).toBe(draft);
    const added = addWidget(draft, tank, 'new-1');
    expect(place(added, 'new-1')).toEqual([0, 2, 3, 2]);
    for (const breakpoint of BREAKPOINTS)
      expect(added.layouts[breakpoint]).toHaveLength(3);
  });

  it('moves and sizes a widget in one layout only, within its limits', () => {
    const draft = draftOf(detail());
    // Past the other one, which takes its place.
    const moved = changed(moveWidget(draft, 'desktop', 'p1', 1, 0));
    expect(place(moved, 'p1')?.[0]).toBeGreaterThan(0);
    expect(moved.layouts.tablet).toBe(draft.layouts.tablet);
    expect(moveWidget(draft, 'desktop', 'p1', -1, 0)).toBeNull();
    expect(moveWidget(draft, 'desktop', 'p1', 0, -1)).toBeNull();

    const wider = changed(resizeWidget(draft, 'desktop', 'p1', { w: 5, h: 2 }));
    expect(place(wider, 'p1')).toEqual([0, 0, 5, 2]);
    // What was beside it makes room.
    expect(place(wider, 'p2')).toEqual([4, 2, 4, 2]);
    expect(wider.layouts.mobile).toBe(draft.layouts.mobile);
    expect(resizeWidget(draft, 'desktop', 'p1', { w: 4, h: 2 })).toBeNull();
    // Widening the last one keeps it on the grid.
    const last = changed(resizeWidget(draft, 'tablet', 'p2', { w: 6, h: 2 }));
    const at = place(last, 'p2', 'tablet') as number[];
    expect(at[0] + at[2]).toBeLessThanOrEqual(8);
  });

  it('is the same as one saved under other ids, in any order', () => {
    const [tank] = readAvailableWidgets({ widgets: [offered('tank')] });
    const draft = addWidget(draftOf(detail()), tank, 'new-1');
    const named = (places: readonly Place[]) =>
      places
        .map((entry) => ({ ...entry, id: entry.id.replace('new-1', 'p9') }))
        .reverse();
    const saved = detail(
      {
        desktop: named(draft.layouts.desktop),
        tablet: named(draft.layouts.tablet),
        mobile: named(draft.layouts.mobile),
      },
      [
        { id: 'p9', ...offered('tank') },
        { id: 'p1', ...offered('today') },
        { id: 'p2', ...offered('harvest') },
      ],
    );
    expect(sameDraft(draft, draftOf(saved))).toBe(true);
    expect(sameDraft(draft, draftOf(detail()))).toBe(false);
    expect(
      sameDraft(draft, changed(moveWidget(draft, 'mobile', 'new-1', 0, -1))),
    ).toBe(false);
  });

  it('names what to take off, but not a widget added again', () => {
    const baseline = draftOf(detail());
    const [harvest] = readAvailableWidgets({ widgets: [offered('harvest')] });
    const without = removeWidget(baseline, 'p2');
    expect(layoutRequest('d1', baseline, without)).toMatchObject({
      dashboardId: 'd1',
      expectedRevision: 4,
      widgets: [{ id: 'p1', appId: 'beds', widgetId: 'today' }],
      removedPlacementIds: ['p2'],
    });
    const again = layoutRequest(
      'd1',
      baseline,
      addWidget(without, harvest, 'new-1'),
    );
    expect(again.removedPlacementIds).toEqual([]);
    expect(again.widgets.map((entry) => entry.id)).toEqual(['p1', 'new-1']);
  });
});
