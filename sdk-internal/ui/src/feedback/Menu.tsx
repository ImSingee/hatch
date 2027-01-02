import { Text, View, computed, signal } from 'nsh';
import type { JSX } from 'nsh';
import { Menu as BaseMenu, MenuItem, MenuSeparator, Submenu } from 'nsh/base';
import { Each, If } from '../core/control';
import { byLook, deskPhone, largeText, mobileLook, touch } from '../core/env';
import { ComposerToolsContext } from '../core/surface';
import {
  BACKDROP,
  FOCUS_RING,
  POPUP,
  POPUP_ENDING,
  POPUP_ITEM,
  POPUP_STARTING,
  menuSides,
} from '../core/styles';
import type { IconData } from '../core/types';
import type { GlyphColor } from '../icons/Icon';
import { Glyph } from '../icons/Icon';
import { IconChevronDown, IconDots } from '../icons/icons.gen';
import { SearchedEntries } from './SearchedEntries';
import type { MenuSearch } from './SearchedEntries';
import { TooltipBubble } from './Tooltip';
import {
  BackContent,
  EntryContent,
  EntryHeading,
  kindOf,
  spoken,
  spokenBack,
} from './menu-entry';
import type { ActionOf, HeadingOf, MenuEntry, SubmenuOf } from './menu-entry';

export type { MenuEntry } from './menu-entry';
export type { MenuSearch } from './SearchedEntries';

export type MenuProps = {
  /** What the menu holds, as the trigger's name: "More actions", "Sort". */
  label: string;
  items: readonly MenuEntry[];
  /** A search field above the entries, for a menu of many: give the entries
   * that match in `items`, and one that is `disabled` to say that none does.
   * The field keeps the keyboard: the arrows go through the entries, and an
   * entry with `items` shows those in place of the others, until the user
   * types. */
  search?: MenuSearch;
  /** Entries under the others. With `search`, they stay in view while those
   * scroll. */
  footer?: readonly MenuEntry[];
  /** `icon` (default) shows an icon button; `button` a button with the
   * label and a chevron, the label cut short when there is no room. */
  trigger?: 'icon' | 'button';
  /** A `button` without an outline, for a `Composer`'s `endTools`. On the
   * web; the other looks keep theirs. */
  quiet?: boolean;
  /** Said after the label of a `button`, quieter than it: "Medium" after a
   * model's name. */
  detail?: string;
  /** The trigger's icon; default three dots. */
  icon?: IconData;
};

/** The triggers on each look: iOS's plain accent icon and gray button,
 * Android's 48-point circle and outlined pill, the desktops' pull-down
 * buttons (28 points on macOS, 32 on Windows). */
