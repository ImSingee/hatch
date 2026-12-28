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
  /** The platform UI has a screen of its own for it (the Desk, an App). */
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

/** What an address asks a new chat to start with, as a link's query: words
 * and an App. Nothing else of the query goes along, as a link names another
 * instance there (`instance`). */
function newChatQuery(url: URL): string {
  const asked = url.search
    .slice(1)
    .split('&')
    .filter((pair) => {
      const [name] = new URLSearchParams(pair).keys();
      return name === 'prompt' || name === 'appId';
    });
  return asked.length ? `?${asked.join('&')}` : '';
}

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
      return word(2) === 'manage' || word(2) === 'tasks' ? 'page' : 'refused';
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
      return 'page';
  }
}

/**
 * Whether `value` is a `page` that moved here since the hosts' rule was
 * written: the platform UI has a screen for it. A host's page may still go
 * there: what shows is the React UI's page, as before.
 */
export function hasMoved(value: string, origin: string): boolean {
  if (pagePlace(value, origin) !== 'page') return false;
  const words = segmentsOf(value, new URL(value)) ?? [];
  switch (words[0]?.toLowerCase()) {
    case 'executions':
      return words.length === 1;
    case 'settings':
      return (
        words.length === 1 ||
        (words.length === 2 && settingsPage(words[1]) !== null)
      );
    case 'app': {
      const third = words[2]?.toLowerCase();
      if (third === 'manage') return words.length === 3;
      const [first, ...rest] = words.slice(3);
      return (
        third === 'tasks' &&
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

/** `word` as `fixed` when that is what it says, in any case. */
const fixedCase = (word: string, fixed: string): string =>
  word.toLowerCase() === fixed ? fixed : word;

/** Whether the platform UI has a screen for `value`. */
export const hasScreen = (value: string, origin: string): boolean =>
  pagePlace(value, origin) === 'screen' || hasMoved(value, origin);

/** The path, query and fragment of an address of the instance, with the fixed
 * words of a screen's path as links write them (`linkTarget`): the routes
 * match those in any case, and an id or a slug as it is. */
export function screenPath(value: string): string {
  const url = new URL(value);
  const { pathname, search, hash } = url;
  const words = hasScreen(value, url.origin) ? segmentsOf(value, url) : null;
  if (!words) return `${pathname}${search}${hash}`;
  const first = words[0]?.toLowerCase();
  const fixed = [
    0,
    first === 'app'
      ? 2
      : first === 'notifications' || first === 'settings'
        ? 1
        : 0,
  ];
  const path = pathname
    .split('/')
    .filter(Boolean)
    .map((segment, index) =>
      fixed.includes(index)
        ? words[index].toLowerCase()
        : first === 'app' && index === 3
          ? fixedCase(segment, 'runs')
          : segment,
    );
  // As the hosts make its link (`pagePlace`).
  if (first === 'agent' && words.length === 1)
    return `/agent${newChatQuery(url)}`;
  return `/${path.join('/')}${search}${hash}`;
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
  if (pagePlace(url, origin) !== 'page' || hasMoved(url, origin)) return null;
  const { pathname, search, hash } = new URL(url);
  const path = `${pathname}${search}${hash}`;
  return isPagePath(path, origin) ? path : null;
}
