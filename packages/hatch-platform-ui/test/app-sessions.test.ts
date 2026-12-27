/**
 * The App sessions the UI asked its host to run: an answer never brings
 * back an App the user closed (the session it started is handed back to be
 * closed), a session the host ended leaves, and the UI knows what to close
 * when it goes away.
 */
import { describe, expect, it } from 'vitest';
import {
  adopted,
  NO_APP_SESSIONS,
  NO_UNMATCHED_ENDS,
  closeApp,
  elsewhere,
  hostEnded,
  movedTo,
  needsOpen,
  openFailed,
  opened,
  opening,
  opensOut,
  runningSessions,
  sessionOf,
  settled,
  shownAgain,
} from '../app/core/app-sessions';
import {
  goneApps,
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
      route: '',
    });
    expect(needsOpen(state, 'a1')).toBe(false);
    expect(runningSessions(state)).toEqual(['s1']);
    // Another session id changes nothing.
    expect(hostEnded(state, NO_UNMATCHED_ENDS, 's9', 'closed').state).toBe(
      state,
    );
    state = hostEnded(state, NO_UNMATCHED_ENDS, 's1', 'closed').state;
    expect(sessionOf(state, 'a1')).toBeNull();
    expect(needsOpen(state, 'a1')).toBe(true);
  });

  it('knows the route an App was opened at, for as long as that session runs', () => {
    let state = opening(NO_APP_SESSIONS, 'a1', 1, '/beds/3');
    expect(elsewhere(state, 'a1', '/beds/4')).toBe(true);
    state = opened(state, 'a1', 1, embedded('s1')).state;
    expect(elsewhere(state, 'a1', '/beds/3')).toBe(false);
    expect(elsewhere(state, 'a1', '/beds/4')).toBe(true);
    // Asked for no page, it is right wherever it is.
    expect(elsewhere(state, 'a1', '')).toBe(false);
    expect(elsewhere(state, 'a2', '/beds/4')).toBe(false);
    const same = shownAgain(state, 'a1', 's1', embedded('s1')).state;
    expect(elsewhere(same, 'a1', '/beds/3')).toBe(false);
    // Another session in its place opened at the home.
    const other = shownAgain(state, 'a1', 's1', embedded('s2')).state;
    expect(elsewhere(other, 'a1', '/beds/3')).toBe(true);
  });

  it('follows an App to where its host says it is', () => {
    let state = opening(NO_APP_SESSIONS, 'a1', 1, 'beds/3');
    state = opened(state, 'a1', 1, embedded('s1')).state;
    state = movedTo(state, 's1', 'beds/a%20b');
    expect(elsewhere(state, 'a1', 'beds/3')).toBe(true);
    // A link's route, before an address encoded it.
    expect(elsewhere(state, 'a1', 'beds/a b')).toBe(false);
    // A session that no longer runs moves nothing.
    expect(movedTo(state, 's0', 'beds/4')).toBe(state);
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

  it('keeps the session of a late answer that an App holds by now', () => {
    const { state: closed } = closeApp(opening(NO_APP_SESSIONS, 'a1', 1), 'a1');
    const state = adopted(closed, new Set(), 'a1', 's1');
    const late = opened(state, 'a1', 1, embedded('s1'));
    expect(late).toEqual({ state, orphan: null });
    expect(adopted(closed, new Set(['s1']), 'a1', 's1')).toBe(closed);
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
      route: '',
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
      route: '',
    });
  });

  it('knows where an App that did not open was to open', () => {
    const state = opening(NO_APP_SESSIONS, 'a1', 1, 'beds/3');
    expect(sessionOf(openFailed(state, 'a1', 1, ''), 'a1')).toMatchObject({
      kind: 'failed',
      route: 'beds/3',
    });
  });

  it('ends an App whose session the host ended before the open answered', () => {
    let state = opening(NO_APP_SESSIONS, 'a1', 1);
    // The App crashed as it started: the event overtakes the answer.
    const early = hostEnded(state, NO_UNMATCHED_ENDS, 's1', 'crashed');
    expect(early.appId).toBeNull();
    state = opened(early.state, 'a1', 1, embedded('s1')).state;
    const after = settled(state, early.unmatched, 'a1');
    expect(after.reason).toBe('crashed');
    expect(sessionOf(after.state, 'a1')).toBeNull();
    // Another answer out at the same time that names s1 ends its App too.
    const twice = opened(
      opening(NO_APP_SESSIONS, 'b1', 4),
      'b1',
      4,
      embedded('s1'),
    ).state;
    expect(settled(twice, early.unmatched, 'b1').reason).toBe('crashed');
    // A session the host still runs is left alone.
    const live = opened(
      opening(NO_APP_SESSIONS, 'a2', 2),
      'a2',
      2,
      embedded('s2'),
    ).state;
    expect(settled(live, early.unmatched, 'a2').reason).toBeNull();
    // However many other sessions end meanwhile, the answer still finds
    // its own: they are kept until nothing is out (the caller forgets them).
    let many = hostEnded(
      opening(NO_APP_SESSIONS, 'a3', 3),
      NO_UNMATCHED_ENDS,
      's3',
      'crashed',
    ).unmatched;
    for (let index = 0; index < 100; index++)
      many = hostEnded(NO_APP_SESSIONS, many, `x${index}`, 'closed').unmatched;
    const late = opened(
      opening(NO_APP_SESSIONS, 'a3', 3),
      'a3',
      3,
      embedded('s3'),
    ).state;
    expect(settled(late, many, 'a3').reason).toBe('crashed');
    expect(opensOut(opening(NO_APP_SESSIONS, 'a3', 3))).toBe(true);
    expect(opensOut(late)).toBe(false);
    // An App that runs it ends at once, and the end is kept for an answer
    // still out that names the session too.
    const ran = hostEnded(live, NO_UNMATCHED_ENDS, 's2', 'evicted');
    expect(ran.appId).toBe('a2');
    expect(sessionOf(ran.state, 'a2')).toBeNull();
    const handedOver = opened(
      opening(ran.state, 'b2', 5),
      'b2',
      5,
      embedded('s2'),
    ).state;
    expect(settled(handedOver, ran.unmatched, 'b2').reason).toBe('evicted');
  });

  it('brings a running App to the front, and closes what a late answer started', () => {
    const external = (sessionId: string) =>
      ({ sessionId, presentation: 'external' }) as const;
    const state = opened(
      opening(NO_APP_SESSIONS, 'a1', 1),
      'a1',
      1,
      external('s1'),
    ).state;
    // The host's own session again: nothing to close.
    expect(shownAgain(state, 'a1', 's1', external('s1'))).toEqual({
      state,
      close: null,
    });
    // The host started another: the App runs it, the old one is closed.
    const replaced = shownAgain(state, 'a1', 's1', embedded('s2'));
    expect(sessionOf(replaced.state, 'a1')).toMatchObject({ sessionId: 's2' });
    expect(replaced.close).toBe('s1');
    // Closed while the host answered: the answer's session is closed.
    const closed = closeApp(state, 'a1').state;
    expect(shownAgain(closed, 'a1', 's1', external('s3'))).toEqual({
      state: closed,
      close: 's3',
    });
    // The host ended s1 while it answered, and started s3: the App runs it.
    const ended = hostEnded(state, NO_UNMATCHED_ENDS, 's1', 'evicted').state;
    const kept = shownAgain(ended, 'a1', 's1', external('s3'), 'replaced');
    expect(kept.close).toBeNull();
    expect(sessionOf(kept.state, 'a1')).toMatchObject({ sessionId: 's3' });
    // The user closed the App while it answered, and the close failed:
    // it runs s1 as before, and the answer's own session is closed.
    expect(shownAgain(state, 'a1', 's1', external('s3'), 'cancelled')).toEqual({
      state,
      close: 's3',
    });
    expect(shownAgain(state, 'a1', 's1', external('s1'), 'cancelled')).toEqual({
      state,
      close: null,
    });
    // Two presses answered out of order: the later answer moved the App to
    // s2, and the earlier one names s2 too. It stays: the App holds it.
    expect(shownAgain(replaced.state, 'a1', 's1', embedded('s2'))).toEqual({
      state: replaced.state,
      close: null,
    });
    // An error leaves the App running as it was.
    const refused = shownAgain(state, 'a1', 's1', {
      error: { code: 'too_many', message: '' },
    });
    expect(refused).toEqual({ state, close: null });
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
    expect(shownApps(list, { locale: 'en' }).map((app) => app.id)).toEqual([
      'a1',
      'a5',
      'a2',
    ]);
    expect(
      shownApps(list, { query: ' SEED ', locale: 'en' }).map((app) => app.id),
    ).toEqual(['a2']);
    // An icon elsewhere than the instance's icon route is not read.
    expect(list.find((app) => app.id === 'a5')?.iconPath).toBeNull();
    expect(readAppList({})).toEqual([]);
  });

  it('keeps an App whose session runs after it was archived or left the list', () => {
    const [seedSwap] = list;
    const held = new Set(['a2', 'a3']);
    // Seed swap was deleted elsewhere, Old is archived: both still run.
    const rest = list.filter((app) => app.id !== 'a2');
    const gone = goneApps(rest, list, [], held);
    expect(gone).toEqual([seedSwap]);
    expect(
      shownApps(rest, { locale: 'en', held, gone }).map((app) => app.id),
    ).toEqual(['a1', 'a5', 'a3', 'a2']);
    // Read again, it is still gone and still runs; once closed it leaves.
    expect(goneApps(rest, rest, gone, held)).toEqual([seedSwap]);
    expect(goneApps(rest, rest, gone, new Set(['a3']))).toEqual([]);
    expect(
      shownApps(rest, { locale: 'en', gone }).map((app) => app.id),
    ).toEqual(['a1', 'a5']);
    // Listed again, the list's own entry is the one shown.
    expect(goneApps(list, rest, gone, held)).toEqual([]);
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
