/**
 * An App's monogram: the first letter of its name on one of the design
 * tokens' tile fills, which all carry white text. The server draws the same
 * tile for a home-screen shortcut as the Web UI does for its lists.
 */
import tokens from '../../packages/hatch-design-tokens/tokens.json';

const TILE_COLORS: readonly string[] = tokens.tiles;

function hash(seed: string): number {
  let h = 0;
  for (let i = 0; i < seed.length; i += 1) {
    h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return h;
}

/** `seed` is the App's id, so the tint does not change with its name. */
export function appMonogram(
  name: string,
  seed?: string,
): { initial: string; color: string } {
  const first = Array.from(name.trim())[0];
  return {
    initial: first ? first.toUpperCase() : '?',
    color: TILE_COLORS[hash(seed ?? name) % TILE_COLORS.length],
  };
}
