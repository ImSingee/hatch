/** The entries of a `Menu` with a search field. */
import {
  Scroll,
  View,
  cleanup,
  computed,
  effect,
  keymap,
  signal,
  untracked,
} from 'nsh';
import type { InputRef, JSX, ScrollRef, ViewRef } from 'nsh';
import { Input } from 'nsh/base';
import { compositionGate } from '../chat/rules';
import { Each, If } from '../core/control';
import { mobileLook, touch } from '../core/env';
import { POPUP_ITEM } from '../core/styles';
import { SEARCH_FIELD } from '../input/Field';
import {
  BackContent,
  EntryContent,
  EntryHeading,
  kindOf,
  spoken,
  spokenBack,
} from './menu-entry';
import type { HeadingOf, MenuEntry } from './menu-entry';

/** The search field of a `Menu` with many entries. */
export type MenuSearch = {
  /** What it searches: "Search models". */
  label: string;
  /** What the user typed so far, which the App keeps. */
  value: string;
  /** The user typed, or the menu closed, which empties the field. */
  onChange: (value: string) => void;
};

type Choice = Exclude<MenuEntry, HeadingOf | 'separator'>;

/** The way back from the entries of an entry. */
const BACK = { back: true } as const;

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

/**
 * The rows are the library's own, not NSH's `MenuItem`s: those take the
 * keyboard focus from the field as the pointer moves over them, and what is
 * typed next is lost. Here the field keeps it, and the arrows and the pointer
 * only choose which entry Return takes.
 */
