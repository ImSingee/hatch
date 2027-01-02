/**
 * The instance's Apps as `AppService.ListApps` lists them (the CLI's and
 * the Mobile app's list): what the Apps screen shows and what opening one
 * sends the host. The list names no frontend runtime; opening reads the App
 * (`GetApp`) for it, as the Mobile app does.
 */
import type { AppRuntime, AppsOpenRequest } from '../host/contract';
import { UiError } from './errors';
import { record } from './types';

/** `Resource.status` of an App. Others may come: they read as `draft`'s
 * neighbours do, by `live`. */
export type AppStatus =
  | 'draft'
  | 'building'
  | 'deployed'
  | 'failed'
  | 'archived'
  | (string & {});

export type AppSummary = {
  id: string;
  slug: string;
  name: string;
  /** What the App is for, as its author wrote it; `''` without one. */
  description: string;
  status: AppStatus;
  createdAt: string;
  updatedAt: string;
  /** The icon's authenticated path (`/api/app/<id>/icon?v=<key>`), `null`
   * while the App shows its monogram. */
  iconPath: string | null;
  /** Whether a deployment is live: only then is there anything to open. */
  live: boolean;
  /** The live deployment's version; `null` without one. */
  version: number | null;
  /** The live deployment's Data Table schema; `null` without Data Tables,
   * left out by an instance that does not say. */
  dataSchema?: string | null;
  /** How the live deployment's frontend runs; `null` without one, and in
   * `ListApps`' entries, which leave it out (`GetApp` has it). */
  runtime: AppRuntime | null;
  /** Whether the App has a page: with no `runtime` in `GetApp`'s answer,
   * the instance is too old to say how it runs. */
  hasPage: boolean;
  /** The keyboard chords the live deployment keeps for itself; absent in
   * `ListApps`' entries. */
  reserved?: readonly string[];
  /** What the live App without a page has instead; left out for one with a
   * page, and while the instance does not say. */
  pageless?: 'tasks' | 'widgets' | 'backend';
  /** The live deployment has tasks to run. */
  hasTasks?: true;
  /** The live deployment cannot run on this version of the platform: it was
   * built for an `older` one or a `newer` one. Absent in `ListApps`'
   * entries. */
  unsupported?: 'older' | 'newer';
};

/** An App another screen asks the Apps screen to open: a pin, a widget's
 * Open, or an App session's `hatch.nav.open` (by slug only). */
export type AppTarget = {
  appId: string | null;
  slug: string;
  /** The App's route; `''` for its home, or where it is when it runs. */
  route: string;
  /** Its home is meant, also when it runs. */
  home?: boolean;
  /** An App that runs shows where it is: `route` is only where it starts. */
  resume?: boolean;
};

/** The App's page on the instance, at `route` in it. */
export const appPath = (slug: string, route: string) =>
  `/app/${encodeURIComponent(slug)}${route ? `#${route}` : ''}`;

/** The App a target names among those listed; `null` when none is. */
export function targetApp(
  apps: readonly AppSummary[],
  target: AppTarget,
): AppSummary | null {
  return (
    (target.appId !== null
      ? apps.find((app) => app.id === target.appId)
      : undefined) ??
    apps.find((app) => app.slug === target.slug) ??
    null
  );
}

