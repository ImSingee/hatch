import { beforeEach, expect, test } from 'vitest';
import { keepFirstPaint, readFirstPaint } from '../src/first-paint';

const light = {
  appearance: 'light',
  background: '#ffffff',
  foreground: '#111111',
} as const;
const dark = {
  appearance: 'dark',
  background: '#101418',
  foreground: '#eeeeee',
} as const;

/** As the React UI keeps the theme (`theme-store.ts`). */
function drawnByReact({ appearance, ...colors }: typeof light | typeof dark) {
  localStorage.setItem(
    'hatch.theme.v2',
    JSON.stringify({ accent: null, theme: { appearance, colors } }),
  );
}

beforeEach(() => localStorage.clear());

test('the page starts in the theme either UI drew last', () => {
  expect(readFirstPaint()).toBeNull();
  drawnByReact(light);
  expect(readFirstPaint()).toEqual(light);
  // Picked on another device, so only this UI has drawn it.
  keepFirstPaint(dark);
  expect(readFirstPaint()).toEqual(dark);
  keepFirstPaint(light);
  // Picked in Settings, which is a page of the React UI.
  drawnByReact(dark);
  expect(readFirstPaint()).toEqual(dark);
});
