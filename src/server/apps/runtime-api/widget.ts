import path from 'node:path';
import { appCompatibilityRuntimeMessage } from '~/app-compatibility';
import { appBuildDir } from '~agent/paths';
import { auth } from '~auth/server';
import { parseAppApiPath } from './path';
import { liveAppDeployment } from '~server/apps/access';
import { readLiveBuildFile } from '~server/apps/build-identity';
import { widgetRuntime } from '~server/apps/manifest';

export async function handleWidgetRequest({
  request,
}: {
  request: Request;
}): Promise<Response> {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) {
    return new Response('Unauthorized', { status: 401 });
  }
  const url = new URL(request.url);
  const parsed = parseAppApiPath(url.pathname);
  const match = parsed?.rest.match(/^\/widget\/([^/]+?)(?:\.js)?$/);
  if (!parsed || !match) {
    return new Response('Not found', { status: 404 });
  }
  const id = parsed.id;
  const widgetId = match[1];

  // Only serve a widget bundle for a live, non-archived widgets app and only
  // for an id that exists in its current manifest — otherwise stale placements
  // or direct URLs could keep executing a retired app's widget code.
  const live = await liveAppDeployment(id, 'widgets');
  if (!live) {
    return new Response('Not found', { status: 404 });
  }
  if (live.state === 'unsupported') {
    return new Response(appCompatibilityRuntimeMessage(live.compatibility), {
      status: 503,
    });
  }
  const widget = live.manifest.widgets.find((w) => w.id === widgetId);
  if (!widget) {
    return new Response('Not found', { status: 404 });
  }
  // A native widget has no script: the App's player page renders it.
  if (widgetRuntime(widget) === 'native') {
    // `app.url` carries the App's current slug.
    const embed = live.manifest.app
      ? ` (${live.manifest.app.url}/embed/?surface=widget:${widgetId})`
      : '';
    return new Response(
      `Widget ${widgetId} runs on the native runtime and has no script; ` +
        `the Desk renders it with the App's player page${embed}.`,
      {
        status: 409,
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'no-cache',
        },
      },
    );
  }

  const widgetsDir = path.join(appBuildDir(id), 'widgets');
  const filePath = path.normalize(path.join(widgetsDir, `${widgetId}.js`));
  if (!filePath.startsWith(widgetsDir + path.sep)) {
    return new Response('Forbidden', { status: 403 });
  }

  const result = await readLiveBuildFile(
    id,
    live.deploymentId,
    path.relative(appBuildDir(id), filePath),
  );
  if (!result.ok && result.reason === 'unavailable') {
    return new Response('App deployment is being finalized.', {
      status: 503,
      headers: { 'retry-after': '1' },
    });
  }
  if (!result.ok) {
    return new Response('Not found', { status: 404 });
  }
  return new Response(new Uint8Array(result.data), {
    headers: {
      'content-type': 'text/javascript; charset=utf-8',
      'cache-control': 'no-cache',
    },
  });
}
