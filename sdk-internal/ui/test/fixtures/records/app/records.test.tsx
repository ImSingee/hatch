import { expect, open, test } from 'nsh/test';

test('keeps the detail input when the App replaces its record', async () => {
  const app = await open('./main.tsx');
  await app.setViewport(1200, 800);
  await app.press('North bed');
  await app.waitFor('text:Soil is dry');
  await app.type('label:Notes', 'Add compost');
  await app.press('Water all');
  await app.waitFor('text:Soil is wet');
  expect(app.value('label:Notes')).toBe('Add compost');
});

for (const platform of ['web', 'ios', 'android'] as const)
  test(`groups rows under headings that follow their items on ${platform}`, async () => {
    const app = await open('./main.tsx', { platform });
    await app.setViewport(1200, 800);
    // Some looks write headings in capitals.
    const listed = () =>
      app
        .texts()
        .map((text) => text.toLowerCase())
        .filter((text) => text.startsWith('group ') || text.endsWith(' bed'));
    await app.waitFor('text:North bed');
    expect(listed()).toEqual(['group dry', 'north bed', 'south bed']);
    await app.type('label:Count in North bed', '12');
    await app.press('Water the first');
    await app.waitUntil(() => listed().includes('group wet'));
    expect(listed()).toEqual([
      'group wet',
      'north bed',
      'group dry',
      'south bed',
    ]);
    // The row is the same one, in another group.
    expect(app.value('label:Count in North bed')).toBe('12');
  });

test('keeps the detail of an item that the search hides', async () => {
  const app = await open('./main.tsx');
  await app.setViewport(1200, 800);
  await app.press('North bed');
  await app.waitFor('text:Soil is dry');
  await app.type('label:Search beds', 'South');
  await app.waitUntil(() => !app.shows('label:Count in North bed'));
  expect(app.shows('label:Count in South bed')).toBe(true);
  expect(app.shows('text:Soil is dry')).toBe(true);
});

for (const platform of ['web', 'macos', 'windows'] as const)
  test(`opens a table's row by a press or with the keys on ${platform}`, async () => {
    const app = await open('./table.tsx', { platform });
    await app.press('text:North');
    await app.waitFor('text:Opened North');
    await app.keyboard.press('down');
    await app.keyboard.press('enter');
    await app.waitFor('text:Opened South');
  });
