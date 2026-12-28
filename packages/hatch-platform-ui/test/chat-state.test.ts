/**
 * A chat following its run over a real `Instance` and event stream: what
 * the NSH tests cannot show, since their stubs answer a request whole, is
 * a stream the instance holds open, as it does while a run waits. And the
 * files of its next message while they are still being read.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Instance } from '../app/core/instance';
import type { HandedFile, LocalFile } from '../app/host/api';
import { createChat } from '../app/screens/chat-state';
import { ready } from '../app/screens/uploads-state';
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

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
  });
});

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
  vi.useRealTimers();
});

/** Lets every answer and timer due in the next `ms` run. */
const pass = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

const sse = (packets: unknown[]) =>
  new TextEncoder().encode(
    packets.map((packet) => `data: ${JSON.stringify(packet)}\n\n`).join(''),
  );

/** One connection to the run's events, held open until the test ends it
 * (`end`) or the chat aborts it, as a run that waits sends only
 * heartbeats. */
type Connection = {
  after: number;
  push: (...packets: unknown[]) => void;
  end: () => void;
};

/** A chat whose run `r1` the test streams, each connection in `connects`
 * as it opens; after `refuse`, the run is one this user can no longer
 * see. */
function chatWith() {
  const connects: Connection[] = [];
  let refused = false;
  const instance = new Instance({
    origin: ORIGIN,
    token: () => 't0k3n',
    fetch: async (input, init) => {
      const url = String(input);
      const signal = init?.signal as AbortSignal;
      const events = /\/runs\/r1\/events\?after=(\d+)$/.exec(url);
      if (events) {
        if (refused)
          return Response.json({ code: 'not_found' }, { status: 404 });
        let controller!: ReadableStreamDefaultController<Uint8Array>;
        const body = new ReadableStream<Uint8Array>({
          start(started) {
            controller = started;
            signal.addEventListener('abort', () =>
              started.error(new DOMException('Aborted', 'AbortError')),
            );
          },
        });
        connects.push({
          after: Number(events[1]),
          push: (...packets) => controller.enqueue(sse(packets)),
          end: () => controller.close(),
        });
        return new Response(body, {
          headers: { 'content-type': 'text/event-stream' },
        });
      }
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
  const chat = createChat(ctx, 'c1', () => undefined);
  return {
    chat,
    connects,
    refuse: () => {
      refused = true;
    },
  };
}

type Chat = ReturnType<typeof chatWith>['chat'];

const reconnecting = (chat: Chat) =>
  chat.items().some((row) => row.key === 'notice/reconnecting');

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

// Invented values: never a real secret.
const ENV_ASKED = [
  { seq: 1, event: { type: 'assistant_start' } },
  {
    seq: 2,
    event: {
      type: 'env_request',
      requestId: 'e1',
      reason: 'Deploying needs the seed vendor key.',
      variables: [{ key: 'SEED_API_KEY', description: '', secret: true }],
    },
  },
];

/** Types a value for the run's request, as its form does. */
function type(chat: Chat) {
  chat.setEnvDraft({ runId: 'r1', requestId: 'e1' }, (draft) => ({
    ...draft,
    values: { ...draft.values, SEED_API_KEY: 'sk-test-invented' },
  }));
}

const typed = (chat: Chat) => chat.envDrafts().e1?.values.SEED_API_KEY ?? null;

describe('a chat following a run that waits', () => {
  it('keeps the rows an event does not change as the same objects', async () => {
    const { chat, connects } = chatWith();
    await pass();
    connects[0].push(
      { seq: 1, event: { type: 'assistant_start' } },
      { seq: 2, event: { type: 'text', delta: 'Looking' } },
    );
    await pass();
    const before = chat.items();
    connects[0].push({ seq: 3, event: { type: 'text', delta: ' at it.' } });
    await pass();
    const after = chat.items();
    expect(before.map((row) => row.kind)).toEqual(['user', 'work', 'agent']);
    // What is drawn from the same object stays, with what is selected in it.
    expect(after.map((row, index) => row === before[index])).toEqual([
      true,
      true,
      false,
    ]);
    expect(after[2]).toMatchObject({ text: 'Looking at it.' });
  });

  it('stops saying it reconnects once the stream is back, with only heartbeats', async () => {
    const { chat, connects } = chatWith();
    await pass();
    // The first connection breaks off after the question; the next one
    // stays open with nothing new.
    connects[0].push(...ASKED);
    connects[0].end();
    await pass();
    expect(reconnecting(chat)).toBe(true);
    await pass(1000);
    expect(connects.map((connect) => connect.after)).toEqual([0, 2]);
    expect(reconnecting(chat)).toBe(false);
    expect(chat.items().some((row) => row.kind === 'ask')).toBe(true);
  });

  it('says it reconnects while a replay from the start catches up', async () => {
    const { chat, connects } = chatWith();
    await pass();
    connects[0].push(...ASKED);
    // A gap: the run is replayed from its start.
    connects[0].push({ seq: 4, event: { type: 'assistant_start' } });
    await pass(1000);
    expect(connects.map((connect) => connect.after)).toEqual([0, 0]);
    connects[1].push(ASKED[0]);
    await pass();
    // Open, but not yet back to the question it showed.
    expect(reconnecting(chat)).toBe(true);
    connects[1].push(ASKED[1]);
    await pass();
    expect(reconnecting(chat)).toBe(false);
    expect(chat.items().some((row) => row.kind === 'ask')).toBe(true);
  });
});

describe('environment values typed for a run', () => {
  it('are forgotten once the run takes them', async () => {
    const { chat, connects } = chatWith();
    await pass();
    connects[0].push(...ENV_ASKED);
    await pass();
    type(chat);
    expect(typed(chat)).toBe('sk-test-invented');
    // Given from another device.
    connects[0].push({
      seq: 3,
      event: {
        type: 'env_stored',
        requestId: 'e1',
        variables: [{ key: 'SEED_API_KEY', secret: true }],
      },
    });
    await pass();
    expect(chat.envDrafts()).toEqual({});
  });

  it('are forgotten once the run ends', async () => {
    const { chat, connects } = chatWith();
    await pass();
    connects[0].push(...ENV_ASKED);
    await pass();
    type(chat);
    connects[0].push({ seq: 3, event: { type: 'cancelled' } });
    await pass();
    expect(chat.envDrafts()).toEqual({});
  });

  it('stay while the stream replays the run from its start', async () => {
    const { chat, connects } = chatWith();
    await pass();
    connects[0].push(...ENV_ASKED);
    await pass();
    type(chat);
    // The instance cannot read the run once; it still waits, so the chat
    // follows it again from its start.
    connects[0].push({ seq: 3, event: { type: 'error', message: 'Busy.' } });
    await pass(1000);
    expect(connects.map((connect) => connect.after)).toEqual([0, 0]);
    connects[1].push(ENV_ASKED[0]);
    await pass();
    expect(typed(chat)).toBe('sk-test-invented');
    connects[1].push(ENV_ASKED[1]);
    await pass();
    expect(typed(chat)).toBe('sk-test-invented');
  });

  it('are not kept for a run this user can no longer see', async () => {
    const { chat, connects, refuse } = chatWith();
    await pass();
    connects[0].push(...ENV_ASKED);
    connects[0].end();
    refuse();
    await pass(1000);
    // The request is still shown until the chat is read again; what is
    // typed there now is kept nowhere.
    type(chat);
    expect(chat.envDrafts()).toEqual({});
  });
});

describe('files pasted or dropped on a chat', () => {
  const later = <T>() => {
    let give!: (value: T) => void;
    const promise = new Promise<T>((resolve) => (give = resolve));
    return { promise, give };
  };
  const file = (name: string, more: Partial<LocalFile> = {}): LocalFile => ({
    name,
    type: 'text/plain',
    size: 4,
    image: false,
    photo: false,
    stream: () => new Blob(['seed']).stream(),
    ...more,
  });
  const handed = (found: LocalFile | Promise<LocalFile>, name = 'a') =>
    ({ name, image: false, look: async () => found }) satisfies HandedFile;
  /** The names of what is uploaded. */
  const uploaded = () => {
    const names: string[] = [];
    vi.spyOn(Instance.prototype, 'uploadAttachment').mockImplementation(
      async (_session, id, { name }) => {
        names.push(name);
        return { id, name } as never;
      },
    );
    return names;
  };
  afterEach(() => vi.restoreAllMocks());

  it('hold the message back from the start, until each is ready', async () => {
    const { chat } = chatWith();
    const found = later<LocalFile>();
    const scaled = later<Blob>();
    void chat.attachHanded([handed(found.promise, 'leaf.png')]);
    const shown = () =>
      chat.uploads().map(({ name, failed }) => [name, failed]);
    // In the same turn: a Return right after the paste finds it.
    expect(shown()).toEqual([['leaf.png', null]]);
    expect(chat.uploads().some(ready)).toBe(false);
    found.give(
      file('leaf.png', {
        type: 'image/jpeg',
        photo: true,
        stream: null,
        prepare: () => scaled.promise,
      }),
    );
    await pass();
    expect(shown()).toEqual([['leaf.png', null]]);
    expect(chat.uploads().some(ready)).toBe(false);
    scaled.give(new Blob(['small'], { type: 'image/png' }));
    await vi.waitFor(() => expect(chat.uploads().every(ready)).toBe(true));
    expect(chat.uploads()[0]).toMatchObject({
      size: 5,
      inline: { data: btoa('small'), mimeType: 'image/png' },
    });
  });

  it('are dropped when removed or when the chat closes, however late they come', async () => {
    const names = uploaded();
    const { chat } = chatWith();
    const [removed, closed] = [later<LocalFile>(), later<LocalFile>()];
    let signal: AbortSignal | undefined;
    const photo = file('leaf.png', {
      type: 'image/png',
      photo: true,
      stream: null,
      prepare: (given) => {
        signal = given;
        return new Promise(() => undefined);
      },
    });
    void chat.attachHanded([
      handed(photo),
      handed(removed.promise),
      handed(closed.promise),
    ]);
    await pass();
    const [first, second] = chat.uploads();
    expect(signal?.aborted).toBe(false);
    chat.removeUpload(first.id);
    expect(signal?.aborted).toBe(true);
    chat.removeUpload(second.id);
    removed.give(file('removed.txt'));
    await pass();
    expect(chat.uploads().length).toBe(1);
    for (const dispose of disposers.splice(0)) dispose();
    // A photo is read into the message, a file uploaded.
    const read = vi.fn<() => ReadableStream<Uint8Array>>(() =>
      new Blob(['seed']).stream(),
    );
    const late = { type: 'image/png', photo: true, stream: read };
    closed.give(file('closed.png', late));
    await pass();
    // From a picker that showed as the chat closed.
    await chat.attachPicked(
      'Photos',
      true,
      Promise.resolve([file('picked.png', late), file('picked.txt')]),
    );
    await pass();
    expect(read).not.toHaveBeenCalled();
    expect(names).toEqual([]);
  });

  it('hold the message while a picker still prepares them, until it ends or they are removed', async () => {
    const names = uploaded();
    const { chat } = chatWith();
    const shown = () => chat.uploads().map(({ name }) => name);
    const pick = () => {
      const picking = later<LocalFile[]>();
      return {
        ...picking,
        done: chat.attachPicked('Files', false, picking.promise),
      };
    };
    const taken = pick();
    expect(shown()).toEqual(['Files']);
    expect(chat.uploads().some(ready)).toBe(false);
    taken.give([file('beds.txt'), file('seeds.txt')]);
    await taken.done;
    expect(shown()).toEqual(['beds.txt', 'seeds.txt']);
    const cancelled = pick();
    cancelled.give([]);
    await cancelled.done;
    expect(shown()).toEqual(['beds.txt', 'seeds.txt']);
    const failed = chat.attachPicked('Files', false, Promise.reject('no'));
    await expect(failed).rejects.toBe('no');
    expect(shown()).toEqual(['beds.txt', 'seeds.txt']);
    const removed = pick();
    chat.removeUpload(chat.uploads()[2].id);
    removed.give([file('late.txt')]);
    await removed.done;
    await pass();
    expect(names).toEqual(['beds.txt', 'seeds.txt']);
  });

  it('take the places of the message in order, and only those that can go', async () => {
    const names = uploaded();
    const { chat } = chatWith();
    await chat.attachHanded([
      handed(file('folder', { problem: 'folder', stream: null })),
      ...Array.from({ length: 7 }, (_, index) => handed(file(`${index}`))),
    ]);
    await pass();
    expect(names).toEqual(['0', '1', '2', '3', '4', '5']);
    expect(chat.uploads().map(({ failed }) => failed)).toEqual([
      'folder',
      ...Array.from({ length: 6 }, () => null),
      'limit',
    ]);
  });
});
