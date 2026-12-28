/**
 * How the instance client ends requests: a deadline and a cancel hold until
 * the answer is read, a run whose answer broke off is never sent blindly
 * again, a deleted run's stream is told apart from a broken connection, a
 * refused token is the one the request carried, a model the instance no
 * longer offers is named, and a disposed client sends nothing more.
 */
import { describe, expect, it, vi } from 'vitest';
import { Instance, uploadDeadlineMs } from '../app/core/instance';
import {
  inFlight,
  newestAnswers,
  oneAtATime,
  sharedWhileRunning,
} from '../app/core/promises';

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
  answer: (signal: AbortSignal) => Response | Promise<Response>,
  options: {
    token?: () => string | null;
    onUnauthenticated?: (token: string | null) => void;
  } = {},
) {
  const seen: {
    url: string;
    authorization: string | null;
    redirect?: RequestRedirect;
    credentials?: RequestCredentials;
  }[] = [];
  const client = new Instance({
    origin: ORIGIN,
    token: options.token ?? (() => 't0k3n'),
    onUnauthenticated: options.onUnauthenticated,
    fetch: async (input, init) => {
      seen.push({
        url: String(input),
        authorization: new Headers(init?.headers).get('authorization'),
        redirect: init?.redirect,
        credentials: init?.credentials,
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
      mentions: [],
      attachmentIds: [],
      images: [],
      clientMessageId: 'msg1',
    });
    reset();
    await expect(sending).rejects.toMatchObject({ code: 'ambiguous_run' });
  });

  it('sends a file whole from a page, where a request cannot stream', async () => {
    let body: unknown;
    const client = new Instance({
      origin: ORIGIN,
      token: () => null,
      wholeUploads: true,
      fetch: async (_input, init) => {
        body = init?.body;
        return Response.json({ attachment: { id: 'f1', name: 'notes.txt' } });
      },
    });
    await client.uploadAttachment('c1', 'a1', {
      name: 'notes.txt',
      type: 'text/plain',
      size: 4,
      stream: () =>
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array([104, 105]));
            controller.enqueue(new Uint8Array([33, 10]));
            controller.close();
          },
        }),
    });
    expect(body).toBeInstanceOf(Blob);
    expect(await (body as Blob).text()).toBe('hi!\n');
  });

  it('stops reading such a file once its upload is stopped or late', async () => {
    vi.useFakeTimers();
    try {
      const sent = vi.fn<() => void>();
      const upload = (stop?: AbortSignal) => {
        const client = new Instance({
          origin: ORIGIN,
          token: () => null,
          wholeUploads: true,
          fetch: async (_input, init) => {
            init?.signal?.throwIfAborted();
            sent();
            return Response.json({ attachment: { id: 'f1', name: 'a' } });
          },
        });
        const cancel = vi.fn<() => void>();
        const outcome = client
          .uploadAttachment(
            'c1',
            'a1',
            {
              name: 'notes.txt',
              type: 'text/plain',
              size: 4,
              // As a file on a drive that does not answer.
              stream: () =>
                new ReadableStream<Uint8Array>({
                  start: (controller) =>
                    controller.enqueue(new Uint8Array([104, 105])),
                  cancel,
                }),
            },
            undefined,
            stop,
          )
          .catch((error: unknown) => error);
        return { client, cancel, outcome };
      };
      const stop = new AbortController();
      const removed = upload(stop.signal);
      const left = upload();
      const late = upload();
      await vi.advanceTimersByTimeAsync(10);
      stop.abort();
      left.client.dispose();
      expect(await removed.outcome).toMatchObject({ code: 'cancelled' });
      expect(await left.outcome).toMatchObject({ code: 'cancelled' });
      expect(late.cancel).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(uploadDeadlineMs(4));
      expect(await late.outcome).toMatchObject({ code: 'network' });
      for (const { cancel } of [removed, left, late])
        expect(cancel).toHaveBeenCalledOnce();
      expect(sent).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  }, 5_000);

  it('gives up a stalled upload, as a failure, after the time its size takes', async () => {
    vi.useFakeTimers();
    try {
      const { client } = instance((signal) =>
        stalled(signal, {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
      // The runtime may read a whole file as one chunk, so reads say nothing
      // of how far the transport got: a large file gets longer.
      const upload = (size: number) =>
        client
          .uploadAttachment('c1', `a${size}`, {
            name: 'notes.txt',
            type: 'text/plain',
            size,
            stream: () =>
              new ReadableStream<Uint8Array>({
                start(controller) {
                  controller.enqueue(new Uint8Array([104, 105]));
                  controller.close();
                },
              }),
          })
          .then(
            () => 'stored',
            (error: unknown) => error,
          );
      const small = upload(2);
      const large = upload(20 * 1024 * 1024);
      let largeOutcome: unknown = 'pending';
      void large.then((outcome) => {
        largeOutcome = outcome;
      });
      await vi.advanceTimersByTimeAsync(60_001);
      expect(await small).toMatchObject({ code: 'network' });
      expect(largeOutcome).toBe('pending');
      await vi.advanceTimersByTimeAsync(uploadDeadlineMs(20 * 1024 * 1024));
      expect(await large).toMatchObject({ code: 'network' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('never takes the token through a redirect', async () => {
    const redirect = instance(
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://elsewhere.example.test/' },
        }),
    );
    await expect(
      redirect.client.listSessions({ limit: 30 }),
    ).rejects.toMatchObject({
      code: 'redirect_blocked',
    });
    expect(redirect.seen[0]).toMatchObject({
      redirect: 'error',
      credentials: 'omit',
    });
    // A runtime that followed the redirect anyway.
    const followed = instance(async () => {
      const response = new Response('{}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
      Object.defineProperty(response, 'url', {
        value: 'https://elsewhere.example.test/api/rpc',
      });
      return response;
    });
    await expect(
      followed.client.listSessions({ limit: 30 }),
    ).rejects.toMatchObject({
      code: 'redirect_blocked',
    });
    // An answer from the instance itself goes through.
    const same = instance(async () => {
      const response = new Response('{"sessions":[]}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
      Object.defineProperty(response, 'url', {
        value: `${ORIGIN}/api/rpc/hatch.platform.v1.AgentService/ListSessions`,
      });
      return response;
    });
    await expect(
      same.client.listSessions({ limit: 30 }),
    ).resolves.toMatchObject({ sessions: [] });
  });

  it('reports the token the refused request carried', async () => {
    let token = 'old';
    const refused: (string | null)[] = [];
    const { client, seen } = instance(
      async () => {
        // The host replaces the token while the request is out.
        token = 'new';
        return new Response(JSON.stringify({ code: 'unauthenticated' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        });
      },
      { token: () => token, onUnauthenticated: (old) => refused.push(old) },
    );
    await expect(client.listSessions({ limit: 30 })).rejects.toMatchObject({
      code: 'unauthenticated',
      token: 'old',
    });
    expect(seen[0]?.authorization).toBe('Bearer old');
    expect(refused).toEqual(['old']);
  });

  it('leaves the session to the browser in a page of the instance', async () => {
    const refused: (string | null)[] = [];
    const { client, seen } = instance(
      () =>
        new Response(JSON.stringify({ code: 'unauthenticated' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        }),
      { token: () => null, onUnauthenticated: (token) => refused.push(token) },
    );
    await expect(client.listSessions({ limit: 30 })).rejects.toMatchObject({
      code: 'unauthenticated',
    });
    expect(seen[0]).toMatchObject({
      authorization: null,
      credentials: 'same-origin',
      redirect: 'error',
    });
    expect(refused).toEqual([null]);
  });

  it('tells a widget that is gone from a dashboard that changed', async () => {
    const refused = (code: string) =>
      instance(() =>
        Response.json(
          {
            code: 'aborted',
            message: 'Refused.',
            details: [
              {
                type: 'hatch.platform.v1.PublicError',
                value: '',
                debug: { code, httpStatus: 409 },
              },
              {
                type: 'hatch.platform.v1.DashboardWidgetsUnavailable',
                value: '',
                debug: { widgetIds: ['p2', 'new-1'] },
              },
            ],
          },
          { status: 409 },
        ),
      ).client.dashboard('d1');
    await expect(refused('DASHBOARD_WIDGET_UNAVAILABLE')).rejects.toMatchObject(
      { code: 'widget_unavailable', widgets: ['p2', 'new-1'] },
    );
    await expect(refused('DASHBOARD_CHANGED')).rejects.toMatchObject({
      code: 'conflict',
    });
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

describe('opening an App again while it closes', () => {
  it('waits for the close, however it ends', async () => {
    const closing = inFlight();
    let fail: (error: Error) => void = () => undefined;
    closing.track(
      'a1',
      new Promise((_, reject) => {
        fail = reject;
      }),
    );
    expect(closing.busy()).toBe(true);
    let reopened = false;
    const reopen = closing.after('a1').then(() => {
      reopened = true;
    });
    // Another App has no close out.
    await closing.after('a2');
    await Promise.resolve();
    expect(reopened).toBe(false);
    fail(new Error('The host is busy.'));
    await reopen;
    expect(reopened).toBe(true);
    // Nothing out once it settled.
    expect(closing.busy()).toBe(false);
    await expect(closing.after('a1')).resolves.toBeUndefined();
  });
});

describe('reading the list one at a time', () => {
  it('never runs two reads at once, also as a waiting read takes over', async () => {
    let active = 0;
    let most = 0;
    const releases: (() => void)[] = [];
    const refresh = oneAtATime(async () => {
      active += 1;
      most = Math.max(most, active);
      await new Promise<void>((resolve) => releases.push(resolve));
      active -= 1;
    });
    const first = refresh();
    const waiting = refresh();
    releases[0]?.();
    // Calls right as the first read ends, before the waiting one starts.
    const calls = [refresh(), refresh()];
    await first;
    calls.push(refresh());
    for (let index = 1; index < 6; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      releases[index]?.();
    }
    await Promise.all([waiting, ...calls]);
    expect(most).toBe(1);
  });
});

describe('the default model', () => {
  it('is looked up again on each call, one look shared while it runs', async () => {
    // An administrator switches the default between sends.
    const answers = [
      { providerId: 'p1', modelId: 'm1' },
      { providerId: 'p1', modelId: 'm2' },
    ];
    let looks = 0;
    const model = sharedWhileRunning(async () => answers[looks++] ?? null);
    const [first, second] = await Promise.all([model(), model()]);
    expect(first).toEqual({ providerId: 'p1', modelId: 'm1' });
    expect(second).toBe(first);
    expect(await model()).toEqual({ providerId: 'p1', modelId: 'm2' });
    expect(looks).toBe(2);
  });

  it('names a model the instance no longer offers', async () => {
    const { client } = instance(
      () =>
        new Response('The selected Agent model is unavailable.', {
          status: 409,
          headers: { 'hatch-error-code': 'agent.modelUnavailable' },
        }),
    );
    await expect(
      client.createRun('c1', {
        providerId: 'p1',
        modelId: 'm1',
        text: 'Plan the garden.',
        mentions: [],
        attachmentIds: [],
        images: [],
        clientMessageId: 'msg1',
      }),
    ).rejects.toMatchObject({ code: 'model_unavailable' });
  });
});

describe('the chat list', () => {
  it('reads it again after a change made while a read was out', async () => {
    // A periodic read is out when a chat is created: the read the creation
    // asks for starts after it, so it lists the new chat.
    const chats = ['c1'];
    const releases: (() => void)[] = [];
    const refresh = oneAtATime(async () => {
      const snapshot = [...chats];
      await new Promise<void>((resolve) => releases.push(resolve));
      return snapshot;
    });
    const periodic = refresh();
    chats.push('c2');
    const afterCreate = refresh();
    expect(refresh()).toBe(afterCreate);
    releases[0]?.();
    expect(await periodic).toEqual(['c1']);
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    releases[1]?.();
    expect(await afterCreate).toEqual(['c1', 'c2']);
  });
});

describe('reading a chat', () => {
  it('never goes back to an older read, nor starves while reads overlap', async () => {
    const answers: ((value: string) => void)[] = [];
    const read = newestAnswers(
      () => new Promise<string>((resolve) => answers.push(resolve)),
    );
    // A later read answers first: the earlier one's answer is older.
    const first = read();
    const second = read();
    answers[1]?.('with the new message');
    answers[0]?.('before it');
    expect(await second).toBe('with the new message');
    expect(await first).toBeNull();
    // The list keeps seeing changes, so each read starts before the last
    // answers: every answer in order still counts.
    const third = read();
    const fourth = read();
    answers[2]?.('third');
    expect(await third).toBe('third');
    const fifth = read();
    answers[3]?.('fourth');
    expect(await fourth).toBe('fourth');
    answers[4]?.('fifth');
    expect(await fifth).toBe('fifth');
  });
});
