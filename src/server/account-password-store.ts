/**
 * Server-only: a user's password.
 *
 * Better Auth's `/change-password` needs a login session, which an API key or
 * a Run credential does not have, and gives the caller a new session. This
 * applies its rules by user id and keeps the calling session, which devices
 * are registered with.
 */
import { randomBytes } from 'node:crypto';
import { and, count, eq, gt, ne } from 'drizzle-orm';
import { auth } from '~auth/server';
import { db, schema } from '~/db';
import { AppError } from './errors';

/**
 * Replace the password and sign out every other login session: `signedOut`
 * active ones. `current` is the session that authenticates the caller, or null
 * for any other credential. With `renew` it gets a new token, `renewed`, so
 * a copy of the old one is worthless too.
 */
export async function changeUserPassword(
  userId: string,
  passwords: { current: string; next: string },
  current: { id: string; renew: boolean } | null,
): Promise<{
  signedOut: number;
  renewed: { token: string; expiresAt: Date } | null;
}> {
  const { password } = await auth.$context;
  const { minPasswordLength: min, maxPasswordLength: max } = password.config;
  if (passwords.next.length < min || passwords.next.length > max)
    throw new AppError(
      `The new password must have ${min} to ${max} characters.`,
      400,
    );
  const account = await db.query.account.findFirst({
    where: { userId, providerId: 'credential' },
    columns: { id: true, password: true },
  });
  const stored = account?.password;
  if (!stored)
    throw new AppError('This account has no password.', 409, {
      code: 'account.CREDENTIAL_ACCOUNT_NOT_FOUND',
    });
  if (!(await password.verify({ hash: stored, password: passwords.current })))
    throw new AppError('The current password is not correct.', 409, {
      code: 'account.INVALID_PASSWORD',
    });
  const hash = await password.hash(passwords.next);

  return db.transaction(async (tx) => {
    // Only over the password that was checked: of two changes at once, one
    // must not undo the other.
    const [changed] = await tx
      .update(schema.account)
      .set({ password: hash })
      .where(
        and(
          eq(schema.account.id, account.id),
          eq(schema.account.password, stored),
        ),
      )
      .returning({ id: schema.account.id });
    if (!changed)
      throw new AppError('The password was changed at the same time.', 409);
    const others = and(
      eq(schema.session.userId, userId),
      current ? ne(schema.session.id, current.id) : undefined,
    );
    const [active] = await tx
      .select({ count: count() })
      .from(schema.session)
      .where(and(others, gt(schema.session.expiresAt, new Date())));
    await tx.delete(schema.session).where(others);
    const [renewed] = current?.renew
      ? await tx
          .update(schema.session)
          .set({ token: randomBytes(24).toString('base64url') })
          .where(eq(schema.session.id, current.id))
          .returning({
            token: schema.session.token,
            expiresAt: schema.session.expiresAt,
          })
      : [];
    return { signedOut: active.count, renewed: renewed ?? null };
  });
}
