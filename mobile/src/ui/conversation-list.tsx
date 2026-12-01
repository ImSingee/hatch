import { Pressable, StyleSheet, View } from 'react-native';
import { Glyph } from './glyph';
import { byLook, controls, look, raised } from './look';
import { Text, useType } from './text';
import { pill } from './theme';
import { useAccent, usePalette, useTheme } from './theme-context';

// The Agent page's list: the card that starts a conversation and a row per
// conversation, each in the platform's habits. The page keeps selection,
// creation and navigation.

/** The card that starts a conversation, above the list. */
export function StartCard({
  busy,
  onPress,
}: {
  busy: boolean;
  onPress: () => void;
}) {
  const accent = useAccent();
  const c = usePalette();
  const { radii, shadows } = useTheme();
  const type = useType();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="New conversation"
      accessibilityHint="Creates a conversation and opens it"
      accessibilityState={{ busy, disabled: busy }}
      disabled={busy}
      onPress={onPress}
      android_ripple={{ color: c.pressed }}
      style={({ pressed }) => ({
        backgroundColor: look === 'ios' && pressed ? c.muted : c.card,
        // iOS: a raised sheet; Material: a filled card, no elevation.
        borderRadius: byLook({ ios: radii.window, android: radii.lg }),
        boxShadow: raised(shadows.dock),
        padding: byLook({ ios: 18, android: 16 }),
        flexDirection: 'row',
        alignItems: 'center',
        gap: 16,
        opacity: busy ? 0.6 : 1,
        overflow: 'hidden',
      })}
    >
      <View style={{ flex: 1, gap: 4 }}>
        <Text style={type.title}>
          {busy ? 'Starting…' : 'What should we make?'}
        </Text>
        <Text style={type.callout}>
          Describe an App, a fix or a half-formed idea.
        </Text>
      </View>
      <View
        style={{
          width: byLook({ ios: 44, android: 56 }),
          height: byLook({ ios: 44, android: 56 }),
          // Material: a floating action button's shape.
          borderRadius: byLook({ ios: pill, android: radii.lg }),
          backgroundColor: accent.fill,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Glyph
          name="plus"
          size={byLook({ ios: 18, android: 24 })}
          color={accent.onFill}
        />
      </View>
    </Pressable>
  );
}

/**
 * A conversation in the list. iOS: a row of an inset grouped list, the
 * date's conversations on one card; Android: a Material list item on the
 * ground. Beside an open conversation, its row is drawn selected.
 */
export function ConversationRow({
  title,
  stamp: updated,
  messages,
  current,
  first,
  last,
  onPress,
}: {
  title: string;
  stamp: string;
  messages: number;
  current: boolean;
  first: boolean;
  last: boolean;
  onPress: () => void;
}) {
  const accent = useAccent();
  const c = usePalette();
  const { radii } = useTheme();
  const type = useType();
  const ink = current ? accent.onFill : c.ink;
  const soft = current ? accent.onFill : c.inkSoft;
  const text = (
    <>
      <Text
        style={[
          // A list item's headline: iOS's body row, Material's 16/500.
          byLook({ ios: type.body, android: type.heading }),
          { flex: 1, color: ink },
        ]}
        numberOfLines={2}
      >
        {title}
      </Text>
      <Text
        maxFontSizeMultiplier={1.4}
        numberOfLines={1}
        style={[type.small, { color: soft }]}
      >
        {updated}
      </Text>
    </>
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${messages} messages, updated ${updated}`}
      accessibilityState={{ selected: current }}
      onPress={onPress}
      android_ripple={current ? undefined : { color: c.pressed }}
      style={({ pressed }) =>
        look === 'ios'
          ? {
              backgroundColor: current
                ? accent.fill
                : pressed
                  ? c.hover
                  : c.card,
              borderTopLeftRadius: first ? radii.md : 0,
              borderTopRightRadius: first ? radii.md : 0,
              borderBottomLeftRadius: last ? radii.md : 0,
              borderBottomRightRadius: last ? radii.md : 0,
              paddingLeft: controls.inset,
            }
          : {
              minHeight: controls.row,
              paddingHorizontal: 16,
              paddingVertical: 8,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 16,
              borderRadius: radii.md,
              backgroundColor: current ? accent.fill : 'transparent',
              overflow: 'hidden',
            }
      }
    >
      {look === 'ios' ? (
        <View
          style={{
            minHeight: controls.row,
            paddingVertical: 11,
            paddingRight: 14,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
            borderBottomWidth: last || current ? 0 : StyleSheet.hairlineWidth,
            borderBottomColor: c.hairline,
          }}
        >
          {text}
          <Glyph
            name="chevron"
            size={13}
            color={current ? accent.onFill : c.outline}
          />
        </View>
      ) : (
        text
      )}
    </Pressable>
  );
}
