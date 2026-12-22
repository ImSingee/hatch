import { expect, open, test } from 'nsh/test';
import type { App } from 'nsh/test';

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
  test(`${platform}: a message's field keeps the line beside its tools`, async () => {
    const app = await open('./main.tsx', {
      platform,
      ...PHONE,
      fontScale: LARGEST,
    });
    await app.press('label:Agent');
    await app.waitFor('label:Message');
    expect(box(app, 'label:Message').width > PHONE.width / 2).toBe(true);
    const send = box(app, 'label:Send');
    expect(send.x + send.width <= PHONE.width).toBe(true);
  });
}

for (const platform of ['ios', 'android', 'web'] as const) {
  test(`${platform}: the bottom bar's labels stay in their tabs`, async () => {
    const app = await open('./main.tsx', { platform, fontScale: LARGEST });
    for (const name of NAMES)
      inside(app, `label:${name} >> text:${name}`, `label:${name}`);
  });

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
}
