/**
 * Server-only: who a request for an App's page, and for what the page asks
 * the platform, comes from.
 *
 * That is a signed-in user, or a browser that opened a preview link. A
 * preview link lets a browser without anyone's login, the one the Agent
 * looks with, open one test App for a while: its page, RPC methods and Data
 * Tables. It works for a test App only, so it reaches no App people use, and
 * nothing else of the platform accepts it.
 */
import { createHmac } from 'node:crypto';
import { parseCookies } from 'better-auth/cookies';
import { auth } from '~auth/server';
import { db } from '~/db';
import { getPlatformEnv } from '~/env';
import { AppError } from '~server/errors';
import { secretsMatch } from '~server/secrets';

export const PREVIEW_LINK_TTL_MS = 2 * 60 * 60 * 1000;
/** The looks `?platform=` gives a native App's page. */
export const PREVIEW_PLATFORMS = [
  'web',
  'ios',
  'android',
  'macos',
  'windows',
] as const;
export type PreviewPlatform = (typeof PREVIEW_PLATFORMS)[number];

const LINK_PATH = '/api/app-preview/';

/** `userId` is null for a preview made by a Run no user prompted. */
export type AppViewer = { userId: string | null; preview: boolean };
type Grant = { appId: string; userId: string | null; expiresAt: number };

function signature(payload: string): string {
  const key = createHmac('sha256', getPlatformEnv().secret)
    .update('hatch-app-preview')
    .digest();
  return createHmac('sha256', key).update(payload).digest('base64url');
}

function previewToken(grant: Grant): string {
  const payload = Buffer.from(
    JSON.stringify([grant.appId, grant.userId, grant.expiresAt]),
  ).toString('base64url');
  return `${payload}.${signature(payload)}`;
}

/** What a token grants, while it does. */
function readPreviewToken(token: string | undefined): Grant | null {
  const [payload, signed] = (token ?? '').split('.');
  if (!payload || !signed || !secretsMatch(signed, signature(payload)))
    return null;
  const [appId, userId, expiresAt] = JSON.parse(
    Buffer.from(payload, 'base64url').toString('utf8'),
  ) as [string, string | null, number];
  return expiresAt > Date.now() ? { appId, userId, expiresAt } : null;
}

/** One for all Apps: they share an origin, so a browser that kept a preview
 * of two would let the page of one call the other. The last link counts. */
const COOKIE = 'hatch_preview';

const liveTestApp = (id: string) =>
  db.query.apps.findFirst({
    where: {
      id,
      testSourceAppId: { isNotNull: true },
      status: { ne: 'archived' },
      currentDeploymentId: { isNotNull: true },
    },
    columns: { slug: true, capabilities: true },
  });

/** A link to open a test App with, as a path on this platform. */
export async function createPreviewLink(
  appId: string,
  options: { userId: string | null; platform?: PreviewPlatform },
): Promise<{ path: string; expiresAt: Date }> {
  const app = await db.query.apps.findFirst({
    where: { id: appId },
    columns: { testSourceAppId: true },
  });
  if (!app?.testSourceAppId)
    throw new AppError(
      'A preview link opens test Apps only, and this App is not one. Deploy the change to a test App first.',
      409,
    );
  if (!(await liveTestApp(appId))?.capabilities?.frontend)
    throw new AppError(
      'This test App has no live page yet. Deploy it, or check that its manifest has a frontend.',
      409,
    );
  const expiresAt = new Date(Date.now() + PREVIEW_LINK_TTL_MS);
  const token = previewToken({
    appId,
    userId: options.userId,
    expiresAt: expiresAt.getTime(),
  });
  return {
    path: `${LINK_PATH}${token}${options.platform ? `?platform=${options.platform}` : ''}`,
    expiresAt,
  };
}

/** Open a preview link: keep what it grants in a cookie, and go to the page. */
export async function handlePreviewLink(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const token = url.pathname.slice(LINK_PATH.length);
  const grant = readPreviewToken(token);
  const app = grant && (await liveTestApp(grant.appId));
  if (!grant || !app)
    return new Response(
      'This preview link has expired, or its test App is gone.',
      { status: 404, headers: { 'cache-control': 'no-store' } },
    );
  const platform = PREVIEW_PLATFORMS.find(
    (name) => name === url.searchParams.get('platform'),
  );
  const maxAge = Math.floor((grant.expiresAt - Date.now()) / 1000);
  const secure = url.protocol === 'https:' ? '; Secure' : '';
  return new Response(null, {
    status: 303,
    headers: {
      location: `/app/${app.slug}/embed/${platform ? `?platform=${platform}` : ''}`,
      'set-cookie': `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`,
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
    },
  });
}

/** Whether a request may be from a preview of some App, still to be checked. */
export function claimsPreview(request: Request): boolean {
  return (request.headers.get('cookie') ?? '').includes(`${COOKIE}=`);
}

/** The preview a request's cookie grants for `appId`, if any. */
export async function previewViewer(
  request: Request,
  appId: string,
): Promise<AppViewer | null> {
  const { headers } = request;
  // An explicit credential never falls back to a cookie.
  if (headers.has('authorization') || headers.has('x-api-key')) return null;
  const grant = readPreviewToken(
    parseCookies(headers.get('cookie') ?? '').get(COOKIE),
  );
  if (grant?.appId !== appId || !(await liveTestApp(appId))) return null;
  return { userId: grant.userId, preview: true };
}

/** Whether the page a request names as its origin is on the address it asks. */
export function fromOwnPage(request: Request): boolean {
  const origin = request.headers.get('origin');
  return !origin || origin === new URL(request.url).origin;
}

/** The signed-in user, or else the preview, a request for `appId` is from. */
export async function appViewer(
  request: Request,
  appId: string,
): Promise<AppViewer | null> {
  const session = await auth.api.getSession({ headers: request.headers });
  return session
    ? { userId: session.user.id, preview: false }
    : previewViewer(request, appId);
}
