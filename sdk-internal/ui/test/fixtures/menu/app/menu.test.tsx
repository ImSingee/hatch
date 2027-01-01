import { expect, open, test } from 'nsh/test';

/** Where a menu's first item starts in the menu, in points: the room the
 * menu leaves at its side, beside the item's own padding. */
async function itemStart(
  size: { width: number; height: number },
  left: number,
  show: 'press' | 'longPress',
): Promise<number> {
  const app = await open('./main.tsx', {
    platform: 'ios',
    ...size,
    safeArea: { left, bottom: 21 },
  });
  await (show === 'press'
    ? app.press('label:Actions')
    : app.longPress('text:North bed'));
  await app.waitFor('text:Rename bed');
  await app.wait(500);
  const item = app.layout('text:Rename bed')!;
  return item.x;
}

for (const show of ['press', 'longPress'] as const) {
  test(`leaves a menu's popup no room for the window's sides (${show})`, async () => {
    // An iPhone Duo's open display, its status bar along the left side:
    // the menu is a popup at its trigger, which is clear of the side.
    const duo = { width: 951, height: 669 };
    const clear = await itemStart(duo, 0, show);
    expect((await itemStart(duo, 84, show)) - clear).toBeLessThanOrEqual(84);
  });

  test(`keeps a menu's sheet clear of the window's sides (${show})`, async () => {
    // A phone held sideways: a sheet across the screen.
    const phone = { width: 932, height: 430 };
    expect(await itemStart(phone, 59, show)).toBeGreaterThanOrEqual(59);
  });
}

test('a button trigger is named by its label and its detail', async () => {
  const app = await open('./main.tsx', { platform: 'macos' });
  await app.press('label:Bloom, Medium');
  await app.waitFor('text:Rename bed');
});

test('a menu with a search field shows what matches, and Down goes to it', async () => {
  const app = await open('./search.tsx', { platform: 'macos', height: 600 });
  const search = 'label:Search beds';
  const said = () => app.texts().find((text) => text.startsWith('chose:'));
  await app.press('label:Beds');
  await app.waitFor(search);
  await app.type(search, '1');
  // The first that matches cannot be chosen.
  await app.waitFor('text:Bed 1');
  expect(app.shows('text:Bed 2')).toBe(false);
  expect(app.shows('text:Manage beds')).toBe(true);
  await app.keyboard.press('down');
  await app.keyboard.press('enter');
  await app.waitUntil(() => said() === 'chose:Bed 10');
  // The next time it starts with all of them.
  await app.press('label:Beds');
  await app.waitFor('text:Bed 2');
  expect(app.value(search)).toBe('');
  // The list follows the keys, over the entry that stays under it.
  for (let i = 0; i < 21; i += 1) await app.keyboard.press('down');
  const row = app.layout('text:Bed 21')!;
  const footer = app.layout('text:Manage beds')!;
  expect(row.clipped).toBe(false);
  expect(row.y + row.height).toBeLessThanOrEqual(footer.y);
});

test('typing in an open menu searches, but on a phone after a tap', async () => {
  const typed = async (platform: 'macos' | 'ios') => {
    const app = await open('./search.tsx', {
      platform,
      ...(platform === 'ios' ? { width: 390, height: 780 } : {}),
    });
    await app.press('label:Beds');
    await app.waitFor('label:Search beds');
    await app.keyboard.press('1');
    return app.value('label:Search beds');
  };
  expect(await typed('macos')).toBe('1');
  expect(await typed('ios')).toBe('');
});

/** The menu of beds on a desktop, open, and what was chosen in it. */
async function openBeds() {
  const app = await open('./search.tsx', { platform: 'macos', height: 600 });
  await app.press('label:Beds');
  await app.waitFor('label:Search beds');
  return {
    app,
    value: () => app.value('label:Search beds'),
    said: () => app.texts().find((text) => text.startsWith('chose:')),
  };
}

test('the pointer over an entry leaves the keyboard in the search field', async () => {
  const { app, value, said } = await openBeds();
  await app.keyboard.press('2');
  await app.hover('text:Bed 12');
  await app.keyboard.press('1');
  expect(value()).toBe('21');
  await app.keyboard.press('backspace');
  expect(value()).toBe('2');
  // After the arrows too.
  await app.keyboard.press('down');
  await app.keyboard.press('9');
  expect(value()).toBe('29');
  // What the pointer is on is what Return chooses.
  await app.hover('text:Bed 29');
  await app.keyboard.press('enter');
  await app.waitUntil(() => said() === 'chose:Bed 29');
});

test('the keys reach the entry under the list when nothing matches', async () => {
  const { app, said } = await openBeds();
  await app.keyboard.press('x');
  await app.waitUntil(() => !app.shows('text:Bed 2'));
  await app.keyboard.press('down');
  await app.keyboard.press('enter');
  await app.waitUntil(() => said() === 'chose:manage');
});

test('the pointer over an entry that is cut off leaves the list where it is', async () => {
  const { app } = await openBeds();
  const cut = Array.from({ length: 30 }, (_, at) => `text:Bed ${at + 1}`).find(
    (bed) => app.layout(bed)?.clipped,
  )!;
  const before = app.layout('text:Bed 2')!.y;
  await app.hover(cut);
  await app.wait(300);
  expect(app.layout('text:Bed 2')!.y).toBe(before);
});

for (const platform of ['macos', 'ios'] as const) {
  test(`a search leaves the entries of a menu inside the menu (${platform})`, async () => {
    const app = await open('./search.tsx', {
      platform,
      ...(platform === 'ios' ? { width: 390, height: 780 } : { height: 600 }),
    });
    const said = () => app.texts().find((text) => text.startsWith('chose:'));
    await app.press('label:Beds');
    await app.waitFor('text:Sort');
    await app.press('text:Sort');
    await app.waitFor('text:By age');
    await app.type('label:Search beds', '30');
    await app.waitFor('text:Bed 30');
    expect(app.shows('text:By age')).toBe(false);
    await app.clear('label:Search beds');
    await app.press('text:Sort');
    await app.waitFor('text:By age');
    await app.press('text:By age');
    await app.waitUntil(() => said() === 'chose:By age');
  });
}

test('entries made anew leave the keyboard where it is', async () => {
  const app = await open('./search.tsx', { platform: 'macos', clock: {} });
  await app.press('label:Beds');
  await app.keyboard.press('down');
  await app.keyboard.press('down');
  await app.clock?.runFor(1000);
  await app.keyboard.press('enter');
  await app.waitFor('text:chose:Bed 2');
});
