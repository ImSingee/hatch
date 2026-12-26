import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { listUserSessions, revokeUserSession } from './account-session-store';
import { requireSession } from './auth';

/** Session credentials stay on the server; the browser manages opaque IDs. */
export const listAccountSessions = createServerFn({ method: 'GET' }).handler(
  async () => {
    const { user, session } = await requireSession();
    return { items: await listUserSessions(user.id, session.id) };
  },
);

export const revokeAccountSession = createServerFn({ method: 'POST' })
  .validator(z.object({ sessionId: z.string().min(1).max(255) }))
  .handler(async ({ data: { sessionId } }) => {
    const { user, session } = await requireSession();
    // Missing or already revoked IDs are idempotent and reveal no ownership.
    await revokeUserSession(user.id, sessionId, session.id);
    return { success: true as const };
  });
