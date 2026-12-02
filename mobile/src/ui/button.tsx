import { Pressable, View } from 'react-native';
import { useAccent, usePalette, useStatus, useTheme } from './theme-context';
import { Glyph } from './glyph';
import type { GlyphName } from './glyph.types';
import { Text } from './text';
import { pill } from './theme';
import { byLook, controls, look, raised, weights } from './look';

type Variant = 'primary' | 'secondary' | 'quiet' | 'danger' | 'muted';

export type ButtonProps = {
  label: string;
  onPress: () => void;
  variant?: Variant;
  size?: 'large' | 'regular' | 'small';
  glyph?: GlyphName;
  /** Drawn after the label, such as the arrow of a link that leaves. */
  trailingGlyph?: GlyphName;
  disabled?: boolean;
  /** A chosen answer: drawn selected, also to assistive technology. */
  selected?: boolean;
  /** Cannot be pressed, but not dimmed: an answer already given. */
  readOnly?: boolean;
  busy?: boolean;
  fullWidth?: boolean;
  /** Keep the label on one line, cut off where the button runs out of room. */
  singleLine?: boolean;
  accessibilityHint?: string;
};

/**
 * Buttons follow the platform. iOS: the accent fill for the one prominent
 * action of a view (50 points with the theme's corners when large, a
 * capsule otherwise), grey capsules with accent text for the rest, plain
 * accent text for quiet ones. Android: Material 3 pills, 48 dp (40 small):
 * filled, outlined, text and tonal.
 */
export function Button({
  label,
  onPress,
  variant = 'primary',
  size = 'regular',
  glyph,
  trailingGlyph,
  disabled,
  selected,
  readOnly,
  busy,
  fullWidth,
  singleLine,
  accessibilityHint,
}: ButtonProps) {
  const accent = useAccent();
  const c = usePalette();
  const status = useStatus();
  const { radii } = useTheme();
  const tone = {
    primary: {
      bg: accent.fill,
      down: accent.pressed,
      fg: accent.onFill,
      border: 'transparent',
    },
    secondary: byLook({
      ios: {
        bg: c.muted,
        down: c.pressed,
        fg: accent.ink,
        border: 'transparent',
      },
      // Outlined.
      android: {
        bg: 'transparent',
        down: c.pressed,
        fg: accent.ink,
        border: c.outline,
      },
    }),
    quiet: {
      bg: 'transparent',
      down: c.pressed,
      fg: accent.ink,
      border: 'transparent',
    },
    danger: {
      bg: status.danger.tint,
      down: status.danger.tintStrong,
      fg: status.danger.ink,
      border: 'transparent',
    },
    // A link among answers: grey, never mistaken for one.
    muted: { bg: c.muted, down: c.pressed, fg: c.ink, border: 'transparent' },
  }[variant];
  const unavailable = Boolean(disabled || busy || readOnly);
  const height = controls.button[size];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{
        disabled: unavailable,
        busy: Boolean(busy),
        ...(selected === undefined ? {} : { selected }),
      }}
      disabled={unavailable}
      onPress={onPress}
      // The pressable keeps the platform's full touch target (44pt, 48dp);
      // a smaller button draws its shape inside it, since a hit slop cannot
      // reach past a tight parent row.
      style={{
        minHeight: Math.max(height, controls.target),
        justifyContent: 'center',
        alignSelf: fullWidth ? 'stretch' : 'flex-start',
        opacity: unavailable && !readOnly ? 0.5 : 1,
      }}
    >
      {({ pressed }) => (
        <View
          style={{
            minHeight: height,
            paddingHorizontal:
              variant === 'quiet'
                ? byLook({ ios: 10, android: 12 })
                : size === 'small'
                  ? 14
                  : byLook({ ios: 20, android: 24 }),
            paddingVertical: 6,
            borderRadius: look === 'ios' && size === 'large' ? radii.md : pill,
            borderWidth: 1,
            borderColor: tone.border,
            backgroundColor: pressed ? tone.down : tone.bg,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
          }}
        >
          {glyph ? (
            <Glyph
              name={glyph}
              size={byLook({ ios: size === 'small' ? 12 : 15, android: 18 })}
              color={tone.fg}
            />
          ) : null}
          <Text
            numberOfLines={singleLine ? 1 : undefined}
            style={{
              color: tone.fg,
              ...controls.buttonText[size],
              fontWeight: weights.label,
              textAlign: 'center',
              flexShrink: 1,
            }}
          >
            {label}
          </Text>
          {trailingGlyph ? (
            <Glyph
              name={trailingGlyph}
              size={size === 'small' ? 11 : 13}
              color={tone.fg}
            />
          ) : null}
        </View>
      )}
    </Pressable>
  );
}

/**
 * The square an `IconButton` of `size` takes: the circle, grown to the
 * platform's touch target (44 points, 48 dp) when it is smaller.
 */
export function iconButtonTarget(size: number): number {
  return Math.max(size, controls.target);
}

/**
 * A round control for toolbar-style actions, at least the platform's touch
 * target (44 points, 48 dp).
 */
export function IconButton({
  label,
  glyph,
  onPress,
  tone = 'card',
  disabled,
  size = 44,
}: {
  label: string;
  glyph: GlyphName;
  onPress: () => void;
  /**
   * `bar`: an action in a page's title row, like a bar button (iOS: the
   * accent glyph; Android: a standard icon button). `float`: a control that
   * floats on its own surface over content it does not own, such as an App
   * (iOS: a raised card circle; Android: a tonal icon button).
   */
  tone?:
    | 'card'
    | 'accent'
    | 'ink'
    | 'clear'
    | 'tint'
    | 'sunken'
    | 'bar'
    | 'float';
  disabled?: boolean;
  size?: number;
}) {
  const accent = useAccent();
  const c = usePalette();
  const colors = {
    card: { bg: c.card, fg: c.ink },
    accent: { bg: accent.fill, fg: accent.onFill },
    ink: { bg: c.ink, fg: c.card },
    clear: { bg: 'transparent', fg: c.inkSoft },
    tint: { bg: accent.tint, fg: accent.ink },
    sunken: { bg: c.sunken, fg: c.inkSoft },
    bar: byLook({
      ios: { bg: 'transparent', fg: accent.ink },
      android: { bg: 'transparent', fg: c.ink },
    }),
    float: byLook({
      ios: { bg: c.card, fg: c.ink },
      android: { bg: c.muted, fg: c.ink },
    }),
  }[tone];
  const { shadows } = useTheme();
  const target = iconButtonTarget(size);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={6}
      style={({ pressed }) => ({
        width: target,
        height: target,
        alignItems: 'center',
        justifyContent: 'center',
        opacity: disabled ? 0.5 : pressed ? 0.7 : 1,
      })}
    >
      <View
        style={{
          width: size,
          height: size,
          borderRadius: pill,
          backgroundColor: colors.bg,
          boxShadow: tone === 'float' ? raised(shadows.card) : undefined,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Glyph
          name={glyph}
          size={
            tone === 'bar' || tone === 'float'
              ? byLook({ ios: tone === 'bar' ? 20 : 17, android: 24 })
              : Math.round(size * 0.38)
          }
          color={colors.fg}
        />
      </View>
    </Pressable>
  );
}
