/** The instance's web pages inside the app: `page-vectors.json` holds what
 * each address is, which every native host reads too. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SETTINGS_PAGES, linkTarget, tasksPath } from '../app/core/links';
import {
  hatchLinkPath,
  parseHatchLink,
} from '../app/core/shared/deep-link.gen';
import {
  hasScreen,
  isPagePath,
  pagePath,
  pagePlace,
  screenPath,
} from '../app/core/pages';

const vectors = JSON.parse(
  readFileSync(new URL('../page-vectors.json', import.meta.url), 'utf8'),
) as {
  origin: string;
  addresses: { address: string; place: string; link?: string }[];
  paths: { path: string; opens: boolean }[];
};

describe('pages of the instance', () => {
  it('places every address in page-vectors.json as the hosts must', () => {
    expect(vectors.addresses.length).toBeGreaterThan(100);
    for (const { address, place } of vectors.addresses)
      expect({ address, place: pagePlace(address, vectors.origin) }).toEqual({
        address,
        place,
      });
  });

  // What a host sends the UI for an address a page of its view goes to.
  it('has a link to the same screen for each address the UI shows', () => {
    const screens = vectors.addresses.filter(({ place }) => place === 'screen');
    for (const { address, link } of screens) {
      const path = hatchLinkPath(parseHatchLink(link ?? '')!);
      expect({
        address,
        opens: linkTarget(path, vectors.origin),
      }).toEqual({
        address,
        opens: linkTarget(screenPath(address), vectors.origin),
      });
    }
  });

  // The instance gives a browser this UI for them (`src/web-ui.ts`).
  it('shows each address it has a screen for', () => {
    const paths = vectors.addresses
      .filter(({ place }) => place === 'screen')
      .map(({ address }) => screenPath(address));
    const missed = paths.filter((path) => {
      const kind = linkTarget(path, vectors.origin)?.kind;
      return kind === undefined || kind === 'url';
    });
    expect(paths.length).toBeGreaterThan(10);
    expect(missed).toEqual([]);
    for (const [address, path] of [
      ['/AGENT/C1?x=Y#Z', '/agent/C1?x=Y#Z'],
      // Nothing of a new chat: it could make the link too long.
      ['/agent?prompt=Hi#Z', '/agent?prompt=Hi'],
      ['/App/Seeds/#Rows/2', '/app/Seeds#Rows/2'],
      ['/Notifications/LOG/N1', '/notifications/log/N1'],
      ['/App/Seeds/Manage', '/app/Seeds/manage'],
      ['/App/Seeds/Manage/Rows', '/App/Seeds/Manage/Rows'],
    ])
      expect(screenPath(`${vectors.origin}${address}`)).toBe(path);
  });

  it('has a screen for the pages of the settings, as the hosts know', () => {
    const moved = ['/settings', ...SETTINGS_PAGES.map((p) => `/settings/${p}`)];
    const known = vectors.addresses.map(({ address }) => address);
    expect(known).toEqual(
      expect.arrayContaining(moved.map((path) => `${vectors.origin}${path}`)),
    );
    for (const path of [...moved, '/Settings/BACKENDS/']) {
      const address = `${vectors.origin}${path}`;
      expect({ path, has: hasScreen(address, vectors.origin) }).toEqual({
        path,
        has: true,
      });
      expect(linkTarget(screenPath(address), vectors.origin)?.kind).toBe('me');
      // Not as the web's page over the sections.
      expect(pagePath(address, vectors.origin)).toBeNull();
    }
    for (const path of ['/settings/backends/x', '/executions/x'])
      expect(hasScreen(`${vectors.origin}${path}`, vectors.origin)).toBe(false);
  });

  it('has a screen for the runs of all Apps', () => {
    const address = `${vectors.origin}/Executions/`;
    expect(hasScreen(address, vectors.origin)).toBe(true);
    expect(linkTarget(screenPath(address), vectors.origin)).toEqual({
      kind: 'executions',
    });
    expect(pagePath(address, vectors.origin)).toBeNull();
  });

  it("has a screen for the pages about an App's tasks, and no deeper", () => {
    for (const [path, page] of [
      ['/app/notes/tasks', { name: 'tasks' }],
      ['/APP/notes/Tasks/', { name: 'tasks' }],
      ['/app/notes/tasks/sync', { name: 'task', task: 'sync' }],
      ['/app/notes/tasks/runs', { name: 'runs' }],
      ['/app/notes/tasks/runs?task=sync', { name: 'runs', task: 'sync' }],
      ['/app/notes/tasks/RUNS/r1', { name: 'run', runId: 'r1' }],
    ] as const) {
      const address = `${vectors.origin}${path}`;
      expect({ path, has: hasScreen(address, vectors.origin) }).toEqual({
        path,
        has: true,
      });
      const target = linkTarget(screenPath(address), vectors.origin);
      expect(target).toEqual({ kind: 'appTasks', slug: 'notes', page });
      expect(tasksPath('notes', page)).toBe(
        screenPath(address).replace(/\/$/, ''),
      );
    }
    for (const path of [
      '/app/notes/tasks/runs/r1/x',
      '/app/notes/tasks/sync/r1',
      '/app/notes/tasks/a.b',
      '/app/notes/manage/x',
    ]) {
      const address = `${vectors.origin}${path}`;
      expect({ path, has: hasScreen(address, vectors.origin) }).toEqual({
        path,
        has: false,
      });
    }
  });

  it('opens only the first paths the hosts take', () => {
    for (const { path, opens } of vectors.paths)
      expect({ path, opens: isPagePath(path, vectors.origin) }).toEqual({
        path,
        opens,
      });
  });

  it('keeps the query and the fragment of an address it opens', () => {
    expect(
      pagePath(
        `${vectors.origin}/app/notes/tasks/sync/x?tab=data#r1`,
        vectors.origin,
      ),
    ).toBe('/app/notes/tasks/sync/x?tab=data#r1');
    expect(pagePath(`${vectors.origin}/app/notes`, vectors.origin)).toBeNull();
    expect(
      pagePath('https://evil.example/settings', vectors.origin),
    ).toBeNull();
  });
});