export function SearchedEntries(props: {
  search: MenuSearch;
  items: readonly MenuEntry[];
  footer: readonly MenuEntry[];
  /** False while the menu goes away. */
  open: boolean;
  /** An entry was chosen. */
  onDone: () => void;
}): JSX.Element {
  // Read once for each change: `items={beds.map(…)}` makes other entries
  // every time it is read.
  const root = computed(() => props.items);
  const footer = computed(() => props.footer);
  /** The entry whose own entries are shown, by its label. */
  const inside = signal<string | null>(null);
  const parent = computed(() => {
    const name = inside();
    if (name === null) return undefined;
    return root().find(
      (entry) => 'items' in Object(entry) && nameOf(entry) === name,
    );
  });
  const items = computed((): readonly MenuEntry[] => {
    const entry = parent();
    return typeof entry === 'object' && 'items' in entry ? entry.items : root();
  });
  const choices = computed((): readonly object[] =>
    [
      ...(parent() ? [BACK] : []),
      ...items(),
      ...(parent() ? [] : footer()),
    ].filter(
      (entry): entry is Choice | typeof BACK =>
        typeof entry === 'object' &&
        !('heading' in entry) &&
        !('disabled' in entry && entry.disabled),
    ),
  );
  /** The place of the entry Return takes: none until the arrows or the
   * pointer name one. A place, as an App may make its entries anew. */
  const chosen = signal<number | null>(null);
  const active = computed(() => {
    const place = chosen();
    return place === null ? null : (choices()[place] ?? null);
  });
  const activeRow = signal<ViewRef | null>(null);
  /** The arrows moved it last: the list scrolls to it, not to one that the
   * pointer is on already. */
  const byKey = signal(false);
  const list = listHandle();
  const gate = compositionGate();
  const composing = signal(false);

  const goTo = (entry: object | null, key: boolean) => {
    byKey.set(key);
    const place = entry ? untracked(choices).indexOf(entry) : -1;
    chosen.set(place < 0 ? null : place);
  };
  const move = (by: number) => {
    const all = untracked(choices);
    if (all.length === 0) return;
    const now = untracked(active);
    const at = now ? all.indexOf(now) : by > 0 ? -1 : 0;
    goTo(all[(at + by + all.length) % all.length], true);
  };
  /** Shows the entries of `entry`, or those around them. */
  const show = (entry: Choice | null, key: boolean) => {
    const from = untracked(parent);
    inside.set(entry?.label ?? null);
    list.toTop();
    goTo(
      key
        ? (((entry ? untracked(choices)[1] : from) as object | undefined) ??
            null)
        : null,
      true,
    );
  };
  const choose = (entry: object | null, key: boolean) => {
    if (entry === null || !untracked(() => props.open)) return;
    if (entry === BACK) return show(null, key);
    const choice = entry as Choice;
    if ('items' in choice) return show(choice, key);
    choice.onSelect();
    props.onDone();
  };
  // Opened again before it was gone, the menu keeps its views, and the focus
  // went back to its button.
  const field = signal<InputRef | null>(null);
  effect(() => {
    const input = field();
    if (!props.open || !input) return;
    untracked(() => {
      inside.set(null);
      goTo(null, false);
      if (!touch) input.focus();
    });
  });
  // An input method needs these keys for what it composes.
  effect(() => {
    if (composing() || !props.open) return;
    cleanup(
      untracked(() =>
        keymap.bind(
          { up: () => move(-1), down: () => move(1) },
          { when: 'always', repeat: true },
        ),
      ),
    );
  });
  // Into an entry's own entries and back, where the field has no caret to
  // move.
  effect(() => {
    if (composing() || !props.open || props.search.value) return;
    cleanup(
      untracked(() =>
        keymap.bind(
          {
            right: () => {
              const entry = untracked(active);
              if (entry && 'items' in entry) choose(entry, true);
            },
            left: () => {
              if (untracked(parent)) show(null, true);
            },
          },
          { when: 'always' },
        ),
      ),
    );
  });

  const row = (
    of: () => Choice | typeof BACK,
    label: () => string,
    content: () => JSX.Element,
  ) => (
    <EntryRow
      label={label()}
      checked={checkedOf(of())}
      disabled={disabledOf(of())}
      active={active() === of()}
      follows={() => untracked(byKey)}
      onPointed={() => goTo(untracked(of), false)}
      onLeft={() => {
        if (!untracked(byKey)) goTo(null, false);
      }}
      onActiveRow={(ref) => activeRow.set(ref)}
      onPress={() => choose(untracked(of), false)}
    >
      {content()}
    </EntryRow>
  );
  const rows = (entries: () => readonly MenuEntry[]) => (
    <Each of={entries()} key="index">
      {(entry) => {
        const kind = computed(() => kindOf(entry()));
        const choice = () => entry() as Choice;
        return (
          <>
            {kind() === 'separator' ? (
              <View class="mx-1 my-1 h-px bg-hairline" />
            ) : kind() === 'heading' ? (
              <EntryHeading text={(entry() as HeadingOf).heading} />
            ) : (
              row(
                choice,
                () => spoken(choice()),
                () => <EntryContent entry={choice()} />,
              )
            )}
          </>
        );
      }}
    </Each>
  );
  return (
    <>
      <Input
        ref={(ref) => field.set(ref)}
        class={SEARCH_FIELD}
        value={props.search.value}
        onChange={(event) => {
          inside.set(null);
          goTo(null, false);
          list.toTop();
          props.search.onChange(event.value);
        }}
        onCompositionChange={(event) => {
          gate.update(event.composing);
          composing.set(event.composing);
        }}
        submitBehavior="submit"
        onSubmit={() => {
          if (gate.returnSends()) choose(untracked(active), true);
        }}
        placeholder={props.search.label}
        accessibilityLabel={props.search.label}
        accessibilityActiveDescendant={
          mobileLook || !active() ? null : activeRow()
        }
        autoComplete="off"
        autoCorrect={false}
      />
      <Scroll
        ref={(ref) => list.bind(ref)}
        class="max-h-72 shrink grow-0"
        keyboardShouldPersistTaps="handled"
      >
        <If when={parent() && inside()}>
          {(name) =>
            row(
              () => BACK,
              () => spokenBack(name()),
              () => <BackContent label={name()} />,
            )
          }
        </If>
        {rows(items)}
      </Scroll>
      <If when={!parent()}>{rows(footer)}</If>
    </>
  );
}

const checkedOf = (entry: object) =>
  'checked' in entry ? (entry.checked as boolean | undefined) : undefined;

const disabledOf = (entry: object) =>
  'disabled' in entry ? (entry.disabled as boolean | undefined) : undefined;

const nameOf = (entry: MenuEntry) =>
  typeof entry === 'object' && 'label' in entry ? entry.label : null;

function EntryRow(props: {
  label: string;
  checked?: boolean;
  disabled?: boolean;
  active: boolean;
  follows: () => boolean;
  onPointed: () => void;
  onLeft: () => void;
  onActiveRow: (row: ViewRef) => void;
  onPress: () => void;
  children: JSX.Element;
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
      role={props.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
      accessible
      accessibilityLabel={props.label}
      accessibilityState={{ checked: props.checked, disabled: props.disabled }}
      disabled={props.disabled}
      // The field keeps the keyboard focus; on a phone it has none at first.
      focusable={touch}
      onMouseMove={() => {
        if (!props.active && !props.disabled) props.onPointed();
      }}
      onMouseLeave={() => {
        if (props.active) props.onLeft();
      }}
      onPress={() => props.onPress()}
      class={`${POPUP_ITEM} ${props.active ? 'bg-surface-hover' : ''}`}
    >
      {props.children}
    </View>
  );
}
