/**
 * What a theme is made of, as the editor changes it, and what the instance
 * finds wrong with one. The instance derives every other colour and checks
 * the document; nothing here does.
 */
import { UiError } from './errors';
import { record } from './types';

/** The colours a theme sets, in the order the editor shows them. */
export const THEME_COLORS = [
  'background',
  'foreground',
  'card',
  'primary',
  'secondary',
  'muted',
  'muted-foreground',
  'border',
  'destructive',
] as const;
export type ThemeColor = (typeof THEME_COLORS)[number];

export const MAX_THEME_NAME = 48;
export const MAX_THEME_RADIUS = 32;

export type ThemeAppearance = 'light' | 'dark';
export type ThemeFont = 'sans' | 'mono';

export type ThemeDocument = {
  name: string;
  appearance: ThemeAppearance;
  /** `''` where a theme saved under older rules has none. */
  colors: Record<ThemeColor, string>;
  /** `null` while the field is empty; the instance refuses that. */
  radius: number | null;
  fonts: Record<ThemeFont, string>;
};

export type ThemeProblem = {
  code: string;
  /** The value at fault (`colors.primary`); `''` for contrast. */
  path: string;
  /** For `low_contrast`: the text's role, the surface's and their ratio. */
  foreground: string;
  background: string;
  ratio: number;
};

const string = (value: unknown) => (typeof value === 'string' ? value : '');

/** Reads the `document` of a theme. Keys a theme does not have are left out,
 * so saving it again drops them. */
export function readThemeDocument(value: unknown): ThemeDocument | null {
  if (!record(value)) return null;
  const colors = record(value.colors) ? value.colors : {};
  const fonts = record(value.fonts) ? value.fonts : {};
  return {
    name: string(value.name),
    appearance: value.appearance === 'dark' ? 'dark' : 'light',
    colors: Object.fromEntries(
      THEME_COLORS.map((key) => [key, string(colors[key])]),
    ) as ThemeDocument['colors'],
    radius: typeof value.radius === 'number' ? value.radius : null,
    fonts: { sans: string(fonts.sans), mono: string(fonts.mono) },
  };
}

/** Reads `ValidateTheme`'s answer: none when the theme can be saved. */
export function readThemeProblems(value: unknown): ThemeProblem[] {
  if (!record(value))
    throw new UiError('invalid_response', 'The instance checked no theme.');
  if (value.ok === true) return [];
  const problems = Array.isArray(value.problems) ? value.problems : [];
  const read = problems.filter(record).map((problem) => ({
    code: string(problem.code),
    path: string(problem.path),
    foreground: string(problem.foreground),
    background: string(problem.background),
    ratio: typeof problem.ratio === 'number' ? problem.ratio : 0,
  }));
  // Refused, though it names nothing.
  return read.length > 0
    ? read
    : [
        {
          code: 'invalid_document',
          path: '',
          foreground: '',
          background: '',
          ratio: 0,
        },
      ];
}
