/**
 * What the account page reads of the instance: the user's login sessions, API
 * keys and passkeys (`AccountService`), the page Hatch opens on and how long an
 * App left in the background keeps running (`PreferenceService`). Pure readers
 * of the Connect JSON answers.
 */
import { UiError } from './errors';
import { record } from './types';

export type LoginSession = {
  id: string;
  /** When it was last used. */
  updatedAt: string | null;
  userAgent: string | null;
  /** The one this app is signed in with. */
  current: boolean;
};

export type ApiKey = {
  id: string;
  name: string;
  /** The key's first characters: all of it the instance can show again. */
  start: string;
  createdAt: string | null;
  /** `null`: never. */
  expiresAt: string | null;
  lastUsedAt: string | null;
};

export type Passkey = {
  id: string;
  /** What the user named it. */
  name: string | null;
  createdAt: string | null;
  /** The password manager or device that keeps it, where that is known. */
  authenticator: string | null;
};

export const HOMEPAGE_PAGES = [
  'dashboard',
  'agent',
  'apps',
  'dashboards',
  'executions',
  'settings',
] as const;
export type HomepagePage = (typeof HOMEPAGE_PAGES)[number];

export type HomepageTarget =
  | { kind: 'page'; page: HomepagePage }
  | { kind: 'dashboard'; dashboardId: string }
  /** `entryHash`: a page inside the App, as its hash router reads it. */
  | { kind: 'app'; appId: string; entryHash: string };

export type Homepage = {
  target: HomepageTarget;
  /** False while its dashboard or App cannot open: the default dashboard
   * does. */
  available: boolean;
  /** Where Hatch opens now. */
  path: string;
};

export type HomepageSettings = Homepage & {
  /** The Apps it can be. */
  apps: { id: string; name: string }[];
};

/** A page an App says it has. */
export type AppRoute = { path: string; description: string };

/** The largest picture the instance takes. */
export const MAX_AVATAR_BYTES = 4 * 1024 * 1024;
export const BACKGROUND_MINUTES = { min: 1, max: 1440 } as const;
export const PASSWORD_LENGTH = { min: 8, max: 128 } as const;
/** The longest an API key may last, but for one that never expires. */
export const MAX_KEY_DAYS = 3650;

