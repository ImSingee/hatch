/**
 * The Desk as the public API gives it (`DashboardService`, `PinService`,
 * the CLI's `hatch dashboard` and `hatch pin`): the user's dashboards in
 * their order, one dashboard's widgets and their layouts, and the pinned
 * Apps. Pure readers and rules, so they are unit-tested.
 */
import type { AppsOpenRequest, WidgetUnits } from '../host/contract';
import { UiError } from './errors';
import { record } from './types';

export type DashboardSummary = {
  id: string;
  name: string;
  /** `null` when it has none. */
  description: string | null;
  pinned: boolean;
  /** Seconds between automatic refreshes; 0 is off. */
  autoRefreshSeconds: number;
};

/** How a widget runs: a script in a web frame, or the App's native
 * package on the widget's surface. */
export type WidgetRuntime = 'web' | 'native';

/** A widget placed on a dashboard. */
export type DeskWidget = {
  /** The placement: one widget placed twice is two. */
  id: string;
  appId: string;
  appSlug: string;
  appName: string;
  /** The widget's id in its App's manifest. */
  widgetId: string;
  name: string;
  /** `null` for a runtime this UI does not know, or the instance does not
   * name (`runtimeNamed`): the card says which. */
  runtime: WidgetRuntime | null;
  /** Whether the instance says how the widget runs; one too old for that
   * leaves it out. */
  runtimeNamed: boolean;
};

export type TilePlace = { x: number; y: number; w: number; h: number };

/** Grid widths of the Web Desk and the Mobile app. */
export type Breakpoint = 'desktop' | 'tablet' | 'mobile';

export type DashboardDetail = {
  dashboard: DashboardSummary;
  /** In the desktop layout's reading order. */
  widgets: DeskWidget[];
  /** Where each placement sits, by breakpoint and placement id. */
  layouts: Readonly<Record<Breakpoint, Readonly<Record<string, TilePlace>>>>;
  revision: number;
};

export type PinnedApp = {
  /** The pin: an App may be pinned more than once. */
  id: string;
  appId: string;
  appSlug: string;
  label: string;
  /** The App route the pin opens (a bare fragment); `''` for its home. */
  route: string;
  appStatus: string;
};

/** The columns of each breakpoint, as the Web Desk lays them out. */
export const COLUMNS: Readonly<Record<Breakpoint, number>> = {
  desktop: 12,
  tablet: 8,
  mobile: 4,
};

/** The breakpoint of a pane `width` points wide. */
export function breakpointOf(width: number): Breakpoint {
  return width >= 960 ? 'desktop' : width >= 600 ? 'tablet' : 'mobile';
}

/** The intervals the refresh menu offers, as the Web and Mobile do. */
export const REFRESH_PRESETS: readonly number[] = [
  0, 5, 10, 30, 60, 300, 900, 1800, 3600,
];

const ID = /^[A-Za-z0-9_-]{1,191}$/;
/** A widget id, as an App manifest allows one (`widgetSchema`). */
const WIDGET_ID = /^[A-Za-z0-9_-]{1,191}$/;
const MAX_ROWS = 100;

