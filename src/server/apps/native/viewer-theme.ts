/**
 * Server-only: a viewer's theme for native Apps, as the player and the
 * native hosts apply it: the answer of `/api/theme/native`, and the theme a
 * player page starts with.
 */
import { createHash } from 'node:crypto';
import type { ThemeAppearance } from '../../../../packages/hatch-design-tokens/src';
import type { SdkNshTheme } from '../../../../sdk-internal/definitions';
import type { NativePlayerConfig } from '../../../../sdk-internal/app/src/native-player';
import { inlineJson } from '~lib/inline-script';
import { drawnTheme } from '~server/theme-settings';
import { nshThemeFor } from './nsh-theme';

export type ViewerNativeTheme = {
  appearance: ThemeAppearance;
  /** Changes whenever anything the App would draw changes. */
  key: string;
  theme: SdkNshTheme;
};

/**
 * What native Apps draw for a viewer: with an App's id, the theme they gave
 * that App; else their platform theme. Without a viewer, the default theme.
 */
export async function viewerNativeTheme(
  userId: string | null,
  appId?: string | null,
): Promise<ViewerNativeTheme> {
  const { theme, resolved } = await drawnTheme(userId, appId);
  const nsh = nshThemeFor(resolved);
  return {
    appearance: theme.appearance,
    key: createHash('sha256')
      .update(JSON.stringify(nsh))
      .digest('hex')
      .slice(0, 16),
    theme: nsh,
  };
}

const CONFIG_SCRIPT =
  /(<script type="application\/json" id="hatch-player">)([\s\S]*?)(<\/script>)/;

/**
 * A deployment's player page with the viewer's theme in its config, so the
 * App's first frame is already drawn in it. The page is written once per
 * deployment, so this also reaches players deployed before Apps had themes
 * of their own: they read `theme` nowhere, but start from `themes[accent]`,
 * which holds the same theme for every accent here.
 */
export function withViewerTheme(html: string, viewer: ViewerNativeTheme) {
  return html.replace(CONFIG_SCRIPT, (script, open, json, close) => {
    let config: NativePlayerConfig;
    try {
      config = JSON.parse(json) as NativePlayerConfig;
    } catch {
      return script;
    }
    config.theme = { key: viewer.key, theme: viewer.theme };
    config.themes = Object.fromEntries(
      Object.keys(config.themes ?? {}).map((accent) => [accent, viewer.theme]),
    );
    return `${open}${inlineJson(config)}${close}`;
  });
}

/**
 * Rules that follow a deployment's `player.css`: the page is in the App's
 * colours before NSH draws. The page's policy takes no inline styles, so
 * they are served with the stylesheet.
 */
export function viewerPlayerRules(viewer: ViewerNativeTheme): string {
  const { background, foreground } = viewer.theme.cssVars.light ?? {};
  if (!background || !foreground) return '';
  return (
    `:root { --hatch-player-background: ${background}; }\n` +
    `#status { color: ${foreground}; }\n`
  );
}
