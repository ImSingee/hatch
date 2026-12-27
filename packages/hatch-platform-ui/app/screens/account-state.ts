/**
 * Who is signed in, as the instance names them now, with their picture: shared
 * by Me and the account page, so a change made on one shows on the other. A
 * read that began before a change answers with what was before, so it is
 * dropped.
 */
import { signal, untracked } from 'nsh';
import type { Signal } from 'nsh';
import type { AccountUser } from '../core/account';
import { isCancelled } from '../core/errors';
import { oneAtATime } from '../core/promises';
import type { Ctx } from './ctx';

export type AccountState = {
  user: () => AccountUser;
  /** A `data:` URL; `null` while the user has no picture. */
  picture: () => string | null;
  /** Reads both; what cannot be read stays as it was. */
  read: () => void;
  /** Why one of them could not be read; `null` once both answer. */
  failed: () => unknown;
  setName: (name: string) => Promise<void>;
  /** `null` removes it; else the image as `Instance.setAvatar` takes it. */
  setPicture: (base64: string | null) => Promise<void>;
  dispose: () => void;
};

export function createAccount(ctx: Pick<Ctx, 'instance' | 'user'>) {
  const { instance } = ctx;
  const controller = new AbortController();
  // What the host said at sign-in, until the instance answers.
  const user = signal<AccountUser>({ ...ctx.user });
  const picture = signal<string | null>(null);
  const userFailed = signal<unknown>(null);
  const pictureFailed = signal<unknown>(null);
  const failedAs = (failed: Signal<unknown>) => (error: unknown) => {
    if (!isCancelled(error)) failed.set(error);
  };
  /** The changes so far, of each. */
  let names = 0;
  let pictures = 0;
  const readUser = oneAtATime(() => {
    const before = names;
    return instance.account(controller.signal).then((answer) => {
      if (names === before) user.set(answer);
      userFailed.set(null);
    }, failedAs(userFailed));
  });
  const readPicture = oneAtATime(() => {
    const before = pictures;
    return instance.avatar(controller.signal).then((answer) => {
      if (pictures === before) picture.set(answer);
      pictureFailed.set(null);
    }, failedAs(pictureFailed));
  });
  const state: AccountState = {
    user,
    picture,
    failed: () => userFailed() ?? pictureFailed(),
    read() {
      void readUser();
      void readPicture();
    },
    async setName(name) {
      await instance.setName(name);
      names++;
      user.set({ ...untracked(user), name });
    },
    async setPicture(base64) {
      if (base64 === null) {
        await instance.clearAvatar();
        pictures++;
        picture.set(null);
        pictureFailed.set(null);
        return;
      }
      await instance.setAvatar(base64);
      pictures++;
      // Stored, also when it cannot be read back now: a later read shows it.
      await readPicture();
    },
    dispose: () => controller.abort(),
  };
  return state;
}
