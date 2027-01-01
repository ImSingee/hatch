import {
  authenticateCredential,
  CredentialError,
} from '~server/auth/credentials';
import { RunTokenError } from '~server/agent-runner/run-auth';
import { getPlatformEnv } from '~/env';
import { getTailscaleManager } from '~server/tailscale-manager';
import { parseAppApiPath } from './path';
import { db } from '~/db';
import { assertSupportedDeployment } from '~server/apps/compatibility';
import {
  BackendDeploymentChangedError,
  proxyAppRequest,
} from '~server/apps/runtime';
import { fromOwnPage, previewViewer } from '~server/apps/viewer';

/** Route-owned failures use Connect JSON, without management error envelopes. */
function rpcError(status: number, code: string, message: string) {
  return Response.json(
    { code, message },
    { status, headers: { 'cache-control': 'no-store' } },
  );
}

export async function handleRpcRequest(
  { request }: { request: Request },
  retried = false,
): Promise<Response> {
  const headers = request.headers;
  const url = new URL(request.url);
  const parsed = parseAppApiPath(url.pathname);
  // The Agent's browser reaches the platform on an internal address, so its
  // own page is what it may ask from, whatever APP_URL is.
  const preview =
    !!parsed &&
    fromOwnPage(request) &&
    !!(await previewViewer(request, parsed.id));
  const origin = headers.get('origin');
  if (
    !preview &&
    ((origin &&
      origin !== getPlatformEnv().appUrl &&
      origin !== getTailscaleManager().trustedOrigin()) ||
      (!headers.has('authorization') &&
        !headers.has('x-api-key') &&
        headers.get('sec-fetch-site') === 'cross-site'))
  ) {
    return rpcError(403, 'permission_denied', 'Cross-origin request denied.');
  }
  try {
    if (!preview) await authenticateCredential(request);
  } catch (error) {
    if (error instanceof CredentialError || error instanceof RunTokenError)
      return rpcError(401, 'unauthenticated', 'Authentication required.');
    return rpcError(503, 'unavailable', 'Authentication unavailable.');
  }
  if (!parsed || (parsed.rest !== '/rpc' && !parsed.rest.startsWith('/rpc/'))) {
    return rpcError(404, 'not_found', 'App backend not found.');
  }
  const id = parsed.id;
  // Don't resurrect an archived/never-deployed app via a retained RPC URL:
  // proxyAppRequest would cold-start it. Gate on a live deployment + backend
  // capability rather than status === 'deployed' so a redeploy (status
  // 'building', previous backend still valid) keeps serving without downtime.
  const app = await db.query.apps.findFirst({
    where: { id },
  });
  if (
    !app ||
    app.status === 'archived' ||
    !app.currentDeploymentId ||
    !app.capabilities?.backend
  ) {
    return rpcError(404, 'not_found', 'App backend not found.');
  }
  try {
    await assertSupportedDeployment(app.currentDeploymentId);
  } catch {
    return rpcError(
      503,
      'unavailable',
      'App deployment cannot run on this platform.',
    );
  }
  try {
    // Sign the forward with the per-app key so the backend can distinguish
    // platform-vetted calls from direct localhost traffic (another app's
    // backend can reach this backend's port; it cannot forge the signature).
    // Signing buffers the bounded request body. Apps deployed before signing
    // keys existed have no secret and are forwarded unsigned.
    return await proxyAppRequest(id, request, `${parsed.prefix}/rpc`, '', {
      signWithSecret: app.signingSecret ?? undefined,
      expectedDeploymentId: app.currentDeploymentId,
    });
  } catch (error) {
    // A deploy or rollback committed after the app row was read. Nothing
    // reached a backend yet, so serve the request from the new deployment
    // instead of failing it.
    if (error instanceof BackendDeploymentChangedError && !retried) {
      return handleRpcRequest({ request }, true);
    }
    return rpcError(502, 'unavailable', 'App backend unavailable.');
  }
}
