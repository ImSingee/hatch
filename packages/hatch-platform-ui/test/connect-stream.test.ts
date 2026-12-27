import { describe, expect, it } from 'vitest';
import { envelope } from '../app/core/connect-stream';
import { Instance } from '../app/core/instance';

const END = 2;

/** A message in its envelope; `flags`: `END` for the last one. */
function framed(message: unknown, flags = 0): Uint8Array {
  const bytes = envelope(message);
  bytes[0] = flags;
  return bytes;
}

function joined(parts: Uint8Array[]): Uint8Array {
  const all = new Uint8Array(
    parts.reduce((sum, { length }) => sum + length, 0),
  );
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

/** `chunk`: how many bytes come at a time. `open`: it never ends. */
function answer(parts: Uint8Array[], chunk: number, open = false): Response {
  const bytes = joined(parts);
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (let at = 0; at < bytes.length; at += chunk)
          controller.enqueue(bytes.slice(at, at + chunk));
        if (!open) controller.close();
      },
    }),
    { headers: { 'content-type': 'application/connect+json' } },
  );
}

async function follow(response: Response, idleTimeoutMs = 1000) {
  const heard: unknown[] = [];
  let sent: Uint8Array | null = null;
  const client = new Instance({
    origin: 'https://hatch.example.test',
    token: () => 't0k3n',
    fetch: async (_input, init) => {
      sent = init?.body as Uint8Array;
      return response;
    },
  });
  const ended = await client
    .streamRpc(
      'AppService',
      'WatchAppDeploymentLogs',
      { id: 'a1' },
      { idleTimeoutMs, onMessage: (message) => heard.push(message) },
    )
    .then(
      () => 'ended',
      (error: { code?: string }) => error.code,
    );
  return { heard, ended, sent: sent as Uint8Array | null };
}

describe('a streaming call', () => {
  it.each([1, 3, 7, 10_000])(
    'gives each message once it is whole, %i bytes at a time',
    async (chunk) => {
      const messages = [{ text: '构建' }, { text: 'x'.repeat(300) }, {}];
      const { heard, ended, sent } = await follow(
        answer([...messages.map((one) => framed(one)), framed({}, END)], chunk),
      );
      expect(heard).toEqual(messages);
      expect(ended).toBe('ended');
      expect(sent).toEqual(framed({ id: 'a1' }));
    },
  );

  it('fails with what the last envelope says', async () => {
    const { heard, ended } = await follow(
      answer(
        [framed({ n: 1 }), framed({ error: { code: 'not_found' } }, END)],
        10_000,
      ),
    );
    expect(heard).toEqual([{ n: 1 }]);
    expect(ended).toBe('not_found');
  });

  it('is interrupted when it stops without a last envelope', async () => {
    const { ended } = await follow(
      answer([framed({ n: 1 }), framed({ n: 2 }).slice(0, 8)], 10_000),
    );
    expect(ended).toBe('stream_interrupted');
  });

  it('is interrupted when nothing comes for too long', async () => {
    const { heard, ended } = await follow(
      answer([framed({ n: 1 })], 10_000, true),
      30,
    );
    expect(heard).toEqual([{ n: 1 }]);
    expect(ended).toBe('stream_interrupted');
  });

  it('refuses what is no stream of messages', async () => {
    const page = new Response('<html></html>', {
      headers: { 'content-type': 'text/html' },
    });
    expect((await follow(page)).ended).toBe('invalid_response');
    const compressed = answer([framed({ n: 1 }, 1)], 10_000);
    expect((await follow(compressed)).ended).toBe('invalid_response');
  });

  it('says why it was refused before it began', async () => {
    const refused = new Response(JSON.stringify({ code: 'not_found' }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    });
    expect((await follow(refused)).ended).toBe('not_found');
  });
});
