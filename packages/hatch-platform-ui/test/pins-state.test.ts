/**
 * The pinned Apps, against an instance whose answers the test
 * holds: what a read from before a change says, what is gone or refused, and
 * the place of a pin whose App is archived.
 */
import { describe, expect, it, vi } from 'vitest';
import type { PinnedApp } from '../app/core/desk';
import { UiError } from '../app/core/errors';
import type { Instance } from '../app/core/instance';
import { createPins } from '../app/screens/pins-state';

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

const pin = (id: string, appStatus = 'deployed'): PinnedApp => ({
  id,
  appId: `app-${id}`,
  appSlug: `app-${id}`,
  label: id,
  route: '',
  appStatus,
});

/** Lets what follows an answer run. */
const settled = () => new Promise<void>((resolve) => setTimeout(resolve));

async function pinned(stored: PinnedApp[]) {
  const instance = {
    listApps: async () => [],
    listPins: vi.fn<() => Promise<PinnedApp[]>>(async () => stored),
    reorderPins: vi.fn<(ids: string[]) => Promise<void>>(async () => undefined),
    unpin: vi.fn<(id: string) => Promise<void>>(async () => undefined),
  };
  const state = createPins(instance as unknown as Instance);
  await state.readToPin();
  const shown = () => state.pins()?.map((entry) => entry.id);
  return { state, instance, shown };
}

it('starts once, but again after a read that failed', async () => {
  const app = (id: string) => ({ id, iconPath: `/icons/${id}` });
  const listPins = vi.fn<() => Promise<PinnedApp[]>>(async () => [pin('a')]);
  const appIcon = vi.fn<(path: string) => Promise<string>>(
    async (path) => path,
  );
  const state = createPins({
    listPins,
    listApps: async () => [app('app-a'), app('app-b')],
    appIcon,
  } as unknown as Instance);
  listPins.mockRejectedValueOnce(new UiError('network', 'Offline.'));
  await state.start();
  expect(state.pins()).toBeNull();
  await state.start();
  await state.start();
  await settled();
  expect(listPins).toHaveBeenCalledTimes(2);
  // Only what shows, until the Desk offers the others to pin.
  expect(appIcon.mock.calls.map(([path]) => path)).toEqual(['/icons/app-a']);
  state.readEveryIcon();
  await settled();
  expect(appIcon.mock.calls.map(([path]) => path)).toEqual([
    '/icons/app-a',
    '/icons/app-b',
  ]);
});

it('reads the icon of an App pinned elsewhere, also when none was pinned', async () => {
  const listPins = vi.fn<() => Promise<PinnedApp[]>>(async () => []);
  const state = createPins({
    listPins,
    listApps: async () => [{ id: 'app-a', iconPath: '/icons/a' }],
    appIcon: async (path: string) => path,
  } as unknown as Instance);
  await state.start();
  listPins.mockResolvedValue([pin('a')]);
  state.changed('pins');
  await settled();
  expect(state.icons()).toEqual({ '/icons/a': '/icons/a' });
});

describe('the pinned Apps', () => {
  it('keeps an order while the instance takes it, whatever a read says', async () => {
    const { state, instance, shown } = await pinned([pin('a'), pin('b')]);
    let stored = () => {};
    instance.reorderPins.mockImplementationOnce(
      () => new Promise<void>((resolve) => (stored = resolve)),
    );
    const moving = state.movePin('b', -1);
    expect(shown()).toEqual(['b', 'a']);
    // Another change was heard of; the read still has the order from before.
    state.changed('pins');
    await settled();
    expect(instance.listPins).toHaveBeenCalledTimes(2);
    expect(shown()).toEqual(['b', 'a']);
    instance.listPins.mockResolvedValue([pin('b'), pin('a'), pin('c')]);
    stored();
    await moving;
    await settled();
    expect(shown()).toEqual(['b', 'a', 'c']);
  });

  it('leaves out the pin of an archived App, which keeps its place', async () => {
    const { state, instance, shown } = await pinned([
      pin('a'),
      pin('old', 'archived'),
      pin('b'),
      pin('c'),
    ]);
    expect(shown()).toEqual(['a', 'b', 'c']);
    await state.movePin('c', -1);
    expect(instance.reorderPins).toHaveBeenLastCalledWith([
      'a',
      'old',
      'c',
      'b',
    ]);
  });

  it('takes a pin that is gone already for removed, and shows a refused one again', async () => {
    const { state, instance, shown } = await pinned([pin('a'), pin('b')]);
    instance.unpin.mockRejectedValueOnce(new UiError('not_found', 'Gone.'));
    instance.listPins.mockResolvedValue([pin('b')]);
    await state.unpin('a');
    expect(shown()).toEqual(['b']);
    instance.unpin.mockRejectedValueOnce(new UiError('network', 'Offline.'));
    const removing = state.unpin('b');
    expect(shown()).toEqual([]);
    await expect(removing).rejects.toThrow('Offline.');
    expect(shown()).toEqual(['b']);
  });
});
