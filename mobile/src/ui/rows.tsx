import { useQuery } from '@tanstack/react-query';
import { Image } from 'expo-image';
import {
  Children,
  createContext,
  useContext,
  useState,
  type PropsWithChildren,
  type ReactNode,
} from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSession } from '../state/session';
import { themedStyles, useAccent, usePalette, useTheme } from './theme-context';
import { Glyph } from './glyph';
import type { GlyphName } from './glyph.types';
import { Text, useType } from './text';
import { pill, sizes, tileFor, tileLight, type MobileTheme } from './theme';
import { byLook, controls, look, weights } from './look';

/** Tile radius by rendered size, on the token scale. */
function tileRadius(size: number, radii: MobileTheme['radii']) {
  return size <= 24
    ? radii.xs
    : size <= 38
      ? radii.sm
      : size <= 48
        ? radii.md
        : size <= 64
          ? radii.tile
          : radii.xl;
}

/** The stored size that covers `size` points on a 3x display. */
function storedSize(size: number): 64 | 128 | 256 {
  return size <= 22 ? 64 : size <= 44 ? 128 : 256;
}

/**
 * An App's tile: its stored icon when it has one, otherwise the Desk
 * monogram, the first character of the name in white on a tile fill chosen by
 * a stable hash of `seed` (the App id). Same behaviour as the web `AppGlyph`.
 */
export function AppTile({
  name,
  seed,
  iconPath,
  size = 44,
  lifted = false,
}: {
  name: string;
  seed?: string;
  iconPath?: string | null;
  size?: number;
  /** Home-screen tiles float on a shadow; tiles in a row stay flat. */
  lifted?: boolean;
}) {
  const c = usePalette();
  const { radii, shadows } = useTheme();
  const { api, origin } = useSession();
  const stored = storedSize(size);
  const source = useQuery({
    queryKey: [origin, 'app-icon', iconPath, stored],
    queryFn: () => api!.appIconSource(iconPath!, stored),
    enabled: Boolean(api && iconPath),
    staleTime: Infinity,
    retry: false,
  });
  // The path can be stale (icon removed elsewhere since the list loaded):
  // remember the address that failed and show the monogram until it changes.
  const [failed, setFailed] = useState<string | null>(null);
  const shape = { borderRadius: tileRadius(size, radii) };
  const frame = {
    width: size,
    height: size,
    ...shape,
    ...(lifted ? { boxShadow: shadows.card } : null),
  };
  if (source.data && failed !== source.data.uri)
    return (
      <View accessible={false} style={frame}>
        <Image
          accessible={false}
          source={source.data}
          // Icons never reach the disk: this phone keeps instance data in
          // memory only.
          cachePolicy="memory"
          contentFit="cover"
          onError={() => setFailed(source.data!.uri)}
          style={{ width: size, height: size, ...shape }}
        />
      </View>
    );
  const letter = Array.from(name.trim())[0]?.toLocaleUpperCase() ?? '?';
  return (
    <View
      accessible={false}
      style={[
        frame,
        {
          backgroundColor: tileFor(seed ?? name),
          backgroundImage: tileLight,
          alignItems: 'center',
          justifyContent: 'center',
        },
      ]}
    >
      <Text
        maxFontSizeMultiplier={1.2}
        style={{
          fontSize: size * 0.46,
          lineHeight: size * 0.6,
          fontWeight: weights.heading,
          color: c.onTile,
        }}
      >
        {letter}
      </Text>
    </View>
  );
}

