/**
 * The App sessions the UI asked its host to run: an answer never brings
 * back an App the user closed (the session it started is handed back to be
 * closed), a session the host ended leaves, and the UI knows what to close
 * when it goes away.
 */
import { describe, expect, it } from 'vitest';
import {
  NO_APP_SESSIONS,
  closeApp,
  needsOpen,
  openFailed,
  opened,
  opening,
  runningSessions,
  sessionEnded,
  sessionOf,
} from '../app/core/app-sessions';
import {
  openRequest,
  readAppDetail,
  readAppList,
  shownApps,
} from '../app/core/apps';

const embedded = (sessionId: string) =>
  ({ sessionId, presentation: 'embedded' }) as const;

describe('App sessions', () => {
  it('runs an App once, until the host ends it', () => {
    let state = opening(NO_APP_SESSIONS, 'a1', 1);
    expect(needsOpen(state, 'a1')).toBe(false);
    const answer = opened(state, 'a1', 1, embedded('s1'));
    expect(answer.orphan).toBeNull();
    state = answer.state;
    expect(sessionOf(state, 'a1')).toEqual({
      kind: 'running',
      sessionId: 's1',
      presentation: 'embedded',
    });
    expect(needsOpen(state, 'a1')).toBe(false);
    expect(runningSessions(state)).toEqual(['s1']);
    // Another session id changes nothing.
    expect(sessionEnded(state, 's9')).toBe(state);
    state = sessionEnded(state, 's1');
    expect(sessionOf(state, 'a1')).toBeNull();
    expect(needsOpen(state, 'a1')).toBe(true);
  });

  it('closes the session of an answer that came after the user closed the App', () => {
    let state = opening(NO_APP_SESSIONS, 'a1', 1);
    const closed = closeApp(state, 'a1');
    // Nothing ran yet, so nothing to close at the host.
    expect(closed.close).toBeNull();
    state = closed.state;
    const late = opened(state, 'a1', 1, embedded('s1'));
    expect(late.state).toBe(state);
    expect(late.orphan).toBe('s1');
    expect(sessionOf(late.state, 'a1')).toBeNull();
  });

  it('keeps the newer open when an older one answers', () => {
    let state = opening(NO_APP_SESSIONS, 'a1', 1);
    state = openFailed(state, 'a1', 1, 'timed out');
    expect(sessionOf(state, 'a1')).toMatchObject({
      kind: 'failed',
      code: 'failed',
    });
    expect(needsOpen(state, 'a1')).toBe(true);
    state = opening(state, 'a1', 2);
    // The first attempt's answer, late: its session goes back to the host.
    const stale = opened(state, 'a1', 1, embedded('s1'));
    expect(stale.orphan).toBe('s1');
    expect(sessionOf(stale.state, 'a1')).toEqual({
      kind: 'opening',
      attempt: 2,
    });
    // A late failure changes nothing either.
    expect(
      opened(state, 'a1', 1, { error: { code: 'too_many', message: '' } })
        .state,
    ).toBe(state);
    const answer = opened(state, 'a1', 2, {
      error: { code: 'too_many', message: 'At most 12 Apps.' },
    });
    expect(answer.orphan).toBeNull();
    expect(sessionOf(answer.state, 'a1')).toEqual({
      kind: 'failed',
      code: 'too_many',
      message: 'At most 12 Apps.',
    });
  });

  it('closes what runs, and only that', () => {
    let state = opened(
      opening(NO_APP_SESSIONS, 'a1', 1),
      'a1',
      1,
      embedded('s1'),
    ).state;
    state = opening(state, 'a2', 2);
    state = opened(state, 'a2', 2, {
      sessionId: 's2',
      presentation: 'external',
    }).state;
    state = opening(state, 'a3', 3);
    expect(runningSessions(state).sort()).toEqual(['s1', 's2']);
    const closed = closeApp(state, 'a2');
    expect(closed.close).toBe('s2');
    expect(runningSessions(closed.state)).toEqual(['s1']);
    expect(closeApp(closed.state, 'a3').close).toBeNull();
    // One session belongs to one App: the host's answer wins.
    const moved = opened(
      opening(closed.state, 'a4', 4),
      'a4',
      4,
      embedded('s1'),
    ).state;
    expect(sessionOf(moved, 'a1')).toBeNull();
    expect(runningSessions(moved)).toEqual(['s1']);
  });
});

describe('Apps the screen lists and opens', () => {
  const list = readAppList({
    resources: [
      {
        id: 'a2',
        slug: 'seed-swap',
        name: 'Seed swap',
        status: 'deployed',
        updatedAt: '2026-12-07T09:00:00.000Z',
        iconPath: '/api/app/a2/icon?v=k1',
        view: { currentVersion: 3 },
      },
      {
        id: 'a1',
        slug: 'allotment',
        name: 'allotment',
        status: 'building',
        view: { currentVersion: null },
      },
      { id: 'a3', slug: 'old', name: 'Old', status: 'archived', view: {} },
      // Unreadable entries are left out.
      { id: 'a/4', slug: 'x', name: 'Bad id' },
      {
        id: 'a5',
        slug: 'herbs',
        name: 'Herbs',
        status: 'failed',
        iconPath: 'https://elsewhere.example.test/icon.png',
        view: { currentVersion: 1 },
      },
    ],
  });

  it('lists live and undeployed Apps by name, without archived ones', () => {
    expect(list.map((app) => app.id)).toEqual(['a2', 'a1', 'a3', 'a5']);
    expect(shownApps(list, '', 'en').map((app) => app.id)).toEqual([
      'a1',
      'a5',
      'a2',
    ]);
    expect(shownApps(list, ' SEED ', 'en').map((app) => app.id)).toEqual([
      'a2',
    ]);
    // An icon elsewhere than the instance's icon route is not read.
    expect(list.find((app) => app.id === 'a5')?.iconPath).toBeNull();
    expect(readAppList({})).toEqual([]);
  });

  it('opens only an App with a live deployment, as GetApp says it runs', () => {
    const [seedSwap, allotment, , herbs] = list;
    // ListApps names no runtime: the App is read for it.
    expect(openRequest(seedSwap)).toBeNull();
    const detail = (id: string, runtime: string | undefined) =>
      readAppDetail({
        resource: {
          ...list.find((app) => app.id === id),
          view: { currentVersion: 3, frontend: runtime ? { runtime } : null },
        },
      });
    expect(openRequest(detail('a2', 'native'))).toEqual({
      appId: 'a2',
      slug: 'seed-swap',
      name: 'Seed swap',
      runtime: 'native',
      surface: 'app',
      route: '',
    });
    expect(openRequest(detail('a5', 'web'))?.runtime).toBe('web');
    // A live App without a frontend, and one with nothing live.
    expect(openRequest(detail('a5', undefined))).toBeNull();
    expect(openRequest({ ...herbs, live: false, runtime: 'web' })).toBeNull();
    expect(openRequest(allotment)).toBeNull();
    expect(() => readAppDetail({})).toThrow('The instance sent no App.');
  });
});
