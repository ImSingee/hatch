import type { JSX } from 'nsh';
import { ContextMenu, Menu as BaseMenu } from 'nsh/base';
import {
  BACKDROP,
  POPUP,
  POPUP_ENDING,
  POPUP_STARTING,
  menuSides,
} from '../core/styles';
import { MenuEntries } from './Menu';
import type { MenuEntry } from './Menu';

/**
 * A menu of a shell UI's own trigger, such as a picture of the user or an
 * icon of a dock. `context`: a right click (or a held finger) on it opens
 * the menu, at the pointer; else a press does, below it.
 */
export function TriggerMenu(props: {
  trigger: JSX.Element;
  items: readonly MenuEntry[];
  context?: boolean;
  /** Where its trigger ends, not where it starts. */
  end?: boolean;
  /** What the menu says above its entries. */
  header?: JSX.Element;
  onOpenChange?: (open: boolean) => void;
}): JSX.Element {
  const look = {
    offset: 4,
    popupClass: `${POPUP} min-w-48`,
    popupStartingClass: POPUP_STARTING,
    popupEndingClass: POPUP_ENDING,
    backdropClass: BACKDROP,
  };
  return props.context ? (
    <ContextMenu
      {...look}
      popupStyle={menuSides()}
      trigger={props.trigger}
      header={props.header}
      onOpenChange={(event) => props.onOpenChange?.(event.open)}
    >
      <MenuEntries items={props.items} />
    </ContextMenu>
  ) : (
    <BaseMenu
      {...look}
      align={props.end ? 'end' : 'start'}
      popupStyle={menuSides()}
      trigger={props.trigger}
      header={props.header}
      onOpenChange={(event) => props.onOpenChange?.(event.open)}
    >
      <MenuEntries items={props.items} />
    </BaseMenu>
  );
}
