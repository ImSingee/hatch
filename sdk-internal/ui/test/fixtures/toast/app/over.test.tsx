/** Toasts show over the dialog or sheet on top, on every look, and leave its
 * actions free; with none open, over the page. A press that something else
 * covers fails. */
import { expect, open, test } from 'nsh/test';

const LOOKS = [
  ['web', 1100, 760],
  ['web', 390, 844],
  ['macos', 1100, 760],
  ['windows', 1100, 760],
  ['ios', 390, 844],
  ['android', 412, 915],
] as const;

for (const [platform, width, height] of LOOKS)
  test(`${platform} ${width}: toasts show over what is on top`, async () => {
    const app = await open('./over.tsx', { platform, width, height });
    const again = async (toast: string, said: string) => {
      await app.waitFor(`label:${toast}: again`);
      await app.wait(400);
      await app.press(`label:${toast}: again`);
      await app.waitFor(`text:${said}`);
      await app.wait(400);
    };
    // Said before the dialog opened over it.
    await app.press('label:Open');
    await app.waitFor('text:Edit note');
    await again('Copied', 'Copied twice');

    await app.press('label:Check');
    await app.waitFor('text:Not saved');
    await app.wait(400);
    await app.press('label:Save');
    await app.waitFor('text:Saved 1 times');
    await again('Not saved', 'Tried again');

    await app.press('label:More');
    await app.waitFor('text:Pick a color');
    await app.wait(500);
    await app.press('label:Pick');
    await again('Not picked', 'Picked again');
    await app.back();
    await app.wait(500);

    // Said as the dialog goes.
    await app.press('label:Done');
    await again('Saved', 'Saved twice');
    expect(app.shows('text:Edit note')).toBe(false);
  });

for (const platform of ['ios', 'android'] as const)
  test(`${platform}: a toast rises over the keyboard with the sheet`, async () => {
    const app = await open('./over.tsx', {
      platform,
      width: 390,
      height: 844,
      safeArea: { top: 47, bottom: 34 },
      keyboardHeight: 300,
    });
    await app.press('label:Open');
    await app.waitFor('text:Edit note');
    await app.wait(500);
    await app.press('label:Check');
    await app.waitFor('text:Not saved');
    await app.wait(400);
    const toast = app.layout('text:Not saved')!;
    expect(toast.y + toast.height).toBeLessThan(app.layout('label:Save')!.y);
  });

test('web: a question is asked and its answer shows a toast on the page', async () => {
  const app = await open('./over.tsx', {
    platform: 'web',
    width: 1100,
    height: 800,
  });
  await app.press('label:Delete');
  await app.waitFor('text:Delete the note?');
  await app.press('label:Delete it');
  await app.waitFor('text:Deleted');
  await app.wait(400);
  await app.press('label:Deleted: again');
  await app.waitFor('text:Back again');
});