const ID = /^[A-Za-z0-9_-]{1,191}$/;
/** As the Mobile app takes it (`appIconSource`). */
const ICON_PATH = /^\/api\/app\/[^/?#]+\/icon\?v=[A-Za-z0-9_-]+$/;

function string(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/** The chords an App or a widget keeps for itself, as the instance lists
 * them. */
export function readReserved(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((chord) => typeof chord === 'string')
    : [];
}

function readApp(value: unknown): AppSummary | null {
  if (!record(value)) return null;
  const id = string(value.id);
  const slug = string(value.slug);
  if (!id || !ID.test(id) || !slug || !ID.test(slug)) return null;
  const view = record(value.view) ? value.view : {};
  const frontend = record(view.frontend) ? view.frontend : {};
  const reserved = readReserved(
    record(view.manifest) && record(view.manifest.keyboard)
      ? view.manifest.keyboard.reserve
      : undefined,
  );
  const iconPath = string(value.iconPath);
  const can: unknown[] = Array.isArray(view.capabilities)
    ? view.capabilities
    : [];
  return {
    id,
    slug,
    name: string(value.name) || slug,
    description: string(value.description) ?? '',
    status: string(value.status) ?? 'draft',
    createdAt: string(value.createdAt) ?? '',
    updatedAt: string(value.updatedAt) ?? '',
    iconPath: iconPath && ICON_PATH.test(iconPath) ? iconPath : null,
    live: typeof view.currentVersion === 'number',
    version:
      typeof view.currentVersion === 'number' ? view.currentVersion : null,
    ...(view.dataSchemaHash === null || typeof view.dataSchemaHash === 'string'
      ? { dataSchema: view.dataSchemaHash }
      : {}),
    runtime:
      frontend.runtime === 'native' || frontend.runtime === 'web'
        ? frontend.runtime
        : null,
    hasPage: can.includes('frontend'),
    ...(can.length > 0 && !can.includes('frontend')
      ? {
          pageless: can.includes('tasks')
            ? 'tasks'
            : can.includes('widgets')
              ? 'widgets'
              : 'backend',
        }
      : {}),
    ...(can.includes('tasks') ? { hasTasks: true } : {}),
    ...(record(view.compatibility) && view.compatibility.isSupported === false
      ? {
          unsupported:
            Number(view.compatibility.version) >
            Number(view.compatibility.latestVersion)
              ? 'newer'
              : 'older',
        }
      : {}),
    ...(reserved.length > 0 ? { reserved } : {}),
  };
}

/** Reads `ListApps`' answer: every App the instance lists, unreadable
 * entries left out. */
export function readAppList(value: unknown): AppSummary[] {
  if (!record(value))
    throw new UiError('invalid_response', 'The instance sent no Apps.');
  const resources = value.resources ?? [];
  if (!Array.isArray(resources))
    throw new UiError('invalid_response', 'The instance sent no Apps.');
  return resources.flatMap((entry) => {
    const app = readApp(entry);
    return app ? [app] : [];
  });
}

/** Reads `GetApp`'s answer: the App with its frontend runtime. */
export function readAppDetail(value: unknown): AppSummary {
  const app = record(value) ? readApp(value.resource) : null;
  if (!app) throw new UiError('invalid_response', 'The instance sent no App.');
  return app;
}

/** What a session of an App was loaded from. */
export type AppBuild = Pick<AppSummary, 'version' | 'dataSchema'>;

/**
 * What is live now that the `build` that runs is not: a newer `version` (or
 * an older one again), which the user may load when they like, or other
 * `data` tables, which refuse that build: it cannot go on without loading
 * again. `null` while it is the one that is live, or nothing tells.
 */
export function updateOf(
  build: AppBuild | undefined,
  live: AppBuild | undefined,
): 'version' | 'data' | null {
  if (!build || !live || live.version === null || build.version === null)
    return null;
  if (live.version === build.version) return null;
  return build.dataSchema &&
    live.dataSchema !== undefined &&
    live.dataSchema !== build.dataSchema
    ? 'data'
    : 'version';
}

const NO_IDS: ReadonlySet<string> = new Set();

/** Whether there is a screen of the App to open. */
export const canOpen = (app: AppSummary): boolean =>
  app.live && app.status !== 'archived' && app.pageless === undefined;

export type AppOrder = 'name' | 'recent';

/** The Apps a list shows: archived Apps left out, or last with `archived`;
 * by name, or those changed last first; those with `query` in their name,
 * address or description, when there is one. An App whose session runs or
 * opens (`held`) stays even when it was archived or left the list (deleted
 * elsewhere; `gone` keeps its last summary), so the user can still see and
 * close it. */
export function shownApps(
  apps: readonly AppSummary[],
  options: {
    query?: string;
    locale?: string;
    held?: ReadonlySet<string>;
    gone?: readonly AppSummary[];
    order?: AppOrder;
    archived?: boolean;
  } = {},
): AppSummary[] {
  const { locale, held = NO_IDS, gone = [], order, archived } = options;
  const lower = (text: string) => text.toLocaleLowerCase(locale);
  const needle = lower((options.query ?? '').trim());
  const listed = new Set(apps.map((app) => app.id));
  const last = (app: AppSummary) => Number(app.status === 'archived');
  const changed = (app: AppSummary) => Date.parse(app.updatedAt) || 0;
  return [...apps, ...gone.filter((app) => !listed.has(app.id))]
    .filter(
      (app) =>
        (held.has(app.id) ||
          (listed.has(app.id) && (archived || app.status !== 'archived'))) &&
        (!needle ||
          [app.name, app.slug, app.description].some((text) =>
            lower(text).includes(needle),
          )),
    )
    .sort(
      (a, b) =>
        (archived ? last(a) - last(b) : 0) ||
        (order === 'recent' ? changed(b) - changed(a) : 0) ||
        a.name.localeCompare(b.name, locale) ||
        a.id.localeCompare(b.id),
    );
}

/** The Apps to keep showing after the list was read again (`shownApps`'s
 * `gone`): those `held` that the new list no longer has, as last seen. */
export function goneApps(
  list: readonly AppSummary[],
  previous: readonly AppSummary[],
  gone: readonly AppSummary[],
  held: ReadonlySet<string>,
): AppSummary[] {
  const listed = new Set(list.map((app) => app.id));
  const kept = new Map<string, AppSummary>();
  for (const app of [...gone, ...previous])
    if (held.has(app.id) && !listed.has(app.id)) kept.set(app.id, app);
  return [...kept.values()];
}

/** What `apps.open` sends for the App's own screen; `null` for an App with
 * nothing live to open, or whose runtime is not known (a `ListApps`
 * entry). */
export function openRequest(
  app: AppSummary,
  route = '',
): AppsOpenRequest | null {
  if (!app.live || !app.runtime) return null;
  return {
    appId: app.id,
    slug: app.slug,
    name: app.name,
    runtime: app.runtime,
    surface: 'app',
    route,
    ...(app.reserved ? { reserved: app.reserved } : {}),
  };
}

/** The App's address in a browser, where the host runs no Apps: the
 * instance's own App page, which signs in on its own. */
export function appPageUrl(
  origin: string,
  app: Pick<AppSummary, 'slug'>,
): string {
  return `${origin}/app/${encodeURIComponent(app.slug)}/`;
}
