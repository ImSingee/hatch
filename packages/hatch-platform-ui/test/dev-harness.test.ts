/**
 * The dev harness as the reference host for the picker, against an
 * instance whose answers the test holds: the orderings an NSH test cannot
 * reach, since each of its steps waits until the app is quiet. A session
 * the instance issues as the user cancels is revoked, never saved; a
 * cancel during the contract check says nothing more; a sign-in given up
 * while the instance starts it follows nothing; and the seed
 * `pnpm platform-ui:sign-in` wrote does not come back once the user
 * removed every instance.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHarness } from '../app/dev/harness';
import type * as InstanceHost from '../app/dev/instance-host';
import type { DeviceCode, Poll } from '../app/dev/instance-host';
import type { SignInEndedEvent } from '../app/host/contract';

const A = 'https://a.example.test';
const STORAGE_KEY = 'dev-host.instances.v1';
const AVERY = { id: 'u1', name: 'Avery Example', email: 'avery@example.test' };

const state = vi.hoisted(() => ({
  storage: new Map<string, string>(),
  seed: null as unknown,
}));

vi.mock('nsh', () => ({
  signal<T>(initial: T) {
    let value = initial;
    const read = () => value;
    read.set = (next: T) => {
      value = next;
    };
    return read;
  },
  Storage: {
    getItem: async (key: string) => state.storage.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      state.storage.set(key, value);
    },
  },
}));

vi.mock('../app/dev/instance.gen', () => ({
  get DEV_INSTANCE() {
    return state.seed;
  },
}));

const instance = vi.hoisted(() => ({
  probeInstance: vi.fn<typeof InstanceHost.probeInstance>(),
  requestDeviceCode: vi.fn<typeof InstanceHost.requestDeviceCode>(),
  pollDeviceToken: vi.fn<typeof InstanceHost.pollDeviceToken>(),
  sessionUser: vi.fn<typeof InstanceHost.sessionUser>(),
  platformUiMajor: vi.fn<typeof InstanceHost.platformUiMajor>(),
  revokeSession: vi.fn<typeof InstanceHost.revokeSession>(),
}));
vi.mock('../app/dev/instance-host', () => instance);

type Held<T> = { promise: Promise<T>; answer: (value: T) => void };

function held<T>(): Held<T> {
  let answer: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    answer = resolve;
  });
  return { promise, answer };
}

const CODE: DeviceCode = {
  deviceCode: 'device-1',
  userCode: 'ABCD-EFGH',
  verificationUrl: `${A}/cli/authorize?user_code=ABCD-EFGH`,
  expiresIn: 600,
  // Polls at once: the test holds the answers instead.
  interval: 0,
};

/** A harness that saved `A` before, signed out. */
async function signedOut() {
  state.storage.set(
    STORAGE_KEY,
    JSON.stringify({
      instances: [{ origin: A, token: null, user: null, expired: false }],
      current: null,
    }),
  );
  const harness = createHarness();
  await harness.loaded;
  const ended: SignInEndedEvent[] = [];
  harness.instances.onSignInEnded((event) => ended.push(event));
  return { harness, ended };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

beforeEach(() => {
  state.storage.clear();
  state.seed = null;
  for (const mock of Object.values(instance)) mock.mockReset();
  instance.revokeSession.mockResolvedValue(true);
});

describe('the dev harness', () => {
  it('revokes a session the instance issues as the user cancels', async () => {
    const poll = held<Poll>();
    instance.requestDeviceCode.mockResolvedValue(CODE);
    instance.pollDeviceToken.mockReturnValue(poll.promise);
    const { harness, ended } = await signedOut();
    const begun = await harness.instances.beginSignIn(A);
    if ('error' in begun) throw new Error('no sign-in');
    await vi.waitFor(() =>
      expect(instance.pollDeviceToken).toHaveBeenCalledTimes(1),
    );
    harness.instances.cancelSignIn(begun.attemptId);
    poll.answer({ kind: 'approved', token: 'late-token' });
    await vi.waitFor(() =>
      expect(instance.revokeSession).toHaveBeenCalledWith(A, 'late-token'),
    );
    await settle();
    expect(state.storage.get(STORAGE_KEY)).not.toContain('late-token');
    expect(harness.session(A)).toBeNull();
    expect(ended).toEqual([]);
    expect(instance.sessionUser).not.toHaveBeenCalled();
  });

  it('says nothing more of a sign-in cancelled during its contract check', async () => {
    const major = held<number | null>();
    instance.requestDeviceCode.mockResolvedValue(CODE);
    instance.pollDeviceToken.mockResolvedValue({
      kind: 'approved',
      token: 'checked-token',
    });
    instance.sessionUser.mockResolvedValue(AVERY);
    instance.platformUiMajor.mockReturnValue(major.promise);
    const { harness, ended } = await signedOut();
    const begun = await harness.instances.beginSignIn(A);
    if ('error' in begun) throw new Error('no sign-in');
    await vi.waitFor(() =>
      expect(instance.platformUiMajor).toHaveBeenCalledTimes(1),
    );
    harness.instances.cancelSignIn(begun.attemptId);
    // An instance that needs a newer host: cancelled, it is not said.
    major.answer(99);
    await vi.waitFor(() =>
      expect(instance.revokeSession).toHaveBeenCalledWith(A, 'checked-token'),
    );
    await settle();
    expect(ended).toEqual([]);
    expect(harness.session(A)).toBeNull();
  });

  it('follows nothing of a sign-in given up while the instance starts it', async () => {
    const code = held<DeviceCode>();
    instance.requestDeviceCode.mockReturnValue(code.promise);
    const { harness } = await signedOut();
    const begun = harness.instances.beginSignIn(A);
    // Removing the instance gives up the sign-in under way.
    expect(await harness.instances.remove(A)).toBe(true);
    code.answer(CODE);
    expect(await begun).toEqual({
      error: { code: 'cancelled', message: 'The sign-in was given up.' },
    });
    await settle();
    expect(instance.pollDeviceToken).not.toHaveBeenCalled();
  });

  it('does not bring the seed back once the user removed every instance', async () => {
    state.seed = { origin: A, token: 'seed-token', user: AVERY };
    const first = createHarness();
    await first.loaded;
    expect(first.session(A)?.token).toBe('seed-token');
    expect(await first.instances.remove(A)).toBe(true);
    expect(instance.revokeSession).toHaveBeenCalledWith(
      A,
      'seed-token',
      expect.any(Number),
    );
    await settle();
    // The next start reads what the harness saved: nothing.
    const next = createHarness();
    await next.loaded;
    expect(await next.instances.list()).toEqual({
      instances: [],
      current: null,
    });
    expect(next.engine()).toEqual({ kind: 'picker' });
  });
});
