/**
 * The channel between a web shell's App surface (the platform page that
 * frames an App) and the native App player page inside the frame. The web
 * player imports it; so does `AppSurface` in the platform UI. It carries
 * everything the surface used to read from a `web` App's frame directly.
 *
 * Handshake: the player page marks itself with
 * `<meta name="hatch-app-runtime" content="native">`. On the frame's `load`
 * the surface posts `{ protocol, type: 'connect' }` to the frame's window
 * with a `MessagePort`; both sides then talk only over that port. Both check
 * that the other side is the expected window on the platform's own origin.
 */

export const NATIVE_SURFACE_PROTOCOL = 'hatch.app-surface/1';
export const NATIVE_RUNTIME_META = 'hatch-app-runtime';

/**
 * The player page's `<meta name="hatch-package-build">`: the build number
 * of the activation that serves the page, the one native shells see in the
 * signed package header. A deployment's page is written once with it empty;
 * the platform fills it in whenever it serves the page, so a rollback (a new
 * activation of the same page) names its own build.
 */
export const NATIVE_PACKAGE_BUILD_META = 'hatch-package-build';

/** The package build `<meta>` element, empty for `null`. */
export function nativePackageBuildMeta(build: number | null): string {
  return `<meta name="${NATIVE_PACKAGE_BUILD_META}" content="${build ?? ''}">`;
}

/**
 * Which theme the surface draws (the viewing user's). The player reads that
 * theme from the platform (`/api/theme/native`) and refetches when the key
 * changes.
 */
export type ThemeIdentity = {
  /** Changes whenever the surface's resolved theme changes. */
  themeKey?: string;
};

const MAX_THEME_KEY_LENGTH = 128;

function themeIdentity(value: Record<string, unknown>): ThemeIdentity | null {
  const identity: ThemeIdentity = {};
  if (value.themeKey !== undefined) {
    if (
      typeof value.themeKey !== 'string' ||
      value.themeKey.length > MAX_THEME_KEY_LENGTH
    )
      return null;
    identity.themeKey = value.themeKey;
  }
  return identity;
}

/** A widget's footprint on the Desk grid. */
export type WidgetUnits = { w: number; h: number };

/**
 * Largest footprint the Desk gives a widget: its grid's columns, and its
 * tallest placement (`DASHBOARD_MAX_HEIGHT`), which a resized free-form
 * widget can reach beyond the manifest's 12.
 */
const MAX_WIDGET_COLUMNS = 12;
const MAX_WIDGET_ROWS = 100;
const MAX_REQUEST_ID_LENGTH = 128;
const MAX_MESSAGE_LENGTH = 2_048;

/** Surface -> player. */
export type SurfaceMessage =
  /** First message on the port: how the player should start the App. */
  | ({
      type: 'init';
      /** Raw, percent-encoded fragment without `#`; '' is the App's home. */
      route: string;
      /** Instance accent name; unknown names fall back to the default. */
      accent: string;
      visible: boolean;
      /** A widget surface's grid units when it starts. */
      units?: WidgetUnits;
    } & ThemeIdentity)
  | { type: 'navigate'; route: string }
  | ({ type: 'theme'; accent: string } & ThemeIdentity)
  | { type: 'visibility'; visible: boolean }
  /** Whether the App may open another App now (`hatch.nav.open`). A surface
   * that never says so always lets it. */
  | { type: 'may-open'; allowed: boolean }
  /** A newer deployment of this App is live. */
  | { type: 'update-available' }
  /** A widget surface's placement changed size (`hatch.widget.units`). */
  | ({ type: 'widget-units' } & WidgetUnits)
  /** Refresh the widget (`hatch.widget.refresh`). */
  | { type: 'widget-refresh'; requestId: string };

