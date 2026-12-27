import {
  Scroll,
  Text,
  View,
  cleanup,
  computed,
  effect,
  keymap,
  signal,
  untracked,
} from 'nsh';
import type { JSX, ViewRef } from 'nsh';
import {
  Menu as BaseMenu,
  Input,
  MenuItem,
  MenuSeparator,
  Submenu,
} from 'nsh/base';
import { Each, If } from '../core/control';
import { byLook, look, mobileLook, touch } from '../core/env';
import { label } from '../core/labels';
import {
  BACKDROP,
  FOCUS_RING,
  POPUP,
  POPUP_ENDING,
  POPUP_ITEM,
  POPUP_ITEM_TEXT,
  POPUP_STARTING,
  menuSides,
} from '../core/styles';
import type { GlyphColor } from '../icons/Icon';
import type { IconData } from '../core/types';
import { Glyph } from '../icons/Icon';
import {
  IconCheck,
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconDots,
} from '../icons/icons.gen';
import { SEARCH_FIELD } from '../input/Field';
import { TooltipBubble } from './Tooltip';

/** One entry of a `Menu`: an action or an option (`onSelect`), or a menu of
 * its own (`items`). */
export type MenuEntry =
  | {
      label: string;
      onSelect: () => void;
      icon?: IconData;
      /** Draws the item in red: for deleting and leaving. */
      destructive?: boolean;
      disabled?: boolean;
      /** A check mark: the item is an option that is on. */
      checked?: boolean;
      /** A word at the item's end, quieter than its label: "Default". */
      note?: string;
    }
  | {
      label: string;
      /** In place of `onSelect`: the entries this one opens, beside it on
       * the desktops, in place of the others on a phone. Its `note` can say
       * which of them is on. */
      items: readonly MenuEntry[];
      icon?: IconData;
      disabled?: boolean;
      note?: string;
    }
  | 'separator';

/** The search field of a `Menu` with many entries. */
export type MenuSearch = {
  /** What it searches: "Search models". */
  label: string;
  /** What the user typed so far, which the App keeps. */
  value: string;
  /** The user typed, or the menu closed, which empties the field. */
  onChange: (value: string) => void;
};

export type MenuProps = {
  /** What the menu holds, as the trigger's name: "More actions", "Sort". */
  label: string;
  items: readonly MenuEntry[];
  /** A search field above the entries, for a menu of many: give the entries
   * that match in `items`, and one that is `disabled` to say that none does.
   */
  search?: MenuSearch;
  /** Entries under the others, which stay in view while those scroll. */
  footer?: readonly MenuEntry[];
  /** `icon` (default) shows an icon button; `button` a button with the
   * label and a chevron, the label cut short when there is no room. */
  trigger?: 'icon' | 'button';
  /** The trigger's icon; default three dots. */
  icon?: IconData;
};

/** The triggers on each look: iOS's plain accent icon and gray button,
 * Android's 48-point circle and outlined pill, the desktops' pull-down
 * buttons (28 points on macOS, 32 on Windows). */
const TRIGGER = byLook({
  web: {
    icon: `size-9 items-center justify-center rounded-(--radius-md) hover:bg-surface-hover aria-expanded:bg-surface-pressed pointer-coarse:size-11 ${FOCUS_RING}`,
    button: `min-w-0 shrink min-h-9 py-1 flex-row items-center gap-2 rounded-(--radius-md) border border-hairline bg-card px-4 hover:bg-surface-hover aria-expanded:bg-surface-pressed pointer-coarse:min-h-11 ${FOCUS_RING}`,
    label: 'shrink truncate text-body font-label text-foreground',
    glyph: 'foreground' as GlyphColor,
    buttonGlyph: 'foreground' as GlyphColor,
  },
  ios: {
    icon: `size-11 items-center justify-center rounded-full active:opacity-50 ${FOCUS_RING}`,
    button: `min-w-0 shrink min-h-11 py-2 flex-row items-center gap-2 rounded-(--radius-md) bg-background px-4 active:opacity-60 ${FOCUS_RING}`,
    label: 'shrink truncate text-ios-body font-regular text-foreground',
    glyph: 'primary-strong' as GlyphColor,
    buttonGlyph: 'foreground' as GlyphColor,
  },
  android: {
    icon: `size-12 items-center justify-center rounded-full active:bg-surface-pressed aria-expanded:bg-surface-pressed ${FOCUS_RING}`,
    button: `min-w-0 shrink min-h-10 py-2 flex-row items-center gap-2 rounded-full border border-control-border px-4 active:bg-surface-pressed ${FOCUS_RING}`,
    label: 'shrink truncate text-m3-label-lg font-medium text-foreground',
    glyph: 'foreground' as GlyphColor,
    buttonGlyph: 'foreground' as GlyphColor,
  },
  macos: {
    icon: `size-7 items-center justify-center rounded-(--radius-xs) hover:bg-surface-hover aria-expanded:bg-surface-pressed ${FOCUS_RING}`,
    button: `min-w-0 shrink min-h-7 py-0.5 flex-row items-center gap-1.5 rounded-(--radius-xs) border border-hairline bg-card px-3 shadow-card hover:bg-surface-hover aria-expanded:bg-surface-pressed ${FOCUS_RING}`,
    label: 'shrink truncate text-mac-body font-semibold text-foreground',
    glyph: 'foreground' as GlyphColor,
    buttonGlyph: 'foreground' as GlyphColor,
  },
  windows: {
    icon: `size-8 items-center justify-center rounded-(--radius-xs) hover:bg-surface-hover aria-expanded:bg-surface-pressed ${FOCUS_RING}`,
    button: `min-w-0 shrink min-h-8 py-0.5 flex-row items-center gap-2 rounded-(--radius-xs) border border-hairline border-b-control-border bg-card px-3 hover:bg-muted aria-expanded:bg-surface-pressed ${FOCUS_RING}`,
    label: 'shrink truncate text-win-label font-semibold text-foreground',
    glyph: 'foreground' as GlyphColor,
    buttonGlyph: 'foreground' as GlyphColor,
  },
});

