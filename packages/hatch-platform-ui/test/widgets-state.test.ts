/**
 * The Desk's native widgets against a host whose answers the test holds:
 * a widget runs only while the Desk wants it, gets its
 * units and refreshes through the host, and its session ends when the Desk
 * stops wanting it, when it does not start in time and on sign-out. Events
 * that come before the answer naming their session still count.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DeskWidget } from '../app/core/desk';
import type { HostApps, HostWidgets } from '../app/host/api';
import type {
  AppsClosedEvent,
  AppsOpenRequest,
  AppsOpenResponse,
  WidgetRefreshableEvent,
  WidgetRefreshedEvent,
  WidgetStartedEvent,
  WidgetUnits,
} from '../app/host/contract';
import {
  WIDGET_REFRESH_TIMEOUT_MS,
  WIDGET_START_TIMEOUT_MS,
  createWidgets,
} from '../app/screens/widgets-state';
import type { WantedWidget } from '../app/screens/widgets-state';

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

const WEATHER: DeskWidget = {
  id: 'p1',
  appId: 'a1',
  appSlug: 'garden-weather',
  appName: 'Garden weather',
  widgetId: 'forecast',
  name: 'Forecast',
  runtime: 'native',
  runtimeNamed: true,
  defaultSize: { w: 4, h: 3 },
  supportedSizes: [],
};
const HARVEST: DeskWidget = {
  ...WEATHER,
  id: 'p2',
  appId: 'a2',
  appSlug: 'harvest-log',
  appName: 'Harvest log',
  widgetId: 'today',
};

function held<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};
/** Every chain of answers already given runs to its end. */
const drain = () => new Promise((done) => setTimeout(done, 0));

function wanted(
  ...entries: [DeskWidget, WidgetUnits][]
): Map<string, WantedWidget> {
  return new Map(
    entries.map(([widget, units]) => [
      widget.id,
      { widget, units, dashboardId: 'd1' },
    ]),
  );
}

/** A host that runs widgets; opens answer `s1`, `s2`… unless an answer
 * is held, and closes settle at once unless one is held. */
