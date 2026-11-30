import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Glyph } from './glyph';
import { controls, look, weights } from './look';
import { Text, useType } from './text';
import { useAccent, usePalette, useTheme } from './theme-context';

type Option<T extends string> = { value: T; label: string; count?: number };

/** The drawn height of a segment track (iOS) and of a filter chip (Android). */
const TRACK = 32;
const CHIP = 32;

/**
 * One choice among a few views of a list. iOS: a segmented control, a
 * grey track with the selected segment raised on a card. Android: Material
 * 3 filter chips, outlined, the selected one tonal with a check. Each option
 * keeps the platform's full touch target (44 points, 48 dp) and draws the
 * compact control inside it, since a hit slop cannot reach past its parent.
 */
export function ScopeTabs<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: Option<T>[];
  value: T;
  onChange: (value: T) => void;
  label: string;
}) {
  return look === 'ios' ? (
    <Segmented
      options={options}
      value={value}
      onChange={onChange}
      label={label}
    />
  ) : (
    <Chips options={options} value={value} onChange={onChange} label={label} />
  );
}

function optionLabel<T extends string>(option: Option<T>) {
  return option.count === undefined
    ? option.label
    : `${option.label}, ${option.count}`;
}

function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: Option<T>[];
  value: T;
  onChange: (value: T) => void;
  label: string;
}) {
  const c = usePalette();
  const { radii, shadows } = useTheme();
  const type = useType();
  return (
    <View
      accessibilityRole="tablist"
      accessibilityLabel={label}
      style={{
        flexDirection: 'row',
        marginHorizontal: 20,
        paddingHorizontal: 2,
        minHeight: controls.target,
      }}
    >
      {/* The grey track, centred in the touch row. */}
      <View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          {
            top: (controls.target - TRACK) / 2,
            bottom: (controls.target - TRACK) / 2,
            borderRadius: radii.sm,
            backgroundColor: c.sunken,
          },
        ]}
      />
      {options.map((option) => {
        const active = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            accessibilityLabel={optionLabel(option)}
            onPress={() => onChange(option.value)}
            style={{
              flex: 1,
              minHeight: controls.target,
              justifyContent: 'center',
            }}
          >
            <View
              style={{
                minHeight: TRACK - 4,
                paddingHorizontal: 8,
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
                borderRadius: radii.xs,
                backgroundColor: active ? c.card : 'transparent',
                boxShadow: active ? shadows.card : undefined,
              }}
            >
              <Text
                maxFontSizeMultiplier={1.4}
                numberOfLines={1}
                style={[
                  type.small,
                  {
                    color: c.ink,
                    fontWeight: active ? weights.label : weights.strong,
                  },
                ]}
              >
                {option.label}
              </Text>
              {option.count !== undefined ? (
                <Text maxFontSizeMultiplier={1.4} style={type.caption}>
                  {option.count}
                </Text>
              ) : null}
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

function Chips<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: Option<T>[];
  value: T;
  onChange: (value: T) => void;
  label: string;
}) {
  const accent = useAccent();
  const c = usePalette();
  const { radii } = useTheme();
  const type = useType();
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      accessibilityRole="tablist"
      accessibilityLabel={label}
      contentContainerStyle={{ paddingHorizontal: 20, gap: 8 }}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            accessibilityLabel={optionLabel(option)}
            onPress={() => onChange(option.value)}
            style={{ minHeight: controls.target, justifyContent: 'center' }}
          >
            {({ pressed }) => (
              <View
                style={{
                  minHeight: CHIP,
                  paddingLeft: active ? 8 : 16,
                  paddingRight: 16,
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 8,
                  borderRadius: radii.sm,
                  borderWidth: 1,
                  borderColor: active ? accent.tint : c.outline,
                  backgroundColor: pressed
                    ? c.pressed
                    : active
                      ? accent.tint
                      : 'transparent',
                }}
              >
                {active ? <Glyph name="check" size={16} color={c.ink} /> : null}
                <Text
                  maxFontSizeMultiplier={1.4}
                  numberOfLines={1}
                  style={[
                    type.caption,
                    { fontSize: 14, lineHeight: 20, color: c.ink },
                  ]}
                >
                  {option.label}
                </Text>
                {option.count !== undefined ? (
                  <Text
                    maxFontSizeMultiplier={1.4}
                    style={[type.caption, active && { color: c.ink }]}
                  >
                    {option.count}
                  </Text>
                ) : null}
              </View>
            )}
          </Pressable>
        );
      })}
    </ScrollView>
  );
}
