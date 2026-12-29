/**
 * What the platform UI writes into a page's address and its history, against
 * a history kept here: which steps add an entry, and that one the browser led
 * to is only corrected, or Back would never get past it.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { pageAddress } from '../app/screens/page-address';
import type { ScreenPath } from '../app/screens/ctx';

const ORIGIN = 'https://hatch.example.test';

const page = vi.hoisted(() => ({
  entries: [] as string[],
  at: 0,
  /** Computations that follow what is on screen. */
  effects: [] as (() => void)[],
  linked: undefined as unknown as (to: { url: string }) => void,
  moved: undefined as unknown as (to: { url: string }) => void,
  stepped: () => {},
  stepping: false,
  appSteps: [] as string[],
}));

vi.mock('nsh', () => ({
  untracked: <T>(read: () => T) => read(),
  cleanup: () => undefined,
  effect(run: () => void) {
    page.effects.push(run);
    run();
  },
  UrlScheme: {
    url: () => page.entries[page.at],
    setUrl(url: string, { history }: { history: 'push' | 'replace' }) {
      if (history === 'push') page.entries.length = ++page.at;
      page.entries[page.at] = url;
    },
    on(event: string, listener: typeof page.moved) {
      if (event === 'change') page.moved = listener;
      if (event === 'open') page.linked = listener;
    },
  },
}));
vi.mock('../app/host/browser', () => ({
  browser: {
    takeAppSteps: () => page.appSteps.splice(0),
    inHistoryStep: () => page.stepping,
    onHistoryStep: (listener: () => void) => {
      page.stepped = listener;
    },
  },
}));

let path: ScreenPath;
const opened: string[] = [];
/** What a step within the page that shows names. */
const within: string[] = [];

/** Something else shows. */
async function show(next: ScreenPath, wait = 1) {
  path = next;
  for (const run of page.effects) run();
  await vi.advanceTimersByTimeAsync(wait);
}
/** The user goes `by` entries; the UI shows what `shows` says. */
async function step(by: number, shows: ScreenPath) {
  page.at += by;
  // NSH hears of it first.
  page.stepping = true;
  path = shows;
  for (const run of page.effects) run();
  page.stepping = false;
  await Promise.resolve();
  page.stepped();
  await vi.advanceTimersByTimeAsync(1);
}
const history = () =>
  page.entries.map((entry) => entry.slice(ORIGIN.length) || '/');

