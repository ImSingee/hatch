/**
 * A window to go somewhere by its name: a field over the places and things
 * that match it, for a shell UI's own shortcut (⌘K). Not for App source.
 */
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
  windowSize,
} from 'nsh';
import type { JSX, ScrollRef, ViewRef } from 'nsh';
import { Dialog as BaseDialog, Input } from 'nsh/base';
import { compositionGate } from '../chat/rules';
import { Each, If } from '../core/control';
import { windowCorner } from '../core/corner';
import { byLook, mobileLook } from '../core/env';
import { label } from '../core/labels';
import { InOverlayContext, countOverlay } from '../core/overlay';
import {
  BACKDROP,
  POPUP_GROUP,
  POPUP_ITEM,
  POPUP_ITEM_TEXT,
} from '../core/styles';
import { Avatar } from '../display/Display';
import { Glyph } from '../icons/Icon';
import { IconSearch, IconX } from '../icons/icons.gen';
import { IconButton } from '../input/Button';
import { WELL_TEXT } from '../input/Field';
import { searchGroups, searchHits } from './search';
import type { SearchGroup, SearchOption } from './search';

export type SearchPaletteProps = {
  open: boolean;
  /** The user closed it, or picked something. */
  onOpenChange: (open: boolean) => void;
  /** What the field asks for, also the window's name: "Search apps". */
  label: string;
  /** Everything it offers, before anything is written. */
  groups: readonly SearchGroup[];
  /** Said under what is found: some of it still loads, or could not. */
  note?: string;
  /** Said when nothing matches and there is no `note`. */
  empty: string;
  /** Called once the window is on its way out. */
  onPick: (option: SearchOption) => void;
};

/** The window: near the top, where it stays as the list grows and shrinks. The
 * list scrolls after about eight rows. A narrow window fills the surface. */
const WINDOW = byLook({
  web: 'rounded-(--radius-window)',
  ios: 'rounded-(--radius-window)',
  android: 'rounded-(--radius-window)',
  macos: 'rounded-(--radius-lg) border border-hairline',
  windows: 'rounded-(--radius-sm) border border-hairline',
});

/** Whether the window fills the surface, as `max-sm:` has it. */
const fills = () => windowSize().width < 640;

export function SearchPalette(props: SearchPaletteProps): JSX.Element {
  countOverlay(() => props.open);
  const open = computed(() => props.open);
  /** Filling a narrow iPad window, it starts below its controls. Its maximum
   * is in points, and only where it does not fill the window: in NSH 0.12.0 a
   * dialog with one loses its heights in percent (longbridge/nsh#9274, fixed
   * after it). */
  const box = () => {
    if (!fills()) return { maxHeight: windowSize().height * 0.75 };
    const corner = windowCorner();
    return corner ? { paddingTop: corner.bottom } : undefined;
  };
  return (
    <BaseDialog
      open={open()}
      animation="fade"
      accessibilityLabel={props.label}
      onOpenChange={(event) => props.onOpenChange(event.open)}
      backdropClass={BACKDROP}
      class={`mx-auto mb-auto mt-24 w-full max-w-xl overflow-hidden bg-card shadow-window max-sm:m-0 max-sm:h-full max-sm:max-w-none max-sm:rounded-none max-sm:pt-[env(safe-area-inset-top)] ${WINDOW}`}
      style={box()}
    >
      <InOverlayContext.Provider value>
        {/* Made anew each time: it opens with an empty field. */}
        <If when={open()}>{() => <Search {...props} />}</If>
      </InOverlayContext.Provider>
    </BaseDialog>
  );
}

/** The list, once it is mounted. */
function listHandle() {
  let view: ScrollRef | null = null;
  return {
    bind(ref: ScrollRef) {
      view = ref;
    },
    toTop() {
      view?.scrollTo({ y: 0, animated: false });
    },
  };
}

