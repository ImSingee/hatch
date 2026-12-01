import type { ComponentRef, PropsWithChildren, ReactNode, Ref } from 'react';
import {
  Platform,
  ScrollView,
  View,
  type ScrollViewProps,
  type TextStyle,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ground } from './ground';
import { byLook, controls, look } from './look';
import { Text, useType } from './text';
import { usePalette } from './theme-context';

/**
 * Inset ownership for a page's root scroll view. On iOS UIKit adds the status
 * bar, native tab bar and home indicator to the adjusted inset, so content
 * scrolls under the glass bar yet its end stays reachable. Native tabs only
 * find a scroll view that is first in the page's view chain, which also gives
 * scroll-to-top on tab re-tap and tab-bar minimising; keep it there.
 */
export const pageScrollProps = {
  contentInsetAdjustmentBehavior: 'automatic',
  automaticallyAdjustsScrollIndicatorInsets: true,
} as const satisfies ScrollViewProps;

/**
 * A single-column page's content on a wide screen (iPad, an unfolded phone):
 * as wide as the screen up to a comfortable reading width, then centred.
 * Pages that split into columns on a wide screen do not use it. Layout
 * geometry, like the 320-point columns in `columns.tsx`.
 */
export const readable = {
  width: '100%',
  maxWidth: 640,
  alignSelf: 'center',
} as const;

/**
 * Root of a scrolling page. Vertical insets belong to the scroll view on iOS
 * (see `pageScrollProps`) and to the stack header or tab bar on Android, so
 * only a top-level Android page pads its status bar here.
 */
export function PageRoot({
  nested = false,
  children,
}: PropsWithChildren<{ nested?: boolean }>) {
  const c = usePalette();
  return (
    <SafeAreaView
      style={{ flex: 1, backgroundColor: c.ground }}
      edges={
        Platform.OS === 'ios' || nested
          ? ['left', 'right']
          : ['top', 'left', 'right']
      }
    >
      {children}
      <Ground />
    </SafeAreaView>
  );
}

/** Fixed page with a masthead over a non-scrolling surface (the Dashboard). */
export function Screen({
  eyebrow,
  title,
  actions,
  children,
  nested = false,
}: PropsWithChildren<{
  eyebrow?: string;
  title: string;
  actions?: ReactNode;
  nested?: boolean;
}>) {
  const c = usePalette();
  return (
    <SafeAreaView
      style={{ flex: 1, backgroundColor: c.ground }}
      edges={nested ? ['left', 'right'] : ['top', 'left', 'right']}
    >
      <Masthead
        eyebrow={eyebrow}
        title={title}
        actions={actions}
        nested={nested}
      />
      {children}
      <Ground />
    </SafeAreaView>
  );
}

/** Scrolling page: the masthead scrolls with content, like a large title. */
export function ScrollScreen({
  eyebrow,
  title,
  actions,
  nested = false,
  readable: narrow = false,
  children,
  contentContainerStyle,
  scrollRef,
  overlay,
  ...scrollProps
}: PropsWithChildren<
  {
    eyebrow?: string;
    title: string;
    actions?: ReactNode;
    nested?: boolean;
    /** Keep the content to the reading width (see `readable`). */
    readable?: boolean;
    /** The page's scroll view, for pages that scroll themselves. */
    scrollRef?: Ref<ComponentRef<typeof ScrollView>>;
    /** Floats over the page, above the scroll view. */
    overlay?: ReactNode;
  } & Omit<ScrollViewProps, 'children'>
>) {
  return (
    <PageRoot nested={nested}>
      <ScrollView
        ref={scrollRef}
        {...pageScrollProps}
        {...scrollProps}
        style={{ flex: 1 }}
        contentContainerStyle={[
          { paddingBottom: 32 },
          narrow && readable,
          contentContainerStyle,
        ]}
      >
        <Masthead
          eyebrow={eyebrow}
          title={title}
          actions={actions}
          nested={nested}
        />
        {children}
      </ScrollView>
      {overlay}
    </PageRoot>
  );
}

/**
 * A page's own title, at the top of its content.
 *
 * iOS: a Large Title, its actions and the eyebrow on the 44-point row above
 * it, where a navigation bar keeps them. Android: a top-level page names
 * itself in a Material top app bar row (Title Large, actions at the end);
 * a pushed page, or a page that greets (`hero`), takes a headline instead.
 */
export function Masthead({
  eyebrow,
  title,
  actions,
  nested = false,
  hero = false,
}: {
  eyebrow?: string;
  title: string;
  actions?: ReactNode;
  nested?: boolean;
  /** A headline rather than a bar title on Android (Home's greeting). */
  hero?: boolean;
}) {
  const type = useType();
  const heading = (style: TextStyle, lines = 3) => (
    <Text
      accessibilityRole="header"
      maxFontSizeMultiplier={1.6}
      numberOfLines={lines}
      style={style}
    >
      {title}
    </Text>
  );
  const actionRow = actions ? (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
      {actions}
    </View>
  ) : null;
  if (look === 'android' && !nested && !hero)
    return (
      <View style={{ paddingLeft: 20, paddingRight: 8, paddingBottom: 8 }}>
        <View
          style={{
            minHeight: controls.bar,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
          }}
        >
          <View style={{ flex: 1 }}>{heading(type.bar, 2)}</View>
          {actionRow}
        </View>
        {eyebrow ? (
          <Text style={type.small} numberOfLines={2}>
            {eyebrow}
          </Text>
        ) : null}
      </View>
    );
  if (look === 'android')
    return (
      <View
        style={{
          paddingHorizontal: 20,
          paddingTop: nested ? 4 : 16,
          paddingBottom: 16,
          flexDirection: 'row',
          alignItems: 'flex-end',
          gap: 12,
        }}
      >
        <View style={{ flex: 1, gap: 4 }}>
          {heading(type.display)}
          {eyebrow ? (
            <Text style={type.small} numberOfLines={2}>
              {eyebrow}
            </Text>
          ) : null}
        </View>
        {actionRow}
      </View>
    );
  return (
    <View
      style={{
        paddingHorizontal: 20,
        paddingTop: nested ? 0 : 4,
        paddingBottom: 12,
      }}
    >
      {actions || eyebrow ? (
        <View
          style={{
            minHeight: actions ? controls.bar : undefined,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
            marginRight: actions ? -10 : 0,
          }}
        >
          <Text style={[type.small, { flex: 1 }]} numberOfLines={2}>
            {eyebrow ?? ''}
          </Text>
          {actionRow}
        </View>
      ) : null}
      {heading(type.display)}
    </View>
  );
}

/**
 * Group label above a list or grid, with an optional count. Over a list,
 * iOS's grouped header sits over the rows' text; over a grid (`grid`) it
 * lines up with the tiles.
 */
export function SectionLabel({
  children,
  count,
  grid = false,
}: PropsWithChildren<{ count?: number; grid?: boolean }>) {
  const type = useType();
  return (
    <View
      accessible
      accessibilityRole="header"
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingHorizontal: look === 'ios' && !grid ? 16 : 4,
        ...byLook({
          ios: { marginTop: 22, marginBottom: 7 },
          android: { marginTop: 20, marginBottom: 6 },
        }),
      }}
    >
      <Text style={[type.meta, { flex: 1 }]}>{children}</Text>
      {count !== undefined ? <Text style={type.caption}>{count}</Text> : null}
    </View>
  );
}
