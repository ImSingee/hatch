/**
 * The language of the whole UI on a device whose tag names its script, as
 * iOS and Android write Simplified Chinese (`zh-Hans-CN`): `@hatch/ui`
 * finds the UI's `zh-CN`, and the language the signed-in user picked goes
 * over the device's, also where the host kept it from before.
 */
import { expect, open, test } from 'nsh/test';
import type { App } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';

function start(
  languages: string[],
  picked?: string,
  /** What the host kept (`hello`), and whether the instance answers. */
  options: {
    kept?: string | null;
    answers?: boolean;
    signedIn?: boolean;
  } = {},
): Promise<App> {
  const { kept, answers = true, signedIn = picked !== undefined } = options;
  return open('./main.tsx', {
    platform: 'ios',
    width: 390,
    height: 844,
    locale: languages[0],
    localeSettings: { languages },
    network: {
      [`POST ${ORIGIN}/*`]: ({ url }) =>
        answers && url.endsWith('/GetInterfacePreferences')
          ? { body: { preferences: { language: picked } } }
          : { status: 501, body: { code: 'unimplemented' } },
    },
    host: {
      handlers: {
        'hatch.host.hello': {
          contract: { min: 1, max: 1 },
          host: { name: 'Hatch', version: '0.1.0', platform: 'ios' },
          capabilities: ['instances', 'language'],
          ...(kept === undefined ? {} : { language: kept }),
        },
        'hatch.host.language.changed': null,
        'hatch.host.session.get': signedIn
          ? {
              origin: ORIGIN,
              token: 'test-token',
              user: { id: 'u1', name: 'Avery', email: null },
            }
          : null,
        'hatch.host.session.expired': null,
        'hatch.host.instances.list': { instances: [], current: null },
      },
    },
  });
}

test('is Chinese on a device set to Simplified Chinese, however it writes it', async () => {
  for (const tag of ['zh-Hans-CN', 'zh-Hans-US', 'zh-CN']) {
    const app = await start([tag, 'en-US']);
    await app.waitFor('text:你自己的软件，装进口袋。');
  }
});

test('stays English on a device set to Traditional Chinese', async () => {
  const app = await start(['zh-Hant-TW']);
  await app.waitFor('text:Your own software, in your pocket.');
});

test("goes by the user's pick, and by the device again once signed out", async () => {
  const app = await start(['zh-Hans-CN'], 'en');
  await app.waitFor('label:Me');
  await app.host.send('hatch.host.session.changed', null);
  await app.waitFor('text:你自己的软件，装进口袋。');
});

test("keeps the user's pick when the device's language changes", async () => {
  const app = await start(['zh-Hans-CN'], 'zh-CN');
  await app.waitFor('label:我');
  await app.setLocaleSettings({ languages: ['de-DE'] });
  await app.wait(100);
  expect(app.shows('label:我')).toBe(true);
});

const told = (app: App) =>
  app.host
    .posts()
    .filter((post) => post.name === 'hatch.host.language.changed')
    .map((post) => post.data);

test('shows the picker in the language the host kept', async () => {
  const app = await start(['zh-Hans-CN'], undefined, { kept: 'en' });
  await app.waitFor('text:Your own software, in your pocket.');
});

test('goes by the device where the host kept a language the UI lacks', async () => {
  const app = await start(['zh-Hans-CN'], undefined, { kept: 'fr' });
  await app.waitFor('text:你自己的软件，装进口袋。');
});

test('keeps the language the host kept while the instance does not answer', async () => {
  const app = await start(['zh-Hans-CN'], undefined, {
    kept: 'en',
    answers: false,
    signedIn: true,
  });
  await app.waitFor('label:Me');
  await app.waitUntil(() =>
    app
      .requests()
      .some((request) => request.url.endsWith('/GetInterfacePreferences')),
  );
  await app.wait(100);
  expect(app.shows('label:Me')).toBe(true);
  expect(told(app)).toEqual([]);
});

test('follows the instance over what the host kept, and tells the host', async () => {
  const app = await start(['en-US'], 'zh-CN', { kept: 'en' });
  await app.waitFor('label:我');
  await app.waitUntil(() => told(app).length === 1);
  expect(told(app)).toEqual([{ language: 'zh-CN' }]);
});

test("leaves the last user's language to a host that keeps it", async () => {
  const app = await start(['en-US'], 'zh-CN', { kept: 'zh-CN' });
  await app.waitFor('label:我');
  await app.host.send('hatch.host.session.changed', null);
  await app.waitFor('text:Your own software, in your pocket.');
  expect(told(app)).toEqual([]);
});
