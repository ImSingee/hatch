import { expect, open, test } from 'nsh/test';

const handlers = (device: string[] | undefined) => ({
  'hatch.theme.get': { ok: false, code: 'unavailable', message: 'none' },
  'hatch.native.supports': { ok: true, capabilities: [], device },
  'hatch.links.open': { ok: true },
});

test('a shell that opens links gets those a press may open', async () => {
  const app = await open('./main.tsx', {
    host: { handlers: handlers(['files', 'links', 'clipboard']) },
  });
  // Words until the shell has answered.
  await app.waitFor('label:Call them');
  await app.press('label:Call them');
  await app.press('text:the map');
  const opened = () =>
    app.host
      .calls()
      .filter(({ name }) => name === 'hatch.links.open')
      .map(({ data }) => data);
  await app.waitUntil(() => opened().length === 2);
  expect(opened()).toEqual([
    { url: 'tel:+4930123456' },
    { url: 'https://maps.example/a%20b' },
  ]);
  // Nothing opens this one: its words, and no button.
  await app.waitFor('text:A file');
  expect(app.shows('label:A file')).toBe(false);
});

test('a shell that opens none leaves the words alone', async () => {
  const app = await open('./main.tsx', {
    host: { handlers: handlers(undefined) },
  });
  await app.waitFor('text:Call them');
  await app.wait(100);
  expect(app.shows('label:Call them')).toBe(false);
});

test('the first press of a link in a reply opens it', async () => {
  const app = await open('./reply.tsx', {
    host: { handlers: handlers(['links']) },
  });
  await app.waitFor('text:Tickets');
  await app.wait(100);
  await app.press('text:Tickets');
  await app.wait(100);
  expect(
    app.host.calls().filter(({ name }) => name === 'hatch.links.open'),
  ).toMatchObject([{ data: { url: 'https://tickets.example/' } }]);
});
