import { expect, open, test } from 'nsh/test';
import type { App } from 'nsh/test';
import { NOTE } from './note';

const PHONE = { width: 390, height: 844 };
const NAMES = ['Home', 'Apps', 'Agent', 'Notifications', 'Me'];
/** iOS's largest text size, about three times the usual. */
const LARGEST = 3.1;

function box(app: App, selector: string) {
  const found = app.layout(selector);
  if (!found) throw new Error(`${selector} is not on screen`);
  return found;
}

function inside(app: App, inner: string, outer: string) {
  const text = box(app, inner);
  const around = box(app, outer);
  expect(text.x >= around.x - 0.5).toBe(true);
  expect(text.y >= around.y - 0.5).toBe(true);
  expect(text.x + text.width <= around.x + around.width + 0.5).toBe(true);
  expect(text.y + text.height <= around.y + around.height + 0.5).toBe(true);
}

for (const platform of ['ios', 'android'] as const) {
  test(`${platform}: a message's field has a line of its own above its tools`, async () => {
    for (const fontScale of [1, LARGEST]) {
      const app = await open('./main.tsx', { platform, ...PHONE, fontScale });
      await app.press('label:Agent');
      await app.waitFor('label:Message');
      expect(box(app, 'label:Message').width > PHONE.width * 0.7).toBe(true);
      const send = box(app, 'label:Send');
      expect(send.x + send.width <= PHONE.width).toBe(true);
    }
  });
}

for (const platform of ['ios', 'android'] as const)
  test(`${platform}: the bottom bar's labels stay in their tabs`, async () => {
    const app = await open('./main.tsx', { platform, fontScale: LARGEST });
    for (const name of NAMES)
      inside(app, `label:${name} >> text:${name}`, `label:${name}`);
  });

for (const platform of ['ios', 'android', 'web'] as const) {
  test(`${platform}: a text cut to a line gives way in a row`, async () => {
    const app = await open('./main.tsx', { platform, fontScale: LARGEST });
    const time = box(app, 'text:5:01 PM');
    expect(time.x + time.width <= box(app, 'label:Remind me').x + 0.5).toBe(
      true,
    );
  });

  test(`${platform}: a row's value goes under its title`, async () => {
    const usual = await open('./main.tsx', { platform });
    const beside = box(usual, 'text:Same as this device');
    expect(beside.x > box(usual, 'text:Language').x).toBe(true);
    const app = await open('./main.tsx', { platform, fontScale: LARGEST });
    const title = box(app, 'text:Language');
    const value = box(app, 'text:Same as this device');
    expect(value.x).toBe(title.x);
    expect(value.y >= title.y + title.height).toBe(true);
    // The letter of the row's tile stays the tile's size.
    expect(box(app, 'text:G').height).toBe(box(usual, 'text:G').height);
  });

  test(`${platform}: a button grows with its label`, async () => {
    const usual = await open('./main.tsx', { platform });
    const app = await open('./main.tsx', { platform, fontScale: LARGEST });
    for (const name of ['Sign out', 'Open in the browser and sign in again']) {
      inside(app, `text:${name}`, `label:${name}`);
      expect(
        box(app, `label:${name}`).height > box(usual, `label:${name}`).height,
      ).toBe(true);
    }
  });

  test(`${platform}: a column too short for its texts keeps their lines whole`, async () => {
    const app = await open('./column.tsx', { platform, ...PHONE });
    const line = box(app, 'text:Line 1').height;
    expect(line >= 20).toBe(true);
    expect(box(app, 'text:Line 2').y - box(app, 'text:Line 1').y > line).toBe(
      true,
    );
    expect(box(app, `text:${NOTE}`).height >= line * 3 - 1).toBe(true);
    expect(box(app, 'text:Greenhouse').height > line).toBe(true);
    for (const name of ['Water now', 'Day'])
      inside(app, `text:${name}`, `label:${name}`);
  });
}

test("large text starts above iOS's largest size without its accessibility sizes", async () => {
  const under = async (fontScale: number) => {
    const app = await open('./main.tsx', {
      platform: 'ios',
      ...PHONE,
      fontScale,
    });
    const title = box(app, 'text:Language');
    return box(app, 'text:Same as this device').y >= title.y + title.height;
  };
  expect(await under(23 / 17)).toBe(false);
  expect(await under(28 / 17)).toBe(true);
});
