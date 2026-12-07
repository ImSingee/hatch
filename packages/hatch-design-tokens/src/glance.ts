import { contrast } from './color';
import { TEXT_SHADE, type ResolvedTheme } from './theme';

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
 * The colors a glance draws in `theme`: its foreground and muted text, its
 * error text for `destructive`, and for the primary and hue names the first
 * of the ramp's text shades (7, then 8 and 9) that reads at 4.5:1 or better
 * on every surface text sits on (background, card and muted), so a host may
 * draw any of them behind a glance. Shells compute the same from the user's
 * resolved theme; the interpreters carry it for the built-in themes.
 */
export function glanceThemeColors(
  theme: ResolvedTheme,
): Record<(typeof GLANCE_COLOR_NAMES)[number], string> {
  const surfaces = [
    theme.colors.background,
    theme.colors.card,
    theme.colors.muted,
  ];
  const ramp = (name: keyof ResolvedTheme['ramps']) => {
    const shades = theme.ramps[name];
    const candidates = [shades[TEXT_SHADE], shades[8], shades[9]];
    return (
      candidates.find((color) =>
        surfaces.every((surface) => contrast(color, surface) >= 4.5),
      ) ?? shades[9]
    );
  };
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
