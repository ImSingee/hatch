/**
 * The language of the whole UI on a device whose tag names its script, as
 * iOS and Android write Simplified Chinese (`zh-Hans-CN`): `@hatch/ui`
 * finds the UI's `zh-CN`, and the language the signed-in user picked goes
 * over the device's.
 */
import { expect, open, test } from 'nsh/test';
import type { App } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';

function start(languages: string[], picked?: string): Promise<App> {
  return open('./main.tsx', {
    platform: 'ios',
    width: 390,
    height: 844,
    locale: languages[0],
    localeSettings: { languages },
    network: {
      [`POST ${ORIGIN}/*`]: ({ url }) =>
        url.endsWith('/GetInterfacePreferences')
          ? { body: { preferences: { language: picked } } }
          : { status: 501, body: { code: 'unimplemented' } },
    },
    host: {
      handlers: {
        'hatch.host.hello': {
          contract: { min: 1, max: 1 },
          host: { name: 'Hatch', version: '0.1.0', platform: 'ios' },
          capabilities: ['instances'],
        },
        'hatch.host.session.get': picked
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
    await app.waitFor('text:添加实例');
  }
});

test('stays English on a device set to Traditional Chinese', async () => {
  const app = await start(['zh-Hant-TW']);
  await app.waitFor('text:Add an instance');
});

test("goes by the user's pick, and by the device again once signed out", async () => {
  const app = await start(['zh-Hans-CN'], 'en');
  await app.waitFor('label:Me');
  await app.host.send('hatch.host.session.changed', null);
  await app.waitFor('text:添加实例');
});

test("keeps the user's pick when the device's language changes", async () => {
  const app = await start(['zh-Hans-CN'], 'zh-CN');
  await app.waitFor('label:我');
  await app.setLocaleSettings({ languages: ['de-DE'] });
  await app.wait(100);
  expect(app.shows('label:我')).toBe(true);
});
