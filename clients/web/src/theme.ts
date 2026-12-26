/**
 * The user's theme, from `/api/theme/native`: for the platform UI
 * (`hatch.theme.get` and the `hatch.theme` event), the native Apps in its
 * frames, which read it again when its key changes, and what the browser
 * draws around the page.
 */
import { keepFirstPaint } from './first-paint';
import type { SurfaceTheme } from './links/link';

type NativeTheme = {
  appearance: 'light' | 'dark';
  key: string;
  theme: { cssVars: { light: Record<string, string> } };
};

/** Where the React UI keeps the accent's name, which a native App draws in
 * until it has read the theme. */
const ACCENT_KEY = 'hatch.accent';

function storedAccent(): string {
  try {
    return localStorage.getItem(ACCENT_KEY) ?? '';
  } catch {
    return '';
  }
}

function drawAround({ appearance, theme }: NativeTheme): void {
  document.documentElement.style.colorScheme = appearance;
  const background = theme.cssVars.light.background;
  if (!background) return;
  let meta = document.querySelector<HTMLMetaElement>(
    'meta[name="theme-color"]',
  );
  if (!meta) {
    meta = document.createElement('meta');
    meta.name = 'theme-color';
    document.head.append(meta);
  }
  meta.content = background;
  keepFirstPaint({
    appearance,
    background,
    foreground: theme.cssVars.light.foreground,
  });
}

export type HostTheme = {
  /** Reads it for the UI's first screen. */
  get(): Promise<unknown>;
  /** The user picked another. */
  changed(): Promise<void>;
  surface(): SurfaceTheme;
};

export function createTheme(options: {
  send: (theme: unknown) => void;
  onSurface: (theme: SurfaceTheme) => void;
}): HostTheme {
  let latest: NativeTheme | undefined;
  let reads = 0;
  const surface = (): SurfaceTheme => ({
    accent: storedAccent(),
    ...(latest ? { themeKey: latest.key } : {}),
  });
  /** The theme, and whether no later read has overtaken this one: then it is
   * that one's theme, once it has arrived. */
  const read = async () => {
    const at = ++reads;
    const response = await fetch('/api/theme/native', { cache: 'no-store' });
    if (!response.ok)
      throw new Error(`The theme did not arrive (HTTP ${response.status}).`);
    const theme = (await response.json()) as NativeTheme;
    const newest = at === reads;
    if (newest) {
      const changed = latest?.key !== theme.key;
      latest = theme;
      drawAround(theme);
      if (changed) options.onSurface(surface());
    }
    return { theme: newest ? theme : (latest ?? theme), newest };
  };
  return {
    get: async () => (await read()).theme,
    async changed() {
      const { theme, newest } = await read();
      if (newest) options.send(theme);
    },
    surface,
  };
}
