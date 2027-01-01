import { createFileRoute } from '@tanstack/react-router';
import {
  appCompatibility,
  appCompatibilityRuntimeMessage,
} from '~/app-compatibility';
import type { NormalizedManifest } from '~server/apps/manifest';
import { db } from '~/db';
import {
  BackendDeploymentChangedError,
  proxyAppRequest,
} from '~server/apps/runtime';
import { authenticateAppWebhook } from '~server/apps/webhook-auth';
import { HATCH_BODY_MODE_HEADER } from '~server/secrets';

/**
 * Plain HTTP webhook ingress. Platform mode accepts native platform credentials
 * or the legacy per-App secret and signs raw bytes, or the method and path of
 * a streamed upload (`x-hatch-body: streamed`). None mode is public and
 * unsigned. Both modes strip platform credentials before authored code runs.
 */
export async function handle(
  { request }: { request: Request },
  retried = false,
): Promise<Response> {
  const url = new URL(request.url);
  const match = url.pathname.match(/^\/api\/app\/([^/]+)\/hook(?:\/.*)?$/);
  if (!match) return new Response('Not found', { status: 404 });
  const id = match[1];

  const app = await db.query.apps.findFirst({
    where: { id },
  });
  // Gate on a live deployment rather than status === 'deployed' so a redeploy
  // (status 'building', previous backend still live) keeps accepting webhooks
  // without downtime — matching the RPC/static routes — while still rejecting
  // archived/never-deployed apps reached via a retained URL.
  if (!app || app.status === 'archived' || !app.currentDeploymentId) {
    return new Response('Not found', { status: 404 });
  }
  if (!app.capabilities?.webhook || !app.capabilities.backend) {
    return new Response('Webhook not enabled', { status: 404 });
  }

  // Auth mode is recorded on the live deployment's normalized manifest. Older
  // deployments predate the field, so default to 'platform' (the historical
  // behaviour, which always required a verified secret).
  const deployment = await db.query.deployments.findFirst({
    where: { id: app.currentDeploymentId, appId: id, status: 'deployed' },
    columns: { manifestNormalized: true, compatibilityVersion: true },
  });
  const compatibility = deployment
    ? appCompatibility(deployment.compatibilityVersion)
    : null;
  const auth =
    (deployment?.manifestNormalized as NormalizedManifest | null)?.webhook
      ?.auth ?? 'platform';

  const base = `/api/app/${id}/hook`;
  // This endpoint is reachable without a session, so never echo internal error
  // detail (backend start failures embed the process log tail — stack traces,
  // absolute paths, whatever the app printed). Keep this diagnostic fixed;
  // the owner sees backend details on authenticated management surfaces.
  const fail = (error: unknown) => {
    // A deploy or rollback committed after the app row was read. Nothing
    // reached a backend yet, so re-resolve the deployment (its webhook auth
    // mode included) instead of failing the delivery.
    if (error instanceof BackendDeploymentChangedError && !retried) {
      return handle({ request }, true);
    }
    console.error(`[app-hook] app ${id} webhook forward failed`);
    return new Response('App backend error', { status: 502 });
  };

  if (auth === 'none') {
    if (!compatibility?.isSupported) {
      return new Response(appCompatibilityRuntimeMessage(compatibility), {
        status: 503,
      });
    }
    // Public at the platform layer, even with invalid incoming credentials.
    // The App verifies its own dedicated header or raw-body provider signature.
    // Reserved headers are always stripped; ?secret= remains App-owned here.
    try {
      return await proxyAppRequest(id, request, base, '/__webhook', {
        expectedDeploymentId: app.currentDeploymentId,
      });
    } catch (error) {
      return fail(error);
    }
  }

  // Explicit native credentials take precedence and must never fall back to
  // Cookie or a shared secret. Only remove ?secret= when it actually
  // authenticated the call.
  const authenticated = await authenticateAppWebhook(
    request,
    id,
    app.webhookSecret,
  );
  if (!authenticated.ok) return authenticated.response;
  const { stripSecretParam } = authenticated;
  if (!compatibility?.isSupported) {
    return new Response(appCompatibilityRuntimeMessage(compatibility), {
      status: 503,
    });
  }

  try {
    return await proxyAppRequest(id, request, base, '/__webhook', {
      stripSecretParam,
      expectedDeploymentId: app.currentDeploymentId,
      // Sign the forwarded request so the backend can verify the platform
      // vetted it (the secret itself is never forwarded). Absent only for apps
      // deployed before signing keys existed — they redeploy to gain one.
      signWithSecret: app.signingSecret ?? undefined,
      ...(request.headers.get(HATCH_BODY_MODE_HEADER) === 'streamed'
        ? { streamedUpload: true }
        : {}),
    });
  } catch (error) {
    return fail(error);
  }
}

export const Route = createFileRoute('/api/app/$appId/hook/$')({
  server: {
    // Register every HTTP verb TanStack Start supports so the passthrough is as
    // verb-agnostic as the platform allows — webhook providers send preflights
    // (OPTIONS), liveness probes (HEAD), and non-CRUD methods (PATCH), not just
    // GET/POST/PUT/DELETE.
    handlers: {
      GET: handle,
      POST: handle,
      PUT: handle,
      PATCH: handle,
      DELETE: handle,
      HEAD: handle,
      OPTIONS: handle,
    },
  },
});
