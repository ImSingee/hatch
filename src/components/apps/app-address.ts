import { notFound, redirect } from '@tanstack/react-router';
import { type AppDetail, getAppBySlug } from '~server/apps';

/**
 * `href` (a path with its search and hash, as the router keeps it) moved from
 * `/app/<from>` to `/app/<to>`, or null when it is not an address of `from`.
 * The rest stays as it is: the sub-page, the search and the App's own route
 * in the still percent-encoded hash.
 */
export function movedAppHref(
  href: string,
  from: string,
  to: string,
): string | null {
  const prefix = `/app/${encodeURIComponent(from)}`;
  if (!href.startsWith(prefix)) return null;
  const rest = href.slice(prefix.length);
  if (rest !== '' && !/^[/?#]/.test(rest)) return null;
  return `/app/${encodeURIComponent(to)}${rest}`;
}

/**
 * A page read its App by a slug the App no longer has: it was renamed (maybe
 * in another tab) and the old slug still reaches it until another App takes
 * it. Move the page to the App's current slug, replacing the history entry.
 */
export function followAppRename(
  app: AppDetail,
  requested: string,
  href: string,
) {
  if (app.slug === requested) return;
  const next = movedAppHref(href, requested, app.slug);
  if (next !== null) throw redirect({ href: next, replace: true });
}

/** The App an `/app/<slug>/…` page shows, read fresh, for its loader. */
export async function loadAppPage(
  slug: string,
  location: { href: string },
): Promise<AppDetail> {
  const app = await getAppBySlug({ data: slug });
  if (!app) throw notFound();
  followAppRename(app, slug, location.href);
  return app;
}
