/** What `Menu` lists, and how one entry of it looks. */
import { Text } from 'nsh';
import type { JSX } from 'nsh';
import { look } from '../core/env';
import { label } from '../core/labels';
import { POPUP_ITEM_TEXT } from '../core/styles';
import type { IconData } from '../core/types';
import { Glyph } from '../icons/Icon';
import {
  IconCheck,
  IconChevronLeft,
  IconChevronRight,
} from '../icons/icons.gen';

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

/** An entry with entries of its own. */
export type SubmenuOf = Extract<MenuEntry, { items: readonly MenuEntry[] }>;

/** An entry that does something. */
export type ActionOf = Exclude<MenuEntry, SubmenuOf | 'separator'>;

/** Which of these an entry is. */
export function kindOf(entry: MenuEntry): 'separator' | 'menu' | 'action' {
  if (entry === 'separator') return entry;
  return 'items' in entry ? 'menu' : 'action';
}

/** An entry's name for screen readers: its label, and its note. */
export const spoken = (entry: { label: string; note?: string }) =>
  entry.note ? `${entry.label}, ${entry.note}` : entry.label;

function Note(props: { text?: string }): JSX.Element {
  return props.text ? (
    <Text class={`shrink-0 ${POPUP_ITEM_TEXT} text-muted-foreground`}>
      {props.text}
    </Text>
  ) : null;
}

/** The name of the way back from the entries of `entry`. */
export const spokenBack = (entry: string) => `${label('back')}, ${entry}`;

/** What an entry's row holds: icon, label, note and mark. */
export function EntryContent(props: {
  entry: ActionOf | SubmenuOf;
}): JSX.Element {
  const opens = () => 'items' in props.entry;
  const action = () =>
    'items' in props.entry ? undefined : (props.entry as ActionOf);
  const red = () => action()?.destructive === true;
  // iOS puts a menu item's icon at its end.
  const iconLast = () => look === 'ios' && !opens();
  return (
    <>
      {props.entry.icon && !iconLast() ? (
        <Glyph
          icon={props.entry.icon}
          size="md"
          color={red() ? 'danger-strong' : 'muted-foreground'}
        />
      ) : null}
      <Text
        class={`flex-1 ${POPUP_ITEM_TEXT} ${red() ? 'text-danger-strong' : 'text-popover-foreground'}`}
      >
        {props.entry.label}
      </Text>
      <Note text={props.entry.note} />
      {props.entry.icon && iconLast() ? (
        <Glyph
          icon={props.entry.icon}
          size="lg"
          color={red() ? 'danger-strong' : 'foreground'}
        />
      ) : null}
      {action()?.checked ? (
        <Glyph icon={IconCheck} size="md" color="primary-strong" />
      ) : null}
      {opens() ? (
        <Glyph icon={IconChevronRight} size="md" color="muted-foreground" />
      ) : null}
    </>
  );
}

/** What the row of the way back holds. */
export function BackContent(props: { label: string }): JSX.Element {
  return (
    <>
      <Glyph icon={IconChevronLeft} size="md" color="muted-foreground" />
      <Text class={`flex-1 ${POPUP_ITEM_TEXT} text-muted-foreground`}>
        {props.label}
      </Text>
    </>
  );
}
