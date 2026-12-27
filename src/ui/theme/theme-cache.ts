/**
 * Where a browser keeps the last theme it drew (`theme-store.ts` reads and
 * writes it), apart from React so the server can fill it too: a WebView the
 * sign-in handoff signs in starts with an empty store.
 */
import type { ResolvedTheme } from '../../../packages/hatch-design-tokens/src';
import type { AccentName } from './accents';

export type WebThemeState = {
  /** null: the theme shows its own primary. */
  accent: AccentName | null;
  /** The active theme, with the accent applied. */
  theme: ResolvedTheme;
};

export const THEME_STORAGE_KEY = 'hatch.theme.v2';

/** Where the platform UI's page keeps what it drew after React last did
 * (`clients/web/src/first-paint.ts`); gone when React draws a theme. */
export const FIRST_PAINT_STORAGE_KEY = 'hatch.web.first-paint';

/**
 * A script that remembers `state`, so the browser's next page is drawn in it
 * from its first paint, in either web UI. A theme's name is a user's text: nothing in it ends
 * the `<script>` it stands in.
 */
export function rememberThemeScript(state: WebThemeState): string {
  const value = JSON.stringify(JSON.stringify(state)).replaceAll(
    '<',
    '\\u003c',
  );
  return `try{localStorage.setItem(${JSON.stringify(THEME_STORAGE_KEY)},${value});localStorage.removeItem(${JSON.stringify(FIRST_PAINT_STORAGE_KEY)})}catch(x){}`;
}
