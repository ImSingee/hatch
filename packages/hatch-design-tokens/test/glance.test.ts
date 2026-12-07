import { describe, expect, it } from 'vitest';
import tokens from '../tokens.json';
import {
  GLANCE_COLOR_NAMES,
  THEME_PRESET_NAMES,
  contrast,
  glanceThemeColors,
  resolvePreset,
} from '../src';

const ACCENTS = [null, ...Object.values(tokens.accents)];

describe('glance colors', () => {
  it.each(THEME_PRESET_NAMES)(
    'read at 4.5:1 or better on every %s text surface, with every accent',
    (name) => {
      for (const accent of ACCENTS) {
        const theme = resolvePreset(name, accent);
        const colors = glanceThemeColors(theme);
        for (const surface of [
          theme.colors.background,
          theme.colors.card,
          theme.colors.muted,
        ]) {
          for (const color of GLANCE_COLOR_NAMES) {
            expect(
              contrast(colors[color], surface),
              `${color} ${colors[color]} on ${surface} (${name}, ${accent})`,
            ).toBeGreaterThanOrEqual(4.5);
          }
        }
      }
    },
  );
});
