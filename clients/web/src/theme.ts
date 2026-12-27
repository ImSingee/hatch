/**
 * The user's theme, from `/api/theme/native`: for the platform UI
 * (`hatch.theme.get` and the `hatch.theme` event) and what the browser draws
 * around the page, which goes with the App that has the whole of it. The
 * native Apps in the frames read their own: they only hear that one may have
 * changed.
 */
import { drawFirstPaint, keepFirstPaint } from './first-paint';
import type { FirstPaint } from './first-paint';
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

const paintOf = ({ appearance, theme }: NativeTheme): FirstPaint => ({
  appearance,
  background: theme.cssVars.light.background!,
  foreground: theme.cssVars.light.foreground,
});

function drawAround(drawn: NativeTheme): void {
  const { appearance, theme } = drawn;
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
  drawFirstPaint(paintOf(drawn));
}

export type HostTheme = {
  /** Reads it for the UI's first screen. */
  get(): Promise<unknown>;
  /** The user picked another, for everything or for one App. */
  changed(): Promise<void>;
  /** The App that has the whole page, or none. */
  shown(appId: string | null): Promise<void>;
  surface(): SurfaceTheme;
};

export function createTheme(options: {
  send: (theme: unknown) => void;
  onSurface: (theme: SurfaceTheme) => void;
}): HostTheme {
  let latest: NativeTheme | undefined;
  let reads = 0;
  /** An App's theme may change while the user's does not. */
  let changes = 0;
  let front: string | null = null;
  let frontReads = 0;
  const frontThemes = new Map<string, NativeTheme>();
  const surface = (): SurfaceTheme => ({
    accent: storedAccent(),
    ...(latest ? { themeKey: `${latest.key}-${changes}` } : {}),
  });
  let told: string | undefined;
  /** Has the open Apps read their themes again, once for each change. */
  const tell = () => {
    const now = surface();
    if (now.themeKey === told) return;
    told = now.themeKey;
    options.onSurface(now);
  };
  const ask = async (appId?: string) => {
    const query = appId ? `?app=${encodeURIComponent(appId)}` : '';
    const response = await fetch(`/api/theme/native${query}`, {
      cache: 'no-store',
    });
    if (!response.ok)
      throw new Error(`The theme did not arrive (HTTP ${response.status}).`);
    return (await response.json()) as NativeTheme;
  };
  /** What the browser draws around the page, as far as it is known. */
  const redraw = () => {
    // The next page starts in the user's own, whatever is in front now.
    if (latest) keepFirstPaint(paintOf(latest));
    const theme = (front && frontThemes.get(front)) || latest;
    if (theme) drawAround(theme);
  };
  const readFront = async () => {
    if (!front) return;
    const appId = front;
    const at = ++frontReads;
    // Without an answer it stays as it is.
    const theme = await ask(appId).catch(() => undefined);
    if (!theme || at !== frontReads) return;
    frontThemes.set(appId, theme);
    redraw();
  };
  /** The theme, and whether no later read has overtaken this one: then it is
   * that one's theme, once it has arrived. */
  const read = async () => {
    const at = ++reads;
    const theme = await ask();
    const newest = at === reads;
    if (newest) {
      latest = theme;
      redraw();
      tell();
    }
    return { theme: newest ? theme : (latest ?? theme), newest };
  };
  return {
    get: async () => (await read()).theme,
    async changed() {
      changes += 1;
      try {
        const [{ theme, newest }] = await Promise.all([read(), readFront()]);
        if (newest) options.send(theme);
      } finally {
        // The theme that changed may be an App's, whatever became of this read.
        tell();
      }
    },
    async shown(appId) {
      front = appId;
      redraw();
      await readFront();
    },
    surface,
  };
}
