/**
 * For a shell UI that draws one part of its screen in another theme than the
 * rest (`@hatch/ui/surfaces`): an App's title, messages and card, in the
 * theme the user gave that App. Never used in an App.
 *
 * NSH has one theme per engine. The other themes' colours are more tokens of
 * that one, each name behind a prefix of its theme, and the components in
 * such a part name those in their classes, in every state of a control.
 * Radii and fonts stay the shell's.
 */
import { context } from 'nsh';
import type { JSX } from 'nsh';
import builtInTheme from '../theme.json';
import type { ThemeColor } from './tokens.gen';

/** The theme the components below draw in, by the name it was defined with
 * (`defineTheme`); `null`: the engine's own. */
export const ThemeScopeContext = context<() => string | null>(() => null);

/** The theme of an item's page in a `ListDetailPage`, by the item's key,
 * while that page has the whole width; beside the list, or a sidebar, it
 * stays in the theme of those. `null`: the engine's. */
export const DetailThemeContext = context<
  ((key: string) => string | null) | null
>(null);

/** Draws `children` in a defined theme; `null`: in the engine's own. */
export function ThemeScope(props: {
  theme: () => string | null;
  children?: JSX.Element;
}): JSX.Element {
  return ThemeScopeContext.Provider({
    value: () => props.theme(),
    get children() {
      return props.children;
    },
  });
}

const BUILT_IN: Record<string, string> = builtInTheme.cssVars.light;

const prefixes = new Map<string, string>();
const colors = new Map<string, Record<string, string | number>>();

/** Keeps `light` as the theme `name`; `core/mount.tsx` gives it to NSH. A
 * colour it leaves out is the built-in theme's. Returns how to keep what was
 * there before instead. */
export function keepTheme(
  name: string,
  light: Record<string, string | number>,
): () => void {
  const before = colors.get(name);
  if (!prefixes.has(name)) prefixes.set(name, `scope${prefixes.size}-`);
  colors.set(name, { ...BUILT_IN, ...light });
  return () => {
    if (before) colors.set(name, before);
    else colors.delete(name);
  };
}

/** The prefix of the colours kept under `name`, if any are. */
function prefixOf(name: string | null): string | undefined {
  return name !== null && colors.has(name) ? prefixes.get(name) : undefined;
}

/** Every kept theme's colours, by their tokens in the engine's theme. */
export function scopedTokens(): Record<string, string | number> {
  const tokens: Record<string, string | number> = {};
  for (const [name, own] of colors)
    for (const [token, value] of Object.entries(own))
      tokens[`${prefixes.get(name)}${token}`] = value;
  return tokens;
}

/** The colour utilities the components use, after any variants. */
const COLOR_CLASS =
  /(^|[\s:])(bg|text|outline|border(?:-[trblxy])?)-([a-z][a-z0-9-]*)/g;

const painted = new Map<string, string>();

function paint(scope: string | null, classes: string): string {
  const prefix = prefixOf(scope);
  if (prefix === undefined) return classes;
  const key = `${prefix} ${classes}`;
  let result = painted.get(key);
  if (result === undefined) {
    result = classes.replace(COLOR_CLASS, (whole, before, utility, token) =>
      Object.hasOwn(BUILT_IN, token)
        ? `${before}${utility}-${prefix}${token}`
        : whole,
    );
    painted.set(key, result);
  }
  return result;
}

/** Gives a component's classes the colours of the theme it is in. Call it
 * where the component starts, and the result where a class is set. */
export function usePaint(): (classes: string) => string {
  const scope = ThemeScopeContext();
  return (classes) => paint(scope(), classes);
}

/** As `usePaint`, for a colour token. */
export function useColor(): (color: ThemeColor) => ThemeColor {
  const scope = ThemeScopeContext();
  return (color) => {
    const prefix = prefixOf(scope());
    return prefix === undefined ? color : (`${prefix}${color}` as ThemeColor);
  };
}
