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
  moved: undefined as unknown as (to: { url: string }) => void,
  stepped: () => {},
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
    },
  },
}));
vi.mock('../app/host/browser', () => ({
  browser: {
    onHistoryStep: (listener: () => void) => {
      page.stepped = listener;
    },
  },
}));

let path: ScreenPath;
const opened: string[] = [];

/** Something else shows. */
async function show(next: ScreenPath, wait = 1) {
  path = next;
  for (const run of page.effects) run();
  await vi.advanceTimersByTimeAsync(wait);
}
/** The user goes `by` entries; the UI shows what `shows` says. */
async function step(by: number, shows: ScreenPath) {
  page.at += by;
  page.stepped();
  path = shows;
  await show(shows);
}
const history = () =>
  page.entries.map((entry) => entry.slice(ORIGIN.length) || '/');

async function start(address: string, shows: ScreenPath) {
  page.entries = [ORIGIN + address];
  page.at = 0;
  page.effects = [];
  opened.length = 0;
  path = shows;
  const made = pageAddress(ORIGIN)!;
  made.follow(
    () => path,
    (to) => opened.push(to),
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

it('reads the address in any case, as the instance does', async () => {
  const { first } = await start('/AGENT/C1', '/agent/C1');
  expect(first).toBe('/agent/C1');
  expect(history()).toEqual(['/agent/C1']);
});

it('adds no entry where Back led, even when the page there has another address', async () => {
  await start('/apps', '/apps');
  await show('/app/a');
  await show('/agent');
  await step(-1, '/app/a#home');
  await vi.advanceTimersByTimeAsync(1000);
  expect([page.at, history()]).toEqual([1, ['/apps', '/app/a#home', '/agent']]);
  await step(-1, '/apps');
  expect(page.at).toBe(0);
  // The user's own next step adds one again.
  await show('/notifications');
  expect(history()).toEqual(['/apps', '/notifications']);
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
