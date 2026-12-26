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
  route: string,
  reports: AppReports,
): AppLink {
  const navigate = (next: string) => {
    const { href } = win.location;
    if (canonical(fragment(href)) !== canonical(next))
      // Absolute: a relative address resolves against the host's page.
      win.location.replace(`${href.split('#')[0]}#${next}`);
  };
  const title = () => reports.title(doc.title || null);
  const moved = () => {
    reports.route(fragment(win.location.href));
    title();
  };
  if (route) navigate(route);
  // Hash routers use `history.pushState`, which only the Navigation API
  // reports.
  const events: [EventTarget, string][] = win.navigation
    ? [[win.navigation, 'currententrychange']]
    : [
        [win, 'popstate'],
        [win, 'hashchange'],
      ];
  for (const [target, type] of events) target.addEventListener(type, moved);
  const titles = new MutationObserver(title);
  titles.observe(doc.head ?? doc.documentElement, {
    childList: true,
    characterData: true,
    subtree: true,
  });
  moved();
  return {
    navigate,
    close() {
      for (const [target, type] of events)
        target.removeEventListener(type, moved);
      titles.disconnect();
    },
  };
}
