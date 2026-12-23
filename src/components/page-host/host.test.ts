import { expect, test } from 'vitest';
import { isPageHost } from './host';

const SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';

test('only the token of a Hatch client draws a page alone', () => {
  expect(isPageHost(`${SAFARI} Mobile/15E148 HatchPage/1`)).toBe(true);
  for (const other of [
    `${SAFARI} Version/27.0 Mobile/15E148 Safari/604.1`,
    `${SAFARI} HatchDesktop/2.4.0`,
    `${SAFARI} HatchPage`,
    `${SAFARI} NotHatchPage/1`,
    '',
    undefined,
  ])
    expect(isPageHost(other)).toBe(false);
});
