import {
  Scroll,
  Text,
  View,
  cleanup,
  computed,
  effect,
  safeArea,
  signal,
  untracked,
} from 'nsh';
import type { JSX } from 'nsh';
import { Button as BaseButton, Tab, Tabs as BaseTabs } from 'nsh/base';
import { Each, If } from '../core/control';
import {
  PaneContext,
  SIDEBAR_MIN,
  byLook,
  currentPane,
  deskPhone,
  typed,
  BottomCoveredContext,
  SectionsContext,
  SectionsListedContext,
  pageInsets,
  look,
  touch,
} from '../core/env';
import { ShellScopeContext, firstSegment } from '../core/shell';
import type { RoutePath, ShellScope } from '../core/shell';
import { BAR_TEXT, FOCUS_RING, FOCUS_RING_INSET } from '../core/styles';
import type { IconData } from '../core/types';
import { Avatar } from '../display/Display';
import type { IconTileIcon } from '../display/IconTile';
import { RowMenu } from '../display/RowActions';
import { Menu } from '../feedback/Menu';
import type { MenuEntry } from '../feedback/Menu';
import { Glyph } from '../icons/Icon';
import type { GlyphColor, IconSize } from '../icons/Icon';
import {
  BarBelowContext,
  BottomChromeContext,
  CoversBarContext,
  SectionBeneathContext,
  SidebarToggleContext,
  offerSidebar,
  bottomBarShown,
} from './nav-context';
import { SideStripContext } from './side-strip';
import { goBack } from './back';
import { Panels, selection } from './Tabs';
import type { TabItem } from './Tabs';
import { label } from '../core/labels';

/** One top-level section of the App. */
export type AppSection = TabItem & {
  /** Sections show an icon in every layout. */
  icon: IconData;
  content: () => JSX.Element;
};

/** One of the `AppShell`'s shortcuts. */
export type AppShortcut = {
  id: string;
  label: string;
  /** The picture before the label: an image, else a monogram. */
  icon: IconTileIcon;
  onPress: () => void;
  /** The row's context menu in the sidebar: a right click (or
   * Control-click), a held finger on touch screens. */
  menu?: readonly MenuEntry[];
};

/** What the user keeps at hand from every section, such as pinned things. */
export type AppShortcuts = {
  /** The heading over them, and the name of their menu: "Pinned". */
  title: string;
  /** The icon of the menu's button. */
  icon: IconData;
  items: readonly AppShortcut[];
};

export type AppShellProps = {
  /** The App's name, shown above the sidebar. */
  title: string;
  /** Two to six top-level sections. */
  sections: readonly AppSection[];
  /** The selected section's id, when the App controls it. */
  value?: string;
  /** The section shown first, when the App does not control it and the
   * address names none. */
  defaultValue?: string;
  onChange?: (id: string) => void;
  /** Buttons at the foot of the sidebar, or at the end of the top tab row:
   * settings, account. */
  actions?: JSX.Element;
  /** What the user opens from every section: a list under the sections in
   * the sidebar, a menu at the end of the top tab row. A bottom tab bar has
   * no room for them: show them on a page of the App too. */
  shortcuts?: AppShortcuts;
};

type Selected = ReturnType<typeof selection>;

function badgeLabel(item: TabItem): string {
  return item.badge ? `${item.label}, ${item.badge}` : item.label;
}

/**
 * The sidebar and the top tab row on the web and the desktops. The Desk's:
 * a muted column, the selected section tinted. macOS's: a source list on
 * the window's ground, 30-point rows, the selection a neutral fill with the icon in
 * the accent; the pages' title rows hold the button that hides it. Fluent's
 * navigation pane: on the window's own fill, 36-point rows, the selection
 * marked by an accent line, the content on a lighter layer with a rounded
 * corner. In a narrow pane the sections move to the top: the Desk's tab
 * row, macOS's segmented control in a toolbar, Fluent's top navigation.
 */
