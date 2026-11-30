import { StyleSheet, View } from 'react-native';
import { AppTile } from './rows';
import { StatusTag } from './status';
import { Tag } from './primitives';
import { byLook } from './look';
import { Text, useType } from './text';
import { themedStyles, usePalette } from './theme-context';

/** Identity of an App at the top of its page. */
export function ResourceHeader({
  name,
  seed,
  iconPath,
  description,
  status,
  pinned = false,
}: {
  name: string;
  seed: string;
  iconPath?: string | null;
  description: string;
  status: string;
  pinned?: boolean;
}) {
  const type = useType();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
      <AppTile name={name} seed={seed} iconPath={iconPath} size={72} lifted />
      <View style={{ flex: 1, gap: 6 }}>
        <Text
          accessibilityRole="header"
          maxFontSizeMultiplier={1.6}
          numberOfLines={3}
          style={[
            type.title,
            byLook({
              ios: { fontSize: 28, lineHeight: 34 },
              android: { fontSize: 24, lineHeight: 32 },
            }),
          ]}
        >
          {name}
        </Text>
        <Text style={type.small} numberOfLines={3}>
          {description}
        </Text>
        <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
          <StatusTag status={status} />
          {pinned ? <Tag tone="outline" glyph="pin" label="Pinned" /> : null}
        </View>
      </View>
    </View>
  );
}

/** Label and value pairs on one sheet, separated by hairlines. */
export function Facts({ items }: { items: [label: string, value: string][] }) {
  const c = usePalette();
  const type = useType();
  const styles = useStyles();
  return (
    <View style={styles.sheet}>
      {items.map(([label, value], index) => (
        <View
          key={label}
          accessible
          accessibilityLabel={`${label}: ${value}`}
          style={[styles.fact, index > 0 && styles.rule]}
        >
          <Text style={type.body}>{label}</Text>
          <Text
            selectable
            style={[
              byLook({ ios: type.body, android: type.small }),
              { color: c.inkSoft, flexShrink: 1 },
            ]}
          >
            {value}
          </Text>
        </View>
      ))}
    </View>
  );
}

export function when(iso: string) {
  return new Date(iso).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

// iOS: an inset grouped sheet, rows divided by hairlines inset to the text.
// Material: a flat list on the ground.
const useStyles = themedStyles((t) =>
  StyleSheet.create({
    sheet: byLook({
      ios: {
        backgroundColor: t.palette.card,
        borderRadius: t.radii.md,
        paddingLeft: 16,
        paddingRight: 16,
      },
      android: { paddingHorizontal: 4 },
    }),
    fact: {
      minHeight: byLook({ ios: 44, android: 56 }),
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
      paddingVertical: 10,
    },
    rule: byLook({
      ios: {
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: t.palette.hairline,
      },
      android: {},
    }),
  }),
);
