/**
 * The draft of a dashboard's widgets and their layouts while the user edits
 * them, and the one request that saves it. Every change keeps each widget in
 * the layout of every breakpoint, as the instance asks for it; moving and
 * resizing change one breakpoint only. The rules are the Web editor's
 * (`shared/dashboard-layout.gen.ts`). Pure, so it is unit-tested.
 */
import { widgetKey } from './desk';
import type {
  AvailableWidget,
  Breakpoint,
  DashboardDetail,
  DeskWidget,
  TilePlace,
} from './desk';
import {
  DASHBOARD_BREAKPOINT_ORDER,
  DASHBOARD_COLUMNS,
  compactDashboardLayout,
  deriveDashboardLayouts,
  fitWidgetSize,
  moveDashboardLayoutItem,
  placeDashboardLayoutItem,
  supportedSizesForBreakpoint,
} from './shared/dashboard-layout.gen';
import type {
  DashboardLayoutItem,
  DashboardLayouts,
  GridSize,
} from './shared/dashboard-layout.gen';

export type DashboardDraft = {
  /** What it was made from. */
  revision: number;
  widgets: readonly DeskWidget[];
  layouts: DashboardLayouts;
};

/** What `SaveDashboardLayout` takes. */
export type LayoutRequest = {
  dashboardId: string;
  expectedRevision: number;
  widgets: { id: string; appId: string; widgetId: string }[];
  /** The placements to take off: one the request leaves out stays. */
  removedPlacementIds: string[];
  layouts: DashboardLayouts;
};

const sorted = (widgets: readonly DeskWidget[]) =>
  widgets.map((widget, sortOrder) => ({
    ...widget,
    supportedSizes: [...widget.supportedSizes],
    sortOrder,
  }));

export function draftOf(detail: DashboardDetail): DashboardDraft {
  const items = (breakpoint: Breakpoint): DashboardLayoutItem[] =>
    detail.widgets.flatMap(({ id }) => {
      const places = detail.layouts[breakpoint];
      return Object.hasOwn(places, id) ? [{ id, ...places[id] }] : [];
    });
  return {
    revision: detail.revision,
    widgets: detail.widgets,
    // The instance lays every widget out; one it did not gets a place.
    layouts: deriveDashboardLayouts(sorted(detail.widgets), {
      desktop: items('desktop'),
      tablet: items('tablet'),
      mobile: items('mobile'),
    }),
  };
}

/** The layout as the Desk shows it, its gaps closed. */
export function shownLayout(
  draft: DashboardDraft,
  breakpoint: Breakpoint,
): DashboardLayoutItem[] {
  return compactDashboardLayout(draft.layouts[breakpoint]);
}

const withLayout = (
  draft: DashboardDraft,
  breakpoint: Breakpoint,
  layout: DashboardLayoutItem[],
): DashboardDraft => ({
  ...draft,
  layouts: { ...draft.layouts, [breakpoint]: layout },
});

/** Adds `widget` below the others, at its own size; `id` is any no other
 * widget has, until the instance gives it one. The same draft when the
 * dashboard has the widget already. */
export function addWidget(
  draft: DashboardDraft,
  widget: AvailableWidget,
  id: string,
): DashboardDraft {
  if (draft.widgets.some((entry) => widgetKey(entry) === widgetKey(widget)))
    return draft;
  const widgets = [...draft.widgets, { ...widget, id }];
  const y = draft.layouts.desktop.reduce(
    (bottom, item) => Math.max(bottom, item.y + item.h),
    0,
  );
  const size = fitWidgetSize(
    { supportedSizes: [...widget.supportedSizes] },
    widget.defaultSize,
    'desktop',
  );
  return {
    ...draft,
    widgets,
    layouts: deriveDashboardLayouts(sorted(widgets), {
      ...draft.layouts,
      desktop: [...draft.layouts.desktop, { id, x: 0, y, ...size }],
    }),
  };
}

export function removeWidget(
  draft: DashboardDraft,
  id: string,
): DashboardDraft {
  const without = (breakpoint: Breakpoint) =>
    draft.layouts[breakpoint].filter((item) => item.id !== id);
  return {
    ...draft,
    widgets: draft.widgets.filter((widget) => widget.id !== id),
    layouts: {
      desktop: without('desktop'),
      tablet: without('tablet'),
      mobile: without('mobile'),
    },
  };
}

/** Moves a widget one step, past the one next to it where that is what it
 * takes; `null` when it can go no further that way. */