const WEB_SHELL: DeskShell = {
  root: 'bg-surface-window',
  sidebar:
    'w-60 self-stretch border-r border-hairline bg-muted pb-[env(safe-area-inset-bottom)]',
  header: 'px-4 pb-2 pt-5',
  title: 'text-control font-heading text-foreground truncate',
  list: 'px-2.5 py-1',
  rows: 'flex-col gap-0.5',
  row: `group min-h-9 flex-row items-center gap-2.5 rounded-(--radius-md) px-2.5 disabled:opacity-50 pointer-coarse:min-h-11 ${FOCUS_RING}`,
  rowSelected: 'bg-primary-tint',
  rowRest: 'hover:bg-surface-hover',
  rowGlyph: 'lg' as IconSize,
  rowGlyphSelected: 'primary-tint-foreground' as GlyphColor,
  rowText:
    'flex-1 truncate text-body font-label text-foreground group-selected:text-primary-tint-foreground',
  rowBadge:
    'text-caption font-label text-muted-foreground group-selected:text-primary-tint-foreground',
  marker: false,
  group:
    'px-2.5 pb-1 pt-5 text-eyebrow font-heading uppercase tracking-eyebrow text-muted-foreground',
  shortcutIcon: '-mx-0.75',
  actions: 'flex-row flex-wrap gap-1 border-t border-hairline p-2.5',
  content: 'flex-1 self-stretch',
  topBar:
    'flex-row items-center gap-2 border-b border-hairline bg-surface-window px-3 py-2',
  topAround: 32,
  topTabs: 'flex-row gap-1',
  topIndicator: 'inset-y-0 rounded-(--radius-md) bg-card shadow-card',
  topTab: `group min-h-9 flex-row items-center gap-2 rounded-(--radius-md) px-3 disabled:opacity-50 ${FOCUS_RING}`,
  topTabRest: 'hover:bg-surface-hover',
  topGlyph: 'md' as IconSize,
  topText:
    'text-body font-label text-muted-foreground group-selected:text-foreground',
  topBadge:
    'text-caption font-label text-muted-foreground group-selected:text-foreground',
  topContent: 'flex-1 self-stretch',
};

const SHELL = byLook<DeskShell>({
  web: WEB_SHELL,
  // iOS and Android keep the Desk's sidebar and top tabs on wide panes.
  ios: WEB_SHELL,
  android: WEB_SHELL,
  macos: {
    root: 'bg-background',
    sidebar: 'w-58 self-stretch border-r border-hairline bg-background',
    header: 'h-13 justify-center px-4',
    title: 'text-mac-body font-bold text-foreground truncate',
    list: 'px-2.5 pb-2',
    rows: 'flex-col gap-px',
    row: `group min-h-7.5 flex-row items-center gap-2.5 rounded-(--radius-xs) px-2.5 disabled:opacity-50 ${FOCUS_RING}`,
    rowSelected: 'bg-surface-pressed',
    rowRest: 'hover:bg-surface-hover',
    rowGlyph: 'md' as IconSize,
    rowGlyphSelected: 'primary-strong' as GlyphColor,
    rowText:
      'flex-1 truncate text-mac-body font-medium text-foreground group-selected:font-semibold',
    rowBadge: 'text-mac-callout font-medium text-muted-foreground',
    marker: false,
    group: 'px-2.5 pb-1 pt-4 text-mac-subhead font-bold text-muted-foreground',
    shortcutIcon: '-mx-1',
    actions: 'flex-row flex-wrap gap-1 border-t border-hairline p-2.5',
    content: 'flex-1 self-stretch bg-surface-window',
    topBar:
      'flex-row items-center justify-center gap-2 border-b border-hairline bg-background px-3 py-2.5',
    topAround: 32,
    topTabs: 'flex-row gap-0.5 rounded-(--radius-xs) bg-surface-sunken p-0.5',
    topIndicator: 'inset-y-0.5 rounded-(--radius-xs) bg-card shadow-card',
    topTab: `group min-h-6 flex-row items-center gap-1.5 rounded-(--radius-xs) px-2.5 disabled:opacity-50 ${FOCUS_RING}`,
    topTabRest: 'active:bg-surface-pressed',
    topGlyph: 'sm' as IconSize,
    topText: 'text-mac-body font-medium text-foreground',
    topBadge: 'text-mac-callout font-medium text-muted-foreground',
    topContent: 'flex-1 self-stretch bg-surface-window',
  },
  windows: {
    root: 'bg-background',
    sidebar: 'w-62 self-stretch bg-background',
    header: 'px-4 pb-2 pt-3',
    title: 'text-win-body font-semibold text-foreground truncate',
    list: 'px-2 pb-2',
    rows: 'flex-col gap-0.5',
    row: `group min-h-9 flex-row items-center gap-3 rounded-(--radius-xs) px-3 disabled:opacity-50 ${FOCUS_RING}`,
    rowSelected: 'bg-surface-hover',
    rowRest: 'hover:bg-surface-hover',
    rowGlyph: 'md' as IconSize,
    rowGlyphSelected: 'foreground' as GlyphColor,
    rowText:
      'flex-1 truncate text-win-label font-semibold text-foreground group-selected:font-bold',
    rowBadge: 'text-win-caption font-semibold text-muted-foreground',
    marker: true,
    group:
      'px-3 pb-1 pt-4 text-win-caption font-semibold text-muted-foreground',
    shortcutIcon: '-mx-1',
    actions: 'flex-row flex-wrap gap-1 border-t border-hairline p-2',
    content:
      'flex-1 self-stretch overflow-hidden rounded-tl-(--radius-sm) border-l border-t border-hairline bg-surface-window',
    topBar: 'flex-row items-center gap-2 bg-background px-2 py-1',
    topAround: 24,
    topTabs: 'flex-row gap-1',
    topIndicator: 'bottom-0.5 h-0.75 rounded-full bg-primary',
    topTab: `group min-h-10 flex-row items-center gap-2 rounded-(--radius-xs) px-3 disabled:opacity-50 ${FOCUS_RING}`,
    topTabRest: 'hover:bg-surface-hover',
    topGlyph: 'md' as IconSize,
    topText:
      'text-win-label font-semibold text-muted-foreground group-selected:text-foreground',
    topBadge: 'text-win-caption font-semibold text-muted-foreground',
    topContent:
      'flex-1 self-stretch border-t border-hairline bg-surface-window',
  },
});

