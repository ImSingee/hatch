/**
 * The Apps screen's state against a host whose answers the test holds:
 * the orderings an NSH test cannot reach, since each of its steps waits
 * until the app is quiet. Opening an App waits for its close, Show again
 * runs once per App, a close that fails after the screen went is sent
 * again, and an App that left the list stays while its session runs.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppSummary } from '../app/core/apps';
import type { HostApps } from '../app/host/api';
import type { AppsOpenResponse } from '../app/host/contract';
import { createApps } from '../app/screens/apps-state';
import type { Ctx } from '../app/screens/ctx';

vi.mock('nsh', () => ({
  signal<T>(initial: T) {
    let value = initial;
    const read = () => value;
    read.set = (next: T) => {
      value = next;
    };
    return read;
  },
  untracked: <T>(read: () => T) => read(),
}));

const SEEDS: AppSummary = {
  id: 'a1',
  slug: 'seed-swap',
  name: 'Seed swap',
  status: 'deployed',
  updatedAt: '2026-12-07T09:00:00.000Z',
  iconPath: null,
  live: true,
  runtime: 'native',
};

/** A promise and the hands that settle it. */
function held<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** Lets every settled promise run its callbacks. */
const settle = () => new Promise((done) => setTimeout(done, 0));

/** A host whose `apps.open` and `apps.close` answer at once unless the
 * test queued a held answer, and an instance that lists `listed()`. */
function screen(listed: () => AppSummary[] = () => [SEEDS]) {
  const opens: string[] = [];
  const closes: string[] = [];
  const openAnswers: Promise<AppsOpenResponse>[] = [];
  const closeAnswers: Promise<void>[] = [];
  let sessions = 0;
  const apps: HostApps = {
    open(request) {
      opens.push(request.appId);
      return (
        openAnswers.shift() ??
        Promise.resolve({
          sessionId: `s${++sessions}`,
          presentation: 'external',
        })
      );
    },
    attach: null,
    close(sessionId) {
      closes.push(sessionId);
      return closeAnswers.shift() ?? Promise.resolve();
    },
    onClosed: () => () => undefined,
  };
  const ctx = {
    host: { apps },
    instance: {
      listApps: async () => listed(),
      app: async () => SEEDS,
      appIcon: async () => null,
    },
  } as unknown as Ctx;
  const state = createApps(ctx);
  return { state, opens, closes, openAnswers, closeAnswers };
}

let screens: ReturnType<typeof screen>[] = [];
const opened = (...args: Parameters<typeof screen>) => {
  const made = screen(...args);
  screens.push(made);
  return made;
};

afterEach(() => {
  for (const made of screens) made.state.dispose();
  screens = [];
});

describe('the Apps screen and its host', () => {
  it('opens an App again only once its close has settled', async () => {
    const { state, opens, closeAnswers } = opened();
    state.open(SEEDS);
    await settle();
    expect(opens).toEqual(['a1']);

    const close = held<void>();
    closeAnswers.push(close.promise);
    const closing = state.close(SEEDS);
    state.open(SEEDS);
    await settle();
    // The host may hand back the session it is still closing.
    expect(opens).toEqual(['a1']);

    close.resolve();
    await closing;
    await settle();
    expect(opens).toEqual(['a1', 'a1']);
    expect(state.sessions().a1).toMatchObject({ kind: 'running' });
  });

  it('asks the host to show an App again once at a time', async () => {
    const { state, opens, openAnswers } = opened();
    state.open(SEEDS);
    await settle();

    const answer = held<AppsOpenResponse>();
    openAnswers.push(answer.promise);
    const first = state.showAgain(SEEDS);
    const second = state.showAgain(SEEDS);
    await settle();
    expect(opens).toEqual(['a1', 'a1']);
    await expect(second).resolves.toBeNull();

    answer.resolve({ sessionId: 's1', presentation: 'external' });
    await expect(first).resolves.toEqual({
      sessionId: 's1',
      presentation: 'external',
    });
  });

  it('closes a session again when its close failed after the screen went', async () => {
    const { state, closes, closeAnswers } = opened();
    state.open(SEEDS);
    await settle();

    const close = held<void>();
    closeAnswers.push(close.promise);
    const closing = state.close(SEEDS);
    // The screen goes while the close is out: its cleanup no longer sees
    // the session.
    state.dispose();
    expect(closes).toEqual(['s1']);

    close.reject(new Error('The host is busy.'));
    await expect(closing).rejects.toThrow('The host is busy.');
    expect(closes).toEqual(['s1', 's1']);
  });

  it('keeps an App that left the list while its session runs', async () => {
    let list = [SEEDS];
    const { state } = opened(() => list);
    await settle();
    state.open(SEEDS);
    await settle();

    // Deleted elsewhere.
    list = [];
    await state.refresh();
    expect(state.departed()).toEqual([SEEDS]);
    await state.refresh();
    expect(state.departed()).toEqual([SEEDS]);

    await state.close(SEEDS);
    await state.refresh();
    expect(state.departed()).toEqual([]);
  });
});
