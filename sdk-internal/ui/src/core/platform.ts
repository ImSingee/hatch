/**
 * Which platform an App runs on, and what that changes in its theme. Pure
 * rules with no `nsh` import: `env.ts` applies them to what NSH and the
 * shell report, and the library's tests check them on their own.
 *
 * An NSH native host reports its OS itself (`platform.os`). The web player
 * always reports `"web"`, so a shell that hosts it in a native app (the
 * Mobile app's WebView, the macOS app) names its platform in
 * `host.params.platform`; a browser names none and keeps the web look, on
 * phones and Macs too. The web player tells only an Android device from its
 * browser (`host.params.deviceOS`), for the keyboard's habits alone
 * (`keyboardPlatform`): naming it a platform would change its look.
 */

/** The platform an App runs on. */
export type HostPlatform =
  | 'ios'
  | 'android'
  | 'macos'
  | 'windows'
  | 'linux'
  | 'web';

/**
 * The habits the components follow: iOS, Android (Material 3), macOS,
 * Windows (Windows 11's Fluent), or the Desk's own look (DESIGN.md) on the
 * web and on Linux. Colours, the accent, the radii scale, icons and content
 * stay the theme's on every look.
 */
export type Look = 'ios' | 'android' | 'macos' | 'windows' | 'web';

/** The touch looks: iOS and Android. */
export type MobileLook = 'ios' | 'android';

/** The pointer looks of a desktop OS: macOS and Windows. */
export type DesktopLook = 'macos' | 'windows';

/** The platforms a web shell may name in `host.params.platform`: the Mobile
 * app's WebView (`ios`, `android`), the macOS app (`macos`) and a Windows
 * shell (`windows`). */
const SHELL_PLATFORMS: readonly string[] = [
  'ios',
  'android',
  'macos',
  'windows',
];

/** The platform from NSH's OS and the shell's launch parameters. */
export function resolvePlatform(
  os: string,
  params: Readonly<Record<string, unknown>>,
): HostPlatform {
  if (os !== 'web') {
    return (['ios', 'android', 'macos', 'windows', 'linux'] as const).includes(
      os as never,
    )
      ? (os as HostPlatform)
      : 'web';
  }
  const named = params.platform;
  return typeof named === 'string' && SHELL_PLATFORMS.includes(named)
    ? (named as HostPlatform)
    : 'web';
}

/**
 * The platform whose software keyboard the App's inputs face. It is the
 * App's platform, except in a plain browser on an Android device, which the
 * web player names in `host.params.deviceOS`: that App keeps the web look,
 * but its keyboards compose the word being typed, as on Android.
 */
export function keyboardPlatform(
  platform: HostPlatform,
  params: Readonly<Record<string, unknown>>,
): HostPlatform {
  return platform === 'web' && params.deviceOS === 'android'
    ? 'android'
    : platform;
}

/** The look of a platform. */
export function lookOf(platform: string): Look {
  return platform === 'ios' ||
    platform === 'android' ||
    platform === 'macos' ||
    platform === 'windows'
    ? platform
    : 'web';
}

type ThemeDocument = {
  cssVars: { theme: Record<string, string | number>; [key: string]: unknown };
};

/** The theme's default face (`tokens.fonts.sans`) and the first family of
 * its `system` stack (`theme/build.ts`): both mean "no face of its own", so
 * on a platform look the App takes the platform's font. */
const PLATFORM_DEFAULT_FACES = ['Nunito', 'PingFang SC'];

/** The platform's own font, with the CJK faces after it. */
const PLATFORM_SANS: Record<Exclude<Look, 'web'>, string> = {
  // SF Pro: the system font, which WebKit and NSH's Apple hosts draw for
  // `system-ui`.
  ios: 'system-ui, -apple-system, PingFang SC, sans-serif',
  android: 'Roboto, Noto Sans SC, system-ui, sans-serif',
  macos: 'system-ui, -apple-system, PingFang SC, sans-serif',
  windows:
    'Segoe UI Variable, Segoe UI, Microsoft YaHei UI, system-ui, sans-serif',
};

/** The radii of a platform's signature shapes, which the theme's radius
 * scale does not set: iOS's sheet corner, Material's bottom sheet and the
 * square checkbox's small corner (iOS draws round ones). Desktops have no
 * bottom sheet and keep the theme's (the window radius). */
const PLATFORM_RADII: Record<Exclude<Look, 'web'>, Record<string, string>> = {
  ios: { 'radius-sheet': '24px' },
  android: { 'radius-sheet': '28px', 'radius-checkbox': '4px' },
  macos: { 'radius-checkbox': '4px' },
  windows: { 'radius-checkbox': '4px' },
};

/**
 * The theme an App applies on `look`. On iOS and Android it gains the
 * platform's signature radii; on every platform look a theme without a face
 * of its own draws with the platform's font (SF Pro, Roboto, Segoe UI
 * Variable); a face the theme names stays. A shell UI in the Desk's design
 * (`deskPhone`) keeps the Desk's face. The web takes the theme as it is.
 */
export function platformTheme<T extends ThemeDocument>(
  theme: T,
  look: Look,
  deskPhone = false,
): T {
  if (look === 'web') return theme;
  const sans = theme.cssVars.theme['font-sans'];
  const first = typeof sans === 'string' ? sans.split(',')[0].trim() : '';
  return {
    ...theme,
    cssVars: {
      ...theme.cssVars,
      theme: {
        ...theme.cssVars.theme,
        ...PLATFORM_RADII[look],
        ...(!deskPhone && PLATFORM_DEFAULT_FACES.includes(first)
          ? { 'font-sans': PLATFORM_SANS[look] }
          : {}),
      },
    },
  };
}