type DeskShell = {
  root: string;
  sidebar: string;
  header: string;
  title: string;
  list: string;
  rows: string;
  row: string;
  rowSelected: string;
  rowRest: string;
  rowGlyph: IconSize;
  rowGlyphSelected: GlyphColor;
  rowText: string;
  rowBadge: string;
  /** Fluent's accent line at the start of the selected row. */
  marker: boolean;
  /** The heading over the shortcuts. */
  group: string;
  /** Centres a shortcut's picture under the sections' smaller icons. */
  shortcutIcon: string;
  actions: string;
  content: string;
  topBar: string;
  /** The bar's own padding and the gap before what follows the tabs. */
  topAround: number;
  topTabs: string;
  topIndicator: string;
  topTab: string;
  topTabRest: string;
  topGlyph: IconSize;
  topText: string;
  topBadge: string;
  topContent: string;
};

/** The platform's own app on an iPad. */
const EDGE_BACK = deskPhone && look === 'ios';
/** How far a swipe from the edge goes to lead back, in points. */
const EDGE_SWIPE = 80;

function Sidebar(props: AppShellProps & { selected: Selected }): JSX.Element {
  const pane = currentPane();
  const insets = pageInsets(pane);
  /** The title beside an iPad window's controls and level with them, in a
   * row as high as an iOS bar. */
  const beside = () => {
    const corner = pane.corner();
    return corner
      ? {
          height: 44,
          justifyContent: 'center' as const,
          paddingTop: 0,
          paddingBottom: 0,
          paddingLeft: corner.right + 8,
        }
      : undefined;
  };
  return (
    <View
      class={`${SHELL.sidebar} ${look === 'macos' || look === 'windows' ? '' : insets.topClass()}`}
      // The display's left edge is the sidebar's: a swipe back from there
      // reaches no page.
      panActivation={
        EDGE_BACK ? { edge: 'left', direction: 'right' } : undefined
      }
      onPanEnd={
        EDGE_BACK
          ? ({ cancelled, translation, velocity }) => {
              if (!cancelled && translation.x + velocity.x * 0.15 > EDGE_SWIPE)
                goBack();
            }
          : undefined
      }
    >
      <View class={SHELL.header} style={beside()}>
        <Text class={SHELL.title}>{props.title}</Text>
      </View>
      <Scroll
        class="flex-1"
        contentClass={SHELL.list}
        keyboardShouldPersistTaps="handled"
      >
        <BaseTabs
          accessibilityLabel={label('sections')}
          class={SHELL.rows}
          indicatorClass="hidden"
        >
          <Each of={props.sections} key={(item) => item.id}>
            {(item) => (
              <Tab
                selected={props.selected.get() === item().id}
                disabled={item().disabled}
                onPress={() => props.selected.set(item().id)}
                accessibilityLabel={badgeLabel(item())}
                class={SHELL.row}
                classList={{
                  [SHELL.rowSelected]: props.selected.get() === item().id,
                  [SHELL.rowRest]: props.selected.get() !== item().id,
                }}
              >
                {SHELL.marker ? (
                  <View class="pointer-events-none absolute inset-y-0 left-0 justify-center opacity-0 group-selected:opacity-100">
                    <View class="h-4 w-0.75 rounded-full bg-primary" />
                  </View>
                ) : null}
                <Glyph
                  icon={item().icon as IconData}
                  size={SHELL.rowGlyph}
                  color={
                    props.selected.get() === item().id
                      ? SHELL.rowGlyphSelected
                      : 'muted-foreground'
                  }
                />
                <Text class={SHELL.rowText}>{item().label}</Text>
                {item().badge ? (
                  <Text class={SHELL.rowBadge}>{item().badge ?? ''}</Text>
                ) : null}
              </Tab>
            )}
          </Each>
        </BaseTabs>
        <If when={props.shortcuts?.items.length ? props.shortcuts : undefined}>
          {(shortcuts) => <Shortcuts shortcuts={shortcuts()} />}
        </If>
      </Scroll>
      {props.actions ? (
        <View class={SHELL.actions}>{props.actions}</View>
      ) : null}
    </View>
  );
}

