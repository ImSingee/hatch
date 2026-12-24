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
