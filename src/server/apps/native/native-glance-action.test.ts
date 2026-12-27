/**
 * `onGlanceAction` of `@hatch/app/native` against a played shell
 * (`docs/glance.md`): in an engine started for one action, and in an App
 * that is open and hears of it by an event.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

async function start(params: Record<string, unknown>) {
  const calls: { name: string; args: unknown }[] = [];
  const listeners = new Map<string, (payload: unknown) => void>();
  vi.resetModules();
  vi.doMock('nsh', () => ({
    setTheme: () => undefined,
    host: {
      params,
      call: async (name: string, args: unknown) => {
        calls.push({ name, args });
        return { ok: true };
      },
      on: (name: string, listener: (payload: unknown) => void) => {
        listeners.set(name, listener);
        return () => listeners.delete(name);
      },
    },
  }));
  const { onGlanceAction } =
    await import('../../../../sdk-internal/app/src/native');
  return { onGlanceAction, calls, listeners };
}

const action = (requestId: string, source: object) => ({
  requestId,
  actionId: 'add-glass',
  source,
});

afterEach(() => {
  vi.doUnmock('nsh');
  vi.restoreAllMocks();
});

describe('onGlanceAction', () => {
  it('runs the action its engine was started for, then answers its capability', async () => {
    for (const [source, capability] of [
      [{ kind: 'widget', widgetId: 'water' }, 'widget'],
      [{ kind: 'activity', activityId: 'a1' }, 'live-activity'],
      [{ kind: 'menu-bar' }, 'menu-bar'],
    ] as const) {
      const glanceAction = action('r1', source);
      const { onGlanceAction, calls } = await start({
        surface: 'glance-action',
        glanceAction,
      });
      let finish = () => {};
      const handler = vi.fn<(action: object) => Promise<void>>(
        () => new Promise((resolve) => (finish = resolve)),
      );
      expect(onGlanceAction(handler)).toBe(true);
      // The entry finishes loading first: it may define what the handler uses.
      expect(handler).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(handler).toHaveBeenCalled());
      expect(handler).toHaveBeenCalledWith(glanceAction);
      expect(calls).toEqual([]);
      finish();
      await vi.waitFor(() =>
        expect(calls).toMatchObject([
          {
            name: `hatch.native.${capability}.actionDone`,
            args: { requestId: 'r1', ok: true },
          },
        ]),
      );
    }
  });

  it('runs actions in an App that is open, each with its own answer', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const params of [{}, { surface: 'app' }]) {
      const { onGlanceAction, calls, listeners } = await start(params);
      const handler = vi.fn<(action: { requestId: string }) => void>(
        ({ requestId }) => {
          if (requestId === 'r3') throw new Error('offline');
        },
      );
      expect(onGlanceAction(handler)).toBe(false);
      const send = listeners.get('hatch.glance-action');
      send?.(action('r2', { kind: 'menu-bar' }));
      send?.(action('r3', { kind: 'menu-bar' }));
      // Not one this SDK knows: nothing runs, and the shell's limit ends it.
      send?.(action('r4', { kind: 'watch' }));
      await vi.waitFor(() => expect(calls).toHaveLength(2));
      expect(calls.map(({ args }) => args)).toMatchObject([
        { requestId: 'r2', ok: true },
        { requestId: 'r3', ok: false },
      ]);
      expect(handler).toHaveBeenCalledTimes(2);
    }
  });

  it('does nothing in the engine of a Desk widget or a background task', async () => {
    for (const surface of ['widget:today', 'background-task']) {
      const { onGlanceAction, listeners } = await start({ surface });
      expect(onGlanceAction(() => undefined)).toBe(false);
      expect(listeners.has('hatch.glance-action')).toBe(false);
    }
  });
});