/** The shortcuts under the sidebar's sections, in rows as the sections'. */
function Shortcuts(props: { shortcuts: AppShortcuts }): JSX.Element {
  return (
    <View
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no list element; the role is its list.
      role="list"
      accessibilityLabel={props.shortcuts.title}
    >
      <Text
        class={SHELL.group}
        // oxlint-disable-next-line jsx-a11y/aria-role -- NSH's role for headings.
        role="header"
      >
        {props.shortcuts.title}
      </Text>
      <View class={SHELL.rows}>
        <Each of={props.shortcuts.items} key={(item) => item.id}>
          {(item) => (
            <RowMenu entries={item().menu ?? []}>
              <BaseButton
                onPress={() => item().onPress()}
                accessibilityLabel={item().label}
                class={`${SHELL.row} ${SHELL.rowRest}`}
              >
                <View class={SHELL.shortcutIcon}>
                  <Avatar
                    name={item().icon.name}
                    src={item().icon.src}
                    colorKey={item().icon.colorKey}
                    shape="tile"
                    size="sm"
                    decorative
                  />
                </View>
                <Text class={SHELL.rowText}>{item().label}</Text>
              </BaseButton>
            </RowMenu>
          )}
        </Each>
      </View>
    </View>
  );
}

/** The same behind a button, at the end of the top tab row. */
function ShortcutsMenu(props: { shortcuts: AppShortcuts }): JSX.Element {
  return (
    <Menu
      label={props.shortcuts.title}
      icon={props.shortcuts.icon}
      items={props.shortcuts.items.map((item) => ({
        label: item.label,
        onSelect: item.onPress,
      }))}
    />
  );
}

/**
 * The sections in a row at the top. Where the row has no room for their
 * names, they show their icons alone, and the names stay for screen readers.
 */
