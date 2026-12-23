import { expect, open, test } from 'nsh/test';
import type { App } from 'nsh/test';

const FIELD = 'label:Message';
const line = (app: App, start: string) =>
  app.texts().find((text) => text.startsWith(start)) ?? '';

test('Return picks the option, the next one sends its place', async () => {
  const app = await open('./mentions.tsx', { platform: 'macos' });
  await app.type(FIELD, 'Fill @water');
  await app.waitFor('text:Watering');
  expect(app.shows('text:Seed Shelf')).toBe(false);
  await app.submit(FIELD);
  expect(line(app, 'log:')).toBe('log:');
  expect(app.value(FIELD)).toBe('Fill @Watering ');
  expect(app.shows('text:Watering')).toBe(false);
  expect(line(app, 'held:')).toBe('held:a2@5');
  await app.submit(FIELD);
  expect(line(app, 'log:')).toBe('log:Fill @Watering|a2@5');
  expect(app.value(FIELD)).toBe('');
  expect(line(app, 'held:')).toBe('held:');
});

test('the arrows choose, around the ends, only while the list is open', async () => {
  const app = await open('./mentions.tsx', { platform: 'macos' });
  await app.type(FIELD, '@');
  await app.waitFor('text:Seed Shelf');
  await app.keyboard.press('down');
  await app.submit(FIELD);
  expect(app.value(FIELD)).toBe('@Watering ');
  await app.type(FIELD, '@');
  await app.keyboard.press('up');
  await app.submit(FIELD);
  expect(app.value(FIELD)).toBe('@Watering @Bed Planner ');
  // Two is the most this one takes.
  await app.type(FIELD, '@');
  expect(app.shows('text:Seed Shelf')).toBe(false);
});

test('Escape closes the list and keeps the text; Return then sends it', async () => {
  const app = await open('./mentions.tsx', { platform: 'macos' });
  await app.type(FIELD, 'mail @');
  await app.waitFor('text:Watering');
  await app.keyboard.press('escape');
  expect(app.shows('text:Watering')).toBe(false);
  await app.submit(FIELD);
  expect(line(app, 'log:')).toBe('log:mail @');
});

test('says why there is nothing to pick, and holds the message while they load', async () => {
  const app = await open('./mentions.tsx', { platform: 'macos' });
  const loading = 'label:Loading message';
  await app.type(loading, '@w');
  await app.waitFor('text:Loading…');
  await app.submit(loading);
  expect(line(app, 'log:')).toBe('log:');
  await app.press('text:Fail');
  await app.type(loading, 'a');
  await app.waitFor('text:Could not load');
  await app.submit(loading);
  expect(line(app, 'log:')).toBe('log:@wa');
  await app.type(FIELD, '@zzz');
  await app.waitFor('text:No matches');
  await app.type(FIELD, ' and more');
  expect(app.shows('text:No matches')).toBe(false);
});

for (const platform of ['ios', 'android'] as const)
  test(`${platform}: a tap picks and keeps the field ready to type`, async () => {
    const app = await open('./mentions.tsx', { platform });
    await app.type(FIELD, 'Check @bed');
    await app.press('text:Bed Planner');
    expect(app.value(FIELD)).toBe('Check @Bed Planner ');
    expect(line(app, 'held:')).toBe('held:a3@6');
    await app.type(FIELD, 'now');
    expect(line(app, 'held:')).toBe('held:a3@6');
  });
