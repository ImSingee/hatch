/**
 * The Apps screen's state against a host whose answers the test holds:
 * the orderings an NSH test cannot reach, since each of its steps waits
 * until the app is quiet. Opening an App waits for its close, and for a
 * Show again and the close it sent. Show again runs once per App and takes
 * the session the host replaced meanwhile unless the App was closed since,
 * even by a close that failed. A close that fails gives the App its
 * session back unless another App or the host took it, and an App that
 * left the list stays while its session runs or its close is out.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { shownApps } from '../app/core/apps';
import type { AppSummary } from '../app/core/apps';
import type { HostApps } from '../app/host/api';
import type {
  AppsClosedEvent,
  AppsClosedReason,
  AppsOpenResponse,
  AppsRouteEvent,
} from '../app/host/contract';
import { UiError } from '../app/core/errors';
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

const HARVEST: AppSummary = {
  id: 'a2',
  slug: 'harvest-log',
  name: 'Harvest log',
  description: '',
  status: 'deployed',
  createdAt: '2026-12-01T08:00:00.000Z',
  updatedAt: '2026-12-07T08:00:00.000Z',
  iconPath: null,
  live: true,
  version: 1,
  runtime: 'web',
  hasPage: true,
};

const SEEDS: AppSummary = {
  id: 'a1',
  slug: 'seed-swap',
  name: 'Seed swap',
  description: '',
  status: 'deployed',
  createdAt: '2026-12-01T08:00:00.000Z',
  updatedAt: '2026-12-07T09:00:00.000Z',
  iconPath: null,
  live: true,
  version: 1,
  runtime: 'native',
  hasPage: true,
};

/** An App listed, as the instance lists Apps, without its runtime:
 * opening it reads it with `GetApp`, which works once. */
