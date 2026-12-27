import { expect, open, test } from 'nsh/test';
import type { App } from 'nsh/test';

const FIELD = 'label:Find a thing';
const find = async (platform: 'web' | 'macos' | 'windows' | 'ios') => {
  const app = await open('./main.tsx', { platform, width: 900, height: 700 });
  await app.press('text:Find');
  await app.waitFor(FIELD);
  return app;
};
const write = async (app: App, text: string) => {
  await app.clear(FIELD);
  await app.type(FIELD, text);
};

for (const platform of ['web', 'macos', 'windows', 'ios'] as const) {
  test(`picks with the keyboard what the field finds (${platform})`, async () => {
    const app = await find(platform);
    // The first is taken; the arrows go round.
    await app.keyboard.press('up');
    await app.keyboard.press('enter');
    await app.waitFor('text:Picked hoe');
    await app.waitUntil(() => !app.shows(FIELD));

    // It opens anew: everything is there, and the first is chosen.
    await app.press('text:Find');
    await app.waitFor('text:Hoe');
    expect(app.value(FIELD)).toBe('');
    // A name with it comes before a detail with it, group by group.
    await write(app, 'BEDS');
    await app.waitUntil(() => !app.shows('text:Hoe'));
    expect(app.shows('text:Harvest log')).toBe(false);
    await app.keyboard.press('down');
    await app.keyboard.press('enter');
    await app.waitFor('text:Picked can');
  });
}

test('finds by words nobody sees, and says when nothing matches', async () => {
  const app = await find('macos');
  await write(app, 'weed');
  await app.waitFor('text:Hoe');
  expect(app.shows('text:Watering can')).toBe(false);
  await write(app, 'tractor');
  await app.waitFor('text:Nothing like it');
  // Nothing to take.
  await app.keyboard.press('enter');
  expect(app.shows(FIELD)).toBe(true);
  await app.keyboard.press('escape');
  await app.waitUntil(() => !app.shows(FIELD));
  expect(app.shows('text:Picked nothing')).toBe(true);
});

test('leaves the keys of an input method to it', async () => {
  const app = await find('macos');
  await app.compose(FIELD, 'huayuan');
  // Return takes what it composed, not a row.
  await app.keyboard.press('enter');
  await app.waitFor('text:Nothing like it');
  expect(app.shows('text:Picked nothing')).toBe(true);
  await app.clear(FIELD);
  await app.compose(FIELD, 'hua');
  await app.keyboard.press('down');
  await app.compose(FIELD, '');
  // Safari reports the Return that ended it after its end.
  await app.wait(300);
  await app.keyboard.press('enter');
  await app.waitFor('text:Picked beds');
});

test('takes the row under the pointer', async () => {
  const app = await find('macos');
  await app.press('label:Harvest log');
  await app.waitFor('text:Picked log');
});

test('has a button to close it where it fills the window, and only there', async () => {
  const app = await open('./main.tsx', { platform: 'web', width: 390 });
  await app.press('text:Find');
  await app.waitFor(FIELD);
  await app.press('label:Close');
  await app.waitUntil(() => !app.shows(FIELD));
  expect((await find('web')).shows('label:Close')).toBe(false);
});

test("keeps clear of an iPad window's controls and of its bottom", async () => {
  const app = await open('./main.tsx', {
    platform: 'ios',
    width: 600,
    height: 260,
    safeArea: { top: 10, bottom: 20, left: 66 },
    reservedRegions: [
      {
        kind: 'occlusion',
        bounds: { origin: { x: 21, y: 21 }, size: { width: 41, height: 22 } },
      },
    ],
  });
  await app.press('text:Find');
  await app.waitFor(FIELD);
  expect(app.layout('label:Close')!.y).toBeGreaterThanOrEqual(43);
  // The last row, once the list is at its end.
  await app.scroll('label:Hoe', 1000);
  const last = app.layout('label:Hoe')!;
  expect(last.y + last.height).toBeLessThanOrEqual(240);
});
