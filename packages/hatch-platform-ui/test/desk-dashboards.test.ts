/**
 * The dashboard on show as the dashboards change elsewhere: which one stays,
 * and when its widgets are read again.
 */
import { describe, expect, it, vi } from 'vitest';
import type { DashboardSummary } from '../app/core/desk';
import { createDesk } from '../app/screens/desk-state';
import { createPins } from '../app/screens/pins-state';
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

const board = (id: string, pinned = false) =>
  ({ id, name: id, pinned }) as DashboardSummary;

/** Lets what follows an answer run. */
const settled = () => new Promise<void>((resolve) => setTimeout(resolve));

async function desk(stored: DashboardSummary[]) {
  const instance = {
    listDashboards: vi.fn<() => Promise<DashboardSummary[]>>(
      async () => stored,
    ),
    dashboard: vi.fn<(id: string) => Promise<unknown>>(async (id) => ({
      dashboard: board(id),
    })),
    listApps: async () => [],
    listPins: async () => [],
  };
  const ctx = { instance, host: {} } as unknown as Pick<
    Ctx,
    'host' | 'instance'
  >;
  const state = createDesk(ctx, createPins(ctx.instance));
  await state.refresh();
  /** Another client changed the dashboards. */
  const change = async (next: DashboardSummary[]) => {
    instance.listDashboards.mockResolvedValue(next);
    instance.dashboard.mockClear();
    state.changed('dashboards');
    await settled();
    return state.current()?.id;
  };
  return { state, instance, change };
}

describe('the dashboard on show', () => {
  it('stays while it is listed, whatever the order and the pins become', async () => {
    const { state, change } = await desk([board('a', true), board('b')]);
    expect(state.current()?.id).toBe('a');
    expect(await change([board('b', true), board('a')])).toBe('a');
    expect(await change([board('b', true), board('c')])).toBe('b');
    expect(await change([board('c', true), board('b')])).toBe('b');
    state.select('c');
    expect(await change([board('b', true), board('c')])).toBe('c');
  });

  it('follows the order of the dashboards, which comes as a change of the pins', async () => {
    const { state, instance } = await desk([board('a'), board('b')]);
    instance.listDashboards.mockResolvedValue([board('b'), board('a')]);
    state.changed('pins');
    await settled();
    expect(state.dashboards().map((entry) => entry.id)).toEqual(['b', 'a']);
    expect(state.current()?.id).toBe('a');
  });

  it('is read again when it changed elsewhere, but not under its editor', async () => {
    const { state, instance, change } = await desk([board('a'), board('b')]);
    await change([board('a'), board('b')]);
    expect(instance.dashboard.mock.calls).toEqual([['a']]);
    // Gone: only the one shown in its place is read.
    await change([board('b')]);
    expect(instance.dashboard.mock.calls).toEqual([['b']]);
    const closed = state.openEditor('b');
    await change([board('b')]);
    expect(instance.dashboard).not.toHaveBeenCalled();
    closed();
    await settled();
    expect(instance.dashboard).toHaveBeenCalledTimes(1);
    // Nothing changed meanwhile.
    state.openEditor('b')();
    await settled();
    expect(instance.dashboard).toHaveBeenCalledTimes(1);
  });
});