const UNREAD: AppSummary = { ...SEEDS, id: 'a3', runtime: null };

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
  /** The route each open named. */
  const routes: string[] = [];
  /** Which of them said that the App's home is meant. */
  const homes: number[] = [];
  const closes: string[] = [];
  /** Of `closes`, those the user asked for (`byUser`). */
  const userCloses: string[] = [];
  const openAnswers: Promise<AppsOpenResponse>[] = [];
  const closeAnswers: Promise<void>[] = [];
  /** Apps read with `GetApp`. */
  const reads: string[] = [];
  /** Held answers to the next `GetApp` reads. */
  const readAnswers: Promise<AppSummary>[] = [];
  let sessions = 0;
  let ends: (event: AppsClosedEvent) => void = () => undefined;
  let moves: (event: AppsRouteEvent) => void = () => undefined;
  const apps: HostApps = {
    open(request) {
      opens.push(request.appId);
      if ('route' in request && routes.push(request.route) && request.home)
        homes.push(routes.length - 1);
      return (
        openAnswers.shift() ??
        Promise.resolve({
          sessionId: `s${++sessions}`,
          presentation: 'external',
        })
      );
    },
    openPage: null,
    attach: null,
    close(sessionId, byUser) {
      closes.push(sessionId);
      if (byUser) userCloses.push(sessionId);
      return closeAnswers.shift() ?? Promise.resolve();
    },
    onClosed(listener) {
      ends = listener;
      return () => undefined;
    },
    onNavigate: () => () => undefined,
    onRoute(listener) {
      moves = listener;
      return () => undefined;
    },
    Surface: () => null,
  };
  const ctx = {
    host: { apps },
    instance: {
      listApps: async () => listed(),
      app: async (appId: string) => {
        reads.push(appId);
        const answer = readAnswers.shift();
        if (answer) return answer;
        if (appId !== UNREAD.id) return SEEDS;
        // Read once; the instance is offline after that.
        if (reads.filter((id) => id === appId).length > 1)
          throw new Error('The instance is offline.');
        return { ...SEEDS, id: appId, runtime: 'native' };
      },
      appIcon: async () => null,
    },
  } as unknown as Ctx;
  const state = createApps(ctx);
  /** The host ends `sessionId` (`apps.closed`). */
  const end = (sessionId: string, reason: AppsClosedReason) =>
    ends({ sessionId, reason });
  return {
    state,
    opens,
    routes,
    homes,
    closes,
    userCloses,
    reads,
    readAnswers,
    openAnswers,
    closeAnswers,
    end,
    /** The App went to `route` (`apps.route`). */
    move: (sessionId: string, route: string) => moves({ sessionId, route }),
  };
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

  it('follows an App from page to page, and takes one that runs to another', async () => {
    const { state, opens, routes, closes, move } = opened();
    state.open(SEEDS, 'beds/3');
    await settle();
    move('s1', 'beds/4');
    expect(state.sessions().a1).toMatchObject({ route: 'beds/4' });
    // At once: the address names it before the App says so.
    const shown = state.showAgain(SEEDS, 'beds/5');
    await settle();
    expect(state.sessions().a1).toMatchObject({ route: 'beds/5' });
    await shown;
    expect(opens).toEqual(['a1', 'a1']);
    expect(routes).toEqual(['beds/3', 'beds/5']);
    expect(closes).toEqual(['s1']);
  });

  it('takes an App home only where that is asked for', async () => {
    const { state, routes, homes, openAnswers } = opened();
    for (let times = 0; times < 3; times += 1)
      openAnswers.push(
        Promise.resolve({ sessionId: 's1', presentation: 'external' }),
      );
    state.open(SEEDS, 'beds/3');
    await settle();
    // No route: wherever it is.
    expect(state.elsewhere('a1', '')).toBe(false);
    await state.showAgain(SEEDS);
    expect(state.sessions().a1).toMatchObject({ route: 'beds/3' });
    expect(state.elsewhere('a1', '', true)).toBe(true);
    await state.showAgain(SEEDS, '');
    expect(state.sessions().a1).toMatchObject({ route: '' });
    expect(state.elsewhere('a1', '', true)).toBe(false);
    expect([routes, homes]).toEqual([['beds/3', '', ''], [2]]);
  });

  it('takes an App to the page asked for last, also while it is on its way to another', async () => {
    const { state, routes, readAnswers, openAnswers } = opened();
    const app = { ...UNREAD, id: 'a4' };
    readAnswers.push(Promise.resolve({ ...app, runtime: 'native' }));
    state.open(app, 'beds/1');
    await settle();
    const session = { sessionId: 's1', presentation: 'external' } as const;
    const read = () => {
      const answer = held<AppSummary>();
      readAnswers.push(answer.promise);
      return () => answer.resolve({ ...app, runtime: 'native' });
    };

    // While the App is read: the host never hears of the first.
    let answered = read();
    readAnswers.push(Promise.resolve({ ...app, runtime: 'native' }));
    openAnswers.push(Promise.resolve(session));
    let shown = state.showAgain(app, 'beds/2');
    await settle();
    await expect(state.showAgain(app, 'beds/3')).resolves.toBeNull();
    answered();
    await shown;
    expect(routes).toEqual(['beds/1', 'beds/3']);
    expect(state.sessions().a4).toMatchObject({ route: 'beds/3' });

    // While the host's answer is out.
    const answer = held<AppsOpenResponse>();
    openAnswers.push(answer.promise, Promise.resolve(session));
    for (let times = 0; times < 2; times += 1)
      readAnswers.push(Promise.resolve({ ...app, runtime: 'native' }));
    shown = state.showAgain(app, 'beds/4');
    await settle();
    void state.showAgain(app, 'beds/5');
    void state.showAgain(app, 'beds/6');
    answer.resolve(session);
    await shown;
    expect(routes.slice(2)).toEqual(['beds/4', 'beds/6']);
    expect(state.sessions().a4).toMatchObject({ route: 'beds/6' });

    // Back to the page it still shows.
    answered = read();
    readAnswers.push(Promise.resolve({ ...app, runtime: 'native' }));
    openAnswers.push(Promise.resolve(session));
    shown = state.showAgain(app, 'beds/7');
    await settle();
    expect(state.elsewhere('a4', 'beds/7')).toBe(false);
    expect(state.elsewhere('a4', 'beds/6')).toBe(true);
    void state.showAgain(app, 'beds/6');
    answered();
    await shown;
    expect(routes.at(-1)).toBe('beds/6');
    expect(state.sessions().a4).toMatchObject({ route: 'beds/6' });

    // Closing the App drops what it was still to be taken to.
    const last = held<AppsOpenResponse>();
    openAnswers.push(last.promise);
    readAnswers.push(Promise.resolve({ ...app, runtime: 'native' }));
    shown = state.showAgain(app, 'beds/8');
    await settle();
    void state.showAgain(app, 'beds/9');
    await state.close(app);
    last.resolve(session);
    await expect(shown).resolves.toBeNull();
    expect(routes.at(-1)).toBe('beds/8');
  });

  it('says again where an App is when the host could not take it elsewhere', async () => {
    const { state, openAnswers, move } = opened();
    state.open(SEEDS, 'beds/1');
    await settle();
    const refused = { error: { code: 'failed', message: '' } } as const;

    openAnswers.push(Promise.resolve(refused));
    await expect(state.showAgain(SEEDS, 'beds/2')).resolves.toEqual(refused);
    expect(state.sessions().a1).toMatchObject({ route: 'beds/1' });
    openAnswers.push(Promise.reject(new Error('The host timed out.')));
    await expect(state.showAgain(SEEDS, 'beds/2')).rejects.toThrow('timed out');
    expect(state.sessions().a1).toMatchObject({ route: 'beds/1' });
    // The same link can be tried again.
    expect(state.elsewhere('a1', 'beds/2')).toBe(true);

    // What the App itself said meanwhile stands.
    const answer = held<AppsOpenResponse>();
    openAnswers.push(answer.promise);
    const shown = state.showAgain(SEEDS, 'beds/2');
    await settle();
    move('s1', 'beds/2');
    answer.resolve(refused);
    await shown;
    expect(state.sessions().a1).toMatchObject({ route: 'beds/2' });
  });

  it("leaves another App's route to it when a stale Show again names its session", async () => {
    const other = { ...SEEDS, id: 'a2', slug: 'harvest-log' };
    const { state, openAnswers } = opened(() => [SEEDS, other]);
    state.open(SEEDS, 'beds/1');
    await settle();
    const answer = held<AppsOpenResponse>();
    const session = { sessionId: 's9', presentation: 'external' } as const;
    openAnswers.push(answer.promise, Promise.resolve(session));
    const shown = state.showAgain(SEEDS, 'beds/2');
    await settle();
    await state.close(SEEDS);
    state.open(other, 'today');
    await settle();
    answer.resolve(session);
    await shown;
    expect(state.sessions().a2).toMatchObject({
      sessionId: 's9',
      route: 'today',
    });
  });

  it("leaves another App's route to it when a stale Show again fails", async () => {
    const other = { ...SEEDS, id: 'a2', slug: 'harvest-log' };
    const { state, openAnswers } = opened(() => [SEEDS, other]);
    state.open(SEEDS, 'beds/1');
    await settle();
    const answer = held<AppsOpenResponse>();
    // The host gives the other App the session it had for this one.
    openAnswers.push(
      answer.promise,
      Promise.resolve({ sessionId: 's1', presentation: 'external' }),
    );
    const shown = state.showAgain(SEEDS, 'beds/2');
    await settle();
    await state.close(SEEDS);
    state.open(other, 'today');
    await settle();
    answer.resolve({ error: { code: 'failed', message: '' } });
    await shown;
    expect(state.sessions().a2).toMatchObject({
      sessionId: 's1',
      route: 'today',
    });
  });

  it('knows where an App is when neither Show again nor its close went through', async () => {
    const { state, openAnswers, closeAnswers, move } = opened();
    state.open(SEEDS, 'beds/1');
    await settle();
    const fails = async (meanwhile: () => void) => {
      const answer = held<AppsOpenResponse>();
      const close = held<void>();
      openAnswers.push(answer.promise);
      closeAnswers.push(close.promise);
      const shown = state.showAgain(SEEDS, 'beds/2');
      await settle();
      const closing = state.close(SEEDS);
      meanwhile();
      answer.resolve({ error: { code: 'failed', message: '' } });
      await shown;
      close.reject(new Error('The host timed out.'));
      await expect(closing).rejects.toThrow('timed out');
    };
    await fails(() => undefined);
    expect(state.sessions().a1).toMatchObject({ route: 'beds/1' });
    // What the App itself said meanwhile stands.
    await fails(() => move('s1', 'beds/7'));
    expect(state.sessions().a1).toMatchObject({ route: 'beds/7' });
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

  it('shows an App again only once the close an earlier Show again sent has settled', async () => {
    const { state, opens, closes, openAnswers, closeAnswers } = opened();
    state.open(SEEDS);
    await settle();

    // The host starts another session for the first Show again: s1 is
    // closed, and that close is held.
    const cleanup = held<void>();
    closeAnswers.push(cleanup.promise);
    openAnswers.push(
      Promise.resolve({ sessionId: 's9', presentation: 'external' }),
    );
    await state.showAgain(SEEDS);
    expect(closes).toEqual(['s1']);
    const again = state.showAgain(SEEDS);
    await settle();
    // The host may still hand back s1, which that close would end.
    expect(opens).toEqual(['a1', 'a1']);

    cleanup.resolve();
    await again;
    expect(opens).toEqual(['a1', 'a1', 'a1']);
  });

  it('keeps the session the host replaced while Show again was out', async () => {
    const { state, closes, openAnswers, end } = opened();
    state.open(SEEDS);
    await settle();

    const answer = held<AppsOpenResponse>();
    openAnswers.push(answer.promise);
    const shown = state.showAgain(SEEDS);
    await settle();
    // The host stops s1 and starts the App again for this request.
    end('s1', 'evicted');
    answer.resolve({ sessionId: 's9', presentation: 'external' });
    await expect(shown).resolves.toEqual({
      sessionId: 's9',
      presentation: 'external',
    });
    expect(state.sessions().a1).toMatchObject({ sessionId: 's9' });
    expect(state.ended().a1).toBeUndefined();
    expect(closes).toEqual([]);
  });

  it('closes a Show again answer once the App was opened and closed since', async () => {
    const { state, opens, closes, openAnswers, end } = opened();
    state.open(SEEDS);
    await settle();

    const answer = held<AppsOpenResponse>();
    openAnswers.push(answer.promise);
    const shown = state.showAgain(SEEDS);
    await settle();
    end('s1', 'evicted');
    // The user opens the App again, and closes it before that open asked
    // the host anything.
    state.open(SEEDS);
    await state.close(SEEDS);

    answer.resolve({ sessionId: 's9', presentation: 'external' });
    await expect(shown).resolves.toBeNull();
    await settle();
    expect(state.sessions().a1).toBeUndefined();
    expect(closes).toEqual(['s9']);
    expect(opens).toEqual(['a1', 'a1']);
  });

  it('closes for the user what an opening they closed still starts', async () => {
    const { state, closes, userCloses, openAnswers } = opened();
    const byUser = held<AppsOpenResponse>();
    openAnswers.push(byUser.promise);
    state.open(SEEDS);
    await settle();
    await state.close(SEEDS);
    byUser.resolve({ sessionId: 's8', presentation: 'external' });
    await settle();
    expect(userCloses).toEqual(['s8']);

    // Closed to start again, not by the user: what plays goes on.
    const toRestart = held<AppsOpenResponse>();
    openAnswers.push(toRestart.promise);
    state.open(SEEDS);
    await settle();
    await state.close(SEEDS, false);
    toRestart.resolve({ sessionId: 's9', presentation: 'external' });
    await settle();
    expect(closes).toEqual(['s8', 's9']);
    expect(userCloses).toEqual(['s8']);
  });

  it('closes for the user an App whose restart they cancel', async () => {
    const { state, opens, userCloses, closeAnswers } = opened();
    state.open(SEEDS);
    await settle();
    // Reload: the close leaves what plays, and the open waits for a read.
    const close = held<void>();
    closeAnswers.push(close.promise);
    const closing = state.close(SEEDS, false);
    const latest = held<{ app: AppSummary; route: string }>();
    state.open(SEEDS, '', () => latest.promise);
    await state.close(SEEDS);
    expect(userCloses).toEqual([]);
    close.resolve();
    await closing;
    await settle();
    expect(userCloses).toEqual(['s1']);
    latest.resolve({ app: SEEDS, route: '' });
    await settle();
    expect(opens).toEqual(['a1']);

    // One that runs again is closed as itself.
    state.open(SEEDS);
    await settle();
    await state.close(SEEDS, false);
    state.open(SEEDS);
    await settle();
    await state.close(SEEDS);
    expect(userCloses).toEqual(['s1', 's3']);
  });

  it('closes for the user what they closed before the screen went', async () => {
    const { state, userCloses, openAnswers } = opened();
    const answer = held<AppsOpenResponse>();
    openAnswers.push(answer.promise);
    state.open(SEEDS);
    await settle();
    await state.close(SEEDS);
    state.dispose();
    answer.resolve({ sessionId: 's8', presentation: 'external' });
    await settle();
    expect(userCloses).toEqual(['s8']);
  });

  it('closes a Show again answer once the user closed the App, even if that close failed', async () => {
    const { state, closes, userCloses, openAnswers, closeAnswers } = opened();
    state.open(SEEDS);
    await settle();

    const answer = held<AppsOpenResponse>();
    openAnswers.push(answer.promise);
    const shown = state.showAgain(SEEDS);
    await settle();
    closeAnswers.push(Promise.reject(new Error('The host is busy.')));
    await expect(state.close(SEEDS)).rejects.toThrow('The host is busy.');
    // The App runs s1 as before.
    expect(state.sessions().a1).toMatchObject({ sessionId: 's1' });

    answer.resolve({ sessionId: 's9', presentation: 'external' });
    await expect(shown).resolves.toBeNull();
    await settle();
    expect(state.sessions().a1).toMatchObject({ sessionId: 's1' });
    expect(closes).toEqual(['s1', 's9']);
    expect(userCloses).toEqual(['s1', 's9']);
  });

  it('does not take a Show again answer after a failed close when the host ends the session', async () => {
    const { state, closes, openAnswers, closeAnswers, end } = opened();
    state.open(SEEDS);
    await settle();

    const answer = held<AppsOpenResponse>();
    openAnswers.push(answer.promise);
    const shown = state.showAgain(SEEDS);
    await settle();
    closeAnswers.push(Promise.reject(new Error('The host is busy.')));
    await expect(state.close(SEEDS)).rejects.toThrow('The host is busy.');
    end('s1', 'evicted');

    answer.resolve({ sessionId: 's9', presentation: 'external' });
    await expect(shown).resolves.toBeNull();
    await settle();
    expect(state.sessions().a1).toBeUndefined();
    expect(closes).toEqual(['s1', 's9']);
  });

  it('asks nothing for a Show again the user cancelled while the App was read, even if the close failed', async () => {
    const { state, opens, readAnswers, closeAnswers } = opened(() => [UNREAD]);
    state.open(UNREAD);
    await settle();

    const read = held<AppSummary>();
    readAnswers.push(read.promise);
    const shown = state.showAgain(UNREAD);
    await settle();
    closeAnswers.push(Promise.reject(new Error('The host is busy.')));
    await expect(state.close(UNREAD)).rejects.toThrow('The host is busy.');
    // The App runs its session as before, but the request was cancelled.
    expect(state.sessions().a3).toMatchObject({ sessionId: 's1' });

    read.resolve({ ...SEEDS, id: 'a3' });
    await expect(shown).resolves.toBeNull();
    expect(opens).toEqual(['a3']);
  });

  it('does not give an App back a session the host ended while its close was out', async () => {
    const { state, closeAnswers, end } = opened();
    state.open(SEEDS);
    await settle();

    const close = held<void>();
    closeAnswers.push(close.promise);
    const closing = state.close(SEEDS);
    end('s1', 'crashed');
    close.reject(new Error('The host is busy.'));
    await expect(closing).rejects.toThrow('The host is busy.');
    expect(state.sessions().a1).toBeUndefined();
  });

  it('opens an App again only once its Show again and the close it sent have settled', async () => {
    const { state, opens, closes, openAnswers, closeAnswers } = opened();
    state.open(SEEDS);
    await settle();

    const answer = held<AppsOpenResponse>();
    openAnswers.push(answer.promise);
    const shown = state.showAgain(SEEDS);
    await settle();
    await state.close(SEEDS);
    const cleanup = held<void>();
    closeAnswers.push(cleanup.promise);
    state.open(SEEDS);
    await settle();
    // The host may answer both with one session: the open waits.
    expect(opens).toEqual(['a1', 'a1']);

    answer.resolve({ sessionId: 's7', presentation: 'external' });
    await expect(shown).resolves.toBeNull();
    await settle();
    expect(closes).toEqual(['s1', 's7']);
    // And for the close of the answer's session, which would end it.
    expect(opens).toEqual(['a1', 'a1']);

    cleanup.resolve();
    await settle();
    expect(opens).toEqual(['a1', 'a1', 'a1']);
    expect(state.sessions().a1).toMatchObject({ sessionId: 's2' });
  });

  it('runs the App as before when its close failed while an open waited', async () => {
    const { state, opens, closes, closeAnswers } = opened();
    state.open(SEEDS);
    await settle();

    const close = held<void>();
    closeAnswers.push(close.promise);
    const closing = state.close(SEEDS);
    state.open(SEEDS);
    close.reject(new Error('The host is busy.'));
    await expect(closing).rejects.toThrow('The host is busy.');
    await settle();
    // The waiting open gave way: the App still runs s1, and nothing else
    // was asked of the host.
    expect(state.sessions().a1).toMatchObject({ sessionId: 's1' });
    expect(opens).toEqual(['a1']);
    state.dispose();
    expect(closes).toEqual(['s1', 's1']);
  });

  it('reads nothing for an open that gave way to a failed close', async () => {
    const { state, opens, reads, closeAnswers } = opened(() => [UNREAD]);
    const answer = held<void>();
    state.open(UNREAD);
    await settle();
    expect(reads).toEqual(['a3']);

    closeAnswers.push(answer.promise);
    const closing = state.close(UNREAD);
    state.open(UNREAD);
    answer.reject(new Error('The host is busy.'));
    await expect(closing).rejects.toThrow('The host is busy.');
    await settle();
    // The open gave way before it read the App again: it runs as before,
    // with no open error.
    expect(reads).toEqual(['a3']);
    expect(opens).toEqual(['a3']);
    expect(state.sessions().a3).toMatchObject({ kind: 'running' });
  });

  it('leaves a session another App took when a close of it failed', async () => {
    const { state, closeAnswers, openAnswers } = opened(() => [SEEDS, HARVEST]);
    state.open(SEEDS);
    await settle();

    const close = held<void>();
    closeAnswers.push(close.promise);
    const closing = state.close(SEEDS);
    openAnswers.push(
      Promise.resolve({ sessionId: 's1', presentation: 'external' }),
    );
    state.open(HARVEST);
    await settle();
    close.reject(new Error('The host is busy.'));
    await expect(closing).rejects.toThrow('The host is busy.');
    expect(state.sessions().a1).toBeUndefined();
    expect(state.sessions().a2).toMatchObject({ sessionId: 's1' });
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

    // A close out when the list is read again may still fail: the row
    // stays until it settles.
    const close = held<void>();
    const { closeAnswers } = screens[screens.length - 1];
    closeAnswers.push(close.promise);
    const closing = state.close(SEEDS);
    await state.refresh();
    expect(state.departed()).toEqual([SEEDS]);
    close.reject(new Error('The host is busy.'));
    await expect(closing).rejects.toThrow('The host is busy.');
    expect(state.sessions().a1).toMatchObject({ sessionId: 's1' });

    await state.close(SEEDS);
    await settle();
    await state.refresh();
    expect(state.departed()).toEqual([]);
  });

  it('lists an archived App while its close is out, and after the close failed', async () => {
    let list = [SEEDS];
    const { state, closeAnswers } = opened(() => list);
    await settle();
    state.open(SEEDS);
    await settle();
    list = [{ ...SEEDS, status: 'archived' }];
    await state.refresh();
    const listed = () =>
      shownApps(state.apps(), {
        locale: 'en',
        held: state.held(),
        gone: state.departed(),
      }).map((app) => app.id);
    expect(listed()).toEqual(['a1']);

    const close = held<void>();
    closeAnswers.push(close.promise);
    const closing = state.close(SEEDS);
    // The close may fail and give the App its session back.
    expect(listed()).toEqual(['a1']);
    close.reject(new Error('The host is busy.'));
    await expect(closing).rejects.toThrow('The host is busy.');
    await settle();
    expect(listed()).toEqual(['a1']);

    await state.close(SEEDS);
    await settle();
    expect(listed()).toEqual([]);
  });

  it('asks nothing for a Show again the user cancelled while earlier work was out, even if the close failed', async () => {
    const { state, reads, readAnswers, openAnswers, closeAnswers } = opened(
      () => [UNREAD],
    );
    state.open(UNREAD);
    await settle();
    // A first Show again: the host starts another session, and the close
    // of the old one is held.
    readAnswers.push(Promise.resolve({ ...SEEDS, id: 'a3' }));
    openAnswers.push(
      Promise.resolve({ sessionId: 's2', presentation: 'external' }),
    );
    const cleanup = held<void>();
    closeAnswers.push(cleanup.promise);
    await state.showAgain(UNREAD);
    expect(state.sessions().a3).toMatchObject({ sessionId: 's2' });

    const shown = state.showAgain(UNREAD);
    await settle();
    closeAnswers.push(Promise.reject(new Error('The host is busy.')));
    await expect(state.close(UNREAD)).rejects.toThrow('The host is busy.');
    // The App runs its session as before, but the request was cancelled.
    expect(state.sessions().a3).toMatchObject({ sessionId: 's2' });

    cleanup.resolve();
    await expect(shown).resolves.toBeNull();
    expect(reads).toEqual(['a3', 'a3']);
  });

  it('reports no failure for a Show again the host refused after signing out ended the App', async () => {
    const { state, openAnswers, end } = opened();
    state.open(SEEDS);
    await settle();

    const answer = held<AppsOpenResponse>();
    openAnswers.push(answer.promise);
    const shown = state.showAgain(SEEDS);
    await settle();
    end('s1', 'signed_out');
    answer.reject(new Error('Signed out.'));
    await expect(shown).resolves.toBeNull();
    expect(state.sessions().a1).toBeUndefined();
  });

  it('closes, and does not run, the session a Show again answered after signing out ended the App', async () => {
    const { state, closes, openAnswers, end } = opened();
    state.open(SEEDS);
    await settle();

    const answer = held<AppsOpenResponse>();
    openAnswers.push(answer.promise);
    const shown = state.showAgain(SEEDS);
    await settle();
    end('s1', 'signed_out');
    answer.resolve({ sessionId: 's2', presentation: 'external' });
    await expect(shown).resolves.toBeNull();
    await settle();
    expect(state.sessions().a1).toBeUndefined();
    expect(closes).toEqual(['s2']);
  });

  it('asks nothing for an open the user cancelled while it waited for a Show again', async () => {
    const { state, opens, closes, openAnswers, end } = opened();
    state.open(SEEDS);
    await settle();

    const answer = held<AppsOpenResponse>();
    openAnswers.push(answer.promise);
    const shown = state.showAgain(SEEDS);
    await settle();
    // The host ends the App, which the user opens again: the open waits
    // for the Show again, and the user gives up on it.
    end('s1', 'closed');
    state.open(SEEDS);
    expect(state.sessions().a1).toMatchObject({ kind: 'opening' });
    await state.close(SEEDS);
    expect(state.sessions().a1).toBeUndefined();

    answer.resolve({ sessionId: 's2', presentation: 'external' });
    await shown;
    await settle();
    expect(opens).toEqual(['a1', 'a1']);
    expect(state.sessions().a1).toBeUndefined();
    expect(closes).toEqual(['s2']);
  });

  it('answers nothing, and reports no failure, for a Show again that signing out cut off', async () => {
    const { state, opens, readAnswers } = opened(() => [UNREAD]);
    state.open(UNREAD);
    await settle();

    const read = held<AppSummary>();
    readAnswers.push(read.promise);
    const shown = state.showAgain(UNREAD);
    await settle();
    // Signed out: the instance ends what is in flight.
    state.dispose();
    read.reject(new UiError('cancelled', 'Cancelled.'));
    await expect(shown).resolves.toBeNull();
    expect(opens).toEqual(['a3']);
  });
});
