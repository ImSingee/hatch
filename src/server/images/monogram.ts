/** Server-only: an App's monogram tile as a PNG. */
import sharp from 'sharp';
import { appMonogram } from '~lib/app-monogram';

/**
 * Writing systems the image's fonts can draw (`fonts-wqy-microhei` and the
 * DejaVu fonts `fontconfig-config` brings; see the Dockerfile). A letter of
 * another one would come out as a box with its code, so the tile stays plain.
 */
const DRAWABLE =
  /^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Arabic}\p{Script=Hebrew}0-9?]$/u;

/** A square, opaque tile of `size` pixels; the system rounds its corners. */
export function monogramPng(
  name: string,
  seed: string,
  size: number,
): Promise<Buffer> {
  const { initial, color } = appMonogram(name, seed);
  const text = DRAWABLE.test(initial)
    ? `<text x="50%" y="50%" dy="0.36em" text-anchor="middle" font-family="sans-serif" font-weight="700" font-size="${size / 2}" fill="#fff">${initial}</text>`
    : '';
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">` +
    `<rect width="100%" height="100%" fill="${color}"/>${text}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}