async function start(address: string, shows: ScreenPath) {
  page.entries = [ORIGIN + address];
  page.at = 0;
  page.effects = [];
  opened.length = within.length = 0;
  path = shows;
  const made = pageAddress(ORIGIN)!;
  made.follow(
    () => path,
    (to, inside) => {
      opened.push(to);
      if (inside) within.push(to);
    },
  );
  await vi.advanceTimersByTimeAsync(1);
  return made;
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it('corrects the entry it was opened at, and adds one for each page after', async () => {
  const { first } = await start('/app/log#day/2', undefined);
  expect(first).toBe('/app/log#day/2');
  // Not known yet: a reload still finds what the user asked for.
  expect(history()).toEqual(['/app/log#day/2']);
  await show('/app/harvest-log#day/2');
  expect(history()).toEqual(['/app/harvest-log#day/2']);
  await show('/agent');
  await show('/agent/c1');
  expect(history()).toEqual(['/app/harvest-log#day/2', '/agent', '/agent/c1']);
});

// The page host passed by the App's own, which a reload leaves without use.
it("gives an App's steps from before a reload entries of the page", async () => {
  page.appSteps = ['', 'beds'];
  await start('/app/garden#beds/3', undefined);
  expect(history()).toEqual(['/app/garden#beds/3']);
  await show('/app/garden#beds/3', 1000);
  expect(history()).toEqual([
    '/app/garden',
    '/app/garden#beds',
    '/app/garden#beds/3',
  ]);
  await step(-1, '/app/garden#beds');
  await vi.advanceTimersByTimeAsync(1000);
  expect(page.at).toBe(1);
  // Once: the user's next page is one more.
  await show('/agent');
  expect(history()).toEqual(['/app/garden', '/app/garden#beds', '/agent']);
});

// NSH tells of an entry from before a reload as of a link.
it('takes a step to such an entry of the App that shows as within it', async () => {
  await start('/app/garden#beds', '/app/garden#beds');
  page.linked({ url: `${ORIGIN}/app/garden` });
  page.linked({ url: `${ORIGIN}/app/shed` });
  expect(opened).toEqual(['/app/garden', '/app/shed']);
  expect(within).toEqual(['/app/garden']);
});

it('reads the address in any case, as the instance does', async () => {
  const { first } = await start('/AGENT/C1', '/agent/C1');
  expect(first).toBe('/agent/C1');
  expect(history()).toEqual(['/agent/C1']);
});

// A reload would fill the message again, over what the user made of it.
it('takes the words for a new chat out of the address it was opened at', async () => {
  const { first } = await start('/agent?prompt=Water+it&instance=x', '/agent');
  expect(first).toBe('/agent?prompt=Water+it');
  expect(history()).toEqual(['/agent']);
  await show('/agent/c1');
  expect(history()).toEqual(['/agent', '/agent/c1']);
});

it('adds no entry where Back led, even when the page there has another address', async () => {
  await start('/apps', '/apps');
  await show('/app/a');
  await show('/agent');
  await step(-1, '/app/a#home');
  await vi.advanceTimersByTimeAsync(1000);
  expect([page.at, history()]).toEqual([1, ['/apps', '/app/a#home', '/agent']]);
  await step(-1, '/apps');
  await vi.advanceTimersByTimeAsync(1000);
  expect(page.at).toBe(0);
  // The user's own next step adds one again.
  await show('/notifications');
  expect(history()).toEqual(['/apps', '/notifications']);
});

// On a phone the page slides away first, and only then the UI drops it.
it('adds no entry for a page that takes its time to leave', async () => {
  await start('/settings', '/settings');
  await show('/settings/about');
  page.at = 0;
  page.stepped();
  await vi.advanceTimersByTimeAsync(300);
  await show('/settings');
  await vi.advanceTimersByTimeAsync(1000);
  expect([page.at, history()]).toEqual([0, ['/settings', '/settings/about']]);
});

// Opened deep, a page has the entries of those under it, all with its own
// address: that it shows what the entry names tells nothing.
it('adds no entry where Back leaves a page that was opened directly', async () => {
  await start('/settings/about', '/settings/about');
  page.entries = [`${ORIGIN}/settings/about`, `${ORIGIN}/settings/about`];
  page.stepped();
  await vi.advanceTimersByTimeAsync(300);
  await show('/settings');
  await vi.advanceTimersByTimeAsync(1000);
  expect([page.at, history()]).toEqual([0, ['/settings', '/settings/about']]);
});

it('adds one for a page the user opens right after Back', async () => {
  await start('/apps', '/apps');
  await show('/agent');
  await step(-1, '/apps');
  await vi.advanceTimersByTimeAsync(100);
  await show('/notifications');
  expect(history()).toEqual(['/apps', '/notifications']);
});

// The run lies over the App list, which is no place the user was at.
it.each([
  ['at once', 0],
  ['once it slid away', 300],
])(
  'leads Back to the page of another section it came from, %s',
  async (_, ms) => {
    await start('/agent/c1', '/agent/c1');
    await show('/app/a/tasks/runs/r1');
    if (ms === 0) await step(-1, '/apps');
    else {
      page.at = 0;
      page.stepped();
      await vi.advanceTimersByTimeAsync(ms);
      await show('/apps');
    }
    expect([page.at, history()]).toEqual([
      0,
      ['/agent/c1', '/app/a/tasks/runs/r1'],
    ]);
    // What NSH says once the page is gone and nobody set an address.
    page.moved({ url: page.entries[0] });
    await show('/agent/c1');
    await vi.advanceTimersByTimeAsync(1000);
    expect([page.at, opened, history()]).toEqual([
      0,
      ['/agent/c1'],
      ['/agent/c1', '/app/a/tasks/runs/r1'],
    ]);
  },
);

// The entry a dialog had is gone back over too, by NSH itself.
it.each([undefined, '/agent/c1'])(
  'adds an entry for what a dialog led to as it closed: %s',
  async (meanwhile) => {
    await start('/agent/c1', '/agent/c1');
    await vi.advanceTimersByTimeAsync(1000);
    await show(meanwhile);
    page.stepped();
    await vi.advanceTimersByTimeAsync(150);
    await show('/app/x');
    expect(history()).toEqual(['/agent/c1', '/app/x']);
  },
);

// The pages over the App list go first, and with them NSH leaves the entry of
// the top one, which has the address of the one under it.
it('adds an entry for an App opened from a page over the list, however late it comes', async () => {
  await start('/executions', '/executions');
  await vi.advanceTimersByTimeAsync(1000);
  await show(undefined);
  page.stepped();
  await vi.advanceTimersByTimeAsync(50);
  await show('/app/x');
  expect(history()).toEqual(['/executions', '/app/x']);
});

it('opens nothing where Back uncovered the page the entry names', async () => {
  await start('/app/a/tasks', '/app/a/tasks');
  await show('/app/a/tasks/water');
  await show('/app/a/tasks/runs');
  await step(-1, '/app/a/tasks/water');
  // What NSH says once the page above it is gone.
  page.moved({ url: page.entries[1] });
  await show('/app/a/tasks/water');
  expect([page.at, opened]).toEqual([1, []]);
});

it('takes the runs of all Apps for a page of the Apps section', async () => {
  await start('/apps', '/apps');
  await show('/executions');
  await show('/app/a/tasks/runs/r1', 1000);
  // Forward leads to the run without the list under it.
  await step(-1, '/apps');
  expect([page.at, history()]).toEqual([
    1,
    ['/apps', '/apps', '/app/a/tasks/runs/r1'],
  ]);
});

it('keeps the entry of a page the user left while it was still looked for', async () => {
  await start('/agent/c31', undefined);
  await show('/settings');
  expect(history()).toEqual(['/agent/c31', '/settings']);
  // Back there, the user picks another chat.
  page.at = 0;
  page.moved({ url: page.entries[0] });
  await show(undefined);
  await show('/agent/c2');
  expect(history()).toEqual(['/agent/c31', '/agent/c2']);
});

it('waits for what an entry names before it corrects it', async () => {
  await start('/agent/c1', '/agent/c1');
  await show('/apps');
  page.at = 0;
  page.moved({ url: page.entries[0] });
  expect(opened).toEqual(['/agent/c1']);
  await show(undefined);
  await show(undefined, 5000);
  // The chat is gone.
  await show('/agent');
  expect([page.at, history()]).toEqual([0, ['/agent', '/apps']]);
});

it('adds no entry for an App that is renamed while it shows', async () => {
  const app = (path: string, of = 'app:a1') => ({ path, of });
  await start('/apps', '/apps');
  await show(app('/app/a#day/2'));
  await show(app('/app/b#day/2'), 1000);
  expect(history()).toEqual(['/apps', '/app/b#day/2']);
  // Its details are another page, and so is another App.
  await show(app('/app/b/manage', 'details:a1'));
  await show(app('/app/c', 'app:a2'));
  await show('/apps');
  await show(app('/app/d', 'app:a2'));
  expect(history()).toEqual([
    '/apps',
    '/app/b#day/2',
    '/app/b/manage',
    '/app/c',
    '/apps',
    '/app/d',
  ]);
});

it('tells a step within the App that shows from one that leads to it', async () => {
  const app = (path: string) => ({ path, of: 'app:a1' });
  await start('/app/a#b', app('/app/a#b'));
  page.moved({ url: `${ORIGIN}/app/a` });
  expect([opened, within]).toEqual([['/app/a'], ['/app/a']]);
  await show('/agent');
  page.moved({ url: `${ORIGIN}/app/a` });
  await show(undefined);
  page.moved({ url: `${ORIGIN}/app/a` });
  expect([opened.length, within.length]).toEqual([3, 1]);
});

it('follows an App that changes its route all the time, but seldom', async () => {
  await start('/app/a', '/app/a');
  await show('/app/a#0', 1000);
  let writes = 0;
  let last = page.entries[0];
  for (let i = 1; i <= 100; i++) {
    await show(`/app/a#${i}`, 20);
    if (page.entries[0] !== last) writes++;
    last = page.entries[0];
  }
  // 100 changes in two seconds.
  expect(writes).toBeLessThanOrEqual(6);
  await vi.advanceTimersByTimeAsync(1000);
  expect(history()).toEqual(['/app/a#100']);
  // Leaving does not wait.
  await show('/apps');
  expect(history()).toEqual(['/app/a#100', '/apps']);
});

it('leaves out a route no link can carry', async () => {
  await start('/apps', '/apps');
  await show(`/app/a#${'é'.repeat(500)}`);
  expect(history()).toEqual(['/apps', '/app/a']);
});
