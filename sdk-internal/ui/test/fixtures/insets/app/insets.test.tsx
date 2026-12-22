import { expect, open, test } from 'nsh/test';

const TOP = 47;
const BOTTOM = 34;
const HEIGHT = 844;

/** Text is laid out to a fraction of a point. */
const near = (value: number, wanted: number) =>
  expect(Math.abs(value - wanted) < 1).toBe(true);

for (const platform of ['ios', 'android'] as const)
  test(`${platform}: a page keeps clear of the insets that reach its stack`, async () => {
    const app = await open('./main.tsx', {
      platform,
      height: HEIGHT,
      safeArea: { top: TOP, bottom: BOTTOM },
    });
    const at = (text: string) => app.layout(`text:${text}`)!;
    const end = (text: string) => at(text).y + at(text).height;
    for (const page of ['first', 'second']) {
      const bar = at(`Upper ${page}`).y - TOP;
      expect(bar).toBeGreaterThanOrEqual(0);
      // The lower stack's bar is as far from the stack's own top.
      near(at(`Lower ${page}`).y - HEIGHT / 2, bar);
      near(end(`Upper ${page} end`), HEIGHT / 2);
      near(end(`Lower ${page} end`), HEIGHT - BOTTOM);
      if (page === 'second') break;
      await app.press('Next in Upper');
      await app.press('Next in Lower');
      await app.waitFor('text:Upper second');
      await app.waitFor('text:Lower second');
    }
  });
