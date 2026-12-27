import { Text, View, computed } from 'nsh';
import type { JSX } from 'nsh';
import { Menu as BaseMenu, MenuItem, MenuSeparator, Submenu } from 'nsh/base';
import { Each } from '../core/control';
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

export type MenuProps = {
  /** What the menu holds, as the trigger's name: "More actions", "Sort". */
  label: string;
  items: readonly MenuEntry[];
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
      <MenuEntries items={props.items} />
    </BaseMenu>
  );
}

/**
 * The items of a menu, styled as `Menu`'s. Internal: `Menu` and a
 * `ListItem`'s context menu draw them.
 */
export function MenuEntries(props: {
  items: readonly MenuEntry[];
}): JSX.Element {
  return (
    // By position: an App that makes its entries anew, as for each answer of
    // a poll, keeps the item the keyboard is on.
    <Each of={props.items} key="index">
      {(entry) => {
        const kind = computed(() => {
          const now = entry();
          if (now === 'separator') return now;
          return 'items' in now ? 'menu' : 'action';
        });
        return (
          <>
            {kind() === 'separator' ? (
              <MenuSeparator class="mx-1 my-1 h-px bg-hairline" />
            ) : kind() === 'menu' ? (
              <SubmenuEntry entry={entry() as MenuGroup} />
            ) : (
              <ActionEntry entry={entry() as MenuAction} />
            )}
          </>
        );
      }}
    </Each>
  );
}

/** An entry that does something. */
function ActionEntry(props: { entry: MenuAction }): JSX.Element {
  return (
    <MenuItem
      onSelect={() => props.entry.onSelect()}
      disabled={props.entry.disabled}
      checked={props.entry.checked ?? null}
      accessibilityLabel={spoken(props.entry)}
      class={POPUP_ITEM}
    >
      {/* iOS puts a menu item's icon at its end. */}
      {props.entry.icon && look !== 'ios' ? (
        <Glyph
          icon={props.entry.icon}
          size="md"
          color={props.entry.destructive ? 'danger-strong' : 'muted-foreground'}
        />
      ) : null}
      <Text
        class={`flex-1 ${POPUP_ITEM_TEXT} ${props.entry.destructive ? 'text-danger-strong' : 'text-popover-foreground'}`}
      >
        {props.entry.label}
      </Text>
      <Note text={props.entry.note} />
      {props.entry.icon && look === 'ios' ? (
        <Glyph
          icon={props.entry.icon}
          size="lg"
          color={props.entry.destructive ? 'danger-strong' : 'foreground'}
        />
      ) : null}
      {props.entry.checked ? (
        <Glyph icon={IconCheck} size="md" color="primary-strong" />
      ) : null}
    </MenuItem>
  );
}

type MenuGroup = Extract<MenuEntry, { items: readonly MenuEntry[] }>;
type MenuAction = Exclude<MenuEntry, MenuGroup | 'separator'>;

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
function SubmenuEntry(props: { entry: MenuGroup }): JSX.Element {
  return (
    <Submenu
      offset={2}
      disabled={props.entry.disabled}
      trigger={
        <MenuItem
          disabled={props.entry.disabled}
          accessibilityLabel={spoken(props.entry)}
          class={POPUP_ITEM}
        >
          {props.entry.icon ? (
            <Glyph icon={props.entry.icon} size="md" color="muted-foreground" />
          ) : null}
          <Text class={`flex-1 ${POPUP_ITEM_TEXT} text-popover-foreground`}>
            {props.entry.label}
          </Text>
          <Note text={props.entry.note} />
          <Glyph icon={IconChevronRight} size="md" color="muted-foreground" />
        </MenuItem>
      }
      // A phone's sheet: the way back to the entries around it.
      back={
        <View
          class={POPUP_ITEM}
          accessible
          accessibilityLabel={`${label('back')}, ${props.entry.label}`}
        >
          <Glyph icon={IconChevronLeft} size="md" color="muted-foreground" />
          <Text class={`flex-1 ${POPUP_ITEM_TEXT} text-muted-foreground`}>
            {props.entry.label}
          </Text>
        </View>
      }
    >
      <MenuEntries items={props.entry.items} />
    </Submenu>
  );
}
