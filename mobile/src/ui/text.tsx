import {
  StyleSheet,
  Text as NativeText,
  type TextProps,
  useWindowDimensions,
} from 'react-native';
import { themedStyles } from './theme-context';
import { typeFor } from './habits';
import { look, weights } from './look';
import type { MobileTheme } from './theme';

// Every text in the app is in the theme's sans face (the platform's font
// unless the theme names its own) at the body weight unless a style says
// otherwise. The key refreshes native text layout on Dynamic Type
// changes without resetting screen state.
export function Text({ style, ...props }: TextProps) {
  const { fontScale } = useWindowDimensions();
  const base = useBase();
  return <NativeText key={fontScale} {...props} style={[base.text, style]} />;
}

const useBase = themedStyles((t) =>
  StyleSheet.create({
    text: {
      fontFamily: t.fonts.sans,
      fontWeight: weights.body,
      color: t.palette.ink,
    },
  }),
);

/**
 * The type scale by role, on this platform's habits (`typeFor` in
 * `habits.ts`): iOS's Dynamic Type defaults in SF Pro, Material 3's roles
 * in Roboto. Colours stay the theme's. Components read it with `useType()`;
 * other themed styles that build on it call `typeScale`.
 */
export function typeScale(t: MobileTheme) {
  const role = typeFor(look);
  const ink = { color: t.palette.ink };
  const soft = { color: t.palette.inkSoft };
  return StyleSheet.create({
    /** A top-level page's title: iOS's Large Title, Material's headline. */
    display: { ...role.display, ...ink },
    title: { ...role.title, ...ink },
    /** A page's subject below its bar, such as an App's name. */
    headline: { ...role.headline, ...ink },
    heading: { ...role.heading, ...ink },
    body: { ...role.body, ...ink },
    callout: { ...role.callout, ...soft },
    small: { ...role.small, ...soft },
    /** Timestamps, counts and other one-line facts. */
    caption: { ...role.caption, ...soft },
    /** Group label above a list or a grid. */
    meta: { ...role.meta, ...soft },
    /** Code, identifiers and values a person may copy. */
    mono: { ...role.mono, fontFamily: t.fonts.mono, ...soft },
    /** A bar's title: iOS's navigation bar, Material's top app bar. */
    bar: { ...role.bar, ...ink },
    /** A control's label: chips, floating action buttons. */
    label: { ...role.label, ...ink },
  });
}

export const useType = themedStyles(typeScale);
