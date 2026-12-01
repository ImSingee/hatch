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
 * Which theme the surface draws (the viewing user's). A player that knows these reads
 * that theme from the platform (`/api/theme/native`) and refetches when the
 * key changes; an older player follows `accent` alone.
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
    } & ThemeIdentity)
  | { type: 'navigate'; route: string }
  | ({ type: 'theme'; accent: string } & ThemeIdentity)
  | { type: 'visibility'; visible: boolean }
  /** A newer deployment of this App is live. */
  | { type: 'update-available' };

/** Player -> surface. */
export type PlayerMessage =
  /** Sent once the port is connected: what is running in the frame. */
  | { type: 'hello'; appId: string; deploymentId: string }
  | { type: 'route'; route: string }
  | { type: 'title'; title: string | null }
  /** The App asked to open another App (`hatch.nav.open`). */
  | { type: 'open'; slug: string; route: string };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Validate a message from the surface; anything else is ignored. */
export function parseSurfaceMessage(value: unknown): SurfaceMessage | null {
  if (!isObject(value)) return null;
  switch (value.type) {
    case 'init': {
      const identity = themeIdentity(value);
      return typeof value.route === 'string' &&
        typeof value.accent === 'string' &&
        typeof value.visible === 'boolean' &&
        identity
        ? {
            type: 'init',
            route: value.route,
            accent: value.accent,
            visible: value.visible,
            ...identity,
          }
        : null;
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
    default:
      return null;
  }
}
