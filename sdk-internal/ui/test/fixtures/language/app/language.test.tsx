import { expect, open, test } from 'nsh/test';

const shown = async (...languages: string[]) => {
  const app = await open('./main.tsx', {
    locale: languages[0],
    localeSettings: { languages },
  });
  await app.waitFor('label:Device');
  return app.texts()[0];
};

test('finds a language whose tag names its script or another region', async () => {
  // iOS writes Simplified Chinese with its script and the device's region.
  for (const tag of ['zh-Hans-CN', 'zh-Hans-US', 'zh-Hans', 'zh-CN', 'zh-SG'])
    expect([tag, await shown(tag)]).toEqual([tag, '你好']);
  expect(await shown('sr-Cyrl-RS', 'en-US')).toBe('Zdravo');
});

test('takes the first of the languages it has', async () => {
  expect(await shown('fr-FR', 'zh-Hans-CN', 'en-US')).toBe('你好');
  expect(await shown('en-US', 'zh-Hans-CN')).toBe('Hello');
});

test('keeps Traditional Chinese apart', async () => {
  for (const tag of ['zh-Hant-TW', 'zh-TW', 'zh-Hant-HK'])
    expect([tag, await shown(tag)]).toEqual([tag, 'Hello']);
  // A next language in the list still counts.
  expect(await shown('zh-Hant-TW', 'zh-Hans-CN')).toBe('你好');
});

test("follows the App's own language, and the device's as it changes", async () => {
  const app = await open('./main.tsx', { locale: 'zh-Hans-CN' });
  await app.waitFor('text:你好');
  for (const [choice, text] of [
    ['English', 'Hello'],
    ['American', 'Hello'],
    ['Traditional', '您好'],
  ]) {
    await app.press(`label:${choice}`);
    await app.waitFor(`text:${text}`);
    await app.wait(50);
    expect(app.shows(`text:${text}`)).toBe(true);
    await app.press('label:Device');
    await app.waitFor('text:你好');
  }
  await app.setLocaleSettings({ languages: ['de-DE', 'en-US'] });
  await app.waitFor('text:Hello');
  await app.setLocaleSettings({ languages: ['zh-Hans-SG'] });
  await app.waitFor('text:你好');
});

test("keeps the App's choice whichever way its tag is written", async () => {
  // Saved by the App, and set before it draws.
  const saved = await open('./main.tsx', {
    locale: 'zh-Hans-CN',
    localeSettings: { languages: ['zh-Hans-CN', 'en-US'] },
    host: { params: { saved: 'en-US' } },
  });
  await saved.waitFor('text:Hello');
  await saved.wait(50);
  expect(saved.shows('text:Hello')).toBe(true);

  const app = await open('./main.tsx', { locale: 'en-US' });
  await app.press('label:Simplified');
  await app.waitFor('text:你好');
  await app.wait(50);
  expect(app.shows('text:你好')).toBe(true);
  await app.press('label:Device');
  await app.waitFor('text:Hello');
});

test('takes its own choice at the front of the list for no language of the device', async () => {
  const app = await open('./main.tsx', { locale: 'zh-Hans-CN' });
  await app.waitFor('text:in zh-CN');
  // As NSH lists them: the language it was told to show, then the device's.
  await app.setLocaleSettings({ languages: ['zh-CN', 'zh-Hans-SG', 'en-US'] });
  await app.wait(50);
  expect(app.shows('text:in zh-CN')).toBe(true);
});
