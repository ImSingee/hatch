/**
 * `onAppAction` of `@hatch/app/native` against a played shell
 * (`docs/app-actions.md`): what a handler gets and what the shell hears, in
 * an engine started for the action and in an App that is open.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

type Call = { name: string; args: unknown };

async function start(params: Record<string, unknown>) {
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
          ? { ok: true, capabilities: [], offered: [], granted: [] }
          : { ok: true };
      },
      on: (name: string, listener: (payload: unknown) => void) => {
        listeners.set(name, listener);
        return () => listeners.delete(name);
      },
    },
  }));
  const sdk = await import('../../../../sdk-internal/app/src/native');
  return { sdk, calls, listeners };
}

const request = {
  requestId: 'r1',
  name: 'log-water',
  values: { amount: 250, drink: 'Water' },
  source: 'launcher',
};
const DONE = 'hatch.native.actions.actionDone';

/** Runs `handler` in an engine of its own; what the shell hears. */
async function answer(
  handler: (sdk: Awaited<ReturnType<typeof start>>['sdk']) => unknown,
) {
  const { sdk, calls } = await start({
    surface: 'app-action',
    appAction: request,
  });
  expect(sdk.onAppAction({ 'log-water': () => handler(sdk) as never })).toBe(
    true,
  );
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]).toMatchObject({ name: DONE, args: { requestId: 'r1' } });
  const { requestId: _, ...args } = calls[0].args as Record<string, unknown>;
  return args;
}

afterEach(() => {
  vi.doUnmock('nsh');
  vi.restoreAllMocks();
});

describe('onAppAction', () => {
  it('gives the handler its values and answers in text', async () => {
    const seen = vi.fn<(...args: unknown[]) => void>();
    const { sdk, calls } = await start({
      surface: 'app-action',
      appAction: request,
    });
    sdk.onAppAction({
      'log-water': async (values, run) => {
        seen(values, run);
        return { say: 'Logged.', value: { total: 750 } };
      },
    });
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(seen).toHaveBeenCalledWith(request.values, {
      name: 'log-water',
      source: 'launcher',
    });
    expect(calls[0].args).toMatchObject({
      requestId: 'r1',
      ok: true,
      say: 'Logged.',
      value: '{"total":750}',
    });
  });

  it('answers what a shell accepts', async () => {
    expect(await answer(() => undefined)).toEqual({ ok: true });
    expect(await answer(() => ({ value: 'as "it" is' }))).toEqual({
      ok: true,
      value: 'as "it" is',
    });
    expect(await answer(() => ({ say: '🌱'.repeat(301), value: 0 }))).toEqual({
      ok: true,
      say: '🌱'.repeat(300),
      value: '0',
    });
    expect(await answer(() => ({ value: 'é'.repeat(32_769) }))).toEqual({
      ok: false,
      error: { code: 'value_too_large' },
    });
  });

  it('tells the user only what an ActionError says', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failed = (sdk: { ActionError: typeof Error }, message: string) => {
      throw new sdk.ActionError(message);
    };
    expect(await answer((sdk) => failed(sdk, 'The tank is empty.'))).toEqual({
      ok: false,
      error: { code: 'failed', message: 'The tank is empty.' },
    });
    expect(
      await answer(() => {
        throw new Error('password=hunter2');
      }),
    ).toEqual({ ok: false, error: { code: 'failed' } });
    // A value JSON cannot hold.
    expect(await answer(() => ({ value: 1n }))).toEqual({
      ok: false,
      error: { code: 'failed' },
    });
  });

  it('runs beside the screen of an App that is open', async () => {
    const { sdk, calls, listeners } = await start({});
    const run = vi.fn<() => void>();
    expect(sdk.onAppAction({ 'log-water': run })).toBe(false);
    const send = listeners.get('hatch.app-action')!;
    send(request);
    // A deployment from before this action, and a name every object has.
    send({ ...request, requestId: 'r2', name: 'toString' });
    send({ name: 'log-water' });
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(run).toHaveBeenCalledTimes(1);
    // Neither waits for the other.
    expect(calls.map(({ args }) => args)).toMatchObject(
      expect.arrayContaining([
        expect.objectContaining({ requestId: 'r1', ok: true }),
        expect.objectContaining({
          requestId: 'r2',
          ok: false,
          error: { code: 'unknown_action' },
        }),
      ]),
    );
  });

  it('shares an entry with glance actions and background tasks', async () => {
    const tasks = { sync: { everyMinutes: 60, run: () => undefined } };
    for (const [params, expected] of [
      [{}, [false, false, false]],
      [{ surface: 'widget:water' }, [false, false, false]],
      [{ surface: 'app-action', appAction: request }, [true, false, false]],
      [
        {
          surface: 'glance-action',
          glanceAction: {
            requestId: 'g1',
            actionId: 'add',
            source: { kind: 'widget', widgetId: 'water' },
          },
        },
        [false, true, false],
      ],
      [
        {
          surface: 'background-task',
          backgroundTask: { requestId: 't1', name: 'sync', deadline: 5 },
        },
        [false, false, true],
      ],
    ] as const) {
      const { sdk } = await start(params);
      expect([
        sdk.onAppAction({ 'log-water': () => undefined }),
        sdk.onGlanceAction(() => undefined),
        sdk.backgroundTasks(tasks),
      ]).toEqual(expected);
    }
  });
});
