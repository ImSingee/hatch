import type { ResolvedTheme } from './theme';

/** The glance color names (`GLANCE_COLORS` in the platform API's glance format). */
export const GLANCE_COLOR_NAMES = [
  'foreground',
  'muted',
  'primary',
  'destructive',
  'red',
  'orange',
  'amber',
  'green',
  'teal',
  'blue',
  'violet',
  'pink',
] as const;

/**
 * The colors a glance draws in `theme`: its foreground and muted text, and
 * for the primary, destructive and hue names the shade that reads on the
 * theme's surfaces (the ramp's base in a light theme, one step lighter in a
 * dark one; error text for `destructive`). Shells compute the same from the
 * user's resolved theme; the interpreters carry it for the built-in themes.
 */
export function glanceThemeColors(
  theme: ResolvedTheme,
): Record<(typeof GLANCE_COLOR_NAMES)[number], string> {
  const shade = theme.appearance === 'dark' ? 7 : 6;
  const ramp = (name: keyof ResolvedTheme['ramps']) => theme.ramps[name][shade];
  return {
    foreground: theme.colors.foreground,
    muted: theme.colors['muted-foreground'],
    primary: ramp('primary'),
    destructive: theme.colors['destructive-text'],
    red: ramp('red'),
    orange: ramp('orange'),
    amber: ramp('amber'),
    green: ramp('green'),
    teal: ramp('teal'),
    blue: ramp('blue'),
    violet: ramp('violet'),
    pink: ramp('pink'),
  };
}
