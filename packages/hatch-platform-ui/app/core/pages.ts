/**
 * The instance's own web pages that show inside the app
 * (capability `pages`): what an address of the instance is to such a page.
 * The hosts decide the same way about every address the page goes to
 * (`InstancePages` in each host's core); `page-vectors.json` holds the
 * cases all of them agree on.
 */
import { ID, SLUG, settingsPage, tasksPage } from './links';
import { parseHatchLink } from './shared/deep-link.gen';

/** The longest path `apps.open` takes for a page. */
export const MAX_PAGE_PATH = 4096;

export type PagePlace =
  /** A page only the web has: it shows inside the app. */
  | 'page'
  /** The platform UI has a screen of its own for it. */
  | 'screen'
  /** The sign-in page: the page's session ended. */
  | 'signIn'
  /** A file the instance answers. */
  | 'download'
  /** An endpoint, a page of another client, or an address that hides
   * where it leads: nothing shows. */
  | 'refused'
  /** Not on this instance. */
  | 'elsewhere';

/** What decoding would change the structure of a path by: an escaped slash,
 * backslash or percent sign, or a `.` or `..` written with an escape. The
 * browser and the instance's routes read such a path each in their own way,
 * and none of the pages has one. */
const HIDDEN =
  /%(?:2f|5c|25)|(?:^|[/\\])(?=[^/\\]*%)(?:\.|%2e){1,2}(?=[/\\]|$)/i;

/** The segments of `url`'s path as the instance's routes match them:
 * backslashes as slashes, dot segments resolved, empty ones dropped, then
 * each decoded once; `null` when the path as written (`value`) hides its
 * structure. */
function segmentsOf(value: string, url: URL): string[] | null {
  // The URL parser resolves an escaped dot segment: only `value` still has it.
  const written = /^[^:]*:[/\\]*[^/\\?#]*([^?#]*)/.exec(value)?.[1] ?? '';
  if (HIDDEN.test(written) || HIDDEN.test(url.pathname)) return null;
  const segments: string[] = [];
  for (const segment of url.pathname.split(/[/\\]/)) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') segments.pop();
    else
      segments.push(
        segment.replace(/%([0-7][0-9a-f])/gi, (_escape, hex: string) =>
          String.fromCharCode(Number.parseInt(hex, 16)),
        ),
      );
  }
  return segments;
}

/** The pairs of `url`'s query whose name `keeps` takes, as written. A link
 * names another instance there (`instance`), so none keeps that. */
function queryOf(url: URL, keeps: (name: string) => boolean): string {
  const kept = url.search
    .slice(1)
    .split('&')
    .filter((pair) => {
      const [name] = new URLSearchParams(pair).keys();
      return name !== undefined && keeps(name);
    });
  return kept.length ? `?${kept.join('&')}` : '';
}

/** What an address asks a new chat to start with, as a link's query: words
 * and an App. */
const newChatQuery = (url: URL): string =>
  queryOf(url, (name) => name === 'prompt' || name === 'appId');

/** What `value` is to a page of the instance at `origin`. */
export function pagePlace(value: string, origin: string): PagePlace {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'elsewhere';
  }
  if (url.origin !== new URL(origin).origin || url.username || url.password)
    return 'elsewhere';
  const segments = segmentsOf(value, url);
  if (!segments) return 'refused';
  // The routes match the fixed words in any case.
  const word = (index: number) => (segments[index] ?? '').toLowerCase();
  const count = segments.length;
  const screen = (is: boolean): PagePlace => (is ? 'screen' : 'refused');
  if (count === 0) return 'screen';
  const first = word(0);
  if (/^[._]/.test(first)) return 'refused';
  switch (first) {
    case 'api':
      return count === 4 &&
        ((word(1) === 'app' && word(3) === 'download') ||
          (word(1) === 'agent' && word(2) === 'attachments'))
        ? 'download'
        : 'refused';
    case 'cli':
    case 'mobile':
      return 'refused';
    case 'login':
      return count === 1 ? 'signIn' : 'refused';
    case 'dashboard':
    case 'dashboards':
      return screen(
        count === 1 ||
          (first === 'dashboard' && count === 2 && ID.test(segments[1])),
      );
    case 'apps':
      return screen(count === 1);
    case 'app':
      if (count === 1) return 'screen';
      if (!SLUG.test(segments[1])) return 'refused';
      if (count === 2 || (count === 3 && word(2) === 'embed')) return 'screen';
      if (word(2) !== 'manage' && word(2) !== 'tasks') return 'refused';
      return management(segments, url);
    case 'agent':
      // Words no link can carry, as too many: React's page takes them whole.
      if (count === 1)
        return parseHatchLink(`hatch:agent${newChatQuery(url)}`)
          ? 'screen'
          : 'page';
      return screen(count === 2 && ID.test(segments[1]));
    case 'notifications':
      return screen(
        count === 1 ||
          (word(1) === 'log' &&
            (count === 2 || (count === 3 && ID.test(segments[2])))),
      );
    default:
      return management(segments, url);
  }
}

