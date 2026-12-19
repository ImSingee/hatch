import { expect, open, test } from 'nsh/test';

test("shows the App's words for the library's own, as they change", async () => {
  const app = await open('./main.tsx');
  await app.setViewport(1200, 800);
  await app.press('Plum');
  await app.waitFor('label:Search fruits');
  await app.waitFor('label:Clear Crop');
  await app.press('Français');
  await app.waitFor('label:Chercher fruits');
  await app.waitFor('label:Effacer Crop');
  expect(app.shows('label:Search fruits')).toBe(false);
});
