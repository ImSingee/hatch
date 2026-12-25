/**
 * `backgroundTasks` of `@hatch/app/native` against a played shell
 * (`docs/background-tasks.md`): what it registers, and how a run answers,
 * in an engine of its own and in an App that is open.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

type Call = { name: string; args: unknown };

async function start(params: Record<string, unknown>, capabilities: string[]) {
  const calls: Call[] = [];
  const listeners = new Map<string, (payload: unknown) => void>();
  vi.resetModules();
  vi.doMock('nsh', () => ({
    setTheme: () => undefined,
    host: {
      params,
      call: async (name: string, args: unknown) => {
        calls.push({ name, args });
        return name === 'hatch.native.supports'
          ? { ok: true, capabilities, offered: capabilities, granted: [] }
          : { ok: true };
      },
      on: (name: string, listener: (payload: unknown) => void) => {
        listeners.set(name, listener);
        return () => listeners.delete(name);
      },
    },
  }));
  const sdk = await import('../../../../sdk-internal/app/src/native');
  const named = (method: string) =>
    calls.filter(
      ({ name }) => name === `hatch.native.background-task.${method}`,
    );
  return { sdk, calls, listeners, named };
}

const list = {
  tasks: [
    { name: 'outbox', triggers: [{ kind: 'interval', everyMinutes: 60 }] },
  ],
};

afterEach(() => {
  vi.doUnmock('nsh');
  vi.restoreAllMocks();
});

describe('backgroundTasks', () => {
  it('runs the task its engine was started for and answers after it', async () => {
    const { sdk, named, calls } = await start(
      {
        surface: 'background-task',
        backgroundTask: { requestId: 'r1', name: 'outbox', deadline: 5 },
      },
      [],
    );
    let finish = () => {};
    const run = vi.fn<(run: object) => Promise<void>>(
      () => new Promise((resolve) => (finish = resolve)),
    );
    expect(sdk.backgroundTasks({ outbox: { everyMinutes: 60, run } })).toBe(
      true,
    );
    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    expect(run).toHaveBeenCalledWith({ name: 'outbox', deadline: 5 });
    expect(named('started')).toMatchObject([{ args: { requestId: 'r1' } }]);
    // The live deployment's list replaces the one the device kept.
    expect(named('set')).toMatchObject([{ args: list }]);
    expect(named('done')).toEqual([]);
    finish();
    await vi.waitFor(() =>
      expect(named('done')).toMatchObject([
        { args: { requestId: 'r1', ok: true } },
      ]),
    );
    // A task's engine is not told that it holds the capability.
    expect(calls.map(({ name }) => name)).not.toContain(
      'hatch.native.supports',
    );
  });

  it('reports a task that throws as failed, and answers for one it lost', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const [name, ok] of [
      ['outbox', false],
      ['toString', true],
    ] as const) {
      const { sdk, named } = await start(
        {
          surface: 'background-task',
          backgroundTask: { requestId: 'r1', name, deadline: 5 },
        },
        [],
      );
      sdk.backgroundTasks({
        outbox: {
          everyMinutes: 60,
          run: () => {
            throw new Error('offline');
          },
        },
      });
      await vi.waitFor(() =>
        expect(named('done')).toMatchObject([
          { args: { requestId: 'r1', ok } },
        ]),
      );
    }
  });

  // The App's own surface is `app` or absent.
  it.each([{}, { surface: 'app' }])(
    'registers in an App that opens with %o, which runs its due tasks itself',
    async (params) => {
      const { sdk, named, listeners } = await start(params, [
        'background-task',
      ]);
      const run = vi.fn<(run: object) => void>();
      expect(sdk.backgroundTasks({ outbox: { everyMinutes: 60, run } })).toBe(
        false,
      );
      await vi.waitFor(() =>
        expect(named('set')).toMatchObject([{ args: list }]),
      );
      listeners.get('hatch.background-task')?.({
        requestId: 'r2',
        name: 'outbox',
        deadline: 9,
      });
      await vi.waitFor(() =>
        expect(named('done')).toMatchObject([
          { args: { requestId: 'r2', ok: true } },
        ]),
      );
      expect(run).toHaveBeenCalledWith({ name: 'outbox', deadline: 9 });
    },
  );

  it('asks nothing of a shell without the capability, a widget or a tap', async () => {
    for (const params of [
      {},
      { surface: 'widget:today' },
      { surface: 'glance-action' },
    ]) {
      const { sdk, named } = await start(
        params,
        params.surface ? ['background-task'] : [],
      );
      expect(
        sdk.backgroundTasks({
          outbox: { everyMinutes: 60, run: () => undefined },
        }),
      ).toBe(false);
      await sdk.native.supports('background-task');
      expect(named('set')).toEqual([]);
    }
    const { sdk } = await start({}, []);
    await expect(sdk.backgroundTaskStatus()).resolves.toEqual({
      available: false,
      reason: 'unsupported',
      tasks: [],
    });
  });
});
