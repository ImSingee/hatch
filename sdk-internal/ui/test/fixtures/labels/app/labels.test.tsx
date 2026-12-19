import { expect, open, test } from 'nsh/test';

async function details() {
  const app = await open('./main.tsx');
  await app.setViewport(1200, 800);
  await app.press('Plum');
  return app;
}

test("shows the App's words for the library's own, as they change", async () => {
  const app = await details();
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
  // The error shown before the switch follows it, with no new submit.
  await app.waitFor('text:Remplissez ce champ.');
  expect(app.shows('label:Search fruits')).toBe(false);
});

test("says a form did not send in the App's words, as they change", async () => {
  const app = await details();
  await app.type('label:Note', 'Plum jam');
  await app.press('Save');
  await app.waitFor('text:Could not submit. Try again.');
  await app.press('Français');
  await app.waitFor('text:Envoi impossible.');
});

test("names a date picker's time field in the App's words", async () => {
  const app = await details();
  await app.press('Pick a date');
  await app.waitFor('label:Sown ($&) time');
});

test("names a date picker's time field in the App's words once they change", async () => {
  const app = await details();
  await app.press('Français');
  await app.press('Choisir une date');
  await app.waitFor('label:Heure de Sown ($&)');
});

test("names the time field with the App's word for time alone", async () => {
  const app = await details();
  await app.press('Deutsch');
  await app.press('Pick a date');
  await app.waitFor('label:Sown ($&) Uhrzeit');
});
