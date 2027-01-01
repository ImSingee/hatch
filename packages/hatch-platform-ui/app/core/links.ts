/**
 * What a link in a chat may open, and where a notification's link goes.
 */
import {
  hatchLinkPath,
  isDeepLink,
  linkFragment,
  linkPathSegments,
  parseHatchLink,
} from './shared/deep-link.gen';

/** Schemes a link may open: web pages, mail and calls. */
const OPENABLE_SCHEMES = new Set(['https:', 'http:', 'mailto:', 'tel:']);
/** Where a browser takes a sign-in handoff: its address is a credential. */
const HANDOFF_PREFIX = '/api/auth/handoffs/';

/** `value` with ASCII percent escapes decoded, up to four times; `null`
 * when escapes remain, as an address that hides its path. */
export function decodeAscii(value: string): string | null {
  let text = value;
  for (let depth = 0; depth < 4; depth++) {
    const decoded = text.replace(/%([0-7][0-9a-f])/gi, (_escape, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
    if (decoded === text) return text;
    text = decoded;
  }
  return /%[0-7][0-9a-f]/i.test(text) ? null : text;
}

/** The machine a web address names, whatever the scheme and port: the
 * name without trailing dots (`host.` is `host`), and an IPv4-mapped IPv6
 * address (`[::ffff:7f00:1]`) as its IPv4 one. URL has already written
 * other IP spellings one way. */
function hostIdentity(url: URL): string {
  const host = url.hostname.replace(/\.+$/, '');
  const mapped = /^\[::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})\]$/.exec(host);
  if (!mapped) return host;
  const [high, low] = [mapped[1], mapped[2]].map((part) =>
    Number.parseInt(part, 16),
  );
  return [high >> 8, high & 255, low >> 8, low & 255].join('.');
}

function parse(value: string, base?: string): URL | null {
  try {
    return new URL(value, base);
  } catch {
    return null;
  }
}

/**
 * The address the host may open for a link in a chat, or `null` when it
 * must not open: another scheme (`javascript:`, `data:`, `file:` and the
 * like), a web address with a user name or password, or the sign-in
 * handoff on the instance's machine, over either web scheme and any port,
 * in any case and with empty path segments.
 * A relative link is on the instance.
 */
export function openableLink(value: string, origin: string): string | null {
  // Both addresses as the URL standard writes them: `https://127.1` is the
  // instance at `https://127.0.0.1`.
  const base = parse(`${origin}/`);
  const instance = base?.origin;
  if (!base || !instance || instance === 'null') return null;
  const url = parse(value.trim(), `${instance}/`);
  if (!url || !OPENABLE_SCHEMES.has(url.protocol)) return null;
  const web = url.protocol === 'https:' || url.protocol === 'http:';
  if (web && (url.username || url.password)) return null;
  const path = decodeAscii(url.pathname);
  if (decodeAscii(url.href) === null || path === null) return null;
  if (web && hostIdentity(url) === hostIdentity(base)) {
    // URL normalizes dot segments and backslashes after decoding as well;
    // the instance's routes match any case and empty segments.
    const normalized = parse(`${url.origin}${path}`)
      ?.pathname.replace(/\/{2,}/g, '/')
      .toLowerCase();
    if (
      !normalized ||
      normalized === HANDOFF_PREFIX.slice(0, -1) ||
      normalized.startsWith(HANDOFF_PREFIX)
    )
      return null;
  }
  return url.href;
}

/** Where a notification's link goes: an App, another notification, or an
 * address the host opens. */
export type NotificationLink =
  | { kind: 'app'; slug: string; route: string }
  | { kind: 'notification'; id: string }
  | { kind: 'url'; url: string };

/** The page a path on the instance names, as the Mobile app reads it
 * (`/app/<slug>`, `/notifications/log/<id>`); `null` for any other. */
function instancePage(
  segments: readonly string[],
  hash: string,
): NotificationLink | null {
  if (segments[0] === 'app' && segments.length === 2 && segments[1])
    return { kind: 'app', slug: segments[1], route: hash };
  if (
    segments.length === 3 &&
    segments[0] === 'notifications' &&
    segments[1] === 'log' &&
    segments[2]
  )
    return { kind: 'notification', id: segments[2] };
  return null;
}

/** What a link in an App's own Markdown opens: a page of this instance here
 * (`path`), by its `hatch:` link, and anything else as in a chat. `null`: it
 * must not open. */
