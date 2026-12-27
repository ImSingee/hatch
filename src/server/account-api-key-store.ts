/**
 * Server-only: a user's API keys, by user id rather than login session (see
 * `account-session-store.ts`). Better Auth makes and checks them; a key's
 * secret is returned once, when it is created, and only its hash is stored.
 */
import { and, eq } from 'drizzle-orm';
import { auth } from '~auth/server';
import { apiKeyOptions } from '~auth/api-key-options';
import { db, schema } from '~/db';
import { AppError } from './errors';

export type AccountApiKey = {
  id: string;
  name: string;
  /** Its first characters. */
  start: string;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
};

const view = (key: {
  id: string;
  name: string | null;
  start: string | null;
  createdAt: Date;
  expiresAt: Date | null;
  lastRequest: Date | null;
}): AccountApiKey => ({
  id: key.id,
  name: key.name ?? '',
  start: key.start ?? '',
  createdAt: key.createdAt.toISOString(),
  expiresAt: key.expiresAt?.toISOString() ?? null,
  lastUsedAt: key.lastRequest?.toISOString() ?? null,
});

/** Newest first. */
export async function listUserApiKeys(
  userId: string,
): Promise<AccountApiKey[]> {
  const keys = await db.query.apikey.findMany({
    where: { referenceId: userId, configId: 'default' },
    columns: {
      id: true,
      name: true,
      start: true,
      createdAt: true,
      expiresAt: true,
      lastRequest: true,
    },
    orderBy: { createdAt: 'desc', id: 'desc' },
  });
  return keys.map(view);
}

/** `expiresIn` is in seconds; without it the key works until it is revoked. */
export async function createUserApiKey(
  userId: string,
  input: { name: string; expiresIn?: number },
): Promise<{ apiKey: AccountApiKey; key: string }> {
  const name = input.name.trim();
  if (!name || name.length > apiKeyOptions.maximumNameLength)
    throw new AppError(
      `The name must have 1 to ${apiKeyOptions.maximumNameLength} characters.`,
      400,
    );
  // Without headers this is a server call, which names the owner.
  const created = await auth.api.createApiKey({
    body: { userId, name, prefix: 'hatch_', expiresIn: input.expiresIn },
  });
  return { apiKey: view(created), key: created.key };
}

/** Whether the user had this key; another user's looks like none. */
export async function revokeUserApiKey(
  userId: string,
  id: string,
): Promise<boolean> {
  const deleted = await db
    .delete(schema.apikey)
    .where(and(eq(schema.apikey.id, id), eq(schema.apikey.referenceId, userId)))
    .returning({ id: schema.apikey.id });
  return deleted.length > 0;
}
