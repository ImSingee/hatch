/**
 * How the instance client ends requests: a deadline and a cancel hold until
 * the answer is read, a run whose answer broke off is never sent blindly
 * again, a deleted run's stream is told apart from a broken connection, and
 * a disposed client sends nothing more.
 */
import { describe, expect, it } from 'vitest';
import { Instance } from '../app/core/instance';
import { keptOnceFound } from '../app/core/promises';

const ORIGIN = 'https://hatch.example.test';

/** A response whose headers arrive and whose body then never ends, or
 * breaks off when `fail` says so. Like a real transport, aborting the
 * request ends the body read too. */
function stalled(
  signal: AbortSignal,
  init: ResponseInit,
  fail?: Promise<void>,
): Response {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        void fail?.then(() => controller.error(new TypeError('reset')));
        signal.addEventListener('abort', () =>
          controller.error(new DOMException('Aborted', 'AbortError')),
        );
      },
    }),
    init,
  );
}

function instance(
  answer: (signal: AbortSignal) => Response,
  options: { token?: () => string } = {},
) {
  const seen: { url: string; authorization: string | null }[] = [];
  const client = new Instance({
    origin: ORIGIN,
    token: options.token ?? (() => 't0k3n'),
    fetch: async (input, init) => {
      seen.push({
        url: String(input),
        authorization: new Headers(init?.headers).get('authorization'),
      });
      return answer(init?.signal as AbortSignal);
    },
  });
  return { client, seen };
}

describe('instance requests', () => {
  it('cancels a call whose answer stalls after the headers', async () => {
    const { client } = instance((signal) => stalled(signal, { status: 200 }));
    const cancel = new AbortController();
    const listing = client.listSessions({ limit: 30 }, cancel.signal);
    setTimeout(() => cancel.abort(), 10);
    await expect(listing).rejects.toMatchObject({ code: 'cancelled' });
  });

  it('treats a run whose answer broke off as possibly started', async () => {
    let reset: () => void = () => undefined;
    const broken = new Promise<void>((resolve) => {
      reset = resolve;
    });
    const { client } = instance((signal) =>
      stalled(
        signal,
        { status: 200, headers: { 'content-type': 'application/json' } },
        broken,
      ),
    );
    const sending = client.createRun('c1', {
      providerId: 'p1',
      modelId: 'm1',
      text: 'Plan the garden.',
      attachmentIds: [],
      clientMessageId: 'msg1',
    });
    reset();
    await expect(sending).rejects.toMatchObject({ code: 'ambiguous_run' });
  });

  it('tells a deleted run from a broken stream', async () => {
    const { client } = instance(
      () =>
        new Response(JSON.stringify({ code: 'not_found' }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        }),
    );
    await expect(
      client.streamRun('r1', { onEvent: () => undefined }),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('ends what is in flight and sends nothing once disposed', async () => {
    const { client, seen } = instance((signal) =>
      stalled(signal, { status: 200 }),
    );
    const listing = client.listSessions({ limit: 30 });
    await Promise.resolve();
    client.dispose();
    await expect(listing).rejects.toMatchObject({ code: 'cancelled' });
    await expect(client.session('c1')).rejects.toMatchObject({
      code: 'cancelled',
    });
    expect(seen).toHaveLength(1);
  });
});

describe('the default model', () => {
  it('looks again until the instance has one, then keeps it', async () => {
    const answers = [null, { providerId: 'p1', modelId: 'm1' }];
    let looks = 0;
    const model = keptOnceFound(async () => answers[looks++] ?? null);
    expect(await model()).toBeNull();
    const [first, second] = await Promise.all([model(), model()]);
    expect(first).toEqual({ providerId: 'p1', modelId: 'm1' });
    expect(second).toBe(first);
    expect(await model()).toBe(first);
    expect(looks).toBe(2);
  });
});
