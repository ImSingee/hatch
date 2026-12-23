/**
 * What the Me section reads and writes on the instance, as the public RPCs
 * answer and take it: the user behind a session or an API key, a picture
 * the user may not have, the language (one the UI does not offer reads as
 * none), the theme (no accent is `clearAccent`), and the user's language
 * pick, which a first read that answers late does not undo.
 */
import { describe, expect, it, vi } from 'vitest';
import { Instance } from '../app/core/instance';
import type { Language } from '../app/core/account';
import { createLanguage } from '../app/screens/language-state';
import type { Ctx } from '../app/screens/ctx';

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

const ORIGIN = 'https://hatch.example.test';

/** An instance that answers each request with `answer(path, body)`. */
function instance(
  answer: (path: string, body: unknown) => Response | Promise<Response>,
) {
  const sent: { path: string; body: unknown }[] = [];
  const client = new Instance({
    origin: ORIGIN,
    token: () => 't0k3n',
    fetch: async (input, init) => {
      const path = String(input).slice(ORIGIN.length);
      const body =
        typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      sent.push({ path, body });
      return answer(path, body);
    },
  });
  return { client, sent };
}

const json = (value: unknown) =>
  new Response(JSON.stringify(value), {
    headers: { 'content-type': 'application/json' },
  });

describe('the account on the instance', () => {
  it('names the user of a session or of an API key', async () => {
    const user = { id: 'u1', name: 'Avery', email: 'avery@example.test' };
    for (const status of [{ session: { user } }, { apiKey: { user } }]) {
      const { client } = instance(() => json(status));
      await expect(client.account()).resolves.toEqual(user);
    }
    const { client } = instance(() => json({ run: { runId: 'r1' } }));
    await expect(client.account()).rejects.toMatchObject({
      code: 'invalid_response',
    });
  });

  it('reads no picture for a user without one, and refuses one that is no image', async () => {
    const { client } = instance(
      () => new Response('Not found', { status: 404 }),
    );
    await expect(client.userAvatar('u1')).resolves.toBeNull();
    const svg = instance(
      () =>
        new Response('<svg/>', {
          headers: { 'content-type': 'image/svg+xml' },
        }),
    );
    await expect(svg.client.userAvatar('u1')).resolves.toBeNull();
    const png = instance(
      () =>
        new Response(new Uint8Array([137, 80, 78, 71]), {
          headers: { 'content-type': 'image/png' },
        }),
    );
    await expect(png.client.userAvatar('u1')).resolves.toBe(
      'data:image/png;base64,iVBORw==',
    );
    expect(png.sent[0].path).toBe('/api/users/u1/avatar?size=128');
  });

  it('reads a language the UI does not offer as none picked', async () => {
    for (const [language, read] of [
      ['zh-CN', 'zh-CN'],
      ['fr', null],
      [undefined, null],
    ] as const) {
      const { client } = instance(() => json({ preferences: { language } }));
      await expect(client.language()).resolves.toBe(read);
    }
  });

  it('clears the accent rather than sending an empty one', async () => {
    const state = {
      theme: {
        accent: 'teal',
        accents: [
          { name: 'teal', color: '#0d9488' },
          { name: 'odd', color: 'teal' },
        ],
        theme: {
          id: 'paper',
          name: 'Paper',
          primary: '#3355ff',
          valid: true,
        },
      },
    };
    const { client, sent } = instance(() => json(state));
    await client.setTheme({ accent: '' });
    await client.setTheme({ accent: 'teal' });
    await expect(client.setTheme({ theme: 'paper' })).resolves.toEqual({
      theme: {
        id: 'paper',
        name: 'Paper',
        source: 'preset',
        appearance: 'light',
        primary: '#3355ff',
        valid: true,
      },
      accent: 'teal',
      accents: [{ name: 'teal', color: '#0d9488' }],
    });
    expect(sent.map((request) => request.body)).toEqual([
      { clearAccent: true },
      { accent: 'teal' },
      { theme: 'paper' },
    ]);
  });

  it('reads a listed theme that does not say it is valid as invalid', async () => {
    // Connect JSON leaves out a `valid` that is false.
    const { client } = instance(() =>
      json({
        themes: [
          { id: 'paper', name: 'Paper', primary: '#3355ff', valid: true },
          { id: 'broken', name: 'Broken', source: 'custom' },
        ],
      }),
    );
    const themes = await client.themes();
    expect(themes.map((theme) => [theme.id, theme.valid])).toEqual([
      ['paper', true],
      ['broken', false],
    ]);
  });
});

describe("the user's language", () => {
  it('keeps the pick when the first read answers after it, and follows the device once signed out', async () => {
    let answer: (value: Response) => void = () => undefined;
    const first = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    const { client } = instance((path) =>
      path.endsWith('/GetInterfacePreferences')
        ? first
        : json({ preferences: { language: 'en' } }),
    );
    const applied: (Language | null)[] = [];
    const posted: (string | null)[] = [];
    const language = createLanguage(
      {
        instance: client,
        host: {
          languageChanged: (value: string | null) => posted.push(value),
        },
      } as unknown as Pick<Ctx, 'instance' | 'host'>,
      (value) => applied.push(value),
    );
    const loading = language.load();
    await language.set('en');
    answer(json({ preferences: { language: 'zh-CN' } }));
    await loading;
    expect(language.language()).toBe('en');
    expect(applied).toEqual(['en']);
    expect(posted).toEqual(['en']);
    // Signed out, the host follows the device too.
    language.dispose();
    expect(applied).toEqual(['en', null]);
    expect(posted).toEqual(['en', null]);
  });

  it("has the host follow the device when a new user's language cannot be read, and forgets the failure on a retry", async () => {
    let fails = true;
    let answer: (value: Response) => void = () => undefined;
    const { client } = instance(() =>
      fails
        ? new Response('{}', { status: 503 })
        : new Promise<Response>((resolve) => {
            answer = resolve;
          }),
    );
    const posted: (string | null)[] = [];
    const language = createLanguage(
      {
        instance: client,
        host: {
          languageChanged: (value: string | null) => posted.push(value),
        },
      } as unknown as Pick<Ctx, 'instance' | 'host'>,
      () => undefined,
    );
    await language.load();
    expect(language.failed()).not.toBeNull();
    expect(posted).toEqual([null]);
    fails = false;
    const retry = language.load();
    expect(language.failed()).toBeNull();
    answer(json({ preferences: { language: 'zh-CN' } }));
    await retry;
    expect(posted).toEqual([null, 'zh-CN']);
  });

  it('shows what the later of two reads brings, whichever answers first', async () => {
    for (const order of [
      [0, 1],
      [1, 0],
    ]) {
      const answers: ((value: Response) => void)[] = [];
      const { client } = instance(
        () => new Promise<Response>((resolve) => void answers.push(resolve)),
      );
      const language = createLanguage(
        { instance: client, host: {} } as unknown as Pick<
          Ctx,
          'instance' | 'host'
        >,
        () => undefined,
      );
      // The language changed on a web page between the two.
      const reads = [language.load(), language.load()];
      await vi.waitFor(() => expect(answers).toHaveLength(2));
      for (const read of order) {
        answers[read](
          json({ preferences: { language: read === 0 ? 'en' : 'zh-CN' } }),
        );
        await reads[read];
      }
      expect(language.language()).toBe('zh-CN');
    }
  });
});
