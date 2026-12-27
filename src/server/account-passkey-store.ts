/**
 * Server-only: a user's passkeys, by user id rather than login session (see
 * `account-session-store.ts`). A browser adds one through Better Auth.
 */
import { and, eq } from 'drizzle-orm';
import { getAuthenticatorName } from '~auth/authenticator-names';
import { db, schema } from '~/db';
import { AppError } from './errors';

export type AccountPasskey = {
  id: string;
  name: string | null;
  createdAt: string | null;
  /** What keeps it, where that is known. */
  authenticator: string | null;
};

const view = (passkey: {
  id: string;
  name: string | null;
  createdAt: Date | null;
  aaguid: string | null;
}): AccountPasskey => ({
  id: passkey.id,
  name: passkey.name?.trim() || null,
  createdAt: passkey.createdAt?.toISOString() ?? null,
  authenticator: getAuthenticatorName(passkey.aaguid) ?? null,
});

/** Newest first. */
export async function listUserPasskeys(
  userId: string,
): Promise<AccountPasskey[]> {
  const passkeys = await db.query.passkey.findMany({
    where: { userId },
    columns: { id: true, name: true, createdAt: true, aaguid: true },
    orderBy: { createdAt: 'desc', id: 'desc' },
  });
  return passkeys.map(view);
}

const owned = (userId: string, id: string) =>
  and(eq(schema.passkey.id, id), eq(schema.passkey.userId, userId));

export async function renameUserPasskey(
  userId: string,
  id: string,
  name: string,
): Promise<AccountPasskey> {
  const trimmed = name.trim();
  if (!trimmed) throw new AppError('The name must not be blank.', 400);
  const [passkey] = await db
    .update(schema.passkey)
    .set({ name: trimmed })
    .where(owned(userId, id))
    .returning();
  if (!passkey) throw new AppError('Passkey not found.', 404);
  return view(passkey);
}

/** Whether the user had this passkey; another user's looks like none. */
export async function deleteUserPasskey(
  userId: string,
  id: string,
): Promise<boolean> {
  const deleted = await db
    .delete(schema.passkey)
    .where(owned(userId, id))
    .returning({ id: schema.passkey.id });
  return deleted.length > 0;
}
