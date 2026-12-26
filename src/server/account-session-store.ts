/**
 * Server-only: a user's login sessions (signed-in browsers, apps and CLIs).
 *
 * Works from the user id rather than request headers, because an API key or a
 * Run credential acts for a user without being one of their sessions. Session
 * tokens never leave this module.
 */
import { auth } from '~auth/server';
import { AppError } from './errors';

export type AccountSession = {
  id: string;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  ipAddress: string | null;
  userAgent: string | null;
  isCurrent: boolean;
};

async function activeSessions(userId: string) {
  const { internalAdapter } = await auth.$context;
  const sessions = await internalAdapter.listSessions(userId, {
    onlyActiveSessions: true,
  });
  return sessions.filter((session) => session.expiresAt > new Date());
}

/**
 * The user's active sessions, newest first. `currentSessionId` is the session
 * that authenticates the caller, or null for any other credential.
 */
export async function listUserSessions(
  userId: string,
  currentSessionId: string | null,
): Promise<AccountSession[]> {
  return (await activeSessions(userId))
    .sort(
      (a, b) =>
        b.createdAt.getTime() - a.createdAt.getTime() ||
        b.id.localeCompare(a.id),
    )
    .map((session) => ({
      id: session.id,
      createdAt: session.createdAt.toISOString(),
      updatedAt: session.updatedAt.toISOString(),
      expiresAt: session.expiresAt.toISOString(),
      ipAddress: session.ipAddress?.trim() || null,
      userAgent: session.userAgent?.trim() || null,
      isCurrent: session.id === currentSessionId,
    }));
}

/**
 * Sign out one of the user's sessions and say whether there was one. Unknown,
 * already revoked and other users' ids all answer false, so the answer
 * reveals no ownership.
 */
export async function revokeUserSession(
  userId: string,
  sessionId: string,
  currentSessionId: string | null,
): Promise<boolean> {
  if (sessionId === currentSessionId) {
    throw new AppError('The current session cannot be signed out here.', 400, {
      code: 'account.currentSessionRevoke',
    });
  }
  const target = (await activeSessions(userId)).find(
    (session) => session.id === sessionId,
  );
  if (!target) return false;
  const { internalAdapter } = await auth.$context;
  await internalAdapter.deleteSession(target.token);
  return true;
}