export function markdownLink(
  value: string,
  origin: string,
): { path: string } | { url: string } | null {
  if (!isDeepLink(value)) {
    const url = openableLink(value, origin);
    return url ? { url } : null;
  }
  const base = parse(`${origin}/`);
  const link =
    base &&
    parseHatchLink(value, { allowLoopbackHttp: base.protocol === 'http:' });
  if (!link) return null;
  const instance = link.instance ?? base.origin;
  const path = hatchLinkPath(link);
  const url = openableLink(new URL(path, instance).href, instance);
  if (!url) return null;
  return instance === base.origin ? { path } : { url };
}

/**
 * What a notification's link (its own, or one in its content) opens, as
 * the Mobile app decides it (`notificationUrlAction`): an App or a
 * notification on this instance opens here, by a `hatch:` link or by its
 * address; another page of a `hatch:` link opens on the instance it names;
 * any other link opens outside as `openableLink` allows. `null`: it must
 * not open.
 */
export function notificationLink(
  value: string,
  origin: string,
): NotificationLink | null {
  const base = parse(`${origin}/`);
  if (!base) return null;
  if (isDeepLink(value)) {
    const link = parseHatchLink(value, {
      allowLoopbackHttp: base.protocol === 'http:',
    });
    if (!link) return null;
    const instance = link.instance ?? base.origin;
    if (instance === base.origin) {
      const page = instancePage(link.segments, link.hash ?? '');
      if (page) return page;
    }
    const url = openableLink(
      new URL(hatchLinkPath(link), instance).href,
      instance,
    );
    return url ? { kind: 'url', url } : null;
  }
  const url = openableLink(value, origin);
  if (!url) return null;
  const parsed = parse(url);
  if (parsed && parsed.origin === base.origin) {
    // Read as a `hatch:` link's path is: an encoded slash or dot segment
    // names no page here, and the address opens outside as it is.
    const segments = linkPathSegments(parsed.pathname);
    const hash = linkFragment(parsed.hash.slice(1));
    const page =
      segments && hash !== null ? instancePage(segments, hash ?? '') : null;
    if (page) return page;
  }
  return { kind: 'url', url };
}

/** The pages of the web's settings this UI has, each by the last word of its
 * address (`/settings/<page>`). The others are the React UI's still. Every
 * native host has the same list, and `page-vectors.json` a case for each. */
export const SETTINGS_PAGES = [
  'about',
  'account',
  'agent-runner',
  'appearance',
  'backends',
  'builder',
  'notifications',
  'providers',
  'tailscale',
  'users',
] as const;
export type SettingsPage = (typeof SETTINGS_PAGES)[number];

/** The routes match it in any case. */
export const settingsPage = (word: string): SettingsPage | null =>
  SETTINGS_PAGES.find((page) => page === word.toLowerCase()) ?? null;

/** The parts of an App's details with a page of their own, each by the
 * anchor the web's one page gives it (`/app/<slug>/manage#<part>`). */
export const APP_PARTS = [
  'deployments',
  'deployment-activity',
  'api',
  'docs',
  'data-tables',
  'schedules',
  'webhook',
  'kv',
  'notifications',
  'ai',
  'native-capabilities',
  'app-access',
] as const;
export type AppPart = (typeof APP_PARTS)[number];

/** The parts with a page for each of their things too. */
const PARTS_WITH_ITEMS = [
  'deployments',
  'deployment-activity',
  'api',
  'docs',
] as const satisfies readonly AppPart[];
export type AppPartWithItems = (typeof PARTS_WITH_ITEMS)[number];

export const hasItems = (part: AppPart): part is AppPartWithItems =>
  PARTS_WITH_ITEMS.some((one) => one === part);

/** A part of an App's details; `item`: one thing of it, such as a version. */
export type AppPartPlace = { part: AppPart; item?: string };

/** The address of an App's details, or of a part of them. */
export function managePath(slug: string, place?: AppPartPlace): string {
  const path = `/app/${encodeURIComponent(slug)}/manage`;
  if (!place) return path;
  const { part, item } = place;
  return `${path}#${part}${item === undefined ? '' : `/${encodeURIComponent(item)}`}`;
}

/** Where the page of a part is, for `Ctx.showsAt`: `app` is what the screen
 * knows the App by. */
export const partPlace = (
  app: string,
  slug: string,
  place: AppPartPlace,
): { path: string; of: string } => ({
  path: managePath(slug, place),
  of: `${place.part}:${app}:${place.item ?? ''}`,
});

/** What the fragment of such an address names; `null`: no page of its own,
 * as other anchors of the web's page. */
export function appPartPlace(fragment: string): AppPartPlace | null {
  const [word, item, ...rest] = fragment.split('/');
  const part = APP_PARTS.find((one) => one === word);
  if (!part) return null;
  if (!item || rest.length > 0 || !hasItems(part)) return { part };
  try {
    return { part, item: decodeURIComponent(item) };
  } catch {
    return { part };
  }
}

