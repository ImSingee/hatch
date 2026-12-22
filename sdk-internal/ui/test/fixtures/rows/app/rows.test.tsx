import { expect, open, test } from 'nsh/test';
import type { App } from 'nsh/test';

const LONG = 'Beds along the northern fence that need the most water';
const VERSION = '0.1.0+hostapi.9.0123456789abcdef0123456789abcdef01234567';
const WIDTH = 402;

function box(app: App, selector: string) {
  const { x, y, width, height } = app.layout(selector)!;
  return { left: x, right: x + width, y, width, height };
}

for (const platform of ['ios', 'android', 'macos', 'windows', 'web'] as const) {
  const start = async () => {
    const app = await open('./main.tsx', { platform });
    await app.setViewport(WIDTH, 800);
    return app;
  };

  test(`a short value stays whole beside any title (${platform})`, async () => {
    const app = await start();
    const [near, far] = [box(app, 'text:3 plants'), box(app, 'text:6 plants')];
    expect([far.left, far.width, far.height]).toEqual([
      near.left,
      near.width,
      near.height,
    ]);
    // The title is cut in the room that is left, all of it.
    expect(box(app, `text:${LONG}`).width).toBe(box(app, 'text:Beds').width);
  });

  test(`a long value leaves the title whole (${platform})`, async () => {
    const app = await start();
    const line = box(app, 'text:3 plants').height;
    const rowEnd = box(app, `text:${VERSION}a`).right;
    for (const [title, value] of [
      ['Interface version', `${VERSION}a`],
      ['Newest version', `${VERSION}c`],
    ]) {
      const [name, text] = [
        box(app, `text:${title}`),
        box(app, `text:${value}`),
      ];
      expect(name.width).toBeGreaterThan(90);
      expect(text.left).toBeGreaterThan(name.right);
      expect(text.height).toBe(2 * line);
      expect(text.right).toBeLessThan(rowEnd + 1);
    }
    // What stands after the value stays in the row.
    const control = box(app, 'label:Ask first');
    expect(control.left).toBeGreaterThan(box(app, `text:${VERSION}c`).right);
    expect(control.right).toBeLessThan(rowEnd + 1);
  });

  test(`a long title and a long value share the row (${platform})`, async () => {
    const app = await start();
    const name = box(app, `text:${LONG} now`);
    const text = box(app, `text:${VERSION}b`);
    expect(Math.abs(name.width - (text.right - name.right))).toBeLessThan(2);
  });

  test(`rows hold larger text (${platform})`, async () => {
    const app = await start();
    const rowEnd = box(app, `text:${VERSION}a`).right;
    await app.press('label:Larger text');
    for (const [title, value] of [
      ['Beds', '3 plants'],
      [LONG, '6 plants'],
      ['Interface version', `${VERSION}a`],
      [`${LONG} now`, `${VERSION}b`],
      ['Newest version', `${VERSION}c`],
    ]) {
      const [name, text] = [
        box(app, `text:${title}`),
        box(app, `text:${value}`),
      ];
      // Half a row would hold a few letters: the value goes under the title.
      expect(name.width).toBeGreaterThan(60);
      expect(text.y).toBeGreaterThan(name.y + name.height - 1);
      expect(text.right).toBeLessThan(rowEnd + 1);
    }
  });
}