/** The path a link gives for a page of the settings, of an App's management
 * or of runs, as the hosts write it: the part of the App's page and the task
 * whose runs show go along, and nothing else. */
function managementPath(segments: readonly string[], url: URL): string {
  const [first, second, ...rest] = segments;
  const word = (value: string) => value.toLowerCase();
  if (word(first) !== 'app') return `/${segments.map(word).join('/')}`;
  // By count: a task or a run may be called `manage`.
  const [page, name] = rest;
  const path = ['', 'app', second, word(page)].join('/');
  if (rest.length === 1)
    return path + (word(page) === 'manage' ? url.hash : '');
  if (rest.length === 2 && word(name) === 'runs')
    return `${path}/runs${queryOf(url, (key) => key === 'task')}`;
  return [path, fixedCase(name, 'runs'), ...rest.slice(2)].join('/');
}

/** A page of the settings, of an App's management or of runs: a screen where
 * the platform UI has one and a link can carry it. The part or the task may
 * be too long for one: React's page takes them whole. */
const management = (segments: readonly string[], url: URL): PagePlace =>
  isManagement(segments) &&
  parseHatchLink(`hatch:${managementPath(segments, url).slice(1)}`)
    ? 'screen'
    : 'page';

/** Whether the segments of a path name a page of the settings, of an App's
 * management or of runs that the platform UI has a screen for. */
function isManagement(segments: readonly string[]): boolean {
  const word = (index: number) => segments[index]?.toLowerCase();
  switch (word(0)) {
    case 'executions':
      return segments.length === 1;
    case 'settings':
      return (
        segments.length === 1 ||
        (segments.length === 2 && settingsPage(segments[1]) !== null)
      );
    case 'app': {
      if (word(2) === 'manage') return segments.length === 3;
      const [first, ...rest] = segments.slice(3);
      return (
        word(2) === 'tasks' &&
        tasksPage(
          first === undefined ? [] : [fixedCase(first, 'runs'), ...rest],
          '',
        ) !== null
      );
    }
    default:
      return false;
  }
}

/** Whether a link to `value` shows its screen in place in a browser too: a
 * page of the settings, of an App's management or of runs. */
export function staysHere(value: string, origin: string): boolean {
  return (
    pagePlace(value, origin) === 'screen' &&
    isManagement(segmentsOf(value, new URL(value)) ?? [])
  );
}

/** `word` as `fixed` when that is what it says, in any case. */
const fixedCase = (word: string, fixed: string): string =>
  word.toLowerCase() === fixed ? fixed : word;

/** Whether the platform UI has a screen for `value`. */
export const hasScreen = (value: string, origin: string): boolean =>
  pagePlace(value, origin) === 'screen';

/** The path, query and fragment of an address of the instance, with the fixed
 * words of a screen's path as links write them (`linkTarget`): the routes
 * match those in any case, and an id or a slug as it is. */
export function screenPath(value: string): string {
  const url = new URL(value);
  const { pathname, search, hash } = url;
  const words = hasScreen(value, url.origin) ? segmentsOf(value, url) : null;
  if (!words) return `${pathname}${search}${hash}`;
  // As the hosts make its link (`pagePlace`).
  if (isManagement(words)) return managementPath(words, url);
  const first = words[0]?.toLowerCase();
  if (first === 'agent' && words.length === 1)
    return `/agent${newChatQuery(url)}`;
  const fixed = [0, first === 'app' ? 2 : first === 'notifications' ? 1 : 0];
  const path = pathname
    .split('/')
    .filter(Boolean)
    .map((segment, index) =>
      fixed.includes(index) ? words[index].toLowerCase() : segment,
    );
  const query = queryOf(url, (name) => name !== 'instance');
  return `/${path.join('/')}${query}${hash}`;
}

/** Whether `apps.open` may name `path` as a page's first address. */
export function isPagePath(path: string, origin: string): boolean {
  return (
    path.length <= MAX_PAGE_PATH &&
    /^\/(?!\/)[^\\\s\p{Cc}]*$/u.test(path) &&
    pagePlace(`${origin}${path}`, origin) === 'page'
  );
}

/** The path that shows the web address `url` inside the app, or `null`
 * when it is no page of the instance that only the web has. */
export function pagePath(url: string, origin: string): string | null {
  if (pagePlace(url, origin) !== 'page') return null;
  const { pathname, search, hash } = new URL(url);
  const path = `${pathname}${search}${hash}`;
  return isPagePath(path, origin) ? path : null;
}