/** The other sections of the window a desk shows an App's details in: no
 * pages of their own elsewhere. */
const MANAGE_SECTIONS = [
  'overview',
  'home-screen',
  'theme',
  'backend',
  'database',
  'storage',
  'tasks',
] as const;
export type ManageSection = AppPart | (typeof MANAGE_SECTIONS)[number];

/** The section of it a fragment names, if any. */
export const manageSection = (fragment: string): ManageSection | null =>
  appPartPlace(fragment)?.part ??
  MANAGE_SECTIONS.find((one) => one === fragment) ??
  null;

/** A page about an App's tasks. */
export type TasksPage =
  | { name: 'tasks' }
  | { name: 'task'; task: string }
  /** Every run, or those of one `task`. */
  | { name: 'runs'; task?: string }
  | { name: 'run'; runId: string };

/** The path of a page about the tasks of the App `slug`. */
export function tasksPath(slug: string, page: TasksPage): string {
  const tasks = `/app/${encodeURIComponent(slug)}/tasks`;
  switch (page.name) {
    case 'tasks':
      return tasks;
    case 'task':
      return `${tasks}/${encodeURIComponent(page.task)}`;
    case 'runs':
      return page.task === undefined
        ? `${tasks}/runs`
        : `${tasks}/runs?task=${encodeURIComponent(page.task)}`;
    case 'run':
      return `${tasks}/runs/${encodeURIComponent(page.runId)}`;
  }
}

/** Where the page that manages an App is, for `Ctx.showsAt`: the same one
 * whichever of its sections shows. */
export const managePlace = (
  app: string,
  slug: string,
  section?: ManageSection | null,
): { path: string; of: string } => ({
  path: managePath(slug) + (section ? `#${section}` : ''),
  of: `details:${app}`,
});

/** Where the page is, for `Ctx.showsAt`: the same one while the App, known by
 * `app` here, is renamed and while the runs of another task are listed. */
export const tasksPlace = (
  app: string,
  slug: string,
  page: TasksPage,
): { path: string; of: string } => ({
  path: tasksPath(slug, page),
  of: `tasks:${app}:${tasksPath(app, page).split('?')[0]}`,
});

/** The page the words after `/app/<slug>/tasks` name; `null`: none has them.
 * `runs` is the list, whatever the App's tasks are called. */
export function tasksPage(
  words: readonly string[],
  search: string,
): TasksPage | null {
  const [first, second] = words;
  if (words.length === 0) return { name: 'tasks' };
  if (!words.every((word) => ID.test(word))) return null;
  if (first !== 'runs')
    return words.length === 1 ? { name: 'task', task: first } : null;
  if (words.length === 2) return { name: 'run', runId: second };
  if (words.length > 2) return null;
  const task = new URLSearchParams(search).get('task');
  return { name: 'runs', ...(task ? { task } : {}) };
}

/** The page a `link.open` path names, on the instance the UI shows. */
export type LinkTarget =
  /** The Desk; `dashboardId`: that dashboard; `list`: the page of all of
   * them. */
  | { kind: 'desk'; dashboardId?: string; list?: true }
  | { kind: 'apps' }
  /** An App, at `route` (its own route, after `#` in its address).
   * `appId`: the link names it by id too, as the widgets of an application
   * of one App do. */
  | { kind: 'app'; slug: string; route: string; appId?: string }
  /** The App's details, or the page of one part of them. */
  | {
      kind: 'appDetails';
      slug: string;
      place?: AppPartPlace;
      /** Another section of the page that has them all. */
      section?: ManageSection;
    }
  | { kind: 'appTasks'; slug: string; page: TasksPage }
  /** The runs of the tasks of all Apps. */
  | { kind: 'executions' }
  /** The Agent; `chatId`: that chat. `prompt` and `appId`: a new chat
   * with these words in its message, and that App mentioned before them. */
  | { kind: 'agent'; chatId?: string; prompt?: string; appId?: string }
  /** Notifications; `notificationId`: that notification. */
  /** `log`: the delivery log. */
  | { kind: 'notifications'; notificationId?: string; log?: true }
  /** Me; `page`: that page of the settings. */
  | { kind: 'me'; page?: SettingsPage }
  /** A page of the instance the UI has no screen for: the host opens it. */
  | { kind: 'url'; url: string };

// What the App and resource screens accept, as the Mobile app reads links.
export const SLUG = /^[A-Za-z0-9_-]{1,191}$/;
export const ID = /^[A-Za-z0-9_-]{1,256}$/;