/** Player -> surface. */
export type PlayerMessage =
  /** Sent once the port is connected: what is running in the frame. */
  | { type: 'hello'; appId: string; deploymentId: string }
  | { type: 'route'; route: string }
  | { type: 'title'; title: string | null }
  /** The App asked to open another App (`hatch.nav.open`). */
  | { type: 'open'; slug: string; route: string }
  /** The App's module ran: its surface is on screen. */
  | { type: 'started' }
  /** The App could not start. */
  | { type: 'failed'; message: string }
  /** The engine of the running App panicked: nothing runs any more. An error
   * the App did not catch is not told: the App goes on. */
  | { type: 'stopped'; message: string }
  /** A widget has (or no longer has) a refresh handler. */
  | { type: 'widget-refreshable'; supported: boolean }
  /** A widget finished a refresh the surface asked for. */
  | { type: 'widget-refreshed'; requestId: string; ok: boolean };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Grid units, if `value` holds whole spans the Desk can give a widget. */
export function widgetUnitsIn(value: unknown): WidgetUnits | null {
  if (!isObject(value)) return null;
  const { w, h } = value;
  const span = (n: unknown, max: number): n is number =>
    typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= max;
  return span(w, MAX_WIDGET_COLUMNS) && span(h, MAX_WIDGET_ROWS)
    ? { w, h }
    : null;
}

function requestIdIn(value: unknown): string | null {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_REQUEST_ID_LENGTH
    ? value
    : null;
}

/** Validate a message from the surface; anything else is ignored. */
export function parseSurfaceMessage(value: unknown): SurfaceMessage | null {
  if (!isObject(value)) return null;
  switch (value.type) {
    case 'init': {
      const identity = themeIdentity(value);
      const units =
        value.units === undefined ? undefined : widgetUnitsIn(value.units);
      return typeof value.route === 'string' &&
        typeof value.accent === 'string' &&
        typeof value.visible === 'boolean' &&
        identity &&
        units !== null
        ? {
            type: 'init',
            route: value.route,
            accent: value.accent,
            visible: value.visible,
            ...(units ? { units } : {}),
            ...identity,
          }
        : null;
    }
    case 'widget-units': {
      const units = widgetUnitsIn(value);
      return units ? { type: 'widget-units', ...units } : null;
    }
    case 'widget-refresh': {
      const requestId = requestIdIn(value.requestId);
      return requestId ? { type: 'widget-refresh', requestId } : null;
    }
    case 'navigate':
      return typeof value.route === 'string'
        ? { type: 'navigate', route: value.route }
        : null;
    case 'theme': {
      const identity = themeIdentity(value);
      return typeof value.accent === 'string' && identity
        ? { type: 'theme', accent: value.accent, ...identity }
        : null;
    }
    case 'visibility':
      return typeof value.visible === 'boolean'
        ? { type: 'visibility', visible: value.visible }
        : null;
    case 'may-open':
      return typeof value.allowed === 'boolean'
        ? { type: 'may-open', allowed: value.allowed }
        : null;
    case 'update-available':
      return { type: 'update-available' };
    default:
      return null;
  }
}

/** Validate a message from the player; anything else is ignored. */
export function parsePlayerMessage(value: unknown): PlayerMessage | null {
  if (!isObject(value)) return null;
  switch (value.type) {
    case 'hello':
      return typeof value.appId === 'string' &&
        typeof value.deploymentId === 'string'
        ? {
            type: 'hello',
            appId: value.appId,
            deploymentId: value.deploymentId,
          }
        : null;
    case 'route':
      return typeof value.route === 'string'
        ? { type: 'route', route: value.route }
        : null;
    case 'title':
      return typeof value.title === 'string' || value.title === null
        ? { type: 'title', title: value.title }
        : null;
    case 'open':
      return typeof value.slug === 'string' && typeof value.route === 'string'
        ? { type: 'open', slug: value.slug, route: value.route }
        : null;
    case 'started':
      return { type: 'started' };
    case 'failed':
    case 'stopped':
      return typeof value.message === 'string'
        ? {
            type: value.type,
            message: value.message.slice(0, MAX_MESSAGE_LENGTH),
          }
        : null;
    case 'widget-refreshable':
      return typeof value.supported === 'boolean'
        ? { type: 'widget-refreshable', supported: value.supported }
        : null;
    case 'widget-refreshed': {
      const requestId = requestIdIn(value.requestId);
      return requestId && typeof value.ok === 'boolean'
        ? { type: 'widget-refreshed', requestId, ok: value.ok }
        : null;
    }
    default:
      return null;
  }
}
