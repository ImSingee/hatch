/** The colours of a theme document, and picking one by its hue. */

export type Rgb = { r: number; g: number; b: number };
/** Hue 0–360, saturation and brightness 0–100. */
export type Hsb = { h: number; s: number; b: number };

const HEX = /^#(?:([0-9a-f]{3})|([0-9a-f]{6}))$/i;
const RGB =
  /^rgb\(\s*(\d{1,3})(?:\s*,\s*|\s+)(\d{1,3})(?:\s*,\s*|\s+)(\d{1,3})\s*\)$/i;

/** What a theme takes for a colour: `#RGB`, `#RRGGBB` or `rgb(r g b)`; `null`
 * for anything else, half-typed ones too. */
export function parseColor(text: string): Rgb | null {
  const value = text.trim();
  const hex = HEX.exec(value);
  if (hex) {
    const digits = hex[2] ?? [...hex[1]].map((digit) => digit + digit).join('');
    const number = Number.parseInt(digits, 16);
    return { r: (number >> 16) & 255, g: (number >> 8) & 255, b: number & 255 };
  }
  const [r, g, b] = RGB.exec(value)?.slice(1).map(Number) ?? [];
  return b !== undefined && Math.max(r, g, b) <= 255 ? { r, g, b } : null;
}

export function toHex({ r, g, b }: Rgb): string {
  return `#${[r, g, b]
    .map((part) => part.toString(16).padStart(2, '0'))
    .join('')}`.toUpperCase();
}

export function toHsb({ r, g, b }: Rgb): Hsb {
  const max = Math.max(r, g, b);
  const range = max - Math.min(r, g, b);
  let h = 0;
  if (range > 0) {
    if (max === r) h = (g - b) / range;
    else if (max === g) h = (b - r) / range + 2;
    else h = (r - g) / range + 4;
  }
  return {
    h: (h * 60 + 360) % 360,
    s: max === 0 ? 0 : (range / max) * 100,
    b: (max / 255) * 100,
  };
}

export function fromHsb({ h, s, b }: Hsb): Rgb {
  const part = (offset: number) => {
    const at = (offset + h / 60) % 6;
    const share = Math.max(0, Math.min(at, 4 - at, 1));
    return Math.round((b / 100) * (1 - (s / 100) * share) * 255);
  };
  return { r: part(5), g: part(3), b: part(1) };
}