function TopTabs(props: AppShellProps & { selected: Selected }): JSX.Element {
  const bar = signal(0);
  const trailing = signal(0);
  /** How wide the tabs are with their names, and which names those are: known
   * only of tabs that were drawn so. */
  const named = signal({ width: 0, names: '' });
  const names = () =>
    props.sections
      .map((item) => `${item.label} ${item.badge ?? ''}`)
      .join('\n');
  const compact = computed(
    () =>
      bar() > 0 &&
      named().names === names() &&
      named().width > bar() - trailing() - SHELL.topAround,
  );
  return (
    <View
      class={SHELL.topBar}
      onLayout={(event) => bar.set(event.bounds.size.width)}
    >
      <Scroll
        horizontal
        scrollbar={false}
        keyboardShouldPersistTaps="handled"
        class={look === 'macos' ? 'shrink grow-0' : 'flex-1'}
      >
        <BaseTabs
          accessibilityLabel={label('sections')}
          class={SHELL.topTabs}
          onLayout={(event) => {
            if (!untracked(compact))
              named.set({
                width: event.bounds.size.width,
                names: untracked(names),
              });
          }}
          indicatorClass={SHELL.topIndicator}
        >
          <Each of={props.sections} key={(item) => item.id}>
            {(item) => (
              <Tab
                selected={props.selected.get() === item().id}
                disabled={item().disabled}
                onPress={() => props.selected.set(item().id)}
                accessibilityLabel={badgeLabel(item())}
                class={SHELL.topTab}
                classList={{
                  [SHELL.topTabRest]: props.selected.get() !== item().id,
                }}
              >
                <Glyph
                  icon={item().icon as IconData}
                  size={SHELL.topGlyph}
                  color={
                    props.selected.get() === item().id
                      ? 'foreground'
                      : 'muted-foreground'
                  }
                />
                {compact() ? null : (
                  <Text class={SHELL.topText}>{item().label}</Text>
                )}
                {item().badge ? (
                  <Text class={SHELL.topBadge}>{item().badge ?? ''}</Text>
                ) : null}
              </Tab>
            )}
          </Each>
        </BaseTabs>
      </Scroll>
      <View
        class="flex-row items-center gap-2"
        onLayout={(event) => trailing.set(event.bounds.size.width)}
      >
        <If when={props.shortcuts?.items.length ? props.shortcuts : undefined}>
          {(shortcuts) => <ShortcutsMenu shortcuts={shortcuts()} />}
        </If>
        {props.actions ? (
          <View class="flex-row items-center gap-1">{props.actions}</View>
        ) : null}
      </View>
    </View>
  );
}

function BottomBar(props: AppShellProps & { selected: Selected }): JSX.Element {
  return (
    <View class="border-t border-hairline bg-card pb-[env(safe-area-inset-bottom)]">
      <BaseTabs
        accessibilityLabel={label('sections')}
        class="flex-row px-1"
        indicatorClass="hidden"
      >
        <Each of={props.sections} key={(item) => item.id}>
          {(item) => (
            <Tab
              selected={props.selected.get() === item().id}
              disabled={item().disabled}
              onPress={() => props.selected.set(item().id)}
              accessibilityLabel={badgeLabel(item())}
              class={`group min-h-14 flex-1 items-center justify-center gap-0.5 py-1.5 disabled:opacity-50 ${FOCUS_RING_INSET}`}
            >
              <TabIcon
                icon={item().icon as IconData}

                badge={item().badge}

                color={
                  props.selected.get() === item().id
                    ? 'primary-strong'
                    : 'muted-foreground'
                }
              />
              <Text
                maxFontSizeMultiplier={BAR_TEXT}
                class="max-w-full truncate text-eyebrow font-label text-muted-foreground group-selected:text-primary-strong"
              >
                {item().label}
              </Text>
            </Tab>
          )}
        </Each>
      </BaseTabs>
    </View>
  );
}

/**
 * iOS's tab bar: a floating, blurred capsule over the bottom of the
 * section, the selected tab on a tinted pill in the accent.
 */
function IosTabBar(props: AppShellProps & { selected: Selected }): JSX.Element {
  return (
    <View
      class={`absolute inset-x-5 bottom-0 ${deskPhone ? '' : 'mb-2 pb-[env(safe-area-inset-bottom)]'}`}
      // The Desk's sits as low as the system's own floating tab bar: 21
      // points over the edge, beside the home indicator.
      style={
        deskPhone ? { bottom: Math.max(8, safeArea().bottom - 13) } : undefined
      }
    >
      <View class="h-16 flex-row items-center rounded-full border border-hairline bg-surface-dock px-1.5 shadow-dock backdrop-blur-xl">
        <BaseTabs
          accessibilityLabel={label('sections')}
          class="flex-1 flex-row"
          indicatorClass="hidden"
        >
          <Each of={props.sections} key={(item) => item.id}>
            {(item) => (
              <Tab
                selected={props.selected.get() === item().id}
                disabled={item().disabled}
                onPress={() => props.selected.set(item().id)}
                accessibilityLabel={badgeLabel(item())}
                class={`group h-13 flex-1 items-center justify-center gap-0.5 rounded-full active:opacity-60 disabled:opacity-40 selected:bg-surface-hover ${FOCUS_RING_INSET}`}
              >
                <TabIcon
                  icon={item().icon as IconData}

                  badge={item().badge}

                  color={
                    props.selected.get() === item().id
                      ? 'primary-strong'
                      : 'muted-foreground'
                  }
                />
                <Text
                  maxFontSizeMultiplier={BAR_TEXT}
                  class={`max-w-full truncate ${typed('text-ios-tab font-semibold')} text-muted-foreground group-selected:text-primary-strong`}
                >
                  {item().label}
                </Text>
              </Tab>
            )}
          </Each>
        </BaseTabs>
      </View>
    </View>
  );
}