export function GlyphTile({
  glyph,
  tone = 'muted',
  fill,
  size = byLook({ ios: 30, android: 40 }),
}: {
  glyph: GlyphName;
  /**
   * `lead`: a list row's leading icon, a Settings-style accent tile on iOS
   * and the plain list icon on Android.
   */
  tone?: 'muted' | 'accent' | 'ink' | 'fill' | 'lead';
  /** A tile fill; the glyph turns white. Overrides `tone`. */
  fill?: string;
  size?: number;
}) {
  const accent = useAccent();
  const c = usePalette();
  const { radii } = useTheme();
  const colors = fill
    ? { bg: fill, fg: c.onTile }
    : {
        muted: byLook({
          ios: { bg: c.muted, fg: c.ink },
          // Material's list icon: the glyph alone, in the secondary ink.
          android: { bg: 'transparent', fg: c.inkSoft },
        }),
        accent: { bg: accent.tint, fg: accent.ink },
        ink: { bg: c.ink, fg: c.card },
        fill: { bg: accent.fill, fg: accent.onFill },
        lead: byLook({
          ios: { bg: accent.fill, fg: accent.onFill },
          android: { bg: 'transparent', fg: c.inkSoft },
        }),
      }[tone];
  return (
    <View
      accessible={false}
      style={{
        width: size,
        height: size,
        // iOS: a Settings-style squircle; Material: a round avatar.
        borderRadius: byLook({ ios: tileRadius(size, radii), android: pill }),
        backgroundColor: colors.bg,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Glyph
        name={glyph}
        size={byLook({ ios: size * 0.56, android: 22 })}
        color={colors.fg}
      />
    </View>
  );
}

/** Whether a row is the last of its group, for its separator. */
const LastInGroup = createContext(true);

/**
 * A group of rows. iOS: an inset grouped list, rows on one card sheet,
 * separators inset to the text. Android: a Material list, rows on the
 * ground without dividers.
 */
export function Group({ children }: PropsWithChildren) {
  const groupStyles = useGroupStyles();
  const items = Children.toArray(children).filter(Boolean);
  return (
    <View style={groupStyles.sheet}>
      <View style={groupStyles.clip}>
        {items.map((child, index) => (
          <LastInGroup.Provider key={index} value={index === items.length - 1}>
            {child}
          </LastInGroup.Provider>
        ))}
      </View>
    </View>
  );
}

export function ListRow({
  title,
  detail,
  leading,
  trailing,
  mark,
  onPress,
  disabled = false,
  accessibilityLabel,
  accessibilityHint,
}: {
  title: string;
  detail?: string;
  leading?: ReactNode;
  trailing?: ReactNode;
  /** A small glyph after the title, e.g. the pin of a pinned App. */
  mark?: { glyph: GlyphName; label: string };
  onPress: () => void;
  disabled?: boolean;
  accessibilityLabel?: string;
  accessibilityHint?: string;
}) {
  const c = usePalette();
  const type = useType();
  const last = useContext(LastInGroup);
  const text = (
    <View style={rowStyles.text}>
      <View style={rowStyles.title}>
        <Text
          style={[
            // A list item's headline: iOS's body row, Material's 16/500.
            byLook({ ios: type.body, android: type.heading }),
            { flexShrink: 1 },
          ]}
          numberOfLines={2}
        >
          {title}
        </Text>
        {mark ? <Glyph name={mark.glyph} size={11} color={c.inkSoft} /> : null}
      </View>
      {detail ? (
        <Text style={type.small} numberOfLines={2}>
          {detail}
        </Text>
      ) : null}
    </View>
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        accessibilityLabel ??
        [title, mark?.label, detail].filter(Boolean).join(', ')
      }
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      android_ripple={{ color: c.pressed }}
      style={({ pressed }) => [
        rowStyles.row,
        look === 'ios' && pressed && { backgroundColor: c.hover },
      ]}
    >
      {leading}
      {look === 'ios' ? (
        // The separator runs under the text to the trailing edge.
        <View
          style={[
            rowStyles.body,
            !last && {
              borderBottomWidth: StyleSheet.hairlineWidth,
              borderBottomColor: c.hairline,
            },
          ]}
        >
          {text}
          {trailing}
          <Glyph name="chevron" size={13} color={c.outline} />
        </View>
      ) : (
        <>
          {text}
          {trailing}
        </>
      )}
    </Pressable>
  );
}

/**
 * Sizes of a grid of shortcut tiles (Home's pins, every App in Apps): the
 * desk tile, and the narrowest column a tile and its label may take. Large
 * text needs wider columns for the one-line labels.
 */
export function useShortcutGrid() {
  const { fontScale } = useWindowDimensions();
  return {
    tile: sizes.deskTile,
    minTile: fontScale > 1.3 ? 104 : 76,
    gap: 8,
  };
}

/**
 * A shortcut tile over its one-line label, on Home and in Apps. A pin keeps
 * its own label and destination, even for the same App.
 */
export function ShortcutTile({
  label,
  accessibilityLabel,
  width,
  onPress,
  onLongPress,
  accessibilityHint,
  muted = false,
  children,
}: PropsWithChildren<{
  label: string;
  accessibilityLabel: string;
  width: number;
  onPress: () => void;
  onLongPress?: () => void;
  accessibilityHint?: string;
  /** A quieter label, for a tile that is an action and not a shortcut. */
  muted?: boolean;
}>) {
  const c = usePalette();
  const type = useType();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed }) => ({
        width,
        minHeight: controls.target,
        alignItems: 'center',
        gap: 7,
        opacity: pressed ? 0.7 : 1,
      })}
    >
      {children}
      <Text
        numberOfLines={1}
        maxFontSizeMultiplier={1.3}
        style={[
          type.caption,
          {
            fontWeight: weights.strong,
            color: muted ? c.inkSoft : c.ink,
            maxWidth: width,
          },
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/** The dashed "add" outline in the shape of the tiles beside it. */
export function AddTile({ size = 44 }: { size?: number }) {
  const c = usePalette();
  const { radii } = useTheme();
  return (
    <View
      accessible={false}
      style={{
        width: size,
        height: size,
        borderRadius: tileRadius(size, radii),
        borderWidth: 1.5,
        borderStyle: 'dashed',
        borderColor: c.outline,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Glyph name="plus" size={size * 0.34} color={c.inkSoft} />
    </View>
  );
}

const useGroupStyles = themedStyles((t) =>
  StyleSheet.create(
    byLook({
      ios: {
        sheet: { backgroundColor: t.palette.card, borderRadius: t.radii.md },
        clip: { borderRadius: t.radii.md, overflow: 'hidden' },
      },
      android: {
        sheet: {},
        clip: { borderRadius: t.radii.md, overflow: 'hidden' },
      },
    }),
  ),
);

const rowStyles = StyleSheet.create(
  byLook({
    ios: {
      row: {
        minHeight: controls.row,
        paddingLeft: controls.inset,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
      },
      body: {
        flex: 1,
        alignSelf: 'stretch',
        minHeight: controls.row,
        paddingVertical: 10,
        paddingRight: 14,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
      },
      text: { flex: 1, gap: 1 },
      title: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    },
    android: {
      row: {
        minHeight: controls.row,
        paddingHorizontal: 12,
        paddingVertical: 8,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 16,
      },
      body: {},
      text: { flex: 1, gap: 0 },
      title: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    },
  }),
);
