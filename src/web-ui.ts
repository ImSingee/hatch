/**
 * The two web UIs an instance serves at the same addresses: React's (`src/`)
 * and the platform UI in NSH's web player (`clients/web`). Which one answers
 * a page is decided in `src/server/web-ui.ts`; the React UI uses this module
 * to leave for the other one.
 */
import { MAX_DEEP_LINK_LENGTH } from '../packages/hatch-platform-api/deep-link';
import { pagePlace } from '../packages/hatch-platform-ui/app/core/pages';

/** The first word of a path as the routes match it. */
function firstWord(url: URL): string {
  const [first = ''] = url.pathname.split('/').filter(Boolean);
  try {
    return decodeURIComponent(first).toLowerCase();
  } catch {
    return first;
  }
}

/**
 * Whether the platform UI has a screen for the page at `url`. Every other
 * page is React's. The platform UI asks the same function (`pagePlace`)
 * before it leaves for a page, so both agree on every address.
 */
export function nshShows(url: URL): boolean {
  if (pagePlace(url.href, url.origin) !== 'screen') return false;
  // The platform UI reads an address as a link, and none is longer: the words
  // of a new chat would be lost, which React's page reads whole.
  const link = `hatch:${url.pathname.slice(1)}${url.search}`;
  if (link.length > MAX_DEEP_LINK_LENGTH) return false;
  // `/app/<slug>/embed` is the App itself, which its frames load.
  const depth = url.pathname.split('/').filter(Boolean).length;
  return !(depth === 3 && firstWord(url) === 'app');
}

/** Whether `url` is a page of the signed-in web UI, whichever answers it. */
export function isPlatformPage(url: URL): boolean {
  return (
    nshShows(url) ||
    // `/s/<slug>`: an App's page for the home screen, not the platform's.
    (pagePlace(url.href, url.origin) === 'page' && firstWord(url) !== 's')
  );
}

/** Marks React's page shell while the browser's choice is NSH, for
 * `leaveForNsh` and `loadNshAhead`: `files` is what that page loads first. */
export function markNshChosen(shell: string, files: string[]): string {
  return shell.replace(
    /<html(?=[\s>])/,
    () => `<html data-web-ui="nsh" data-nsh-files="${files.join(' ')}"`,
  );
}

/**
 * In a browser that chose NSH, downloads what its page loads first into the
 * browser's cache, after everything else: the sign-in page does, so that the
 * page after it starts at once.
 */
export function loadNshAhead(): void {
  const files = document.documentElement.dataset.nshFiles?.split(' ') ?? [];
  for (const file of files.filter(Boolean))
    // Read to its end, or the browser may drop it.
    fetch(file, { priority: 'low' })
      .then((answer) => answer.arrayBuffer())
      .catch(() => undefined);
}

/** The address the instance answered with this page. */
const loadedFrom =
  typeof window === 'undefined' ? null : new URL(window.location.href);

/**
 * In a browser that chose NSH, loads `href` from the instance when the
 * platform UI has a screen for it, and answers whether it does: React's
 * router follows links inside the page and would never ask the instance.
 */
export function leaveForNsh(href: string): boolean {
  if (!loadedFrom || document.documentElement.dataset.webUi !== 'nsh')
    return false;
  const target = new URL(href, window.location.origin);
  if (!nshShows(target)) return false;
  // The instance answered this very address with React: it would again.
  if (
    target.pathname === loadedFrom.pathname &&
    target.search === loadedFrom.search
  )
    return false;
  // The router has put the link in the address and the history already. A
  // reload there would make one document of this entry and those before it,
  // and Back would only change the address. So the entry gets the first
  // address back (unheard by the router, which patches the method on
  // `history`), and a new page takes its place.
  History.prototype.replaceState.call(
    window.history,
    null,
    '',
    loadedFrom.href,
  );
  window.location.replace(target.href);
  return true;
}