/** The same capsule upright, in the strip beside the pages (`SideStrip`): the
 * icons alone, as that is no wider than they are. */
function StripTabs(props: AppShellProps & { selected: Selected }): JSX.Element {
  return (
    <BaseTabs
      accessibilityLabel={label('sections')}
      orientation="vertical"
      class="items-center rounded-full border border-hairline bg-surface-dock p-1 shadow-dock backdrop-blur-xl"
      indicatorClass="hidden"
    >
      <Each of={props.sections} key={(item) => item.id}>
        {(item) => (
          <Tab
            selected={props.selected.get() === item().id}
            disabled={item().disabled}
            onPress={() => props.selected.set(item().id)}
            accessibilityLabel={badgeLabel(item())}
            class={`group h-13 w-11 items-center justify-center rounded-full active:opacity-60 disabled:opacity-40 selected:bg-surface-hover ${FOCUS_RING_INSET}`}
          >
            <TabIcon
              icon={item().icon as IconData}
              badge={item().badge}
              color={
                props.selected.get() === item().id
                  ? 'primary-strong'
                  : 'muted-foreground'
              }
            />
          </Tab>
        )}
      </Each>
    </BaseTabs>
  );
}

/**
 * Material 3's navigation bar: 80 points, the selected destination's icon
 * on a 64 by 32 tinted pill.
 */
function AndroidNavigationBar(
  props: AppShellProps & { selected: Selected },
): JSX.Element {
  return (
    <View
      class={`${deskPhone ? 'bg-surface-sunken' : 'bg-muted'} pb-[env(safe-area-inset-bottom)]`}
    >
      <BaseTabs
        accessibilityLabel={label('sections')}
        class="h-20 flex-row"
        indicatorClass="hidden"
      >
        <Each of={props.sections} key={(item) => item.id}>
          {(item) => (
            <Tab
              selected={props.selected.get() === item().id}
              disabled={item().disabled}
              onPress={() => props.selected.set(item().id)}
              accessibilityLabel={badgeLabel(item())}
              class={`group flex-1 items-center gap-1 pb-4 pt-3 disabled:opacity-40 ${FOCUS_RING_INSET}`}
            >
              <View class="h-8 w-16 items-center justify-center rounded-full transition-colors group-active:bg-surface-pressed group-selected:bg-primary-tint">
                <TabIcon
                  icon={item().icon as IconData}

                  badge={item().badge}

                  color={
                    props.selected.get() === item().id
                      ? 'primary-tint-foreground'
                      : 'muted-foreground'
                  }
                />
              </View>
              <Text
                maxFontSizeMultiplier={BAR_TEXT}
                class={`max-w-full truncate ${typed('text-m3-label-md font-medium')} text-muted-foreground group-selected:text-foreground ${deskPhone ? '' : 'group-selected:font-bold'}`}
              >
                {item().label}
              </Text>
            </Tab>
          )}
        </Each>
      </BaseTabs>
    </View>
  );
}

/** A badge's text over a tab's icon, in the bar's small label size. */
const TAB_BADGE_TEXT = byLook({
  web: 'text-eyebrow font-label',
  ios: 'text-ios-caption-2 font-semibold',
  android: 'text-m3-label-sm font-medium',
  macos: 'text-eyebrow font-label',
  windows: 'text-eyebrow font-label',
});

/**
 * A tab's icon in a bottom bar, with its badge over the icon's top end:
 * iOS's red badge, Material's large badge. The tab's name reads the badge;
 * the drawing is hidden from screen readers.
 */
function TabIcon(props: {
  icon: IconData;
  badge?: string;
  color: GlyphColor;
}): JSX.Element {
  return (
    <View>
      <Glyph icon={props.icon} size="2xl" color={props.color} />
      <If when={props.badge}>
        {(badge) => (
          <View
            class="absolute -right-2.5 -top-1.5 h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1"
            importantForAccessibility="no-hide-descendants"
          >
            <Text
              maxFontSizeMultiplier={BAR_TEXT}
              class={`${TAB_BADGE_TEXT} text-destructive-foreground`}
            >
              {badge()}
            </Text>
          </View>
        )}
      </If>
    </View>
  );
}

