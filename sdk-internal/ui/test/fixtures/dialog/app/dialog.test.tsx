/** `locked` on every look: each way the user closes a dialog or a sheet
 * closes it, and none does while it is locked. */
import { expect, open, test } from 'nsh/test';
import type { App } from 'nsh/test';

const KEY = 'text:hatch_the-key';

const DONE = 'label:I have it';

/** Presses the backdrop, in the window's top left corner. It has neither a
 * name nor a test id, so NSH says which view it is: what covers the page. */
const pressBehind = async (app: App) => {
  const covered = await app
    .press('label:Locked', { position: { x: 3, y: 3 } })
    .then(
      () => '',
      (error: unknown) => String(error),
    );
  const backdrop = /reaches `(view:\d+)`/.exec(covered)?.[1];
  if (!backdrop) throw new Error(`No backdrop: ${covered}`);
  await app.press(backdrop, { position: { x: 3, y: 3 } });
};
const pullDown = (app: App, by = 'text:Your key') => app.drag(by, { y: 700 });

const LOOKS = [
  ['web', 1100, 760, 'label:Close', false],
  ['macos', 1100, 760, 'label:Close', false],
  ['windows', 1100, 760, 'label:Close', false],
  ['ios', 390, 844, 'label:Cancel', true],
  // Material's sheets have no button of their own.
  ['android', 412, 915, null, true],
] as const;

for (const [platform, width, height, button, swipes] of LOOKS)
  for (const kind of ['dialog', 'sheet'] as const)
    test(`${platform}: only the App closes a locked ${kind}`, async () => {
      const app = await open('./main.tsx', { platform, width, height });
      const ways = [
        ...(button ? [() => app.press(button)] : []),
        () => app.back(),
        () => pressBehind(app),
        ...(swipes ? [() => pullDown(app), () => pullDown(app, KEY)] : []),
      ];
      const show = async () => {
        await app.press(`text:Open ${kind}`);
        await app.waitFor(KEY);
        await app.wait(400);
      };
      for (const way of ways) {
        await show();
        await way();
        await app.waitUntil(() => !app.shows(KEY));
      }
      await app.press('label:Locked');
      await show();
      if (button) expect(app.shows(button)).toBe(false);
      for (const way of ways.slice(button ? 1 : 0)) {
        await way();
        await app.wait(400);
        expect(app.shows(KEY)).toBe(true);
      }
      await app.press(DONE);
      await app.waitUntil(() => !app.shows(KEY));
    });

test('web: a button that comes with a step takes the focus', async () => {
  const app = await open('./main.tsx', {
    platform: 'web',
    width: 1100,
    height: 760,
  });
  await app.press('label:Locked');
  await app.press('text:Open dialog');
  await app.waitFor(KEY);
  await app.keyboard.press('enter');
  await app.waitUntil(() => !app.shows(KEY));
});

test('a form that scrolls shows why it was refused', async () => {
  for (const [platform, width] of [
    ['web', 1100],
    ['ios', 390],
    ['android', 412],
  ] as const) {
    const app = await open('./main.tsx', { platform, width, height: 700 });
    await app.press('label:Open form');
    await app.waitFor('label:Send');
    await app.scroll('label:Field 3', 2000);
    await app.press('label:Send');
    const why = 'text:The instance said no';
    await app.waitFor(why);
    await app.waitUntil(() => {
      const at = app.layout(why)!.y;
      return at > app.layout('text:A long form')!.y && at < 700;
    });
  }
});

test('web: what fills a side sheet reaches its end', async () => {
  const app = await open('./main.tsx', {
    platform: 'web',
    width: 1100,
    height: 760,
  });
  await app.press('label:Open tall');
  await app.waitFor('text:At the end');
  await app.wait(400);
  expect(app.layout('text:At the end')!.y).toBeGreaterThan(680);
});