function string(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function count(value: unknown, max: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
    ? Math.min(value, max)
    : 0;
}

function readDashboard(value: unknown): DashboardSummary | null {
  if (!record(value)) return null;
  const id = string(value.id);
  if (!id || !ID.test(id)) return null;
  return {
    id,
    name: string(value.name) ?? '',
    description: string(value.description)?.trim() || null,
    pinned: value.pinned === true,
    autoRefreshSeconds: count(value.autoRefreshSeconds, 3600),
  };
}

/** Reads `ListDashboards`' answer: the dashboards in the user's order. */
export function readDashboardList(value: unknown): DashboardSummary[] {
  const list = record(value) ? (value.dashboards ?? []) : null;
  if (!Array.isArray(list))
    throw new UiError('invalid_response', 'The instance sent no dashboards.');
  return list.flatMap((entry) => {
    const dashboard = readDashboard(entry);
    return dashboard ? [dashboard] : [];
  });
}

/** Reads the dashboard `CreateDashboard` and `UpdateDashboard` answer. */
export function readDashboardUpdate(value: unknown): DashboardSummary {
  const dashboard = record(value) ? readDashboard(value.dashboard) : null;
  if (!dashboard)
    throw new UiError('invalid_response', 'The instance sent no dashboard.');
  return dashboard;
}

function readWidget(value: unknown): DeskWidget | null {
  if (!record(value)) return null;
  const id = string(value.id);
  const appId = string(value.appId);
  const appSlug = string(value.appSlug);
  const widgetId = string(value.widgetId);
  if (
    !id ||
    !ID.test(id) ||
    !appId ||
    !ID.test(appId) ||
    !appSlug ||
    !ID.test(appSlug) ||
    !widgetId ||
    !WIDGET_ID.test(widgetId)
  )
    return null;
  return {
    id,
    appId,
    appSlug,
    appName: string(value.appName) || appSlug,
    widgetId,
    name: string(value.name) || widgetId,
    runtime:
      value.runtime === 'web' || value.runtime === 'native'
        ? value.runtime
        : null,
    runtimeNamed: Boolean(string(value.runtime)),
  };
}

function readPlaces(
  value: unknown,
  columns: number,
): Readonly<Record<string, TilePlace>> {
  if (!Array.isArray(value)) return {};
  const places: Record<string, TilePlace> = {};
  for (const entry of value) {
    if (!record(entry)) continue;
    const id = string(entry.id);
    if (!id || !ID.test(id) || Object.hasOwn(places, id)) continue;
    const w = Math.max(1, count(entry.w, columns));
    places[id] = {
      x: Math.min(count(entry.x, columns), columns - w),
      y: count(entry.y, 10_000),
      w,
      h: Math.max(1, count(entry.h, MAX_ROWS)),
    };
  }
  return places;
}

/** Reads `GetDashboard`'s answer. */
export function readDashboardDetail(value: unknown): DashboardDetail {
  const detail = record(value) ? value.detail : null;
  const dashboard = record(detail) ? readDashboard(detail.dashboard) : null;
  if (!record(detail) || !dashboard)
    throw new UiError('invalid_response', 'The instance sent no dashboard.');
  const seen = new Set<string>();
  const widgets = (Array.isArray(detail.widgets) ? detail.widgets : [])
    .flatMap((entry) => {
      const widget = readWidget(entry);
      return widget ? [widget] : [];
    })
    .filter((widget) => !seen.has(widget.id) && seen.add(widget.id));
  const layouts = record(detail.layouts) ? detail.layouts : {};
  return {
    dashboard,
    widgets,
    layouts: {
      desktop: readPlaces(layouts.desktop, COLUMNS.desktop),
      tablet: readPlaces(layouts.tablet, COLUMNS.tablet),
      mobile: readPlaces(layouts.mobile, COLUMNS.mobile),
    },
    revision: count(detail.revision, Number.MAX_SAFE_INTEGER),
  };
}

/**
 * Where each widget sits at `breakpoint`. The instance lays every widget
 * out at every breakpoint; one it did not is put below the others, a
 * column wide on a phone and a third of the width elsewhere, so no widget
 * goes missing. Then the gaps close as on the Web (`compactDashboardLayout`
 * in `src/lib/dashboard-layout.ts`, which the Web and Mobile grids follow):
 * a stored layout keeps the rows of widgets it no longer shows.
 */
export function placesAt(
  detail: DashboardDetail,
  breakpoint: Breakpoint,
): { widget: DeskWidget; place: TilePlace }[] {
  const columns = COLUMNS[breakpoint];
  const layout = detail.layouts[breakpoint];
  const laid = detail.widgets.flatMap((widget) =>
    Object.hasOwn(layout, widget.id)
      ? [{ widget, place: layout[widget.id] }]
      : [],
  );
  let bottom = laid.reduce(
    (most, { place }) => Math.max(most, place.y + place.h),
    0,
  );
  const unlaid = detail.widgets
    .filter((widget) => !Object.hasOwn(layout, widget.id))
    .map((widget) => {
      const place = {
        x: 0,
        y: bottom,
        w: breakpoint === 'mobile' ? columns : Math.ceil(columns / 3),
        h: 2,
      };
      bottom += place.h;
      return { widget, place };
    });
  return compact([...laid, ...unlaid]);
}

type Placed = { widget: DeskWidget; place: TilePlace };

const overlaps = (a: TilePlace, b: TilePlace) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Moves every widget up until it meets the top or another widget, in
 * order of row, column and id; the entries keep their order. */
function compact(entries: Placed[]): Placed[] {
  const order = [...entries].sort(
    (a, b) =>
      a.place.y - b.place.y ||
      a.place.x - b.place.x ||
      a.widget.id.localeCompare(b.widget.id),
  );
  const done: TilePlace[] = [];
  const moved = new Map<string, TilePlace>();
  for (const { widget, place } of order) {
    let y = place.y;
    while (
      y > 0 &&
      !done.some((other) => overlaps({ ...place, y: y - 1 }, other))
    )
      y -= 1;
    const next = { ...place, y };
    done.push(next);
    moved.set(widget.id, next);
  }
  return entries.map(({ widget, place }) => ({
    widget,
    place: moved.get(widget.id) ?? place,
  }));
}

/** The dashboard to show: the one the user picked while it is listed,
 * else the first pinned one, else the first; `null` with none. */
export function shownDashboard(
  dashboards: readonly DashboardSummary[],
  picked: string | null,
): DashboardSummary | null {
  return (
    dashboards.find((dashboard) => dashboard.id === picked) ??
    dashboards.find((dashboard) => dashboard.pinned) ??
    dashboards[0] ??
    null
  );
}

function readPin(value: unknown): PinnedApp | null {
  if (!record(value)) return null;
  const id = string(value.id);
  const appId = string(value.appId);
  const appSlug = string(value.appSlug);
  if (
    !id ||
    !ID.test(id) ||
    !appId ||
    !ID.test(appId) ||
    !appSlug ||
    !ID.test(appSlug)
  )
    return null;
  const route = string(value.entryHash) ?? '';
  return {
    id,
    appId,
    appSlug,
    label: string(value.label) || appSlug,
    route: route.length <= 2048 ? route.replace(/^#/, '') : '',
    appStatus: string(value.appStatus) ?? '',
  };
}

/** Reads `ListPins`' answer: the pinned Apps in the user's order, those of
 * archived Apps left out as every client does. */
export function readPins(value: unknown): PinnedApp[] {
  const list = record(value) ? (value.appPins ?? []) : null;
  if (!Array.isArray(list))
    throw new UiError('invalid_response', 'The instance sent no pins.');
  return list.flatMap((entry) => {
    const pin = readPin(entry);
    return pin && pin.appStatus !== 'archived' ? [pin] : [];
  });
}

/** Reads `PinApp`'s answer. */
export function readPinned(value: unknown): PinnedApp {
  const pin = record(value) ? readPin(value.pin) : null;
  if (!pin) throw new UiError('invalid_response', 'The instance sent no pin.');
  return pin;
}

/** What `apps.open` sends to run a native widget on its placement. */
export function widgetOpenRequest(
  widget: DeskWidget,
  units: WidgetUnits,
  dashboardId: string,
): AppsOpenRequest {
  return {
    appId: widget.appId,
    slug: widget.appSlug,
    name: widget.appName,
    runtime: widget.runtime ?? 'native',
    surface: `widget:${widget.widgetId}`,
    route: '',
    widget: {
      instanceId: widget.id,
      units,
      ...(widget.runtime === 'web' ? { dashboardId } : {}),
    },
  };
}
