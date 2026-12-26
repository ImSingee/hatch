/** Server-only: the user a public RPC acts for. */
import type { HandlerContext } from '@connectrpc/connect';
import { db } from '~/db';
import { publicApiContext } from './context';
import { publicApiError } from './errors';

/**
 * The user a call acts for: the user behind a session or API key, or for a
 * Run credential the user who sent the prompt the run answers. Null for a Run
 * no user prompted; shared resources still work for it, seen by nobody.
 */
export async function actingUserId(
  context: HandlerContext,
): Promise<string | null> {
  const { status, run } = context.values.get(publicApiContext);
  if (
    status?.credentialType === 'session' ||
    status?.credentialType === 'api-key'
  ) {
    return status.user.id;
  }
  const row = run
    ? await db.query.agentRuns.findFirst({
        where: { id: run.runId },
        columns: { userId: true },
      })
    : null;
  return row?.userId ?? null;
}

/**
 * Whose personal settings a call reads and writes (preferences, theme,
 * pins): the acting user, or a 409 for a Run no user prompted.
 */
export async function preferenceUserId(
  context: HandlerContext,
): Promise<string> {
  const userId = await actingUserId(context);
  if (!userId) {
    throw publicApiError(
      'CONFLICT',
      'This Run has no user whose preferences it can use.',
    );
  }
  return userId;
}

/**
 * Whose account a call reads and changes (name, avatar, login sessions): the acting
 * user, or a 409 for a Run no user prompted.
 */
export async function accountUserId(context: HandlerContext): Promise<string> {
  const userId = await actingUserId(context);
  if (!userId) {
    throw publicApiError(
      'CONFLICT',
      'This Run has no user whose account it can use.',
    );
  }
  return userId;
}
