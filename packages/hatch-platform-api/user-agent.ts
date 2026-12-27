/**
 * What signed in, read from the `User-Agent` a login session was made with
 * (`AccountService.ListLoginSessions`). Pure and shared: each client words it
 * in the user's language.
 */

export type DeviceKind = 'desktop' | 'mobile' | 'tablet' | 'unknown';

export type UserAgentSummary = {
  kind: DeviceKind;
  /** Product names, which no language translates. */
  browser: string | null;
  os: string | null;
  /** What names itself instead of a browser or a system: a command line tool,
   * a script. */
  product: string | null;
};

// Order matters: Chromium-based browsers also send `Chrome/`, and most
// browsers also send `Safari/`.
const BROWSERS: readonly (readonly [RegExp, string])[] = [
  [/\bEdg(?:e|A|iOS)?\//, 'Edge'],
  [/\b(?:OPR|OPiOS)\//, 'Opera'],
  [/\bSamsungBrowser\//, 'Samsung Internet'],
  [/\b(?:Firefox|FxiOS)\//, 'Firefox'],
  [/\b(?:HeadlessChrome|Chrome|CriOS|Chromium)\//, 'Chrome'],
  [/\bVersion\/[\d.]+.*\bSafari\//, 'Safari'],
];

// Order matters: iOS sends `like Mac OS X` and Android sends `Linux`.
const SYSTEMS: readonly (readonly [RegExp, string, DeviceKind])[] = [
  [/\biPad\b/, 'iPadOS', 'tablet'],
  [/\b(?:iPhone|iPod)\b/, 'iOS', 'mobile'],
  [/\bAndroid\b/, 'Android', 'tablet'],
  [/\bCrOS\b/, 'ChromeOS', 'desktop'],
  [/\bWindows\b/, 'Windows', 'desktop'],
  [/\bMac OS X\b|\bMacintosh\b/, 'macOS', 'desktop'],
  [/\bLinux\b/, 'Linux', 'desktop'],
];

export function readUserAgent(
  userAgent: string | null | undefined,
): UserAgentSummary {
  const ua = userAgent?.trim();
  if (!ua) return { kind: 'unknown', browser: null, os: null, product: null };
  const browser = BROWSERS.find(([pattern]) => pattern.test(ua))?.[1] ?? null;
  const system = SYSTEMS.find(([pattern]) => pattern.test(ua));
  const os = system?.[1] ?? null;
  // Android phones identify as `Mobile`; Android tablets omit it.
  const kind =
    os === 'Android' && /\bMobile\b/.test(ua)
      ? 'mobile'
      : (system?.[2] ?? 'unknown');
  // Clients that are no browser lead with their own product token.
  const [product] = ua.split(/\s/, 1);
  return {
    kind,
    browser,
    os,
    product: browser || os || product.startsWith('Mozilla/') ? null : product,
  };
}
