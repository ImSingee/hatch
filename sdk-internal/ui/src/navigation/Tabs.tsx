import { Scroll, Text, View, computed, effect, signal, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { Tab, Tabs as BaseTabs } from 'nsh/base';
import { Each, If } from '../core/control';
import { byLook } from '../core/env';
import { SeenThroughContext } from './nav-context';
import { ShellScopeContext } from '../core/shell';
import type { ShellScope } from '../core/shell';
import { FOCUS_RING } from '../core/styles';
import type { IconData } from '../core/types';
import { Glyph } from '../icons/Icon';
import type { GlyphColor } from '../icons/Icon';

/** One tab of `Tabs` or one section of `AppShell`. */
export type TabItem = {
  /** Stable id: the value `onChange` reports. */
  id: string;
  label: string;
  icon?: IconData;
  /** A short count or word beside the label, such as unread items. */
  badge?: string;
  disabled?: boolean;
  /** What the tab shows. A visited tab stays mounted while hidden, so its
   * scroll position and input survive switching back. */
  content?: () => JSX.Element;
};

/** The selected id: the App's, else the one the user chose (at first
 * `defaultValue`) while it is an enabled item, else the first enabled item,
 * which then stays selected while the items change around it. So items that
 * arrive later, or the removal or disabling of the selected one, never leave
 * the content area empty. With no enabled item, a selected item that still
 * exists stays shown. */
export function selection(props: {
  items: readonly TabItem[];
  value?: string;
  defaultValue?: string;
  onChange?: (id: string) => void;
}): { get: () => string; set: (id: string) => void } {
  const own = signal(props.defaultValue);
  const uncontrolled = (): string => {
    const chosen = own();
    const enabled = props.items.filter((item) => !item.disabled);
    if (enabled.some((item) => item.id === chosen)) return chosen as string;
    if (enabled[0]) return enabled[0].id;
    return props.items.some((item) => item.id === chosen)
      ? (chosen as string)
      : '';
  };
  // Remember a fallback once it is shown, so items added before it later do
  // not move the selection.
  effect(() => {
    if (props.value !== undefined) return;
    const shown = uncontrolled();
    if (shown !== '' && shown !== untracked(own)) own.set(shown);
  });
  return {
    get: () => props.value ?? uncontrolled(),
    set: (id) => {
      own.set(id);
      props.onChange?.(id);
    },
  };
}

/**
 * The panels of the items with `content`: each mounts the first time it is
 * selected and stays mounted, hidden while another is selected. A hidden
 * panel counts as not shown (`ShellScope.active`), so its pages never name
 * the App's title; `scope` lets `AppShell` give each section its part of
 * the route as well.
 */
export function Panels(props: {
  items: readonly TabItem[];
  selected: () => string;
  scope?: (id: string, shown: () => boolean) => ShellScope;
  /** The panel that stays drawn under the selected one. */
  beneath?: () => string | null;
}): JSX.Element {
  const beneath = () => {
    const id = props.beneath?.() ?? null;
    return id === props.selected() ? null : id;
  };
  const parent = ShellScopeContext();
  const visited = signal<ReadonlySet<string>>(new Set([props.selected()]));
  effect(() => {
    const id = props.selected();
    if (!untracked(visited).has(id))
      visited.set(new Set([...untracked(visited), id]));
  });
  return (
    <Each of={props.items} key={(item) => item.id}>
      {(item) => {
        const shown = () => props.selected() === item().id;
        const under = () => beneath() === item().id;
        const over = () => shown() && beneath() !== null;
        const content = computed(() => item().content);
        return (
          <If
            when={
              content() !== undefined && (shown() || visited().has(item().id))
            }
          >
            <View
              class="flex-1 self-stretch"
              classList={{
                hidden: !shown() && !under(),
                'absolute inset-0': under(),
                'z-10': over(),
              }}
              accessibilityElementsHidden={!shown()}
            >
              <ShellScopeContext.Provider
                value={
                  props.scope?.(untracked(item).id, shown) ?? {
                    ...parent,
                    active: () => parent.active() && shown(),
                  }
                }
              >
                {/* Made once: the App may pass new items at any update (a
                    badge's count), and a panel made again for each would
                    lose its input and scroll position. */}
                <SeenThroughContext.Provider value={over}>
                  {untracked(() => content()?.())}
                </SeenThroughContext.Provider>
              </ShellScopeContext.Provider>
            </View>
          </If>
        );
      }}
    </Each>
  );
}

/**
 * The segmented control on each look: the Desk's; iOS's, a white segment
 * sliding on a gray track; Material's segmented buttons, an outlined pill
 * with the selected segment tinted; macOS's segmented control, a raised
 * segment on a sunken track; Fluent's selector bar, text whose selected
 * item an accent line underlines.
 */
const SEGMENTED = byLook({
  phone: {
    list: 'flex-row rounded-(--radius-md) bg-surface-sunken p-0.75',
    indicator: 'inset-y-0.75 rounded-(--radius-sm) bg-card shadow-card',
    tab: 'group min-h-9.5 flex-row items-center justify-center gap-1.5 rounded-(--radius-sm) px-3 disabled:opacity-50',
    text: 'text-control font-label text-muted-foreground group-selected:text-foreground',
    selectedGlyph: 'foreground' as GlyphColor,
  },
  web: {
    list: 'flex-row gap-0.5 rounded-(--radius-md) bg-surface-sunken p-0.5',
    indicator: 'inset-y-0.5 rounded-(--radius-sm) bg-card shadow-card',
    tab: 'group min-h-8 flex-row items-center justify-center gap-1.5 rounded-(--radius-sm) px-3 disabled:opacity-50 pointer-coarse:min-h-10',
    text: 'text-body font-label text-muted-foreground group-selected:text-foreground',
    selectedGlyph: 'foreground' as GlyphColor,
  },
  ios: {
    list: 'flex-row gap-0.5 rounded-(--radius-sm) bg-surface-pressed p-0.5',
    indicator: 'inset-y-0.5 rounded-(--radius-xs) bg-card shadow-card',
    tab: 'group min-h-7 flex-row items-center justify-center gap-1.5 rounded-(--radius-xs) px-3 disabled:opacity-40',
    text: 'text-ios-footnote font-medium text-foreground group-selected:font-semibold',
    selectedGlyph: 'foreground' as GlyphColor,
  },
  android: {
    list: 'flex-row overflow-hidden rounded-full border border-control-border',
    indicator: 'inset-y-0 bg-primary-tint',
    tab: 'group min-h-10 flex-row items-center justify-center gap-2 border-l border-control-border px-4 first:border-l-0 active:bg-surface-pressed disabled:opacity-40',
    text: 'text-m3-label-lg font-medium text-foreground group-selected:text-primary-tint-foreground',
    selectedGlyph: 'primary-tint-foreground' as GlyphColor,
  },
  macos: {
    list: 'flex-row gap-0.5 rounded-(--radius-xs) bg-surface-sunken p-0.5',
    indicator: 'inset-y-0.5 rounded-(--radius-xs) bg-card shadow-card',
    tab: 'group min-h-6 flex-row items-center justify-center gap-1.5 rounded-(--radius-xs) px-2.5 disabled:opacity-50',
    text: 'text-mac-body font-medium text-foreground',
    selectedGlyph: 'foreground' as GlyphColor,
  },
  windows: {
    list: 'flex-row gap-1',
    indicator: 'bottom-0 h-0.75 rounded-full bg-primary',
    tab: 'group min-h-9 flex-row items-center justify-center gap-2 rounded-(--radius-xs) px-3 hover:bg-surface-hover disabled:opacity-50',
    text: 'text-win-body font-regular text-muted-foreground group-selected:font-semibold group-selected:text-foreground',
    selectedGlyph: 'foreground' as GlyphColor,
  },
});

export type TabsProps = {
  /** What the tabs choose between, for screen readers: "Views", "Period". */
  label: string;
  items: readonly TabItem[];
  /** The selected id, when the App controls it. */
  value?: string;
  /** The id selected at first, when the App does not control it. */
  defaultValue?: string;
  onChange?: (id: string) => void;
  /** Stretches the tabs across the width, each the same size. */
  fullWidth?: boolean;
};

/**
 * A segmented control that switches between views of the same content. With
 * `content` on its items it also shows the selected view.
 */
export function Tabs(props: TabsProps): JSX.Element {
  const selected = selection(props);
  const list = (
    <BaseTabs
      accessibilityLabel={props.label}
      class={`${SEGMENTED.list} ${props.fullWidth ? 'self-stretch' : 'self-start'}`}
      indicatorClass={SEGMENTED.indicator}
    >
      <Each of={props.items} key={(item) => item.id}>
        {(item) => (
          <Tab
            selected={selected.get() === item().id}
            disabled={item().disabled}
            onPress={() => selected.set(item().id)}
            accessibilityLabel={
              item().badge ? `${item().label}, ${item().badge}` : item().label
            }
            class={`${SEGMENTED.tab} ${FOCUS_RING} ${props.fullWidth ? 'flex-1' : ''}`}
          >
            {item().icon ? (
              <Glyph
                icon={item().icon as IconData}
                size="sm"
                color={
                  selected.get() === item().id
                    ? SEGMENTED.selectedGlyph
                    : 'muted-foreground'
                }
              />
            ) : null}
            <Text class={`min-w-0 shrink truncate ${SEGMENTED.text}`}>
              {item().label}
            </Text>
            {item().badge ? (
              <Text class="rounded-full bg-surface-hover px-1.5 text-caption font-label text-neutral-strong">
                {item().badge ?? ''}
              </Text>
            ) : null}
          </Tab>
        )}
      </Each>
    </BaseTabs>
  );
  const hasPanels = () => props.items.some((item) => item.content);
  return (
    <View class="self-stretch gap-4" classList={{ 'flex-1': hasPanels() }}>
      {props.fullWidth ? (
        list
      ) : (
        <Scroll
          horizontal
          scrollbar={false}
          keyboardShouldPersistTaps="handled"
          class="self-stretch grow-0"
        >
          {list}
        </Scroll>
      )}
      {/* `If`: a ternary reading `items` would rebuild the panels, and
          lose the visited ones, whenever the App passes a new array. */}
      <If when={hasPanels()}>
        <Panels items={props.items} selected={selected.get} />
      </If>
    </View>
  );
}
