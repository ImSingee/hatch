/**
 * Server-only: a user's nickname (`user.name`).
 *
 * Better Auth's `/update-user` needs a login session, which an API key or a
 * Run credential does not have. This makes the write that endpoint makes, so
 * Better Auth's database hooks and its session refresh still run.
 */
import { auth } from '~auth/server';
import { nicknameSchema } from '~lib/nickname';
import { AppError } from './errors';

const userNotFound = () =>
  new AppError('User not found.', 404, { code: 'users.notFound' });

export async function getUserName(userId: string): Promise<string> {
  const { internalAdapter } = await auth.$context;
  const user = await internalAdapter.findUserById(userId);
  if (!user) throw userNotFound();
  return user.name;
}

/** Store the trimmed nickname and return it as stored. */
export async function setUserName(
  userId: string,
  name: string,
): Promise<string> {
  const parsed = nicknameSchema.safeParse(name);
  if (!parsed.success) throw new AppError('The name must not be blank.', 400);
  const { internalAdapter } = await auth.$context;
  const user = await internalAdapter.updateUser(userId, { name: parsed.data });
  if (!user) throw userNotFound();
  return user.name;
}
