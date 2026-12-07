import { db } from '~/db';
import { assertSupportedDeployment } from '~server/apps/compatibility';
import { effectiveNativeGrants } from '~server/apps/native/grants';
import { AppError } from '~server/errors';
import { readCappedText } from '~server/http-body';
import {
  HATCH_SIGNATURE_HEADER,
  HATCH_TIMESTAMP_HEADER,
  verifyHatchSignature,
} from '~server/secrets';
import {
  endLiveActivity,
  removeGlanceWidget,
  startLiveActivity,
  updateGlanceWidget,
  updateLiveActivity,
} from '~server/glance/service';
import { parseAppApiPath } from './path';

/** Glance documents are small; the widget document itself stops at 16 KiB. */
const MAX_GLANCE_BODY_BYTES = 64 * 1024;

const ACTIONS = {
  '/glance/widgets/update': { capability: 'widget', run: updateGlanceWidget },
  '/glance/widgets/remove': { capability: 'widget', run: removeGlanceWidget },
  '/glance/live-activities/start': {
    capability: 'live-activity',
    run: startLiveActivity,
  },
  '/glance/live-activities/update': {
    capability: 'live-activity',
    run: updateLiveActivity,
  },
  '/glance/live-activities/end': {
    capability: 'live-activity',
    run: endLiveActivity,
  },
} as const satisfies Record<
  string,
  {
    capability: 'widget' | 'live-activity';
    run: (appId: string, input: unknown) => Promise<unknown>;
  }
>;

function failure(status: number, code: string, message: string): Response {
  return Response.json({ error: { code, message } }, { status });
}

/**
 * App-facing glance endpoints (`@hatch/app/glance`):
 *
 *   POST /api/app/<id>/glance/widgets/update         → 200 { widget }
 *   POST /api/app/<id>/glance/widgets/remove         → 200 { removed }
 *   POST /api/app/<id>/glance/live-activities/start  → 200 { activity, delivery }
 *   POST /api/app/<id>/glance/live-activities/update → 200 { activity, delivery }
 *   POST /api/app/<id>/glance/live-activities/end    → 200 { activity, delivery }
 *
 * Called by the App's own backend and authenticated like notifications: an
 * HMAC over `<timestamp>.<rawBody>` with the per-app signing secret. Each
 * request needs the native capability in effect for the live deployment
 * (`widget` or `live-activity`: declared and granted), checked per request
 * so a revoked grant stops the App at once. Failures are
 * `{ error: { code, message } }`.
 */
export async function handleGlanceRequest({
  request,
}: {
  request: Request;
}): Promise<Response> {
  const parsed = parseAppApiPath(new URL(request.url).pathname);
  const action = parsed
    ? ACTIONS[parsed.rest as keyof typeof ACTIONS]
    : undefined;
  if (!parsed || !action) return failure(404, 'NOT_FOUND', 'Not found');
  if (request.method !== 'POST') {
    return new Response('Method not allowed', {
      status: 405,
      headers: { allow: 'POST' },
    });
  }

  const signer = await db.query.apps.findFirst({
    where: { id: parsed.id },
    columns: { status: true, signingSecret: true },
  });
  if (!signer || signer.status === 'archived' || !signer.signingSecret) {
    return failure(404, 'NOT_FOUND', 'Not found');
  }

  const rawBody = await readCappedText(request, MAX_GLANCE_BODY_BYTES);
  if (rawBody === null) {
    return failure(413, 'PAYLOAD_TOO_LARGE', 'Payload too large');
  }
  const verified = verifyHatchSignature({
    secret: signer.signingSecret,
    timestamp: request.headers.get(HATCH_TIMESTAMP_HEADER),
    signature: request.headers.get(HATCH_SIGNATURE_HEADER),
    payload: rawBody,
  });
  if (!verified) return failure(403, 'FORBIDDEN', 'Forbidden');

  // The body can arrive long after the request began (a draining backend
  // may send it slowly): the App and its live deployment are read now, so a
  // redeploy or archive meanwhile decides the request.
  const app = await db.query.apps.findFirst({
    where: { id: parsed.id },
    columns: { id: true, status: true, currentDeploymentId: true },
  });
  if (!app || app.status === 'archived' || !app.currentDeploymentId) {
    return failure(404, 'NOT_FOUND', 'Not found');
  }

  try {
    await assertSupportedDeployment(app.currentDeploymentId);
  } catch (error) {
    return failure(
      503,
      'DEPLOYMENT_UNSUPPORTED',
      error instanceof Error ? error.message : 'Deployment is not supported',
    );
  }

  const deployment = await db.query.deployments.findFirst({
    where: { id: app.currentDeploymentId, appId: app.id },
    columns: { manifestNormalized: true },
  });
  const grants = await effectiveNativeGrants(
    app.id,
    deployment?.manifestNormalized,
  );
  if (!grants.some((grant) => grant.capability === action.capability)) {
    return failure(
      403,
      'GLANCE_NOT_GRANTED',
      `The ${action.capability} native capability is not in effect for this App: declare it in app.native and grant it (hatch app native grant).`,
    );
  }

  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return failure(400, 'GLANCE_INVALID_REQUEST', 'Body must be JSON');
  }
  try {
    return Response.json(await action.run(app.id, json));
  } catch (error) {
    if (error instanceof AppError) {
      return failure(error.status, error.code ?? 'ERROR', error.message);
    }
    throw error;
  }
}
