/** A screen of the web UI whose file does not arrive (`lazy-screens.tsx`). */
import { expect, open, test } from 'nsh/test';

const page = (params: object) =>
  open('./dev/lazy-page.tsx', {
    platform: 'web',
    host: {
      params: { address: 'https://hatch.example.test/', ...params },
      handlers: { 'hatch.host.url.open': { opened: true } },
    },
  });

test('is asked for again when the user says so', async () => {
  const app = await page({ failures: 1 });
  await app.waitFor('text:This screen did not load');
  await app.press('text:Try again');
  await app.waitFor('text:The notes');
});

test('offers a reload once the instance has another build', async () => {
  const app = await page({ failures: 9, gone: true });
  await app.waitFor('text:Hatch was updated');
  await app.press('text:Reload');
  expect(app.host.posts().at(-1)).toMatchObject({ data: { url: 'reload' } });
});

test('is asked for again when it is shown, having failed before', async () => {
  const app = await page({ failures: 1, ahead: true });
  await app.waitFor('text:Show the notes');
  await app.wait(100);
  await app.press('text:Show the notes');
  await app.waitFor('text:The notes');
});
