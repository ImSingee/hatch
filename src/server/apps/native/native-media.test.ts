/**
 * `@hatch/app/native/media` against a played shell (`docs/media.md`): what
 * it sends for an address, and what `useMedia` shows.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

type Call = { name: string; args: unknown };

const playing = {
  status: 'playing',
  itemId: '41',
  index: 0,
  seconds: 5,
  duration: 1800,
  rate: 1,
  error: null,
};

async function start(
  support: { offered: string[]; granted: string[] },
  answer: (call: Call) => unknown = () => ({ ok: true, state: playing }),
  params: Record<string, unknown> = {},
) {
  const calls: Call[] = [];
  const listeners = new Map<string, (payload: unknown) => void>();
  vi.resetModules();
  vi.doMock('nsh', () => ({
    setTheme: () => undefined,
    signal: (value: unknown) =>
      Object.assign(() => value, {
        set: (next: unknown) => {
          value = next;
        },
      }),
    nativeComponent: (name: string) => name,
    AudioPlayer: class {},
    Sound: class {},
    Video: 'video',
    host: {
      params,
      call: async (name: string, args: unknown) => {
        const call = { name, args };
        if (name === 'hatch.native.supports')
          return {
            ok: true,
            ...support,
            capabilities: support.offered.filter((id) =>
              support.granted.includes(id),
            ),
          };
        calls.push(call);
        return answer(call);
      },
      on: (name: string, listener: (payload: unknown) => void) => {
        listeners.set(name, listener);
        return () => listeners.delete(name);
      },
    },
  }));
  const sdk = await import('../../../../sdk-internal/app/src/native-media');
  return { ...sdk, calls, listeners };
}

const held = { offered: ['media'], granted: ['media'] };

afterEach(() => {
  vi.doUnmock('nsh');
});

describe('media', () => {
  it('encodes what an address may not hold, and hides nothing the device refuses', async () => {
    const { media, calls } = await start(held);
    const sent = async (item: { path: string } | { url: string }) => {
      calls.length = 0;
      await media.play({ items: [{ id: '1', title: 'One', ...item }] });
      const [first] = (calls[0].args as { items: Record<string, string>[] })
        .items;
      return first.path ?? first.url;
    };
    expect(await sent({ path: '/日记/My trip.m4a?v=é' })).toBe(
      '/%E6%97%A5%E8%AE%B0/My%20trip.m4a?v=%C3%A9',
    );
    expect(await sent({ url: 'https://cdn.example/a b.m4a' })).toBe(
      'https://cdn.example/a%20b.m4a',
    );

    // Every address of the shared cases goes out so that the device decides
    // the same: what it takes unchanged, what it refuses still to refuse.
    const { addresses } = JSON.parse(
      readFileSync(
        path.resolve('clients/phone-core/fixtures/media/addresses.json'),
        'utf8',
      ),
    ) as {
      addresses: {
        name: string;
        use: string[];
        value: string;
        expected: string;
      }[];
    };
    // Harmless once encoded.
    const mended = new Set([
      'a space as it is',
      'letters as they are',
      'full-width dots',
    ]);
    const wrong: string[] = [];
    for (const { name, use, value, expected } of addresses) {
      if (mended.has(name)) continue;
      const out = await sent(
        use.includes('path') ? { path: value } : { url: value },
      );
      // A line break and a tab go out encoded, which is refused too.
      const same = out.replace(/%0D%0A|%09/g, '');
      const want =
        expected === 'refused'
          ? value.replace(/[\r\n\t]/g, '').replaceAll(' ', '%20')
          : value;
      if (same !== want) wrong.push(`${name}: ${out}`);
    }
    expect(wrong).toEqual([]);
  });

  it('follows the player from before the App started, and after it', async () => {
    const { useMedia, listeners } = await start(held, () => ({
      ok: true,
      playback: playing,
      last: null,
    }));
    const player = useMedia();
    expect(player()).toBeNull();
    await vi.waitFor(() => expect(player()).toEqual(playing));
    const changed = listeners.get('hatch.native.media.changed')!;
    changed({ state: { ...playing, status: 'paused' } });
    expect(player()?.status).toBe('paused');
    changed({ state: null });
    expect(player()).toBeNull();
  });

  it('keeps a change that came before the first answer', async () => {
    let answer!: (value: unknown) => void;
    const { useMedia, listeners, calls } = await start(
      held,
      () => new Promise((resolve) => (answer = resolve)),
    );
    const player = useMedia();
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    listeners.get('hatch.native.media.changed')!({ state: null });
    answer({ ok: true, playback: playing, last: null });
    await new Promise((resolve) => setTimeout(resolve));
    expect(player()).toBeNull();
  });

  it('plays clips where the grant is held and the shell has no player', async () => {
    const { media, calls } = await start({ offered: [], granted: ['media'] });
    expect(await media.supportsClips()).toBe(true);
    expect(await media.supported()).toBe(false);
    expect(await media.status()).toEqual({ playback: null, last: null });
    await expect(media.pause()).rejects.toMatchObject({
      code: 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM',
    });
    expect(calls).toEqual([]);
  });

  it('plays no clips in an engine with no window', async () => {
    for (const [surface, plays] of [
      ['background-task', false],
      ['glance-action', false],
      ['app-action', false],
      ['widget:now', true],
    ] as const) {
      const { media } = await start(held, undefined, { surface });
      expect({ surface, plays: await media.supportsClips() }).toEqual({
        surface,
        plays,
      });
    }
  });
});