/**
 * The page `path` names on `origin`, by the `hatch:` link grammar the Web
 * and the apps share: `/` the Desk, `/dashboard/<id>`,
 * `/app/<slug>[#route]`, `/app/<slug>/manage[#part]`,
 * `/app/<slug>/tasks[/…]`, `/executions`, `/agent/<id>`,
 * `/agent?prompt=<words>&appId=<id>`,
 * `/notifications/log[/<id>]`, the sections at `/apps`, `/agent`,
 * `/notifications`, the settings (`/settings[/<page>]`), the phone's
 * `/mobile/dashboard/<id>` and the Mobile app's notification history. Any other
 * page of the instance opens outside, as `openableLink` allows. `null`:
 * nothing opens — a malformed path, a reserved root (`api`, `cli`,
 * `login`), a path that names an instance (the host resolves that), an id
 * no screen takes, or a phone-only page.
 */
export function linkTarget(path: string, origin: string): LinkTarget | null {
  if (!path.startsWith('/')) return null;
  // In the link's shortest form, so that every path `link.open` carries
  // (`LINK_PATH_MAX`) fits: the grammar drops leading slashes anyway.
  const link = parseHatchLink(`hatch:${path.slice(1)}`);
  if (!link || link.instance !== null) return null;
  const { segments, hash = '' } = link;
  const [first, second, third] = segments;
  const count = segments.length;
  const outside = (): LinkTarget | null => {
    const url = openableLink(hatchLinkPath(link), origin);
    return url ? { kind: 'url', url } : null;
  };
  if (!count) return { kind: 'desk' };
  switch (first) {
    case 'dashboard':
    case 'dashboards':
      if (count === 1)
        return first === 'dashboards'
          ? { kind: 'desk', list: true }
          : { kind: 'desk' };
      if (first === 'dashboard' && count === 2)
        return ID.test(second) ? { kind: 'desk', dashboardId: second } : null;
      return outside();
    case 'mobile':
      // The phone's dashboard canvas: its dashboard on the Desk. Its other
      // pages are the phone's own.
      return second === 'dashboard' && count === 3 && ID.test(third)
        ? { kind: 'desk', dashboardId: third }
        : null;
    case 'apps':
      return count === 1 ? { kind: 'apps' } : outside();
    case 'app':
      if (count === 1) return { kind: 'apps' };
      if (!SLUG.test(second)) return null;
      // The web page and the App's own embed address are the same App.
      if (count === 2 || (count === 3 && third === 'embed')) {
        const appId = /[?&]appId=([^&]+)/.exec(link.search ?? '')?.[1];
        return {
          kind: 'app',
          slug: second,
          route: hash,
          ...(appId && ID.test(appId) ? { appId } : {}),
        };
      }
      if (count === 3 && third === 'manage') {
        const place = appPartPlace(hash);
        const section = place ? null : manageSection(hash);
        return {
          kind: 'appDetails',
          slug: second,
          ...(place ? { place } : {}),
          ...(section ? { section } : {}),
        };
      }
      if (third === 'tasks') {
        const page = tasksPage(segments.slice(3), link.search ?? '');
        if (page) return { kind: 'appTasks', slug: second, page };
      }
      return outside();
    case 'agent':
      if (count === 1) {
        const query = new URLSearchParams(link.search);
        const prompt = query.get('prompt');
        const appId = query.get('appId');
        return {
          kind: 'agent',
          ...(prompt ? { prompt } : {}),
          ...(appId && ID.test(appId) ? { appId } : {}),
        };
      }
      if (count === 2)
        return ID.test(second) ? { kind: 'agent', chatId: second } : null;
      return outside();
    case 'executions':
      return count === 1 ? { kind: 'executions' } : outside();
    case 'notifications':
      if (count === 1) return { kind: 'notifications' };
      if (count === 2 && second === 'log')
        return { kind: 'notifications', log: true };
      if (count === 3 && second === 'log')
        return ID.test(third)
          ? { kind: 'notifications', notificationId: third }
          : null;
      return outside();
    case 'settings': {
      if (count === 1) return { kind: 'me' };
      const page = count === 2 ? settingsPage(second) : null;
      return page ? { kind: 'me', page } : outside();
    }
    case 'more':
      // The Mobile app's own pages: Me, and a notification's history, which
      // is its notification's page here.
      if (count === 1) return { kind: 'me' };
      return count === 3 && second === 'notification-history' && ID.test(third)
        ? { kind: 'notifications', notificationId: third }
        : null;
    default:
      return outside();
  }
}
