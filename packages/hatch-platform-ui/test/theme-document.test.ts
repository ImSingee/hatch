/**
 * What the theme editor takes for a colour and keeps of a document has to be
 * what the instance takes (`packages/hatch-design-tokens`), and a colour
 * picked by its hue has to be the one the sliders show.
 */
import { describe, expect, it } from 'vitest';
import {
  MAX_RADIUS,
  THEME_COLOR_KEYS,
  THEME_PRESETS,
  parseColor as parseTokenColor,
  validateThemeDocument,
} from '../../hatch-design-tokens/src';
import { fromHsb, parseColor, toHex, toHsb } from '../app/core/color';
import {
  MAX_THEME_NAME,
  MAX_THEME_RADIUS,
  THEME_COLORS,
  readThemeDocument,
  readThemeProblems,
} from '../app/core/theme-document';

describe('a theme document', () => {
  const document = THEME_PRESETS.desk.document;

  it('has the colours and limits the instance knows', () => {
    expect(THEME_COLORS).toEqual(THEME_COLOR_KEYS);
    expect(MAX_THEME_RADIUS).toBe(MAX_RADIUS);
    const named = (length: number) =>
      validateThemeDocument({ ...document, name: 'x'.repeat(length) }).ok;
    expect([named(MAX_THEME_NAME), named(MAX_THEME_NAME + 1)]).toEqual([
      true,
      false,
    ]);
  });

  it('saves as it was read, without keys no theme has', () => {
    const read = readThemeDocument({ ...document, name: 'Mine', old: 1 });
    expect(validateThemeDocument(read)).toMatchObject({
      ok: true,
      document: { ...document, name: 'Mine' },
    });
    expect(readThemeDocument(undefined)).toBeNull();
  });

  it('is refused when the instance names no reason', () => {
    expect(readThemeProblems({ ok: true })).toEqual([]);
    // Connect JSON leaves out an `ok` that is false.
    expect(readThemeProblems({})).toMatchObject([{ code: 'invalid_document' }]);
    expect(() => readThemeProblems(null)).toThrow('checked no theme');
  });
});

describe('a colour', () => {
  it.each([
    '#3F51C7',
    '#abc',
    ' #abc ',
    'rgb(1, 2, 3)',
    'rgb(1 2 3)',
    'rgb(256 0 0)',
    '#12',
    '#12345',
    'teal',
    'rgba(1,2,3,.5)',
    '',
  ])('%j reads as the instance reads it', (text) => {
    expect(parseColor(text)).toEqual(parseTokenColor(text));
  });

  it('comes back from its hue, saturation and brightness', () => {
    for (const color of ['#000000', '#FFFFFF', '#3F51C7', '#0B7285', '#C92A2A'])
      expect(toHex(fromHsb(toHsb(parseColor(color)!)))).toBe(color);
    expect(toHsb({ r: 0, g: 255, b: 0 })).toEqual({ h: 120, s: 100, b: 100 });
  });
});
