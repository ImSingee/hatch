/** The accounts of the instance and who may make one (`UserService`), as the
 * users' page reads and changes them. */
import { UiError } from './errors';
import type { Instance } from './instance';
import { record } from './types';

export type Person = {
  id: string;
  /** Their email while they have none. */
  name: string;
  email: string;
  verified: boolean;
  /** For `Instance.userPicture`. */
  picture: string | null;
  joinedAt: string | null;
};

export type People = {
  /** Oldest first. */
  people: Person[];
  /** The one signed in here. */
  ownId: string | null;
  /** Whoever reaches the sign-in page can make an account. */
  open: boolean;
};

const text = (value: unknown): string =>
  typeof value === 'string' ? value : '';

export function readPeople(users: unknown, signup: unknown): People {
  if (!record(users) || !record(signup))
    throw new UiError('invalid_response', 'The instance sent no users.');
  return {
    people: (Array.isArray(users.users) ? users.users : []).flatMap(
      (user: unknown): Person[] =>
        record(user) && text(user.id)
          ? [
              {
                id: text(user.id),
                name: text(user.name).trim() || text(user.email),
                email: text(user.email),
                verified: user.emailVerified === true,
                picture: text(user.image) || null,
                joinedAt: text(user.createdAt) || null,
              },
            ]
          : [],
    ),
    ownId: text(users.currentUserId) || null,
    open: record(signup.settings) && signup.settings.allowSignup === true,
  };
}

export function peopleRequests(instance: Pick<Instance, 'rpc'>) {
  const call = (
    method: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ) => instance.rpc('UserService', method, body, signal);
  return {
    async read(signal?: AbortSignal): Promise<People> {
      const [users, signup] = await Promise.all([
        call('ListUsers', {}, signal),
        call('GetSignupSettings', {}, signal),
      ]);
      return readPeople(users, signup);
    },
    async setOpen(allowSignup: boolean): Promise<void> {
      await call('UpdateSignupSettings', { allowSignup });
    },
    async remove(id: string): Promise<void> {
      await call('DeleteUser', { id });
    },
  };
}
