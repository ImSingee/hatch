// What each phone platform changes in the app's look. The brand stays the
// theme's everywhere (colours, the accent, App icons, the radius scale,
// content and copy); type, weights and the shapes of controls follow the
// platform: iOS's Human Interface Guidelines, or Material 3 on Android.
// Pure rules, so tests can check them without React Native; `look.ts`
// applies them to the platform the app runs on.

/** The habits the app's own screens follow. */
export type Look = 'ios' | 'android';

type Weight = '400' | '500' | '600' | '700';

/**
 * Weight roles. iOS draws SF Pro, whose hierarchy is regular body,
 * semibold headlines and bold large titles; Material draws Roboto at
 * regular and medium only.
 */
export function weightsFor(look: Look) {
  return look === 'ios'
    ? ({ body: '400', strong: '500', label: '600', heading: '700' } as const)
    : ({ body: '400', strong: '500', label: '500', heading: '500' } as const);
}

export type Weights = { [K in keyof ReturnType<typeof weightsFor>]: Weight };

/**
 * The theme's sans faces that mean "no face of its own": the default
 * (Nunito) and `system`. On a phone they draw with the platform's font,
 * SF Pro or Roboto, as Apps built with `@hatch/ui` do there. Any other face
 * a theme names stays.
 */
const PLATFORM_DEFAULT_FACES = ['Nunito', 'system'];

/** The font family a theme's face draws with; `undefined` is the platform's. */
export function faceFor(
  name: string,
  role: 'sans' | 'mono',
): string | undefined {
  if (name === 'system') return undefined;
  if (role === 'sans' && PLATFORM_DEFAULT_FACES.includes(name))
    return undefined;
  return name;
}

type Role = {
  fontSize: number;
  lineHeight: number;
  fontWeight: Weight;
  letterSpacing?: number;
};

/**
 * The type scale by role. iOS takes the Dynamic Type defaults (Large Title,
 * Title 2, Headline, Body, Subheadline, Footnote, Caption 1); Android the
 * Material 3 roles (Headline Medium, Title Large, Title Medium, Body Large,
 * Body Medium, Label Medium, Title Small).
 */
export function typeFor(
  look: Look,
): Record<
  | 'display'
  | 'title'
  | 'heading'
  | 'body'
  | 'callout'
  | 'small'
  | 'caption'
  | 'meta'
  | 'mono'
  | 'bar'
  | 'label'
  | 'headline',
  Role
> {
  const w = weightsFor(look);
  return look === 'ios'
    ? {
        /** Large Title: a top-level page's own title. */
        display: { fontSize: 34, lineHeight: 41, fontWeight: w.heading },
        title: { fontSize: 22, lineHeight: 28, fontWeight: w.heading },
        heading: { fontSize: 17, lineHeight: 22, fontWeight: w.label },
        body: { fontSize: 17, lineHeight: 22, fontWeight: w.body },
        callout: { fontSize: 15, lineHeight: 20, fontWeight: w.body },
        small: { fontSize: 13, lineHeight: 18, fontWeight: w.body },
        caption: { fontSize: 12, lineHeight: 16, fontWeight: w.body },
        /** A grouped list's header, in sentence case above its rows. */
        meta: { fontSize: 13, lineHeight: 18, fontWeight: w.strong },
        mono: { fontSize: 12, lineHeight: 18, fontWeight: w.body },
        /** A navigation bar's title. */
        bar: { fontSize: 17, lineHeight: 22, fontWeight: w.label },
        /** Title 1: a page's subject below its navigation bar (an App's name). */
        headline: { fontSize: 28, lineHeight: 34, fontWeight: w.heading },
        /** A control's label (Subheadline, semibold). */
        label: { fontSize: 15, lineHeight: 20, fontWeight: w.label },
      }
    : {
        /** Headline Medium: Home's greeting. */
        display: { fontSize: 28, lineHeight: 36, fontWeight: w.body },
        title: { fontSize: 22, lineHeight: 28, fontWeight: w.body },
        heading: { fontSize: 16, lineHeight: 24, fontWeight: w.strong },
        body: { fontSize: 16, lineHeight: 24, fontWeight: w.body },
        callout: { fontSize: 14, lineHeight: 20, fontWeight: w.body },
        small: { fontSize: 14, lineHeight: 20, fontWeight: w.body },
        caption: { fontSize: 12, lineHeight: 16, fontWeight: w.strong },
        /** Title Small: a list section's header. */
        meta: { fontSize: 14, lineHeight: 20, fontWeight: w.strong },
        mono: { fontSize: 13, lineHeight: 20, fontWeight: w.body },
        /** Title Large: the top app bar's title. */
        bar: { fontSize: 22, lineHeight: 28, fontWeight: w.strong },
        /** Headline Small: a page's subject below its top app bar. */
        headline: { fontSize: 24, lineHeight: 32, fontWeight: w.body },
        /** Label Large: chips, buttons and floating action buttons. */
        label: {
          fontSize: 14,
          lineHeight: 20,
          fontWeight: w.label,
          letterSpacing: 0.1,
        },
      };
}

/**
 * Control sizes. iOS: 44-point rows and bar buttons, 50-point prominent
 * buttons with continuous corners. Material 3: 48-dp targets and pill
 * buttons, 40 dp for small ones, a 64-dp top app bar.
 */
export function controlsFor(look: Look) {
  return look === 'ios'
    ? {
        target: 44,
        button: { small: 34, regular: 44, large: 50 },
        /** A button's label: Subheadline, Callout-sized and Headline. */
        buttonText: {
          small: { fontSize: 14, letterSpacing: 0 },
          regular: { fontSize: 15, letterSpacing: 0 },
          large: { fontSize: 17, letterSpacing: 0 },
        },
        /** Grouped list rows. */
        row: 44,
        /** Leading space of a row's text, where its separator starts. */
        inset: 16,
        bar: 44,
      }
    : {
        target: 48,
        button: { small: 40, regular: 48, large: 48 },
        /** Label Large on every Material button. */
        buttonText: {
          small: { fontSize: 14, letterSpacing: 0.1 },
          regular: { fontSize: 14, letterSpacing: 0.1 },
          large: { fontSize: 14, letterSpacing: 0.1 },
        },
        row: 56,
        inset: 20,
        bar: 64,
      };
}