export function moveWidget(
  draft: DashboardDraft,
  breakpoint: Breakpoint,
  id: string,
  dx: number,
  dy: number,
): DashboardDraft | null {
  const layout = moveDashboardLayoutItem(
    shownLayout(draft, breakpoint),
    id,
    dx,
    dy,
    DASHBOARD_COLUMNS[breakpoint],
  );
  return layout && withLayout(draft, breakpoint, layout);
}

/** Puts a widget where the user drags it: column `x` and row `y` of its
 * corner. What it lands on moves down; one that was below it moves up past
 * it once the widget covers the upper half, or else it could only be passed
 * by going all the way below it. `null` when that changes nothing. */
export function dropWidget(
  draft: DashboardDraft,
  breakpoint: Breakpoint,
  id: string,
  to: { x: number; y: number },
): DashboardDraft | null {
  const layout = shownLayout(draft, breakpoint);
  const item = layout.find((entry) => entry.id === id);
  if (!item) return null;
  const limit = DASHBOARD_COLUMNS[breakpoint] - item.w;
  const x = Math.min(limit, Math.max(0, Math.round(to.x)));
  let y = Math.max(0, Math.round(to.y));
  const bottom = y + item.h;
  for (const other of layout)
    if (
      other.y >= item.y + item.h &&
      other.x < x + item.w &&
      other.x + other.w > x &&
      other.y + other.h / 2 <= bottom
    )
      y = Math.max(y, other.y + other.h);
  const next = placeDashboardLayoutItem(layout, { ...item, x, y });
  const was = new Map(layout.map((entry) => [entry.id, entry]));
  return next.every(
    (entry) =>
      entry.x === was.get(entry.id)?.x && entry.y === was.get(entry.id)?.y,
  )
    ? null
    : withLayout(draft, breakpoint, next);
}

/** Gives a widget the size nearest to `size` that it takes, moving what is
 * in the way down; `null` when that is the size it has. */
export function resizeWidget(
  draft: DashboardDraft,
  breakpoint: Breakpoint,
  id: string,
  size: GridSize,
): DashboardDraft | null {
  const layout = shownLayout(draft, breakpoint);
  const item = layout.find((entry) => entry.id === id);
  const widget = draft.widgets.find((entry) => entry.id === id);
  if (!item || !widget) return null;
  const fit = fitWidgetSize(
    { supportedSizes: [...widget.supportedSizes] },
    size,
    breakpoint,
  );
  if (fit.w === item.w && fit.h === item.h) return null;
  return withLayout(
    draft,
    breakpoint,
    placeDashboardLayoutItem(layout, {
      ...item,
      ...fit,
      x: Math.min(item.x, DASHBOARD_COLUMNS[breakpoint] - fit.w),
    }),
  );
}

/** The sizes a widget takes at `breakpoint`; empty for any. */
export const sizesOf = (
  widget: DeskWidget,
  breakpoint: Breakpoint,
): GridSize[] =>
  supportedSizesForBreakpoint([...widget.supportedSizes], breakpoint);

/** Whether both have the same widgets in the same places. Widgets are told
 * apart by App and widget: a saved one comes back with another id. */
export function sameDraft(a: DashboardDraft, b: DashboardDraft): boolean {
  const said = (draft: DashboardDraft) => {
    const keys = new Map(
      draft.widgets.map((widget) => [widget.id, widgetKey(widget)]),
    );
    const place = ({ id, x, y, w, h }: { id: string } & TilePlace) =>
      JSON.stringify([keys.get(id) ?? null, x, y, w, h]);
    return JSON.stringify([
      [...keys.values()].sort(),
      ...DASHBOARD_BREAKPOINT_ORDER.map((breakpoint) =>
        draft.layouts[breakpoint].map(place).sort(),
      ),
    ]);
  };
  return said(a) === said(b);
}

/** The request that saves `draft`, made from `baseline`. */
export function layoutRequest(
  dashboardId: string,
  baseline: DashboardDraft,
  draft: DashboardDraft,
): LayoutRequest {
  const kept = new Set(draft.widgets.map(widgetKey));
  return {
    dashboardId,
    expectedRevision: draft.revision,
    widgets: draft.widgets.map(({ id, appId, widgetId }) => ({
      id,
      appId,
      widgetId,
    })),
    removedPlacementIds: baseline.widgets
      .filter((widget) => !kept.has(widgetKey(widget)))
      .map(({ id }) => id),
    layouts: draft.layouts,
  };
}
