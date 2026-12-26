/**
 * What the page is drawn in before the UI runs: the ground, the text and the
 * colour scheme of the theme this browser drew last. The host keeps them
 * (`theme.ts`), and the page's first script (`boot.ts`) draws them.
 */
import { THEME_STORAGE_KEY } from '../../../src/ui/theme/theme-cache';

const STORAGE_KEY = 'hatch.web.first-paint';
const COLOR = /^#[0-9a-f]{6}$/i;

export type FirstPaint = {
  appearance: 'light' | 'dark';
  background: string;
  foreground?: string;
};

function parse(value: unknown): FirstPaint | null {
  const { appearance, background, foreground } = (value ??
    {}) as Partial<FirstPaint>;
  if (
    (appearance !== 'light' && appearance !== 'dark') ||
    !COLOR.test(String(background))
  )
    return null;
  return {
    appearance,
    background: background!,
    ...(COLOR.test(String(foreground)) ? { foreground } : {}),
  };
}

function read(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}

/** From the theme the React UI drew last (`theme-store.ts`). */
function readReact(): FirstPaint | null {
  const theme = (
    read(THEME_STORAGE_KEY) as {
      theme?: { appearance?: unknown; colors?: object };
    } | null
  )?.theme;
  return parse({ ...theme?.colors, appearance: theme?.appearance });
}

/** What either UI drew last: the React UI's, once it is another than when
 * this page kept its own. Settings, where the theme is picked, are its. */
export function readFirstPaint(): FirstPaint | null {
  const kept = read(STORAGE_KEY) as {
    paint?: unknown;
    react?: unknown;
  } | null;
  const react = readReact();
  const own = parse(kept?.paint);
  if (!own) return react;
  return react && JSON.stringify(react) !== JSON.stringify(kept?.react)
    ? react
    : own;
}

/** Through the page's style object, which its policy allows; a `style`
 * element or attribute it would refuse. */
export function drawFirstPaint(paint: FirstPaint): void {
  const { style } = document.documentElement;
  style.colorScheme = paint.appearance;
  style.setProperty('--hatch-ground', paint.background);
  if (paint.foreground) style.setProperty('--hatch-text', paint.foreground);
}

export function keepFirstPaint(value: FirstPaint): void {
  const paint = parse(value);
  if (!paint) return;
  drawFirstPaint(paint);
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ paint, react: readReact() }),
    );
  } catch {
    // Storage is blocked: the next page starts in the built-in theme.
  }
}
