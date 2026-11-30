import { Pressable } from 'react-native';
import { Glyph } from './glyph';
import type { GlyphName } from './glyph.types';
import { byLook, look, weights } from './look';
import { Text } from './text';
import { useAccent, useTheme } from './theme-context';

/**
 * Space a page leaves at its end for the floating action button, so its
 * last content scrolls clear of it.
 */
export const floatingActionClearance = byLook({ ios: 0, android: 64 });

/**
 * A page's primary action as a Material 3 extended floating action button
 * at the bottom end. iOS has no floating actions (the tab bar carries the
 * destination), so it renders nothing there.
 */
export function FloatingAction({
  label,
  hint,
  glyph,
  onPress,
}: {
  label: string;
  hint?: string;
  glyph: GlyphName;
  onPress: () => void;
}) {
  const accent = useAccent();
  const { radii, shadows } = useTheme();
  if (look !== 'android') return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      onPress={onPress}
      android_ripple={{ color: accent.pressed }}
      style={{
        position: 'absolute',
        right: 16,
        bottom: 16,
        minHeight: 56,
        paddingLeft: 16,
        paddingRight: 20,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        borderRadius: radii.lg,
        backgroundColor: accent.fill,
        // A floating button keeps its elevation on Material too.
        boxShadow: shadows.dock,
        overflow: 'hidden',
      }}
    >
      <Glyph name={glyph} size={22} color={accent.onFill} />
      <Text
        style={{
          fontSize: 14,
          lineHeight: 20,
          fontWeight: weights.label,
          letterSpacing: 0.1,
          color: accent.onFill,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}