/**
 * Actions behind a button: a popup on desktops and wide touch screens (a
 * tablet, an unfolded phone), a sheet on phones. Use it for secondary
 * actions; keep the main action of a view on a visible button.
 */
export function Menu(props: MenuProps): JSX.Element {
  const asButton = () => props.trigger === 'button';
  const clearSearch = () => {
    if (props.search?.value) props.search.onChange('');
  };
  const searching = signal(false);
  const rows = entryRows();
  // Read once for each change: `items={beds.map(…)}` makes other entries
  // every time it is read.
  const items = computed(() => props.items);
  // To the first entry to choose: the field keeps the arrows, as a text's
  // own.
  effect(() => {
    if (!searching()) return;
    cleanup(
      keymap.bind('down', () => rows.first(untracked(items))?.focus(), {
        when: 'always',
      }),
    );
  });
  return (
    <BaseMenu
      // A button trigger gives way in a crowded row: its label is cut short.
      class={asButton() ? 'min-w-0 shrink' : undefined}
      offset={4}
      popupClass={`${POPUP} min-w-48`}
      popupStyle={menuSides()}
      popupStartingClass={POPUP_STARTING}
      popupEndingClass={POPUP_ENDING}
      backdropClass={BACKDROP}
      // Gone, or opened again before it was.
      onClose={clearSearch}
      onOpenChange={({ open }) => {
        if (open) clearSearch();
      }}
      trigger={
        asButton() ? (
          <View class={TRIGGER.button} accessibilityLabel={props.label}>
            {props.icon ? (
              <Glyph icon={props.icon} size="md" color={TRIGGER.buttonGlyph} />
            ) : null}
            <Text class={TRIGGER.label}>{props.label}</Text>
            <Glyph
              icon={IconChevronDown}
              size="md"
              color={TRIGGER.buttonGlyph}
            />
          </View>
        ) : (
          <View
            class={TRIGGER.icon}
            accessibilityLabel={props.label}
            tooltip={touch ? undefined : <TooltipBubble label={props.label} />}
          >
            <Glyph
              icon={props.icon ?? IconDots}
              size={mobileLook ? '2xl' : 'md'}
              color={TRIGGER.glyph}
            />
          </View>
        )
      }
    >
      <If when={props.search}>
        {(search) => (
          <Input
            class={SEARCH_FIELD}
            value={search().value}
            onChange={(event) => search().onChange(event.value)}
            placeholder={search().label}
            accessibilityLabel={search().label}
            autoComplete="off"
            autoCorrect={false}
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- a menu opened to choose in; not where a keyboard would cover it
            autoFocus={!touch}
            onFocus={() => searching.set(true)}
            onBlur={() => searching.set(false)}
          />
        )}
      </If>
      <If
        when={props.footer !== undefined}
        else={<MenuEntries items={items()} rows={rows} />}
      >
        <Scroll
          class="max-h-72 shrink grow-0"
          keyboardShouldPersistTaps="handled"
        >
          <MenuEntries items={items()} rows={rows} />
        </Scroll>
        <MenuEntries items={props.footer ?? []} />
      </If>
    </BaseMenu>
  );
}