const TRIGGER = byLook({
  phone: {
    icon: `size-11 items-center justify-center rounded-full active:bg-surface-hover aria-expanded:bg-surface-hover ${FOCUS_RING}`,
    button: `min-w-0 shrink min-h-11 py-2 flex-row items-center gap-2 rounded-(--radius-md) border border-hairline bg-card px-4 active:bg-muted ${FOCUS_RING}`,
    label: 'shrink truncate text-control font-label text-foreground',
    glyph: 'muted-foreground' as GlyphColor,
    buttonGlyph: 'muted-foreground' as GlyphColor,
  },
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

/** How a `button` trigger looks. */
type ButtonTrigger = {
  button: string;
  label: string;
  detail: string;
  glyph: GlyphColor;
  size: 'sm' | 'md';
  align: 'start' | 'end';
};

const PLAIN: ButtonTrigger = {
  button: TRIGGER.button,
  label: TRIGGER.label,
  detail: TRIGGER.label,
  glyph: TRIGGER.buttonGlyph,
  size: 'md',
  align: 'start',
};

/** A `quiet` button trigger. Only the web and the Desk's phone pages have
 * one. */
const QUIET = byLook<ButtonTrigger>({
  phone: {
    button: `min-w-0 shrink min-h-11 flex-row items-center gap-1 rounded-(--radius-sm) px-1 active:opacity-60 ${FOCUS_RING}`,
    label: 'shrink truncate text-ios-footnote font-label text-muted-foreground',
    detail: 'shrink-0 text-ios-footnote font-strong text-muted-foreground',
    glyph: 'muted-foreground',
    size: 'sm',
    align: 'start',
  },
  web: {
    button: `min-w-0 shrink min-h-8 flex-row items-center gap-1.5 rounded-(--radius-sm) px-2 hover:bg-surface-hover aria-expanded:bg-surface-pressed pointer-coarse:min-h-11 ${FOCUS_RING}`,
    label: 'shrink truncate text-control-sm font-label text-foreground',
    detail: 'shrink-0 text-control-sm font-strong text-muted-foreground',
    glyph: 'muted-foreground',
    size: 'sm',
    // It sits at the end of its row, beside the send button.
    align: 'end',
  },
  ios: PLAIN,
  android: PLAIN,
  macos: PLAIN,
  windows: PLAIN,
});

/** On the Desk's phone pages, a menu among a composer's tools: a quiet icon,
 * and the words of what it picks. They are 26 points tall in a touch area of
 * 44, which the trigger is; a press shows on the part inside. */
const PHONE_TOOL = {
  icon: `group size-11 items-center justify-center rounded-full ${FOCUS_RING}`,
  iconShape:
    'size-6.5 items-center justify-center rounded-full group-active:bg-surface-pressed',
  button: `group min-w-0 shrink min-h-11 flex-row items-center rounded-full ${FOCUS_RING}`,
  buttonShape:
    'min-w-0 shrink min-h-6.5 flex-row items-center gap-0.5 rounded-full px-1 group-active:bg-surface-pressed',
  label: 'shrink truncate text-ios-caption font-label text-foreground',
  detail: 'text-ios-caption font-strong text-muted-foreground',
};

/**
 * Actions behind a button: a popup on desktops and wide touch screens (a
 * tablet, an unfolded phone), a sheet on phones. Use it for secondary
 * actions; keep the main action of a view on a visible button.
 */
export function Menu(props: MenuProps): JSX.Element {
  const asButton = () => props.trigger === 'button';
  const open = signal(false);
  const tool = deskPhone && ComposerToolsContext();
  const button = () => (props.quiet ? QUIET : PLAIN);
  const clearSearch = () => {
    if (props.search?.value) props.search.onChange('');
  };
  return (
    <BaseMenu
      // A button trigger gives way in a crowded row: its label is cut short.
      class={asButton() ? 'min-w-0 shrink' : undefined}
      align={asButton() ? button().align : 'end'}
      offset={4}
      popupClass={`${POPUP} min-w-48`}
      popupStyle={menuSides()}
      popupStartingClass={POPUP_STARTING}
      popupEndingClass={POPUP_ENDING}
      backdropClass={BACKDROP}
      // Gone, or opened again before it was.
      onClose={clearSearch}
      // Its own, but with a search, whose entries close it themselves.
      open={props.search ? open() : undefined}
      onOpenChange={(event) => {
        if (event.open) clearSearch();
        open.set(event.open);
      }}
      trigger={
        asButton() ? (
          <View
            class={tool ? PHONE_TOOL.button : button().button}
            accessibilityLabel={[props.label, props.detail]
              .filter(Boolean)
              .join(', ')}
          >
            {tool ? (
              <View class={PHONE_TOOL.buttonShape}>
                {/* One line of text: what is cut first is its end, the
                    detail. */}
                <Text class={PHONE_TOOL.label}>
                  {props.label}
                  <If when={largeText() ? undefined : props.detail}>
                    {(detail) => (
                      <Text class={PHONE_TOOL.detail}>{`  ${detail()}`}</Text>
                    )}
                  </If>
                </Text>
                <Glyph
                  icon={IconChevronDown}
                  size={largeText() ? 'md' : 'xs'}
                  color="muted-foreground"
                />
              </View>
            ) : (
              <>
                {props.icon ? (
                  <Glyph icon={props.icon} size="md" color={button().glyph} />
                ) : null}
                <Text class={button().label}>{props.label}</Text>
                <If when={props.detail}>
                  {(detail) => <Text class={button().detail}>{detail()}</Text>}
                </If>
                <Glyph
                  icon={IconChevronDown}
                  size={button().size}
                  color={button().glyph}
                />
              </>
            )}
          </View>
        ) : (
          <View
            class={tool ? PHONE_TOOL.icon : TRIGGER.icon}
            accessibilityLabel={props.label}
            tooltip={touch ? undefined : <TooltipBubble label={props.label} />}
          >
            {tool ? (
              <View class={PHONE_TOOL.iconShape}>
                <Glyph
                  icon={props.icon ?? IconDots}
                  size="md"
                  color="muted-foreground"
                />
              </View>
            ) : (
              <Glyph
                icon={props.icon ?? IconDots}
                size={mobileLook ? '2xl' : 'md'}
                color={TRIGGER.glyph}
              />
            )}
          </View>
        )
      }
    >
      <If
        when={props.search}
        else={<MenuEntries items={[...props.items, ...(props.footer ?? [])]} />}
      >
        {(search) => (
          <SearchedEntries
            search={search()}
            items={props.items}
            footer={props.footer ?? []}
            open={open()}
            onDone={() => open.set(false)}
          />
        )}
      </If>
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
        const kind = computed(() => kindOf(entry()));
        return (
          <>
            {kind() === 'separator' ? (
              <MenuSeparator class="mx-1 my-1 h-px bg-hairline" />
            ) : kind() === 'heading' ? (
              <EntryHeading text={(entry() as HeadingOf).heading} />
            ) : kind() === 'menu' ? (
              <SubmenuEntry entry={entry() as SubmenuOf} />
            ) : (
              <ActionEntry entry={entry() as ActionOf} />
            )}
          </>
        );
      }}
    </Each>
  );
}

/** An entry that does something. */
function ActionEntry(props: { entry: ActionOf }): JSX.Element {
  return (
    <MenuItem
      onSelect={() => props.entry.onSelect()}
      disabled={props.entry.disabled}
      checked={props.entry.checked ?? null}
      accessibilityLabel={spoken(props.entry)}
      class={POPUP_ITEM}
    >
      <EntryContent entry={props.entry} />
    </MenuItem>
  );
}

/** An entry that opens a menu of its own. */
function SubmenuEntry(props: { entry: SubmenuOf }): JSX.Element {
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
          <EntryContent entry={props.entry} />
        </MenuItem>
      }
      // A phone's sheet: the way back to the entries around it.
      back={
        <View
          class={POPUP_ITEM}
          accessible
          accessibilityLabel={spokenBack(props.entry.label)}
        >
          <BackContent label={props.entry.label} />
        </View>
      }
    >
      <MenuEntries items={props.entry.items} />
    </Submenu>
  );
}
