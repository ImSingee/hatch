/**
 * The Desk as the public API gives it (`DashboardService`, `PinService`,
 * the CLI's `hatch dashboard` and `hatch pin`): the user's dashboards in
 * their order, one dashboard's widgets and their layouts, and the pinned
 * Apps. Pure readers and rules, so they are unit-tested.
 */
import type { AppsOpenRequest, WidgetUnits } from '../host/contract';
import { readReserved } from './apps';
import type { AppTarget } from './apps';
import { UiError } from './errors';
import {
  DASHBOARD_COLUMNS,
  DASHBOARD_MAX_HEIGHT,
  compactDashboardLayout,
  dashboardBreakpointForWidth,
} from './shared/dashboard-layout.gen';
import type {
  DashboardBreakpoint,
  GridSize,
} from './shared/dashboard-layout.gen';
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
  /** The keyboard chords its App keeps for itself, when there are any. */
  reserved?: readonly string[];
  /** The size it is added at, in grid units. */
  defaultSize: GridSize;
  /** The only sizes it takes; empty for any. */
  supportedSizes: readonly GridSize[];
};

/** A widget an App offers, to put on a dashboard. */
export type AvailableWidget = Omit<DeskWidget, 'id'>;

/** Tells an App's widget from others: a dashboard has each once. */
export const widgetKey = (
  widget: Pick<DeskWidget, 'appId' | 'widgetId'>,
): string => JSON.stringify([widget.appId, widget.widgetId]);

export type TilePlace = { x: number; y: number; w: number; h: number };

/** Grid widths of the Web Desk and the Mobile app. */
export type Breakpoint = DashboardBreakpoint;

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
export const COLUMNS: Readonly<Record<Breakpoint, number>> = DASHBOARD_COLUMNS;

/** The breakpoint of a pane `width` points wide. */
export const breakpointOf = dashboardBreakpointForWidth;

/** The intervals the refresh menu offers, as the Web and Mobile do. */
export const REFRESH_PRESETS: readonly number[] = [
  0, 5, 10, 30, 60, 300, 900, 1800, 3600,
];

const ID = /^[A-Za-z0-9_-]{1,191}$/;
/** A widget id, as an App manifest allows one (`widgetSchema`), and no longer
 * than one that can be saved (`DashboardDraftWidget.widget_id`). */
const WIDGET_ID = /^[A-Za-z0-9_-]{1,200}$/;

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

function readSize(value: unknown): GridSize | null {
  if (!record(value)) return null;
  const w = count(value.w, COLUMNS.desktop);
  const h = count(value.h, DASHBOARD_MAX_HEIGHT);
  return w > 0 && h > 0 ? { w, h } : null;
}

function readOffered(value: unknown): AvailableWidget | null {
  if (!record(value)) return null;
  const appId = string(value.appId);
  const appSlug = string(value.appSlug);
  const widgetId = string(value.widgetId);
  if (
    !appId ||
    !ID.test(appId) ||
    !appSlug ||
    !ID.test(appSlug) ||
    !widgetId ||
    !WIDGET_ID.test(widgetId)
  )
    return null;
  const reserved = readReserved(value.reservedShortcuts);
  return {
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
    defaultSize: readSize(value.defaultSize) ?? { w: 3, h: 2 },
    supportedSizes: (Array.isArray(value.supportedSizes)
      ? value.supportedSizes
      : []
    ).flatMap((entry) => readSize(entry) ?? []),
    ...(reserved.length > 0 ? { reserved } : {}),
  };
}

function readWidget(value: unknown): DeskWidget | null {
  const widget = readOffered(value);
  const id = record(value) ? string(value.id) : null;
  return widget && id && ID.test(id) ? { id, ...widget } : null;
}

/** Reads `ListAvailableWidgets`' answer. */
export function readAvailableWidgets(value: unknown): AvailableWidget[] {
  const list = record(value) ? (value.widgets ?? []) : null;
  if (!Array.isArray(list))
    throw new UiError('invalid_response', 'The instance sent no widgets.');
  return list.flatMap((entry) => readOffered(entry) ?? []);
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
      h: Math.max(1, count(entry.h, DASHBOARD_MAX_HEIGHT)),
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
 * goes missing. Then the gaps close as on the Web: a stored layout keeps the
 * rows of widgets it no longer shows.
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
  const entries = [...laid, ...unlaid];
  const places = new Map(
    compactDashboardLayout(
      entries.map(({ widget, place }) => ({ id: widget.id, ...place })),
    ).map(({ id, ...place }) => [id, place]),
  );
  return entries.map(({ widget, place }) => ({
    widget,
    place: places.get(widget.id) ?? place,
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
 * archived Apps too (`shownPins`). */
export function readPins(value: unknown): PinnedApp[] {
  const list = record(value) ? (value.appPins ?? []) : null;
  if (!Array.isArray(list))
    throw new UiError('invalid_response', 'The instance sent no pins.');
  return list.flatMap((entry) => {
    const pin = readPin(entry);
    return pin ? [pin] : [];
  });
}

/** The pins to show: every client leaves out those of archived Apps, which
 * keep their place for when the App is restored. */
export const shownPins = (pins: readonly PinnedApp[]): PinnedApp[] =>
  pins.filter((pin) => pin.appStatus !== 'archived');

/** The page a typed entry point names, as the instance stores it. */
export const pinRoute = (typed: string): string =>
  typed.trim().replace(/^#/, '').trim();

/** The App a pin opens. An App's only pin stands for the App: one that runs
 * shows where it is. One of several is a page of the App, its home too. */
export function pinTarget(
  pin: PinnedApp,
  pins: readonly PinnedApp[],
): AppTarget {
  const only = !pins.some(
    (other) => other.id !== pin.id && other.appId === pin.appId,
  );
  // Hash routers name their home `/`.
  const route = pin.route === '/' ? '' : pin.route;
  return {
    appId: pin.appId,
    slug: pin.appSlug,
    route,
    ...(only ? { resume: true } : route === '' ? { home: true } : {}),
  };
}

/** What an event of `/api/events` says may have changed of what the Desk
 * lists. */
export type DeskChange = 'pins' | 'dashboards' | 'apps' | 'all';

/** Reads that from one event's data; `null` when it says none did. */
export function deskChange(data: string): DeskChange | null {
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return null;
  }
  if (!record(value)) return null;
  switch (value.type) {
    // The resync event's data is an empty object.
    case undefined:
      return 'all';
    // The order and the pins of the dashboards too.
    case 'pins.updated':
      return 'pins';
    case 'dashboards.updated':
      return 'dashboards';
    case 'apps.updated':
    case 'app.deployment.activated':
      return 'apps';
    default:
      return null;
  }
}

/** Reads `PinApp`'s and `UpdateAppPin`'s answer. */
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
    ...(widget.reserved ? { reserved: widget.reserved } : {}),
    widget: {
      instanceId: widget.id,
      units,
      ...(widget.runtime === 'web' ? { dashboardId } : {}),
    },
  };
}
