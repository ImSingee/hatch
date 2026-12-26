/**
 * The viewing user's theme as native App players and hosts apply it (NSH
 * `cssVars`). A player runs on the platform's origin, so the request carries
 * the user's session (on the phone, the surface handoff's); a native host
 * sends its bearer token. Without either it answers the default theme.
 *
 * `?app=<App id>` answers the theme of that App for the user: what they gave
 * it, or their platform theme when they gave it nothing. A player reads it on
 * start, when its surface reports a theme change, and when it returns to the
 * foreground.
 */
import { createFileRoute } from '@tanstack/react-router';
import { auth } from '~auth/server';
import { appIdForSlug } from '~server/apps/access';
import { viewerNativeTheme } from '~server/apps/native/viewer-theme';

/**
 * The App whose player page sent the request. Players deployed before Apps
 * had themes of their own ask without `app`; the browser still names the
 * page, `/app/<slug>/embed/`, in `Referer` (the page asks for that in its
 * `Referrer-Policy`). A native host sends no `Referer`.
 */
async function playerPageApp(request: Request): Promise<string | null> {
  const referrer = URL.parse(request.headers.get('referer') ?? '');
  const slug = /^\/app\/([^/]+)\/embed\//.exec(referrer?.pathname ?? '')?.[1];
  if (!slug) return null;
  try {
    return await appIdForSlug(decodeURIComponent(slug));
  } catch {
    return null;
  }
}

export async function handle({
  request,
}: {
  request: Request;
}): Promise<Response> {
  const session = await auth.api.getSession({ headers: request.headers });
  const appId =
    new URL(request.url).searchParams.get('app') ||
    (await playerPageApp(request));
  return Response.json(
    await viewerNativeTheme(session?.user.id ?? null, appId),
    { headers: { 'cache-control': 'no-store' } },
  );
}

export const Route = createFileRoute('/api/theme/native')({
  server: { handlers: { GET: handle } },
});
