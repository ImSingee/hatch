import { createFileRoute } from '@tanstack/react-router';
import { auth } from '~auth/server';
import { appIdForSlug } from '~server/apps/access';
import { serveAppAppFile } from '~server/apps/serve-app';
import { claimsPreview, previewViewer } from '~server/apps/viewer';

export async function handle({
  request,
}: {
  request: Request;
}): Promise<Response> {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session && !claimsPreview(request)) {
    return new Response('Unauthorized', { status: 401 });
  }
  const url = new URL(request.url);
  const match = url.pathname.match(/^\/app\/([^/]+)\/embed(?:\/(.*))?$/);
  if (!match) {
    return new Response('Not found', { status: 404 });
  }
  let slug: string;
  try {
    slug = decodeURIComponent(match[1]);
  } catch {
    return new Response('Not found', { status: 404 });
  }
  const id = await appIdForSlug(slug);
  const viewerId = session
    ? session.user.id
    : (await previewViewer(request, id ?? ''))?.userId;
  // Nobody's preview of this App; a Run no user prompted has the id null.
  if (viewerId === undefined) {
    return new Response('Unauthorized', { status: 401 });
  }
  if (!id) {
    return new Response('Not found', { status: 404 });
  }
  if (match[2] === undefined) {
    url.pathname = `${url.pathname}/`;
    return Response.redirect(url, 308);
  }
  return serveAppAppFile(id, match[2], viewerId);
}

export const Route = createFileRoute('/app/$appSlug/embed/$')({
  server: {
    handlers: {
      GET: handle,
    },
  },
});
