/**
 * The page over the sections while the browser is asked to open its
 * address, which takes as long as the system likes: what the user opened or
 * left meanwhile stays as it is.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Instance } from '../app/core/instance';
import type { HostApi } from '../app/host/api';
import type { AppsOpenResponse } from '../app/host/contract';
import { createPages } from '../app/screens/pages-state';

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

const ORIGIN = 'https://hatch.example.test';
const settled = () => new Promise((resolve) => setTimeout(resolve));

/** Pages on a host that gives `answers` in turn and holds the browser. */
function pages(answers: AppsOpenResponse[]) {
  const browser = {
    resolve: undefined as unknown as () => void,
    reject: undefined as unknown as (error: Error) => void,
  };
  const asked = new Promise<void>((resolve, reject) => {
    browser.resolve = resolve;
    browser.reject = reject;
  });
  const closed: string[] = [];
  const host = {
    openUrl: () => asked,
    apps: {
      openPage: async () => answers.shift(),
      onClosed: () => () => undefined,
      close: async (sessionId: string) => void closed.push(sessionId),
    },
  } as unknown as HostApi;
  const instance = {
    origin: ORIGIN,
    account: async () => ({}),
  } as unknown as Instance;
  return { state: createPages(host, instance), browser, closed };
}

const shown = (sessionId: string): AppsOpenResponse => ({
  sessionId,
  presentation: 'embedded',
});
const refused = (
  code: 'unsupported_runtime' | 'package_unavailable',
): AppsOpenResponse => ({ error: { code, message: '' } });

describe('a page the browser is asked to open', () => {
  it('keeps the screen until the browser answered, and says nothing once the user left', async () => {
    const { state, browser } = pages([refused('unsupported_runtime')]);
    await state.openUrl(`${ORIGIN}/settings/providers`);
    await settled();
    expect(state.page()).toEqual({ kind: 'opening' });
    state.leave();
    browser.reject(new Error('no browser'));
    await settled();
    expect(state.page()).toBeNull();
  });

  it('leaves a page opened again meanwhile, and its session', async () => {
    const { state, browser, closed } = pages([
      refused('package_unavailable'),
      shown('s2'),
    ]);
    await state.openUrl(`${ORIGIN}/settings/providers`);
    await settled();
    const opening = state.inBrowser();
    state.retry();
    await settled();
    browser.resolve();
    await opening;
    expect(state.page()).toEqual({ kind: 'shown', sessionId: 's2' });
    state.leave();
    expect(closed).toEqual(['s2']);
  });
});