/** Where each layout has the sections (`SectionsContext`). */
const AROUND = {
  sidebar: 'beside',
  top: 'above',
  bottom: null,
  listed: 'above',
  strip: null,
} as const;

/** The section id an address names: its first segment, decoded. */
function sectionOf(path: RoutePath): string {
  const [segment] = firstSegment(path);
  try {
    return decodeURIComponent(segment);
  } catch {
    return '';
  }
}

/**
 * The frame of an App with top-level sections. It decides the navigation
 * from the App's own pane: a sidebar when the pane is wide, a bottom tab bar
 * on narrow touch screens, a row of tabs at the top in a narrow desktop
 * window. On macOS people can hide the sidebar. Each section's `content` is
 * usually a `Page` or a `NavStack`.
 *
 * The selected section is the first segment of the App's address
 * (`/<section id>`, then the section's `NavStack` path), so a deep link or a
 * reload opens the same section and the shell can navigate between them.
 */
export function AppShell(props: AppShellProps): JSX.Element {
  const scope = ShellScopeContext();
  const known = (id: string) =>
    props.sections.some((section) => section.id === id && !section.disabled);
  const opened = sectionOf(untracked(scope.route));
  const selected = selection({
    get items() {
      return props.sections;
    },
    get value() {
      return props.value;
    },
    defaultValue: untracked(() => known(opened)) ? opened : props.defaultValue,
    onChange: (id) => props.onChange?.(id),
  });

  // Each section's own part of the address, remembered while it is hidden so
  // switching back restores its pages' address too.
  const subPaths = new Map<string, RoutePath>();
  const sectionPath = (id: string) =>
    `/${encodeURIComponent(id)}${subPaths.get(id) ?? ''}`;
  const sectionScope = (id: string, shown: () => boolean): ShellScope => ({
    route: () => {
      const path = scope.route();
      const [segment, rest] = firstSegment(path);
      if (segment === '' || sectionOf(path) !== id)
        return subPaths.get(id) ?? '';
      subPaths.set(id, rest);
      return rest;
    },
    report: (path) => {
      subPaths.set(id, path);
      if (untracked(selected.get) === id) scope.report(sectionPath(id));
    },
    active: () => scope.active() && shown(),
    depth: scope.depth,
  });

  // The shell asked for another address: show the section it names, or for
  // the App's home the one it starts on (`defaultValue`, else the first
  // enabled section), as opening the App there would.
  const home = () =>
    props.defaultValue !== undefined && known(props.defaultValue)
      ? props.defaultValue
      : props.sections.find((section) => !section.disabled)?.id;
  let followed = false;
  const follow = (path: string) => {
    followed = true;
    const id = sectionOf(path);
    const target = known(id) ? id : id === '' ? home() : undefined;
    if (target && target !== selected.get()) selected.set(target);
  };
  effect(() => {
    const path = scope.route();
    untracked(() => follow(path));
  });
  // The selected section is the address, once the address was followed: the
  // two effects may run in either order.
  effect(() => {
    if (!followed) untracked(() => follow(scope.route()));
    const id = selected.get();
    if (id === '' || !scope.active()) return;
    untracked(() => {
      if (sectionOf(scope.route()) !== id) scope.report(sectionPath(id));
    });
  });
  const pane = currentPane();
  const listed = SectionsListedContext();
  const strip = SideStripContext();
  const layout = (): keyof typeof AROUND => {
    if (listed()) return 'listed';
    if (strip?.on()) return 'strip';
    // Over a fold the sections take the whole width, a part on each side
    // (`ListDetailPage`): a sidebar would leave the first part too narrow.
    if (pane.width() >= SIDEBAR_MIN && pane.fold() === null) return 'sidebar';
    return touch ? 'bottom' : 'top';
  };
  const from = SectionBeneathContext();
  const beneath = () =>
    layout() === 'bottom' || layout() === 'strip' ? from() : null;
  // On the Desk's phone pages one pushed over its section covers the bar.
  const covers = signal<readonly (() => boolean)[]>([]);
  const coversBar = deskPhone
    ? (covered: () => boolean) => {
        covers.set([...untracked(covers), covered]);
        cleanup(() =>
          covers.set(untracked(covers).filter((one) => one !== covered)),
        );
      }
    : null;
  const covered = () => covers().some((one) => one());
  const barShown = computed(() => layout() === 'bottom' && !covered());
  strip?.tabs({
    shown: () => scope.active() && layout() === 'strip' && !covered(),
    content: () => <StripTabs {...props} selected={selected} />,
  });
  // Toasts rise above the bottom bar while it shows.
  effect(() => {
    const shown = barShown();
    bottomBarShown.set(shown);
    return () => bottomBarShown.set(false);
  });
  if (look === 'ios') {
    // The tab bar floats over the section: pages scroll their content
    // clear of it.
    return (
      <View
        class={`flex-1 self-stretch bg-surface-window ${layout() === 'sidebar' ? 'flex-row' : 'flex-col'}`}
      >
        <If when={layout() === 'sidebar'}>
          <Sidebar {...props} selected={selected} />
        </If>
        <If when={layout() === 'top'}>
          <TopTabs {...props} selected={selected} />
        </If>
        <View class="flex-1 self-stretch">
          {/* The panels are made here, inside the provider: their pages read
              the context when they are created. */}
          <PaneContext.Provider
            value={{
              ...pane,
              // Beside the sidebar, away from the window's corner.
              corner: () => (layout() === 'sidebar' ? null : pane.corner()),
            }}
          >
            <BottomChromeContext.Provider
              value={() => (layout() === 'bottom' ? 'h-20' : '')}
            >
              <SectionsContext.Provider value={() => AROUND[layout()]}>
                <CoversBarContext.Provider value={coversBar}>
                  <Panels
                    items={props.sections}
                    selected={selected.get}
                    scope={sectionScope}
                    beneath={beneath}
                  />
                </CoversBarContext.Provider>
              </SectionsContext.Provider>
            </BottomChromeContext.Provider>
          </PaneContext.Provider>
        </View>
        <If when={barShown()}>
          <IosTabBar {...props} selected={selected} />
        </If>
      </View>
    );
  }
  // macOS lets people hide the sidebar; the pages' title rows hold the
  // button (`SidebarToggleContext`).
  const sidebarShown = signal(true);
  // The bottom bar sits under the section: pages that fill it read its
  // height (`BarBelowContext`).
  const barHeight = signal(0);
  const below = () => (barShown() ? barHeight() : 0);
  // The panels are made inside the provider: their pages read the context
  // when they are created.
  const panels = (
    <BottomCoveredContext.Provider value={barShown}>
      <SectionsContext.Provider
        value={() =>
          layout() === 'sidebar' && !sidebarShown() ? null : AROUND[layout()]
        }
      >
        <BarBelowContext.Provider value={below}>
          {look === 'macos' ? (
            <SidebarToggleContext.Provider
              value={offerSidebar({
                available: () => layout() === 'sidebar',
                shown: sidebarShown,
                toggle: () => sidebarShown.set(!untracked(sidebarShown)),
              })}
            >
              <Panels
                items={props.sections}
                selected={selected.get}
                scope={sectionScope}
              />
            </SidebarToggleContext.Provider>
          ) : (
            <CoversBarContext.Provider value={coversBar}>
              <Panels
                items={props.sections}
                selected={selected.get}
                scope={sectionScope}
              />
            </CoversBarContext.Provider>
          )}
        </BarBelowContext.Provider>
      </SectionsContext.Provider>
    </BottomCoveredContext.Provider>
  );
  return (
    <View
      class={`flex-1 self-stretch ${layout() === 'listed' ? '' : SHELL.root} ${layout() === 'sidebar' ? 'flex-row' : 'flex-col'}`}
    >
      {/* `If`, not ternaries: `layout()` reads the pane width, and a
          ternary would rebuild the navigation (losing its focus) on every
          resize instead of only when the layout changes. */}
      <If when={layout() === 'sidebar' && sidebarShown()}>
        <Sidebar {...props} selected={selected} />
      </If>
      <If when={layout() === 'top'}>
        <TopTabs {...props} selected={selected} />
      </If>
      <View
        class={
          layout() === 'top'
            ? SHELL.topContent
            : layout() === 'listed'
              ? 'flex-1 self-stretch'
              : SHELL.content
        }
      >
        {panels}
      </View>
      <If when={barShown()}>
        <View
          class="self-stretch"
          onLayout={(event) => barHeight.set(event.bounds.size.height)}
        >
          {look === 'android' ? (
            <AndroidNavigationBar {...props} selected={selected} />
          ) : (
            <BottomBar {...props} selected={selected} />
          )}
        </View>
      </If>
    </View>
  );
}
