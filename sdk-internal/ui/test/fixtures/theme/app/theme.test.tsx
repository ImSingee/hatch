import { expect, open, test } from 'nsh/test';
import type { OpenOptions } from 'nsh/test';

const TEAL = '#0F766E';
const CLAY = '#B4472A';
const WINDOW = '#FAF9F6';

const theme = (primary: string, fonts: Record<string, string> = {}) => ({
  cssVars: { theme: fonts, light: { primary } },
});

const NUNITO = { 'font-sans': 'Nunito, PingFang SC, system-ui, sans-serif' };

/** The first family of a `fontFamily` list. */
const first = (family: string | null | undefined) =>
  String(family ?? '')
    .split(',')[0]
    .trim();

/** Shows the detail, whose Save the tests look at. */
const openDetail = async (options: OpenOptions) => {
  const app = await open('./main.tsx', { width: 400, height: 800, ...options });
  await app.press('one');
  return app;
};

/** `#rrggbb` of a view's background, as NSH reports `#rrggbbaa`. */
function fill(app: Awaited<ReturnType<typeof open>>, selector: string) {
  return (app.viewStyle(selector)?.backgroundColor ?? '')
    .slice(0, 7)
    .toUpperCase();
}

test('follows the shell theme from hatch.theme.get and hatch.theme', async () => {
  const app = await openDetail({
    platform: 'web',
    host: {
      handlers: { 'hatch.theme.get': { ok: true, theme: theme(TEAL) } },
    },
  });
  await app.waitUntil(() => fill(app, 'label:Save') === TEAL);
  await app.host.send('hatch.theme', { theme: theme(CLAY) });
  expect(fill(app, 'label:Save')).toBe(CLAY);
  // A theme with only the accent keeps every other token of the Desk theme.
  expect(fill(app, 'label:Night')).toBe(WINDOW);
});

test('starts in the theme the shell starts it with, whatever it answers later', async () => {
  // Nothing else gives the App this theme: what it draws first is in it.
  const refused = { ok: false, code: 'unavailable', message: 'offline' };
  const app = await open('./main.tsx', {
    platform: 'web',
    host: {
      params: { theme: theme(TEAL) },
      handlers: { 'hatch.theme.get': refused },
    },
  });
  expect(fill(app, 'label:Save')).toBe(TEAL);
  expect(fill(app, 'label:Theme')).toBe(WINDOW);
  await app.host.send('hatch.theme', { theme: theme(CLAY) });
  expect(fill(app, 'label:Save')).toBe(CLAY);
});

test('takes the theme the shell answers over the one it started with', async () => {
  const app = await open('./main.tsx', {
    platform: 'web',
    host: {
      params: { theme: theme(TEAL) },
      handlers: { 'hatch.theme.get': { ok: true, theme: theme(CLAY) } },
    },
  });
  await app.waitUntil(() => fill(app, 'label:Save') === CLAY);
});

test('keeps the built-in theme when the shell answers an error', async () => {
  const app = await openDetail({
    platform: 'web',
    host: {
      handlers: {
        'hatch.theme.get': {
          ok: false,
          code: 'unavailable',
          message: 'offline',
        },
      },
    },
  });
  await app.wait(300);
  expect(fill(app, 'label:Save')).toBe('#3F51C7');
});

test("keeps the platform's font under the shell theme on iOS", async () => {
  const app = await openDetail({
    platform: 'ios',
    host: {
      handlers: { 'hatch.theme.get': { ok: true, theme: theme(TEAL, NUNITO) } },
    },
  });
  await app.waitUntil(() => fill(app, 'label:Save') === TEAL);
  // The platform's stack, which asks for the system font (SF Pro) first.
  expect(first(app.spanStyle('text:Save').fontFamily)).toBe('system-ui');
  await app.host.send('hatch.theme', { theme: theme(CLAY, NUNITO) });
  expect(fill(app, 'label:Save')).toBe(CLAY);
  expect(first(app.spanStyle('text:Save').fontFamily)).toBe('system-ui');
});

test('draws the shell theme font on the web', async () => {
  const app = await openDetail({
    platform: 'web',
    host: {
      handlers: { 'hatch.theme.get': { ok: true, theme: theme(TEAL, NUNITO) } },
    },
  });
  await app.waitUntil(() => fill(app, 'label:Save') === TEAL);
  expect(String(app.spanStyle('text:Save').fontFamily).split(',')[0]).toBe(
    'Nunito',
  );
});

const ink = (app: Awaited<ReturnType<typeof open>>, text: string) =>
  app.spanStyle(text).color.slice(0, 7).toUpperCase();

test('draws a part of the UI in another theme, and only that part', async () => {
  const app = await openDetail({
    platform: 'web',
    host: { handlers: { 'hatch.theme.get': { ok: false } } },
  });
  expect(ink(app, 'text:Harvest')).toBe('#1E2230');
  expect(fill(app, 'label:Try')).toBe('#3F51C7');
  await app.press('Define');
  expect(ink(app, 'text:Harvest')).toBe('#F0F0F0');
  expect(ink(app, 'text:Nothing here')).toBe('#F0F0F0');
  expect(ink(app, 'text:Yet')).toBe('#C0C0C0');
  expect(fill(app, 'label:Try')).toBe('#FFAA00');
  expect(ink(app, 'text:Try')).toBe('#000000');
  // The states of a control too.
  await app.hover('Try');
  await app.wait(300);
  expect(fill(app, 'label:Try')).toBe('#CC8800');
  // Across a new theme of the shell's, which replaces the engine's whole one.
  await app.host.send('hatch.theme', { theme: theme(CLAY) });
  expect(ink(app, 'text:Harvest')).toBe('#F0F0F0');
  await app.press('Leave');
  expect(ink(app, 'text:Harvest')).toBe('#1E2230');
  expect(fill(app, 'label:Save')).toBe(CLAY);
});

for (const platform of ['ios', 'android', 'macos', 'windows'] as const)
  test(`draws a detail's page in its theme where it has the whole width (${platform})`, async () => {
    const app = await openDetail({ platform });
    await app.press('Define');
    expect(ink(app, 'text:Night')).toBe('#F0F0F0');
    expect(fill(app, 'label:Save')).toBe('#FFAA00');
  });

test('keeps the page of a detail beside its list in the theme of the list', async () => {
  const app = await openDetail({ platform: 'macos', width: 1200 });
  await app.press('Define');
  expect(ink(app, 'text:Night')).toBe('#1E2230');
  expect(ink(app, 'text:Harvest')).toBe('#F0F0F0');
});
