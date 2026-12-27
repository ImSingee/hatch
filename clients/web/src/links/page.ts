/**
 * A `web` App: its page carries no code of the platform's, so the host reads
 * its route and title from the same-origin document, as the React UI's
 * `AppSurface` does. Routes stay percent-encoded, as they are in an address.
 */
import type { AppLink, AppReports } from './link';

/** The still encoded fragment of an address, without `#`. */
function fragment(href: string): string {
  const at = href.indexOf('#');
  return at < 0 ? '' : href.slice(at + 1);
}

/** Encodes what an address would encode, so equal routes compare equal. */
const canonical = (route: string) =>
  new URL(`#${route}`, 'http://fragment.invalid').hash;

export function linkPage(
  win: Window,
  doc: Document,
  /** Where to go; `null`: the page is where it wants to be. */
  route: string | null,
  reports: AppReports,
): AppLink {
  /** Where the page is; `null` once the App went to another origin. */
  const address = () => {
    try {
      return win.location.href;
    } catch {
      return null;
    }
  };
  const navigate = (next: string) => {
    const href = address();
    if (href !== null && canonical(fragment(href)) !== canonical(next))
      // Absolute: a relative address resolves against the host's page.
      win.location.replace(`${href.split('#')[0]}#${next}`);
  };
  const title = () => reports.title(doc.title || null);
  const moved = () => {
    reports.route(fragment(win.location.href));
    title();
  };
  if (route) navigate(route);
  const events: [EventTarget, string][] = [
    [win, 'popstate'],
    [win, 'hashchange'],
  ];
  // Hash routers use `history.pushState`, which only the Navigation API
  // reports: without it, `route` is asked before the page goes. WebKit's says
  // nothing of Back and Forward in a frame, which the others do.
  if (win.navigation) events.push([win.navigation, 'currententrychange']);
  // A signal also lets go of a window that now shows another origin, whose
  // `removeEventListener` throws.
  const listening = new AbortController();
  for (const [target, type] of events)
    target.addEventListener(type, moved, { signal: listening.signal });
  const titles = new MutationObserver(title);
  titles.observe(doc.head ?? doc.documentElement, {
    childList: true,
    characterData: true,
    subtree: true,
  });
  moved();
  return {
    navigate,
    route() {
      const href = address();
      return href === null ? null : fragment(href);
    },
    close() {
      listening.abort();
      titles.disconnect();
    },
  };
}
