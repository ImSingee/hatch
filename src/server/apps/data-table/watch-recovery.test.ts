/**
 * A Data Table watch recovers by itself from what a phone or a sleeping
 * computer does to its connections, and bothers the App only with a failure
 * that lasts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDataClient,
  DataRequestError,
  type DataLifecycle,
  type DataTransport,
} from '../../../../sdk-internal/app/src/data';

/** An App's watch over a network the test takes down and brings back. */
function watching() {
  const streams: {
    drop: (error?: Error) => void;
    signal: AbortSignal;
  }[] = [];
  const net = { down: null as Error | null, hangs: false, queries: 0 };
  let hidden = false;
  let notify: Parameters<DataLifecycle['subscribe']>[0] = () => {};
  const transport: DataTransport = {
    async post<T>(): Promise<T> {
      net.queries += 1;
      if (net.hangs) return new Promise<T>(() => {});
      if (net.down) throw net.down;
      return { items: [], cursor: null, revision: net.queries } as T;
    },
    changes(_table, _since, signal) {
      if (net.down) return Promise.reject(net.down);
      return new Promise<void>((_resolve, reject) => {
        streams.push({
          signal,
          drop: (error = new TypeError('terminated')) => reject(error),
        });
      });
    },
    lifecycle: {
      hidden: () => hidden,
      subscribe(listener) {
        notify = listener;
        return () => {
          notify = () => {};
        };
      },
    },
  };
  /** What the App shows: its rows, or an error in their place. */
  const seen: ('data' | 'error')[] = [];
  const stop = createDataClient({
    transport,
    cacheNamespace: JSON.stringify(['watch-recovery']),
  }).watch(
    { table: 'notes' } as never,
    () => seen.push('data'),
    () => seen.push('error'),
  );
  return {
    net,
    streams,
    seen,
    stop,
    hide() {
      hidden = true;
      notify('hidden');
    },
    show() {
      hidden = false;
      notify('shown');
    },
    online: () => notify('online'),
  };
}

const after = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('Data Table watch recovery', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('reads the data again after a dropped stream, and says nothing of it', async () => {
    const app = watching();
    await after(0);
    app.streams[0].drop();
    await after(2_000);
    expect(app.seen).toEqual(['data', 'data']);
    expect(app.streams).toHaveLength(2);
    app.stop();
  });

  it('reports a lasting outage once, and ends it with fresh data', async () => {
    const app = watching();
    await after(0);
    app.net.down = new TypeError('fetch failed');
    app.streams[0].drop();
    await after(120_000);
    expect(app.seen).toEqual(['data', 'error']);
    app.net.down = null;
    await after(15_000);
    expect(app.seen).toEqual(['data', 'error', 'data']);
    app.stop();
  });

  it('recovers at once when the App comes back to the front', async () => {
    const app = watching();
    await after(0);
    app.hide();
    app.net.down = new TypeError('fetch failed');
    app.streams[0].drop();
    await after(600_000);
    expect(app.seen).toEqual(['data']);
    app.net.down = null;
    app.show();
    await after(0);
    expect(app.seen).toEqual(['data', 'data']);

    // The stream looks open but nothing will ever come over it.
    app.hide();
    await after(60_000);
    app.show();
    await after(0);
    expect(app.streams[1].signal.aborted).toBe(true);
    expect(app.seen).toEqual(['data', 'data', 'data']);
    app.stop();
  });

  it('gives up a query that hangs', async () => {
    const app = watching();
    await after(0);
    app.net.hangs = true;
    app.streams[0].drop();
    await after(2_000);
    app.net.hangs = false;
    await after(40_000);
    expect(app.seen).toEqual(['data', 'error', 'data']);

    app.net.hangs = true;
    app.streams[1].drop();
    await after(2_000);
    app.net.hangs = false;
    app.online();
    await after(0);
    expect(app.seen).toEqual(['data', 'error', 'data', 'data']);
    app.stop();
  });

  it('outlives a refusal that ends, such as a session that expired', async () => {
    const app = watching();
    await after(0);
    app.net.down = new DataRequestError('Unauthorized', 401);
    app.streams[0].drop();
    await after(5_000);
    expect(app.seen).toEqual(['data', 'error']);
    app.net.down = null;
    await after(60_000);
    expect(app.seen).toEqual(['data', 'error', 'data']);
    app.stop();
  });

  it('ends when the Data Tables are others now, which no retry mends', async () => {
    const app = watching();
    await after(0);
    app.net.down = new DataRequestError('Stale', 409);
    app.streams[0].drop();
    await after(5_000);
    const { queries } = app.net;
    await after(600_000);
    app.online();
    await after(0);
    expect(app.net.queries).toBe(queries);
    expect(app.seen).toEqual(['data', 'error']);
  });
});
