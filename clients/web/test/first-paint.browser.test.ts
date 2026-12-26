import { beforeEach, expect, test } from 'vitest';
import { BUILT_IN_THEME } from '../../../packages/hatch-design-tokens/src';
import { applyThemeState } from '../../../src/ui/theme/theme-store';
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

function drawnByReact({ appearance, ...colors }: typeof light | typeof dark) {
  applyThemeState({
    accent: null,
    theme: {
      ...BUILT_IN_THEME,
      appearance,
      colors: { ...BUILT_IN_THEME.colors, ...colors },
    },
  });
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

test('the theme React had before is new when it is picked again', () => {
  drawnByReact(light);
  keepFirstPaint(dark);
  drawnByReact(light);
  expect(readFirstPaint()).toEqual(light);
});