function widgetHost() {
  const opens: AppsOpenRequest[] = [];
  const closes: string[] = [];
  const unitPosts: [string, WidgetUnits][] = [];
  const refreshes: [string, string][] = [];
  const answers: Promise<AppsOpenResponse>[] = [];
  const closing: Promise<void>[] = [];
  let next = 0;
  const ignore = () => undefined;
  const listeners: {
    closed: (event: AppsClosedEvent) => void;
    started: (event: WidgetStartedEvent) => void;
    refreshable: (event: WidgetRefreshableEvent) => void;
    refreshed: (event: WidgetRefreshedEvent) => void;
  } = {
    closed: ignore,
    started: ignore,
    refreshable: ignore,
    refreshed: ignore,
  };
  const apps: HostApps = {
    open(request) {
      opens.push(request);
      return (
        answers.shift() ??
        Promise.resolve({
          sessionId: `s${++next}`,
          presentation: 'embedded',
        })
      );
    },
    openPage: null,
    attach: async () => true,
    close(sessionId) {
      closes.push(sessionId);
      return closing.shift() ?? Promise.resolve();
    },
    onClosed(listener) {
      listeners.closed = listener;
      return () => undefined;
    },
    onNavigate: () => () => undefined,
    onRoute: null,
    Surface: () => null,
  };
  const widgets: HostWidgets = {
    web: false,
    units(sessionId, units) {
      unitPosts.push([sessionId, units]);
    },
    refresh(sessionId, requestId) {
      refreshes.push([sessionId, requestId]);
    },
    onStarted(listener) {
      listeners.started = listener;
      return () => undefined;
    },
    onRefreshable(listener) {
      listeners.refreshable = listener;
      return () => undefined;
    },
    onRefreshed(listener) {
      listeners.refreshed = listener;
      return () => undefined;
    },
  };
  return {
    opens,
    closes,
    unitPosts,
    refreshes,
    answers,
    closing,
    listeners,
    state: createWidgets({ apps, widgets }),
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('Desk widgets', () => {
  it('runs a session per wanted placement, and stops those no longer wanted', async () => {
    const host = widgetHost();
    host.state.sync(
      wanted([WEATHER, { w: 4, h: 2 }], [HARVEST, { w: 2, h: 2 }]),
    );
    await settle();
    expect(host.opens).toEqual([
      {
        appId: 'a1',
        slug: 'garden-weather',
        name: 'Garden weather',
        runtime: 'native',
        surface: 'widget:forecast',
        route: '',
        widget: { instanceId: 'p1', units: { w: 4, h: 2 } },
      },
      expect.objectContaining({
        surface: 'widget:today',
        widget: { instanceId: 'p2', units: { w: 2, h: 2 } },
      }),
    ]);
    expect(host.state.view('p1')).toEqual({
      kind: 'running',
      sessionId: 's1',
      started: false,
    });
    // Off screen: every widget stops.
    host.state.sync(new Map());
    await settle();
    expect(host.closes.sort()).toEqual(['s1', 's2']);
    expect(host.state.view('p1')).toEqual({ kind: 'idle' });
  });

  it('opens a widget anew when it is of another runtime now', async () => {
    const host = widgetHost();
    const units = { w: 4, h: 2 };
    host.state.sync(wanted([WEATHER, units]));
    await settle();
    host.state.sync(wanted([{ ...WEATHER, runtime: 'web' }, units]));
    await drain();
    expect(host.closes).toEqual(['s1']);
    expect(host.opens.map(({ runtime }) => runtime)).toEqual(['native', 'web']);
    expect(host.state.view('p1')).toMatchObject({ sessionId: 's2' });

    // While the open is out: its answer is of the old runtime.
    const answer = held<AppsOpenResponse>();
    host.answers.push(answer.promise);
    host.state.sync(wanted([WEATHER, units]));
    await drain();
    host.state.sync(wanted([{ ...WEATHER, runtime: 'web' }, units]));
    answer.resolve({ sessionId: 's9', presentation: 'embedded' });
    await drain();
    expect(host.closes).toEqual(['s1', 's2', 's9']);
    expect(host.state.view('p1')).toMatchObject({ sessionId: 's3' });
  });

  it('tells the host the keys a running widget keeps since it opened', async () => {
    const host = widgetHost();
    const units = { w: 4, h: 2 };
    const at = (reserved?: readonly string[]) =>
      wanted([{ ...WEATHER, reserved }, units]);
    const told = () => host.opens.map(({ reserved }) => reserved);
    // They change while the open is out.
    const answer = held<AppsOpenResponse>();
    host.answers.push(answer.promise);
    host.state.sync(at());
    await settle();
    host.state.sync(at(['mod+k']));
    const same = { sessionId: 's9', presentation: 'embedded' } as const;
    host.answers.push(Promise.resolve(same));
    answer.resolve(same);
    await drain();
    expect(told()).toEqual([undefined, ['mod+k']]);
    // Once each, and while it runs.
    host.state.sync(at(['mod+k']));
    host.answers.push(Promise.resolve(same));
    host.state.sync(at());
    await drain();
    expect(told()).toEqual([undefined, ['mod+k'], undefined]);
    expect(host.closes).toEqual([]);

    // What did not reach the host is told again.
    host.answers.push(Promise.reject(new Error('Offline.')));
    host.state.sync(at(['mod+p']));
    await drain();
    host.answers.push(Promise.resolve(same));
    host.state.sync(at(['mod+p']));
    await drain();
    expect(told().slice(3)).toEqual([['mod+p'], ['mod+p']]);

    // It ended as the host was told: the one it started instead is nobody's.
    host.answers.push(
      Promise.resolve({ sessionId: 's10', presentation: 'embedded' }),
    );
    host.state.sync(at(['mod+j']));
    await drain();
    expect(host.closes).toEqual(['s10']);
    expect(host.state.view('p1')).toMatchObject({ sessionId: 's9' });
  });

  it('closes the session an open the Desk no longer wants answers with', async () => {
    const host = widgetHost();
    const answer = held<AppsOpenResponse>();
    host.answers.push(answer.promise);
    host.state.sync(wanted([WEATHER, { w: 4, h: 2 }]));
    await settle();
    host.state.sync(new Map());
    answer.resolve({ sessionId: 's9', presentation: 'embedded' });
    await settle();
    expect(host.closes).toEqual(['s9']);
    expect(host.state.view('p1')).toEqual({ kind: 'idle' });
  });

  it('opens a widget again only after the session a stale answer named is closed', async () => {
    const host = widgetHost();
    const answer = held<AppsOpenResponse>();
    const close = held<void>();
    host.answers.push(answer.promise);
    host.closing.push(close.promise);
    host.state.sync(wanted([WEATHER, { w: 4, h: 2 }]));
    await settle();
    host.state.sync(new Map());
    host.state.sync(wanted([WEATHER, { w: 4, h: 2 }]));
    answer.resolve({ sessionId: 's9', presentation: 'embedded' });
    await drain();
    expect(host.closes).toEqual(['s9']);
    // The host may hand back a session that close would end.
    expect(host.opens).toHaveLength(1);
    close.resolve();
    await drain();
    expect(host.opens).toHaveLength(2);
  });

  it('keeps what a widget said before the answer that named its session', async () => {
    const host = widgetHost();
    const answer = held<AppsOpenResponse>();
    host.answers.push(answer.promise);
    host.state.sync(wanted([WEATHER, { w: 4, h: 2 }]));
    await settle();
    host.listeners.started({ sessionId: 's7' });
    host.listeners.refreshable({ sessionId: 's7', supported: true });
    answer.resolve({ sessionId: 's7', presentation: 'embedded' });
    await settle();
    expect(host.state.view('p1')).toEqual({
      kind: 'running',
      sessionId: 's7',
      started: true,
    });
    expect(host.state.refreshState('p1')).toEqual({
      supported: true,
      busy: false,
    });
  });

  it('ends a widget the host ended before its answer came', async () => {
    const host = widgetHost();
    const answer = held<AppsOpenResponse>();
    host.answers.push(answer.promise);
    host.state.sync(wanted([WEATHER, { w: 4, h: 2 }]));
    await settle();
    host.listeners.closed({ sessionId: 's7', reason: 'crashed' });
    answer.resolve({ sessionId: 's7', presentation: 'embedded' });
    await settle();
    expect(host.state.view('p1')).toEqual({ kind: 'ended', reason: 'crashed' });
    // It waits for the user, then runs again.
    host.state.sync(wanted([WEATHER, { w: 4, h: 2 }]));
    await settle();
    expect(host.opens).toHaveLength(1);
    host.state.retry('p1');
    await settle();
    expect(host.opens).toHaveLength(2);
    expect(host.state.view('p1')).toMatchObject({ kind: 'running' });
  });

  it('stops a widget that does not start in time', async () => {
    vi.useFakeTimers();
    const host = widgetHost();
    host.state.sync(wanted([WEATHER, { w: 4, h: 2 }]));
    await settle();
    await vi.advanceTimersByTimeAsync(WIDGET_START_TIMEOUT_MS);
    expect(host.state.view('p1')).toEqual({
      kind: 'failed',
      code: 'start_timeout',
    });
    expect(host.closes).toEqual(['s1']);
    // One that starts in time keeps running.
    host.state.retry('p1');
    await settle();
    host.listeners.started({ sessionId: 's2' });
    await vi.advanceTimersByTimeAsync(WIDGET_START_TIMEOUT_MS);
    expect(host.state.view('p1')).toEqual({
      kind: 'running',
      sessionId: 's2',
      started: true,
    });
  });

  it('does not run a widget the host would show elsewhere', async () => {
    const host = widgetHost();
    host.answers.push(
      Promise.resolve({ sessionId: 's5', presentation: 'external' }),
    );
    host.state.sync(wanted([WEATHER, { w: 4, h: 2 }]));
    await settle();
    expect(host.closes).toEqual(['s5']);
    expect(host.state.view('p1')).toEqual({
      kind: 'failed',
      code: 'unsupported_runtime',
    });
  });

  it('gives a running widget its new units once', async () => {
    const host = widgetHost();
    host.state.sync(wanted([WEATHER, { w: 4, h: 2 }]));
    await settle();
    host.state.sync(wanted([WEATHER, { w: 4, h: 2 }]));
    host.state.sync(wanted([WEATHER, { w: 2, h: 3 }]));
    host.state.sync(wanted([WEATHER, { w: 2, h: 3 }]));
    expect(host.unitPosts).toEqual([['s1', { w: 2, h: 3 }]]);
  });

  it('refreshes started widgets that refresh, one refresh at a time', async () => {
    vi.useFakeTimers();
    const host = widgetHost();
    host.state.sync(
      wanted([WEATHER, { w: 4, h: 2 }], [HARVEST, { w: 2, h: 2 }]),
    );
    await settle();
    host.listeners.started({ sessionId: 's1' });
    host.listeners.refreshable({ sessionId: 's1', supported: true });
    // Started, but it said nothing of refreshing.
    host.listeners.started({ sessionId: 's2' });
    host.state.refresh();
    host.state.refresh();
    expect(host.refreshes).toEqual([['s1', 'r1']]);
    expect(host.state.refreshState('p1')).toEqual({
      supported: true,
      busy: true,
    });
    // Another request's answer changes nothing.
    host.listeners.refreshed({ sessionId: 's1', requestId: 'r0', ok: true });
    expect(host.state.refreshState('p1').busy).toBe(true);
    host.listeners.refreshed({ sessionId: 's1', requestId: 'r1', ok: true });
    expect(host.state.refreshState('p1').busy).toBe(false);
    // An answer that never comes stops being waited for.
    host.state.refresh('p1');
    await vi.advanceTimersByTimeAsync(WIDGET_REFRESH_TIMEOUT_MS);
    expect(host.state.refreshState('p1').busy).toBe(false);
  });

  it('ends every widget at once on sign-out, and opens none after', async () => {
    const host = widgetHost();
    const answer = held<AppsOpenResponse>();
    host.state.sync(wanted([WEATHER, { w: 4, h: 2 }]));
    await settle();
    host.answers.push(answer.promise);
    host.state.sync(
      wanted([WEATHER, { w: 4, h: 2 }], [HARVEST, { w: 2, h: 2 }]),
    );
    await settle();
    host.state.dispose();
    expect(host.closes).toEqual(['s1']);
    answer.resolve({ sessionId: 's2', presentation: 'embedded' });
    await settle();
    expect(host.closes).toEqual(['s1', 's2']);
    host.state.sync(wanted([WEATHER, { w: 4, h: 2 }]));
    await settle();
    expect(host.opens).toHaveLength(2);
  });

  it('runs no widget where the host cannot show one', () => {
    const state = createWidgets({ apps: null, widgets: null });
    state.sync(wanted([WEATHER, { w: 4, h: 2 }]));
    expect(state.supported).toBe(false);
    expect(state.view('p1')).toEqual({ kind: 'idle' });
  });
});
