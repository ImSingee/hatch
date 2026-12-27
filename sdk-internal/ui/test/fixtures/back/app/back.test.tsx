import { expect, open, test } from 'nsh/test';

const phone = { platform: 'android', width: 390, height: 800 } as const;

test("Android's back leaves the detail as its arrow does, inner pages first", async () => {
  const app = await open('./main.tsx', phone);
  await app.press('text:North');
  await app.press('label:Open log');
  await app.waitFor('text:Log of the bed');
  await app.back();
  await app.waitFor('label:Open log');
  await app.press('label:Open help');
  await app.waitFor('text:How to water');
  await app.back();
  await app.waitFor('label:Open log');
  await app.back();
  await app.waitFor('text:South');
  expect(app.shows('label:Open log')).toBe(false);
  // The list has nothing to go back to: the app is left.
  await expect(app.back()).rejects.toMatchObject({
    code: 'ERR_NSH_TEST_NO_BACK',
  });
});

test('leaves the app from a detail beside its list', async () => {
  const app = await open('./main.tsx', { ...phone, width: 1000 });
  await app.press('text:North');
  await app.waitFor('label:Open log');
  await expect(app.back()).rejects.toMatchObject({
    code: 'ERR_NSH_TEST_NO_BACK',
  });
});

test('closes the detail of the section on screen only', async () => {
  const app = await open('./sections.tsx', phone);
  await app.press('text:First beds');
  await app.waitFor('text:About First beds');
  await app.press('label:Tools');
  await app.waitFor('text:Second tools');
  await expect(app.back()).rejects.toMatchObject({
    code: 'ERR_NSH_TEST_NO_BACK',
  });
  await app.press('text:Second tools');
  await app.waitFor('text:About Second tools');
  await app.back();
  await app.waitFor('text:First tools');
  await app.press('label:Beds');
  await app.waitFor('text:About First beds');
  await app.back();
  await app.waitFor('text:Second beds');
});

test('closes the innermost of nested details, also once the outer list is read again', async () => {
  const app = await open('./nested.tsx', phone);
  await app.press('text:North');
  await app.press('text:Basil');
  await app.press('label:Refresh beds');
  await app.back();
  await app.waitFor('text:Thyme');
  expect(app.shows('label:Refresh beds')).toBe(false);
  await app.back();
  await app.waitFor('text:South');
});

test('covers the list with the start page while it is open', async () => {
  const app = await open('./start.tsx', phone);
  await app.waitFor('text:South');
  expect(app.shows('text:Where is it?')).toBe(false);
  await app.press('label:New bed');
  await app.waitFor('text:Where is it?');
  await app.press('label:Read again');
  // Not made again as the list changes.
  await app.waitFor('text:Made 1');
  await app.back();
  await app.waitFor('text:West');
  expect(app.shows('text:Where is it?')).toBe(false);
});

test('shows the start page beside the list while nothing is selected', async () => {
  const app = await open('./start.tsx', { ...phone, width: 1000 });
  await app.waitFor('text:Where is it?');
  await app.press('text:North');
  await app.waitFor('text:About North');
  expect(app.shows('text:Where is it?')).toBe(false);
});

test('waits for the item it looks for in place of the start page', async () => {
  const app = await open('./start.tsx', { ...phone, width: 1000 });
  await app.press('label:Look');
  await app.waitUntil(() => !app.shows('text:Where is it?'));
  expect(app.shows('text:Nothing selected')).toBe(false);
  await app.press('text:North');
  await app.waitFor('text:About North');
});
