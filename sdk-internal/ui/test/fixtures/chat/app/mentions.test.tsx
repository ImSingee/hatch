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

test('an @ written again where a closed list was opens it, also after another @', async () => {
  const app = await open('./mentions.tsx', { platform: 'macos' });
  await app.type(FIELD, 'mail @ home, @wa');
  await app.waitFor('text:Watering');
  await app.keyboard.press('escape');
  expect(app.shows('text:Watering')).toBe(false);
  for (const _ of '@wa') await app.keyboard.press('backspace');
  await app.type(FIELD, '@wa');
  await app.waitFor('text:Watering');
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

test('the chosen option stays chosen while the options are read again', async () => {
  const app = await open('./composers.tsx', { platform: 'macos' });
  const field = 'label:Refreshed message';
  await app.type(field, '@');
  await app.waitFor('text:Seed Shelf');
  await app.keyboard.press('down');
  await app.waitFor('text:reads:1');
  await app.submit(field);
  expect(app.value(field)).toBe('@Watering ');
});

test('an option that is gone gives the choice to the first', async () => {
  const app = await open('./composers.tsx', { platform: 'macos' });
  const field = 'label:Thinned message';
  await app.type(field, '@');
  await app.waitFor('text:Seed Shelf');
  await app.keyboard.press('down');
  await app.waitFor('text:reads:1');
  await app.submit(field);
  expect(app.value(field)).toBe('@Seed Shelf ');
});

test('a message that needs text waits while it only mentions', async () => {
  const app = await open('./composers.tsx', { platform: 'macos' });
  const field = 'label:Refreshed message';
  const send = 'label:Send refreshed';
  await app.type(field, '@bed');
  await app.waitFor('text:Bed Planner');
  await app.submit(field);
  expect(app.value(field)).toBe('@Bed Planner ');
  expect(app.enabled(send)).toBe(false);
  await app.submit(field);
  expect(line(app, 'log:')).toBe('log:');
  await app.type(field, 'now');
  expect(app.enabled(send)).toBe(true);
  await app.submit(field);
  expect(line(app, 'log:')).toBe('log:@Bed Planner now');
});

for (const platform of ['macos', 'ios'] as const)
  test(`${platform}: a press on an option takes the letters being composed with it`, async () => {
    const app = await open('./mentions.tsx', { platform });
    await app.type(FIELD, 'Fill @');
    await app.compose(FIELD, 'wa');
    await app.press('text:Watering');
    await app.waitUntil(() => line(app, 'held:') === 'held:a2@5');
    expect(app.value(FIELD)).toBe('Fill @Watering ');
  });

test('a message that changes in place shows its new words and mention', async () => {
  const app = await open('./composers.tsx', { platform: 'macos' });
  const said = () => app.texts().join('').includes('Use @Seed Shelf now');
  expect(said()).toBe(true);
  await app.press('text:Change message');
  expect(said()).toBe(false);
  expect(app.texts().join('')).toContain('Use @Watering later');
});

test('Command+Return sends the other way only while the Agent works', async () => {
  const app = await open('./busy.tsx', { platform: 'macos' });
  await app.type(FIELD, 'one');
  await app.keyboard.press('mod+enter');
  await app.waitFor('text:log:own:one');
  await app.press('text:Work');
  await app.type(FIELD, 'two');
  await app.keyboard.press('mod+enter');
  await app.waitFor('text:log:other:two');
  expect(app.value(FIELD)).toBe('');
  await app.type(FIELD, 'three');
  await app.submit(FIELD);
  await app.waitFor('text:log:own:three');
  // While the list is open it picks, as Return does.
  await app.type(FIELD, '@wa');
  await app.waitFor('text:Watering');
  await app.keyboard.press('mod+enter');
  expect(app.value(FIELD)).toBe('@Watering ');
});

test('a written message takes mentions, and Return saves it', async () => {
  const app = await open('./busy.tsx', { platform: 'macos' });
  const field = 'label:Written message';
  await app.type(field, ' and @wa');
  await app.waitFor('text:Watering');
  await app.submit(field);
  expect(line(app, 'log:')).toBe('log:');
  expect(app.value(field)).toBe('Ask @Seed Shelf and @Watering ');
  expect(line(app, 'kept:')).toBe('kept:a1@4,a2@20');
  await app.waitFor('text:30 / 40');
  await app.submit(field);
  expect(line(app, 'log:')).toBe('log:saved:Ask @Seed Shelf and @Watering ');
});
