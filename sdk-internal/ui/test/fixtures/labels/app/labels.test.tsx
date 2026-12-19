import { expect, open, test } from 'nsh/test';

test("shows the App's words for the library's own, as they change", async () => {
  const app = await open('./main.tsx');
  await app.setViewport(1200, 800);
  await app.press('Plum');
  await app.waitFor('label:Search fruits');
  await app.waitFor('label:Clear Crop');
  await app.waitFor('text:Choose');
  await app.waitFor('text:Pick a date');
  await app.waitFor('text:Nothing here yet.');
  await app.press('Save');
  await app.waitFor('text:Fill in this field.');
  await app.press('Français');
  await app.waitFor('label:Chercher fruits');
  await app.waitFor('label:Effacer Crop');
  await app.waitFor('text:Choisir');
  await app.waitFor('text:Choisir une date');
  await app.waitFor('text:Rien ici.');
  await app.press('Save');
  await app.waitFor('text:Remplissez ce champ.');
  expect(app.shows('label:Search fruits')).toBe(false);
});

test("names a date picker's time field in the App's words", async () => {
  const app = await open('./main.tsx');
  await app.setViewport(1200, 800);
  await app.press('Plum');
  await app.press('Pick a date');
  await app.waitFor('label:Sown time');
});

test("names a date picker's time field in the App's words once they change", async () => {
  const app = await open('./main.tsx');
  await app.setViewport(1200, 800);
  await app.press('Plum');
  await app.press('Français');
  await app.press('Choisir une date');
  await app.waitFor('label:Heure de Sown');
});
