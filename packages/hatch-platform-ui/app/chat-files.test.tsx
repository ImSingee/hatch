/**
 * Files pasted into a chat's field or dropped on the chat, on the desktops:
 * they go the way of picked ones, a folder says why it cannot, text stays
 * text, and nothing is taken before the chat can hold it.
 */
import { expect, open, test } from 'nsh/test';
import type { StubRequest, StubResponse } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';
const at = '2026-12-07T09:01:00.000Z';
/** This file and its folder: real ones, as a file manager names them. */
const HERE = import.meta.url.replace(/^asset:/, 'file://');
const FILE = HERE.slice(HERE.lastIndexOf('/') + 1);
const FOLDER = HERE.slice(0, HERE.lastIndexOf('/'));

/** What a chat with no messages says, once it is read. */
const EMPTY =
  'text:Ask the Agent to create a tracker, a notes app, a dashboard — anything. It will scaffold, build, and deploy it for you.';

/** One chat, `c1`; `session` answers its read. */
async function chatOn(
  platform: 'macos' | 'windows' | 'ios',
  session: () => StubResponse | Promise<StubResponse> = () => ({
    body: {
      session: {
        id: 'c1',
        title: 'Seed swap',
        updatedAt: at,
        messages: [],
      },
    },
  }),
) {
  const rpc = (request: StubRequest): StubResponse | Promise<StubResponse> => {
    if (request.url.endsWith('/ListSessions'))
      return {
        body: {
          sessions: [
            {
              id: 'c1',
              title: 'Seed swap',
              updatedAt: at,
              messageCount: 0,
              activity: 'idle',
            },
          ],
        },
      };
    if (request.url.endsWith('/GetSession')) return session();
    return { status: 501, body: { code: 'unimplemented' } };
  };
  const app = await open('./main.tsx', {
    platform,
    ...(platform === 'ios' ? {} : { width: 1100, height: 760 }),
    network: {
      [`POST ${ORIGIN}/*`]: rpc,
      [`PUT ${ORIGIN}/*`]: (request: StubRequest) => ({
        body: {
          attachment: {
            id: 'at_1',
            name: decodeURIComponent(request.headers['x-attachment-name']),
          },
        },
      }),
    },
    host: {
      handlers: {
        'hatch.host.session.expired': null,
        'hatch.host.hello': {
          contract: { min: 1, max: 1 },
          host: { name: 'Test host', version: '1.0.0', platform },
          capabilities: ['url.open'],
        },
        'hatch.host.session.get': {
          origin: ORIGIN,
          token: 't0k3n',
          user: { id: 'u1', name: 'Avery Example', email: null },
        },
      },
      params: { route: '/agent' },
    },
  });
  await app.waitFor('text:Seed swap');
  return app;
}

for (const platform of ['macos', 'windows'] as const) {
  test(`${platform}: a dropped file is uploaded, a dropped folder says why not`, async () => {
    const app = await chatOn(platform);
    await app.press('text:Seed swap');
    await app.waitFor(EMPTY);
    await app.dropFiles(EMPTY, [HERE, FOLDER]);
    await app.waitFor(`text:${FILE}`);
    await app.waitFor("text:Folders can't be attached");
    // A small file has a size to read, not `0.0 MB`, once it is sent.
    await app.waitUntil(() =>
      app.texts().some((text) => /^[1-9]\d*\.\d KB$/.test(text)),
    );
    await app.waitUntil(() =>
      app.requests().some((request) => request.method === 'PUT'),
    );
    const sent = app.requests().filter((request) => request.method === 'PUT');
    expect(sent.length).toBe(1);
    expect(sent[0].headers['x-attachment-name']).toBe(FILE);
    // Over the field too, whose own text a drop there leaves alone.
    await app.dropFiles('label:Message', [HERE]);
    await app.waitUntil(
      () => app.texts().filter((text) => text === FILE).length === 2,
    );
    expect(app.value('label:Message')).toBe('');
  });

  test(`${platform}: pasted files are attached without their names as text, and text stays text`, async () => {
    const app = await chatOn(platform);
    await app.press('text:Seed swap');
    await app.waitFor(EMPTY);
    await app.paste('label:Message', { text: 'Plant\nthese.' });
    await app.waitUntil(() => app.value('label:Message') === 'Plant\nthese.');
    await app.paste('label:Message', { text: FILE, uris: [HERE] });
    await app.waitFor(`text:${FILE}`);
    expect(app.value('label:Message')).toBe('Plant\nthese.');
  });
}

test('a link dropped on the chat goes into the message', async () => {
  const app = await chatOn('macos');
  await app.press('text:Seed swap');
  await app.waitFor(EMPTY);
  await app.type('label:Message', 'Like');
  await app.dropFiles('label:Message', ['https://garden.example/beds']);
  await app.waitUntil(
    () => app.value('label:Message') === 'Like https://garden.example/beds',
  );
});

test('a drop does nothing while no chat can take it', async () => {
  let loads = false;
  const app = await chatOn('macos', () =>
    loads
      ? {
          body: {
            session: {
              id: 'c1',
              title: 'Seed swap',
              updatedAt: at,
              messages: [],
            },
          },
        }
      : { status: 503, body: { code: 'unavailable' } },
  );
  await app.dropFiles('text:Seed swap', [HERE]).catch(() => undefined);
  await app.press('text:Seed swap');
  const failed = 'text:Could not load this chat';
  await app.waitFor(failed);
  await app.dropFiles(failed, [HERE]).catch(() => undefined);
  loads = true;
  await app.press('text:Try again');
  await app.waitFor(EMPTY);
  expect(app.shows(`text:${FILE}`)).toBe(false);
  await app.dropFiles(EMPTY, [HERE]);
  await app.waitFor(`text:${FILE}`);
});

test('ios: a paste is text only, as before', async () => {
  const app = await chatOn('ios');
  await app.press('text:Seed swap');
  await app.waitFor('label:Message');
  await app.paste('label:Message', { text: FILE, uris: [HERE] });
  await app.waitUntil(() => app.value('label:Message') === FILE);
  expect(app.shows('label:Remove*')).toBe(false);
});
