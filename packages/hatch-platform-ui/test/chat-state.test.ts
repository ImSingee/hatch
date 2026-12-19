/**
 * A chat following its run over a real `Instance` and event stream: what
 * the NSH tests cannot show, since their stubs answer a request whole, is
 * a stream the instance holds open, as it does while a run waits.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Instance } from '../app/core/instance';
import { createChat } from '../app/screens/chat-state';
import type { Ctx } from '../app/screens/context';

const disposers = vi.hoisted(() => [] as (() => void)[]);

// Plain values in place of NSH's signals: each read sees the latest write.
vi.mock('nsh', () => {
  const signal = <T>(initial: T) => {
    let value = initial;
    const read = () => value;
    read.set = (next: T) => {
      value = next;
    };
    return read;
  };
  return {
    signal,
    computed: <T>(read: () => T) => read,
    effect: (run: () => void) => run(),
    batch: (run: () => void) => run(),
    untracked: <T>(read: () => T) => read(),
    cleanup: (run: () => void) => disposers.push(run),
  };
});
// The screens' copy is NSH's; a failure here is said by its code.
vi.mock('../app/screens/context', async () => ({
  ...(await import('../app/core/errors')),
  errorText: (error: unknown) => String(error),
  randomId: () => crypto.randomUUID(),
}));

const ORIGIN = 'https://hatch.example.test';

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
});

const sse = (packets: unknown[]) =>
  new TextEncoder().encode(
    packets.map((packet) => `data: ${JSON.stringify(packet)}\n\n`).join(''),
  );

/** A response whose events arrive (`later` ones when `release` says) and
 * whose body then stays open until the request is aborted, as a run that
 * waits sends only heartbeats. */
function held(
  signal: AbortSignal,
  packets: unknown[],
  later?: { packets: unknown[]; release: Promise<void> },
): Response {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(sse(packets));
        void later?.release.then(() => controller.enqueue(sse(later.packets)));
        signal.addEventListener('abort', () =>
          controller.error(new DOMException('Aborted', 'AbortError')),
        );
      },
    }),
    { headers: { 'content-type': 'text/event-stream' } },
  );
}

const ASKED = [
  { seq: 1, event: { type: 'assistant_start' } },
  {
    seq: 2,
    event: {
      type: 'ask',
      askId: 'a1',
      questions: [
        {
          id: 'q1',
          prompt: 'Which bed?',
          allowMultiple: false,
          options: [{ id: 'o1', label: 'North' }],
        },
      ],
    },
  },
];

function chatWith(
  stream: (after: number, signal: AbortSignal) => Response,
): ReturnType<typeof createChat> {
  const instance = new Instance({
    origin: ORIGIN,
    token: () => 't0k3n',
    fetch: async (input, init) => {
      const url = String(input);
      const signal = init?.signal as AbortSignal;
      const events = /\/runs\/r1\/events\?after=(\d+)$/.exec(url);
      if (events) return stream(Number(events[1]), signal);
      if (url.endsWith('/GetSession'))
        return Response.json({
          session: {
            id: 'c1',
            title: 'Seed swap',
            updatedAt: '2026-12-07T08:05:00.000Z',
            activity: 'needs_input',
            messages: [
              { role: 'user', content: [{ type: 'text', text: 'Plant it.' }] },
            ],
            activeRun: {
              id: 'r1',
              status: 'blocked',
              startedAt: '2026-12-07T08:05:00.000Z',
            },
            runs: [
              {
                id: 'r1',
                status: 'blocked',
                startedAt: '2026-12-07T08:05:00.000Z',
              },
            ],
          },
        });
      return Response.json({ code: 'not_found' }, { status: 404 });
    },
  });
  const ctx = {
    instance,
    token: () => 't0k3n',
    user: { id: 'u1', name: 'Avery Example', email: 'avery@example.test' },
  } as unknown as Ctx;
  return createChat(ctx, 'c1', () => undefined);
}

const reconnecting = (chat: ReturnType<typeof createChat>) =>
  chat.items().some((row) => row.key === 'notice/reconnecting');

describe('a chat following a run that waits', () => {
  it('stops saying it reconnects once the stream is back, with only heartbeats', async () => {
    const connects: number[] = [];
    const chat = chatWith((after, signal) => {
      connects.push(after);
      // The first connection breaks off after the question; the next one
      // stays open with nothing new.
      return after === 0
        ? new Response(sse(ASKED), {
            headers: { 'content-type': 'text/event-stream' },
          })
        : held(signal, []);
    });
    await vi.waitFor(() => expect(connects).toEqual([0, 2]), {
      timeout: 3000,
    });
    await vi.waitFor(() => expect(reconnecting(chat)).toBe(false));
    expect(chat.items().some((row) => row.kind === 'ask')).toBe(true);
  });

  it('says it reconnects while a replay from the start catches up', async () => {
    const connects: number[] = [];
    let release: () => void = () => undefined;
    const rest = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chat = chatWith((after, signal) => {
      connects.push(after);
      if (connects.length === 1)
        return new Response(sse(ASKED), {
          headers: { 'content-type': 'text/event-stream' },
        });
      // A gap: the run is replayed from its start, which sends its first
      // event, then the question when the test says.
      if (after === 2)
        return held(signal, [{ seq: 4, event: { type: 'assistant_start' } }]);
      return held(signal, ASKED.slice(0, 1), {
        packets: ASKED.slice(1),
        release: rest,
      });
    });
    await vi.waitFor(() => expect(connects).toEqual([0, 2, 0]), {
      timeout: 3000,
    });
    // Open, but not yet back to the question it showed.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(reconnecting(chat)).toBe(true);
    release();
    await vi.waitFor(() => expect(reconnecting(chat)).toBe(false));
    expect(chat.items().some((row) => row.kind === 'ask')).toBe(true);
  });
});
