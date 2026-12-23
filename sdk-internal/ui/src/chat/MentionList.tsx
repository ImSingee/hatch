/**
 * What `@` offers in a composer: the list over its field, and the state of
 * the mention being written. Internal: `Composer` draws it.
 */
import { Overlay, Scroll, Text, View, effect, signal } from 'nsh';
import type { JSX, ViewRef } from 'nsh';
import { Each, If } from '../core/control';
import { mobileLook } from '../core/env';
import { POPUP, POPUP_ITEM, POPUP_ITEM_TEXT } from '../core/styles';
import { Avatar } from '../display/Display';
import type { MentionOption } from './mentions';

/** The most the list takes: five or six rows, then it scrolls. */
const MAX_HEIGHT = 264;
/** A list as wide as a wide composer would only be empty space. */
const MAX_WIDTH = 384;

export type MentionListProps = {
  /** What it goes above: the composer's frame, and how wide that is. */
  anchor: ViewRef;
  width: number;
  /** What the list is of, for screen readers. */
  label: string;
  options: readonly MentionOption[];
  /** Said under the options: they load, or there are none. */
  note?: string;
  /** The option Return takes. */
  active: number;
  onActive: (index: number) => void;
  onPick: (option: MentionOption) => void;
  onClose: () => void;
  /** A press went elsewhere. */
  onLeave: () => void;
  /** Whether the list scrolls to the option Return takes: as the arrows
   * move it, not as the pointer does. */
  follows: () => boolean;
  /** The row Return takes, for the field to name to screen readers. */
  onActiveRow: (row: ViewRef | null) => void;
};

export function MentionList(props: MentionListProps): JSX.Element {
  return (
    <Overlay
      anchor={props.anchor}
      placement="top"
      align="start"
      offset={6}
      margin={8}
      class={`${POPUP} p-1`}
      style={{ width: Math.min(props.width, MAX_WIDTH) }}
      onPressOutside={() => props.onLeave()}
      onCancel={() => props.onClose()}
    >
      <If when={props.options.length > 0}>
        <Scroll
          class="grow-0 self-stretch"
          style={{ maxHeight: MAX_HEIGHT }}
          // A row takes the tap that would only close the keyboard.
          keyboardShouldPersistTaps="handled"
        >
          <View
            // iOS and Android read the rows of a named group; a list box is
            // the desktops' and the web's.
            role={mobileLook ? 'group' : 'listbox'}
            accessibilityLabel={props.label}
          >
            <Each of={props.options} key={(option) => option.id}>
              {(option, index) => (
                <MentionRow
                  option={option()}
                  active={index() === props.active}
                  onActive={() => props.onActive(index())}
                  onPick={() => props.onPick(option())}
                  onActiveRow={props.onActiveRow}
                  follows={props.follows}
                />
              )}
            </Each>
          </View>
        </Scroll>
      </If>
      <If when={props.note}>
        {(note) => (
          <View class="px-3 py-2" accessibilityLiveRegion="polite">
            <Text class={`${POPUP_ITEM_TEXT} text-muted-foreground`}>
              {note()}
            </Text>
          </View>
        )}
      </If>
    </Overlay>
  );
}

function MentionRow(props: {
  option: MentionOption;
  active: boolean;
  onActive: () => void;
  onPick: () => void;
  onActiveRow: (row: ViewRef | null) => void;
  follows: () => boolean;
}): JSX.Element {
  const row = signal<ViewRef | null>(null);
  effect(() => {
    const ref = row();
    if (!props.active || !ref) return;
    props.onActiveRow(ref);
    if (props.follows()) ref.reveal({ vertical: 'nearest', animated: false });
  });
  return (
    <View
      ref={(ref) => row.set(ref)}
      role={mobileLook ? 'button' : 'option'}
      accessible
      accessibilityLabel={[props.option.name, props.option.detail]
        .filter((part) => part)
        .join(', ')}
      accessibilityState={mobileLook ? undefined : { selected: props.active }}
      // The field keeps the keyboard focus, and the keyboard stays up.
      focusable={false}
      onMouseMove={() => {
        if (!props.active) props.onActive();
      }}
      onPress={() => props.onPick()}
      // Touch has no keyboard row to show; Return is the desktops'.
      class={`${POPUP_ITEM} ${props.active && !mobileLook ? 'bg-surface-hover' : ''}`}
    >
      <Avatar
        name={props.option.name}
        src={props.option.src}
        colorKey={props.option.id}
        shape="tile"
        size="sm"
        decorative
      />
      <View class="min-w-0 flex-1">
        <Text class={`${POPUP_ITEM_TEXT} truncate text-popover-foreground`}>
          {props.option.name}
        </Text>
        <If when={props.option.detail}>
          {(detail) => (
            <Text class="truncate text-caption text-muted-foreground">
              {detail()}
            </Text>
          )}
        </If>
      </View>
    </View>
  );
}
