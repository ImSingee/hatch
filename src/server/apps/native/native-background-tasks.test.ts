/**
 * `backgroundTasks` of `@hatch/app/native` against a played shell
 * (`docs/background-tasks.md`): what it registers, and how a run answers,
 * in an engine of its own and in an App that is open.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

type Call = { name: string; args: unknown };

async function start(
  params: Record<string, unknown>,
  capabilities: string[],
  answer: (call: Call) => unknown = () => ({ ok: true }),
) {
  const calls: Call[] = [];
  const listeners = new Map<string, (payload: unknown) => void>();
  vi.resetModules();
  vi.doMock('nsh', () => ({
    setTheme: () => undefined,
    host: {
      params,
      call: async (name: string, args: unknown) => {
        const call = { name, args };
        calls.push(call);
        return name === 'hatch.native.supports'
          ? { ok: true, capabilities, offered: capabilities, granted: [] }
          : answer(call);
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

  // The device still has the task then, and must not count it as run.
  it('reports a task it lost as failed while the device keeps the old list', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const lost = { requestId: 'r1', name: 'lost', deadline: 5 };
    const outbox = { everyMinutes: 60, run: () => undefined };
    const refuse = ({ name }: Call) =>
      name.endsWith('.set') ? { ok: false, code: 'internal' } : { ok: true };
    const own = await start(
      { surface: 'background-task', backgroundTask: lost },
      [],
      refuse,
    );
    own.sdk.backgroundTasks({ outbox });
    const opened = await start({}, ['background-task'], refuse);
    opened.sdk.backgroundTasks({ outbox });
    opened.listeners.get('hatch.background-task')?.(lost);
    for (const { named } of [own, opened]) {
      await vi.waitFor(() =>
        expect(named('done')).toMatchObject([
          { args: { requestId: 'r1', ok: false } },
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

  /** An open App and the requests it gets; `answer` is the shell's. */
  async function open(answer: (call: Call) => unknown) {
    const { sdk, named, listeners } = await start(
      {},
      ['background-task'],
      answer,
    );
    const finish: (() => void)[] = [];
    const run = vi.fn<(run: object) => Promise<void>>(
      () => new Promise((resolve) => finish.push(resolve)),
    );
    sdk.backgroundTasks({ outbox: { everyMinutes: 60, run } });
    const request = (requestId: string) =>
      listeners.get('hatch.background-task')?.({
        requestId,
        name: 'outbox',
        deadline: 9,
      });
    return { named, run, finish, request };
  }
  const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

  // The shell gave the request up meanwhile: it counts it as skipped, and
  // sends the task again.
  it('runs a task only once the shell took its word for it', async () => {
    let decide: (answer: unknown) => void = () => {};
    const { named, run, request } = await open(({ name }) =>
      name.endsWith('.started')
        ? new Promise((resolve) => (decide = resolve))
        : { ok: true },
    );
    request('late');
    await vi.waitFor(() => expect(named('started')).toHaveLength(1));
    await settled();
    expect(run).not.toHaveBeenCalled();
    decide({ ok: false, code: 'not_found', message: 'No request is waiting.' });
    await settled();
    expect(run).not.toHaveBeenCalled();
    expect(named('done')).toEqual([]);

    request('in time');
    await vi.waitFor(() => expect(named('started')).toHaveLength(2));
    decide({ ok: true });
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
  });

  // The device ended the first run, which goes on in the App all the same.
  it('never runs two tasks at once in an open App', async () => {
    const { named, run, finish, request } = await open(() => ({ ok: true }));
    request('r1');
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    request('r2');
    await settled();
    expect(run).toHaveBeenCalledTimes(1);
    expect(named('started')).toHaveLength(1);
    finish[0]();
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    expect(named('started')).toMatchObject([
      { args: { requestId: 'r1' } },
      { args: { requestId: 'r2' } },
    ]);
  });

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