/** The rows of a menu's entries, for its keys. */
function entryRows() {
  const rows = new WeakMap<object, ViewRef>();
  return {
    bind(entry: object, row: ViewRef) {
      rows.set(entry, row);
    },
    /** Shows a row in the scroll view it is in, as the focus comes to it: the
     * menu does so only for what it scrolls itself. */
    reveal(entry: object) {
      rows.get(entry)?.reveal({ vertical: 'nearest', animated: false });
    },
    /** The row of the first entry that can be chosen. */
    first(entries: readonly MenuEntry[]): ViewRef | undefined {
      const entry = entries.find(
        (item) => item !== 'separator' && !item.disabled,
      );
      return typeof entry === 'object' ? rows.get(entry) : undefined;
    },
  };
}

/**
 * The items of a menu, styled as `Menu`'s. Internal: `Menu` and a
 * `ListItem`'s context menu draw them.
 */
export function MenuEntries(props: {
  items: readonly MenuEntry[];
  /** Where to keep the entries' rows, for a menu that goes to them. */
  rows?: ReturnType<typeof entryRows>;
}): JSX.Element {
  return (
    <Each of={props.items}>
      {(entry) => {
        const item = entry();
        if (item === 'separator') {
          return <MenuSeparator class="mx-1 my-1 h-px bg-hairline" />;
        }
        const bind = (row: ViewRef) => props.rows?.bind(item, row);
        const reveal = () => props.rows?.reveal(item);
        if ('items' in item)
          return <SubmenuEntry entry={item} onRow={bind} onFocusIn={reveal} />;
        return (
          <MenuItem
            ref={bind}
            onFocusIn={reveal}
            onSelect={item.onSelect}
            disabled={item.disabled}
            checked={item.checked ?? null}
            accessibilityLabel={spoken(item)}
            class={POPUP_ITEM}
          >
            {/* iOS puts a menu item's icon at its end. */}
            {item.icon && look !== 'ios' ? (
              <Glyph
                icon={item.icon}
                size="md"
                color={item.destructive ? 'danger-strong' : 'muted-foreground'}
              />
            ) : null}
            <Text
              class={`flex-1 ${POPUP_ITEM_TEXT} ${item.destructive ? 'text-danger-strong' : 'text-popover-foreground'}`}
            >
              {item.label}
            </Text>
            <Note text={item.note} />
            {item.icon && look === 'ios' ? (
              <Glyph
                icon={item.icon}
                size="lg"
                color={item.destructive ? 'danger-strong' : 'foreground'}
              />
            ) : null}
            {item.checked ? (
              <Glyph icon={IconCheck} size="md" color="primary-strong" />
            ) : null}
          </MenuItem>
        );
      }}
    </Each>
  );
}

/** An entry's name for screen readers: its label, and its note. */
const spoken = (entry: { label: string; note?: string }) =>
  entry.note ? `${entry.label}, ${entry.note}` : entry.label;

function Note(props: { text?: string }): JSX.Element {
  return props.text ? (
    <Text class={`shrink-0 ${POPUP_ITEM_TEXT} text-muted-foreground`}>
      {props.text}
    </Text>
  ) : null;
}

/** An entry that opens a menu of its own. */
function SubmenuEntry(props: {
  entry: Extract<MenuEntry, { items: readonly MenuEntry[] }>;
  onRow: (row: ViewRef) => void;
  onFocusIn: () => void;
}): JSX.Element {
  const { entry } = props;
  return (
    <Submenu
      offset={2}
      disabled={entry.disabled}
      trigger={
        <MenuItem
          ref={(row) => props.onRow(row)}
          onFocusIn={props.onFocusIn}
          disabled={entry.disabled}
          accessibilityLabel={spoken(entry)}
          class={POPUP_ITEM}
        >
          {entry.icon ? (
            <Glyph icon={entry.icon} size="md" color="muted-foreground" />
          ) : null}
          <Text class={`flex-1 ${POPUP_ITEM_TEXT} text-popover-foreground`}>
            {entry.label}
          </Text>
          <Note text={entry.note} />
          <Glyph icon={IconChevronRight} size="md" color="muted-foreground" />
        </MenuItem>
      }
      // A phone's sheet: the way back to the entries around it.
      back={
        <View
          class={POPUP_ITEM}
          accessible
          accessibilityLabel={`${label('back')}, ${entry.label}`}
        >
          <Glyph icon={IconChevronLeft} size="md" color="muted-foreground" />
          <Text class={`flex-1 ${POPUP_ITEM_TEXT} text-muted-foreground`}>
            {entry.label}
          </Text>
        </View>
      }
    >
      <MenuEntries items={entry.items} />
    </Submenu>
  );
}
