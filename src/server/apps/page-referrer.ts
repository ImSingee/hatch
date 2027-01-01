/** Server-only: which App's page a request names in `Referer`. */
import { appIdForSlug } from './access';

/**
 * The App whose page (`/app/<slug>/embed/…`) the browser names in `Referer`,
 * or null. `origin` also asks for a page of that origin.
 */
export async function appIdOfReferrer(
  headers: Headers,
  origin?: string,
): Promise<string | null> {
  const referrer = URL.parse(headers.get('referer') ?? '');
  if (!referrer || (origin !== undefined && referrer.origin !== origin))
    return null;
  const slug = /^\/app\/([^/]+)\/embed\//.exec(referrer.pathname)?.[1];
  if (!slug) return null;
  try {
    return await appIdForSlug(decodeURIComponent(slug));
  } catch {
    return null;
  }
}