function Search(props: SearchPaletteProps): JSX.Element {
  const query = signal('');
  const found = computed(() => searchGroups(props.groups, query()));
  const options = computed(() => found().flatMap((group) => group.options));
  const activeId = signal<string | null>(null);
  /** The option Return takes: the first until another is chosen. */
  const active = computed(
    () => options().find(({ id }) => id === activeId()) ?? options()[0],
  );
  const activeRow = signal<ViewRef | null>(null);
  /** The arrows moved it last: the list scrolls to it, not to one that the
   * pointer is on already. */
  const byKey = signal(false);
  const list = listHandle();
  const gate = compositionGate();
  const composing = signal(false);

  const pick = (option: SearchOption) => {
    props.onOpenChange(false);
    props.onPick(option);
  };
  const move = (by: number) => {
    const all = untracked(options);
    if (all.length === 0) return;
    const at = all.indexOf(untracked(active));
    byKey.set(true);
    activeId.set(all[(at + by + all.length) % all.length].id);
  };
  // An input method needs these keys for what it composes.
  effect(() => {
    if (composing()) return;
    cleanup(
      untracked(() =>
        keymap.bind(
          { up: () => move(-1), down: () => move(1) },
          { when: 'always', repeat: true },
        ),
      ),
    );
  });

  return (
    <View class="min-h-0 shrink max-sm:flex-1">
      <View class="flex-row items-center gap-3 border-b border-hairline px-4">
        <Glyph icon={IconSearch} size="lg" color="muted-foreground" />
        <Input
          class={`min-h-13 flex-1 ${WELL_TEXT}`}
          value={query()}
          onChange={(event) => {
            // While nothing matches there is no list.
            if (untracked(options).length > 0) list.toTop();
            query.set(event.value);
            byKey.set(false);
            activeId.set(null);
          }}
          onCompositionChange={(event) => {
            gate.update(event.composing);
            composing.set(event.composing);
          }}
          submitBehavior="submit"
          onSubmit={() => {
            const option = untracked(active);
            if (gate.returnSends() && option) pick(option);
          }}
          placeholder={props.label}
          accessibilityLabel={props.label}
          accessibilityActiveDescendant={mobileLook ? null : activeRow()}
          autoComplete="off"
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="go"
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- a window opened to write in
          autoFocus
        />
        {/* No backdrop is left to press. */}
        <If when={fills()}>
          <View class="-mr-2">
            <IconButton
              icon={IconX}
              label={label('close')}
              size="sm"
              onPress={() => props.onOpenChange(false)}
            />
          </View>
        </If>
      </View>
      <If when={options().length > 0}>
        <Scroll
          ref={(ref) => list.bind(ref)}
          class="my-1.5 max-h-105 min-h-0 shrink grow-0 self-stretch max-sm:mb-0 max-sm:max-h-none max-sm:flex-1"
          contentClass="px-1.5 max-sm:pb-[env(safe-area-inset-bottom)]"
          keyboardShouldPersistTaps="handled"
        >
          <View
            role={mobileLook ? 'group' : 'listbox'}
            accessibilityLabel={props.label}
          >
            <Each of={found()} key={(group) => group.label}>
              {(group) => (
                // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a native view has no tags
                <View role="group" accessibilityLabel={group().label}>
                  <View importantForAccessibility="no-hide-descendants">
                    <Text class={POPUP_GROUP}>{group().label}</Text>
                  </View>
                  <Each of={group().options} key={(option) => option.id}>
                    {(option) => (
                      <SearchRow
                        option={option()}
                        query={query()}
                        active={option().id === active()?.id}
                        follows={() => untracked(byKey)}
                        onActive={() => {
                          byKey.set(false);
                          activeId.set(option().id);
                        }}
                        onActiveRow={(row) => {
                          activeRow.set(row);
                          return () => {
                            // Another one may be it already.
                            if (untracked(activeRow) === row)
                              activeRow.set(null);
                          };
                        }}
                        onPick={() => pick(option())}
                      />
                    )}
                  </Each>
                </View>
              )}
            </Each>
          </View>
        </Scroll>
      </If>
      <If
        when={props.note ?? (options().length === 0 ? props.empty : undefined)}
      >
        {(note) => (
          <View class="px-4 py-3" accessibilityLiveRegion="polite">
            <Text class={`${POPUP_ITEM_TEXT} text-muted-foreground`}>
              {note()}
            </Text>
          </View>
        )}
      </If>
    </View>
  );
}

function SearchRow(props: {
  option: SearchOption;
  query: string;
  active: boolean;
  follows: () => boolean;
  onActive: () => void;
  /** It is the active one; returns what to call once it is not, or gone. */
  onActiveRow: (row: ViewRef) => () => void;
  onPick: () => void;
}): JSX.Element {
  const row = signal<ViewRef | null>(null);
  effect(() => {
    const ref = row();
    if (!props.active || !ref) return;
    cleanup(props.onActiveRow(ref));
    if (props.follows()) ref.reveal({ vertical: 'nearest', animated: false });
  });
  const icon = () => ('icon' in props.option ? props.option.icon : null);
  return (
    <View
      ref={(ref) => row.set(ref)}
      role={mobileLook ? 'button' : 'option'}
      accessible
      accessibilityLabel={[props.option.label, props.option.detail]
        .filter((part) => part)
        .join(', ')}
      accessibilityState={mobileLook ? undefined : { selected: props.active }}
      // The field keeps the keyboard focus.
      focusable={false}
      onMouseMove={() => {
        if (!props.active) props.onActive();
      }}
      onPress={() => props.onPick()}
      class={`${POPUP_ITEM} ${props.active ? 'bg-surface-hover' : ''}`}
    >
      <If
        when={icon()}
        else={
          <Avatar
            name={props.option.label}
            src={('src' in props.option && props.option.src) || undefined}
            colorKey={props.option.id}
            shape="tile"
            size="sm"
            decorative
          />
        }
      >
        {(data) => (
          <View class="size-6 items-center justify-center rounded-(--radius-xs) bg-surface-hover">
            <Glyph icon={data()} size="sm" color="foreground" />
          </View>
        )}
      </If>
      <View class="min-w-0 flex-1">
        <Text class={`${POPUP_ITEM_TEXT} truncate text-popover-foreground`}>
          <Each of={searchHits(props.option.label, props.query)} key="index">
            {(part) => (
              <Text class={part().hit ? 'text-primary-strong' : ''}>
                {part().text}
              </Text>
            )}
          </Each>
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