function invalid(what: string): UiError {
  return new UiError('invalid_response', `The instance sent no ${what}.`);
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export type OwnPage<T> = { items: T[]; nextCursor: string | null };

/** One page of a list; Connect JSON leaves an empty list out. */
function page<T>(
  value: unknown,
  name: string,
  read: (entry: Record<string, unknown>, id: string) => T,
): OwnPage<T> {
  if (!record(value)) throw invalid(name);
  const entries = Array.isArray(value[name]) ? value[name] : [];
  return {
    items: entries.flatMap((entry) => {
      const id = record(entry) ? text(entry.id) : null;
      return id ? [read(entry as Record<string, unknown>, id)] : [];
    }),
    nextCursor: text(value.nextCursor),
  };
}

export const readLoginSessions = (value: unknown): OwnPage<LoginSession> =>
  page(value, 'sessions', (entry, id) => ({
    id,
    updatedAt: text(entry.updatedAt),
    userAgent: text(entry.userAgent),
    current: entry.current === true,
  }));

const apiKey = (entry: Record<string, unknown>, id: string): ApiKey => ({
  id,
  name: text(entry.name) ?? id,
  start: text(entry.start) ?? '',
  createdAt: text(entry.createdAt),
  expiresAt: text(entry.expiresAt),
  lastUsedAt: text(entry.lastUsedAt),
});

export const readApiKeys = (value: unknown): OwnPage<ApiKey> =>
  page(value, 'apiKeys', apiKey);

/** `CreateApiKey`'s answer: the only one with the key itself. */
export function readCreatedApiKey(value: unknown): {
  apiKey: ApiKey;
  key: string;
} {
  const made = record(value) && record(value.apiKey) ? value.apiKey : null;
  const id = made ? text(made.id) : null;
  const key = record(value) ? text(value.key) : null;
  if (!made || !id || !key) throw invalid('API key');
  return { apiKey: apiKey(made, id), key };
}

export const readPasskeys = (value: unknown): OwnPage<Passkey> =>
  page(value, 'passkeys', (entry, id) => ({
    id,
    name: text(entry.name),
    createdAt: text(entry.createdAt),
    authenticator: text(entry.authenticator),
  }));

const AVATAR_PATH = /^\/api\/users\/[^/?#]+\/avatar\?v=[A-Za-z0-9_-]+$/;

/** The address of the user's picture; `null` while they have none. */
export function readAvatarPath(value: unknown): string | null {
  const avatar = record(value) && record(value.avatar) ? value.avatar : null;
  if (!avatar) throw invalid('avatar');
  const path = text(avatar.path);
  return path && AVATAR_PATH.test(path) ? path : null;
}

function target(value: unknown): HomepageTarget {
  if (record(value)) {
    const known = HOMEPAGE_PAGES.find((name) => name === value.page);
    if (known) return { kind: 'page', page: known };
    const dashboardId = text(value.dashboardId);
    if (dashboardId) return { kind: 'dashboard', dashboardId };
    const app = record(value.app) ? value.app : null;
    const appId = app ? text(app.appId) : null;
    if (app && appId)
      return { kind: 'app', appId, entryHash: text(app.entryHash) ?? '' };
  }
  throw invalid('homepage');
}

/** Reads `GetHomepage`'s and `SetHomepage`'s answers. */
export function readHomepage(value: unknown): Homepage {
  const homepage =
    record(value) && record(value.homepage) ? value.homepage : null;
  if (!homepage) throw invalid('homepage');
  return {
    target: target(homepage.target),
    available: homepage.available === true,
    path: text(homepage.path) ?? '/dashboard',
  };
}

export function readHomepageSettings(value: unknown): HomepageSettings {
  const apps = record(value) && Array.isArray(value.apps) ? value.apps : [];
  return {
    ...readHomepage(value),
    apps: apps.flatMap((entry) => {
      const id = record(entry) ? text(entry.id) : null;
      return id ? [{ id, name: text(entry.name) ?? id }] : [];
    }),
  };
}

/** A target as `SetHomepage` takes it. */
export function homepageInput(to: HomepageTarget): Record<string, unknown> {
  switch (to.kind) {
    case 'page':
      return { page: to.page };
    case 'dashboard':
      return { dashboardId: to.dashboardId };
    case 'app':
      return {
        app: {
          appId: to.appId,
          ...(to.entryHash ? { entryHash: to.entryHash } : {}),
        },
      };
  }
}

/** One word for a target, but for the page inside an App: what a picker
 * keeps. */
export function homepageKey(to: HomepageTarget): string {
  switch (to.kind) {
    case 'page':
      return `page:${to.page}`;
    case 'dashboard':
      return `dashboard:${to.dashboardId}`;
    case 'app':
      return `app:${to.appId}`;
  }
}

/** The pages an App's live manifest names (`GetApp`). */
export function readAppRoutes(value: unknown): AppRoute[] {
  let at: unknown = value;
  for (const name of ['resource', 'view', 'manifest', 'app', 'routes'])
    at = record(at) ? at[name] : undefined;
  return (Array.isArray(at) ? at : []).flatMap((entry) => {
    const path = record(entry) ? text(entry.path) : null;
    return path ? [{ path, description: text(entry.description) ?? '' }] : [];
  });
}

/** Reads `Get`/`UpdateDeskPreferences`' answer: minutes. */
export function readBackgroundMinutes(value: unknown): number {
  const preferences =
    record(value) && record(value.preferences) ? value.preferences : null;
  const minutes = preferences?.backgroundAppMinutes;
  if (typeof minutes !== 'number') throw invalid('preferences');
  return minutes;
}

/** Until the end of the local day `date` (`2026-04-12`), in seconds; `null`
 * for a day before tomorrow, or past what a key may last. */
export function secondsUntilEndOf(
  date: string,
  now: Date = new Date(),
): number | null {
  const end = new Date(`${date}T23:59:59`).getTime();
  const tomorrow = new Date(now).setHours(24, 0, 0, 0);
  if (!(end >= tomorrow)) return null;
  const seconds = Math.floor((end - now.getTime()) / 1000);
  return seconds > MAX_KEY_DAYS * 86_400 ? null : seconds;
}
