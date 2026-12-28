/** Server-only: the cookie that holds a login session in a browser. */
import { createHmac } from 'node:crypto';
import { getCookies } from 'better-auth/cookies';
import { auth } from '~auth/server';
import { getPlatformEnv } from '~/env';

/**
 * The `Set-Cookie` value for `session`, for the answers that Better Auth does
 * not write itself. `origin` is the address the browser uses, which may be
 * HTTPS where `APP_URL` is not.
 */
export function sessionCookie(
  session: { token: string; expiresAt: Date },
  origin: string,
): string {
  const { name, attributes } = getCookies(auth.options).sessionToken;
  // Better Auth/Better Call's signed-cookie wire format: percent-encoded
  // token + '.' + HMAC-SHA256(base64). A real-auth integration test protects
  // this interoperability boundary on dependency updates.
  const signature = createHmac('sha256', getPlatformEnv().betterAuthSecret)
    .update(session.token)
    .digest('base64');
  const value = encodeURIComponent(`${session.token}.${signature}`);
  const maxAge = Math.max(
    0,
    Math.floor((session.expiresAt.getTime() - Date.now()) / 1000),
  );
  const secure = attributes.secure || origin.startsWith('https:');
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}
