/**
 * The field a message is written in, with the mentions `@` offers: what
 * `Composer` and `MentionField` share. Internal.
 */
import {
  batch,
  cleanup,
  computed,
  effect,
  keymap,
  signal,
  untracked,
} from 'nsh';
import type { InputRef, JSX, PasteEvent, ViewRef } from 'nsh';
import { Input } from 'nsh/base';
import { If } from '../core/control';
import { byLook, mobileLook, touch } from '../core/env';
import { COMPOSER_MAX_HEIGHT } from '../core/metrics';
import { bindField } from '../input/form-context';
import { MentionList } from './MentionList';
import {
  caretAfterEdit,
  matchMentions,
  mentionQuery,
  mentionText,
  mentionsIn,
  moveMentions,
  onlyMentions,
} from './mentions';
import type { ComposerMention, MentionOption } from './mentions';
import { compositionGate, editAfterComposition, takePaste } from './rules';
import type { Attachment, PastedFiles } from './rules';

/** What `@` offers in a `Composer`, and the mentions its text holds. */
export type ComposerMentions = {
  /** What can be mentioned, in the order to show it. The list shows those
   * whose name or detail holds what follows the `@`. */
  options: readonly MentionOption[];
  /** The options are still loading, or could not be read: the list says so.
   * A message waits while its mention is looked up and they load. */
  state?: 'ready' | 'loading' | 'failed';
  /** The mentions of the text, when the App controls it (`value`). */
  value?: readonly ComposerMention[];
  onChange?: (mentions: ComposerMention[]) => void;
  /** The list opened: a time to read the options again. */
  onOpen?: () => void;
  /** The most one message can mention: `@` offers nothing after that. */
  max?: number;
  /** A message needs words besides its mentions, or an attachment, to be
   * sent. */
  needsText?: boolean;
  /** What the list is of and what it says, in the App's language. */
  labels?: {
    /** Default "Mentions". */
    list?: string;
    /** Default "Loading…". */
    loading?: string;
    /** Default "Could not load". */
    failed?: string;
    /** Nothing can be mentioned; default "Nothing to mention". */
    empty?: string;
    /** Nothing has that name; default "No matches". */
    noMatches?: string;
  };
};

/** What the field takes of the component it is in. */
export type MessageFieldProps = {
  label: string;
  placeholder?: string;
  value?: string;
  onChange?: (value: string) => void;
  mentions?: ComposerMentions;
  /** A message with files needs no words of its own. */
  attachments?: readonly Attachment[];
  onPasteFiles?: (pasted: PastedFiles) => void;
  maxLength?: number;
  disabled?: boolean;
  autoFocus?: boolean;
};

/** The text of the field, in the look's body size. */
export const FIELD_TEXT = byLook({
  web: 'text-body text-foreground placeholder:text-muted-foreground pointer-coarse:text-body-lg',
  ios: 'text-ios-body font-regular text-foreground placeholder:text-muted-foreground',
  android:
    'text-m3-body-lg font-regular text-foreground placeholder:text-muted-foreground',
  macos:
    'text-mac-body font-regular text-foreground placeholder:text-muted-foreground',
  windows:
    'text-win-body font-regular text-foreground placeholder:text-muted-foreground',
});

/** Runs `run` after `ms` milliseconds; returns what cancels it. */
export function after(ms: number, run: () => void): () => void {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
}

/** The composer's input, once it is made: what the send button blurs and
 * focuses while it ends a composition. */
function inputHandle() {
  let input: InputRef | undefined;
  return {
    bind(ref: InputRef) {
      input = ref;
    },
    blur() {
      input?.blur();
    },
    focus() {
      input?.focus();
    },
    /** Ends the composition: what it composed stays in the text. */
    commit() {
      input?.commitComposition();
    },
    /** Puts `text` in place of the selection, as the user's own edit. */
    insert(text: string) {
      input?.insertText(text);
    },
    /** Puts `text` in place of `start` to `end`, as the user's own edit. */
    replace(start: number, end: number, text: string) {
      input?.setSelection(start, end);
      input?.insertText(text);
    },
  };
}

/**
 * The mentions of a composer's text, and the one being written at the
 * caret: what the list offers for it, and which option Return takes.
 */
function mentionState(
  props: MessageFieldProps,
  text: () => string,
  composing: () => boolean,
) {
  const own = signal<readonly ComposerMention[]>([]);
  const mentions = computed(() =>
    mentionsIn(text(), props.mentions?.value ?? own()),
  );
  const caret = signal<number | null>(null);
  /** The `@` whose list the user closed: it stays closed. */
  const closed = signal<number | null>(null);
  /** The user pressed elsewhere: the list is back as they type on. */
  const away = signal(false);
  /** The arrows moved the choice, so the list scrolls to it. */
  let byKey = false;
  const activeId = signal<string | null>(null);
  /** The option being put in the text: its edit makes it a mention. */
  let picking: { start: number; option: MentionOption } | null = null;

  const written = computed(() => {
    const at = caret();
    if (!props.mentions || props.disabled || at === null) return null;
    if (mentions().length >= (props.mentions.max ?? Infinity)) return null;
    return mentionQuery(text(), at, mentions());
  });
  const matches = computed(() => {
    const now = written();
    return now ? matchMentions(props.mentions?.options ?? [], now.query) : [];
  });
  const settled = () => (props.mentions?.state ?? 'ready') === 'ready';
  /** A sentence that only holds an `@` is no search: once nothing matches
   * and it goes on after a space, the list leaves it alone. */
  const open = computed(() => {
    const now = written();
    if (!now || away() || closed() === now.start) return false;
    return !settled() || matches().length > 0 || !/\s/.test(now.query);
  });
  // Until the caret is at another, or that one is gone.
  effect(() => {
    if (written()?.start !== untracked(closed)) closed.set(null);
  });
  let wasOpen = false;
  effect(() => {
    const now = open();
    if (now && !wasOpen) untracked(() => props.mentions?.onOpen?.());
    wasOpen = now;
  });
  const active = computed(() =>
    Math.max(
      0,
      matches().findIndex((option) => option.id === activeId()),
    ),
  );
  const move = (by: number) => {
    const list = untracked(matches);
    if (list.length === 0) return;
    const next = (untracked(active) + by + list.length) % list.length;
    byKey = true;
    activeId.set(list[next].id);
  };
  // Another query, or other options for it, starts at the first match; the
  // same options read again (a new icon) leave the choice alone.
  const offered = computed(() => {
    const now = written();
    return JSON.stringify([
      now?.start,
      now?.query,
      matches().map((option) => option.id),
    ]);
  });
  effect(() => {
    void offered();
    untracked(() => activeId.set(null));
  });

  const close = () => closed.set(untracked(written)?.start ?? null);
  // The field keeps the arrows, but for an open list; an input method that
  // composes needs them for its candidates. On a phone Return starts a line,
  // so there a tap picks and the keys stay the field's.
  effect(() => {
    if (!open() || mobileLook) return;
    // Tab leaves the field: the list goes, the focus moves on.
    const tab = untracked(() =>
      keymap.bind('tab', close, { when: 'always', passThrough: true }),
    );
    cleanup(tab);
    if (composing() || matches().length === 0) return;
    const arrows = untracked(() =>
      keymap.bind(
        { up: () => move(-1), down: () => move(1) },
        { when: 'always', repeat: true },
      ),
    );
    cleanup(arrows);
  });

  const note = () => {
    const { state, labels } = props.mentions ?? {};
    if (state === 'loading') return labels?.loading ?? 'Loading…';
    if (state === 'failed') return labels?.failed ?? 'Could not load';
    if (matches().length > 0) return undefined;
    return written()?.query.trim()
      ? (labels?.noMatches ?? 'No matches')
      : (labels?.empty ?? 'Nothing to mention');
  };

  return {
    mentions,
    open,
    matches,
    active,
    note,
    close,
    leave: () => away.set(true),
    follows: () => byKey,
    activate(index: number) {
      byKey = false;
      activeId.set(untracked(matches)[index]?.id ?? null);
    },
    /** A message waits for the options its mention is looked up in, and
     * for the words it needs besides its mentions. */
    waiting: () =>
      (open() && props.mentions?.state === 'loading') ||
      (props.mentions?.needsText === true &&
        (props.attachments ?? []).length === 0 &&
        onlyMentions(text(), mentions())),
    /** The option Return takes, while the list offers one. */
    choice: () => (open() ? matches()[active()] : undefined),
    caretAt: (start: number, end: number) =>
      caret.set(start === end ? start : null),
    /** The text goes from `before` to `after`: its mentions follow. */
    changed(before: string, after: string) {
      const held = untracked(mentions);
      const next = moveMentions(before, after, held);
      if (
        picking &&
        after.startsWith(mentionText(picking.option), picking.start)
      ) {
        const { start, option } = picking;
        next.push({ id: option.id, name: option.name, start });
        next.sort((a, b) => a.start - b.start);
      }
      picking = null;
      byKey = false;
      away.set(false);
      caret.set(caretAfterEdit(before, after));
      if (!props.mentions || (held.length === 0 && next.length === 0)) return;
      own.set(next);
      props.mentions.onChange?.(next);
    },
    /** The edit that puts `option` in the text, for the field to make. */
    pick(option: MentionOption) {
      const now = untracked(written);
      if (!now) return null;
      picking = { start: now.start, option };
      const spaced = /^\s/.test(untracked(text).slice(now.end));
      return {
        start: now.start,
        end: now.end,
        text: `${mentionText(option)}${spaced ? '' : ' '}`,
      };
    },
  };
}

/**
 * The state of a message's field, and its parts to place: the input, and the
 * list of mentions, which goes above `frame`.
 */
export function messageField(
  props: MessageFieldProps,
  on: {
    /** Return was pressed and picked no mention. `other`: with Command or
     * Ctrl, where `otherKeys` asks for those. */
    onReturn: (other: boolean) => void;
    otherKeys?: () => boolean;
  },
) {
  const text = bindField<string>(null, props, '');
  const gate = compositionGate();
  const composing = signal(false);
  const mention = mentionState(props, text.get, composing);
  const handle = inputHandle();
  const afterCommit = editAfterComposition({ commit: handle.commit, after });
  cleanup(() => afterCommit.cancel());
  const set = (next: string) => {
    batch(() => {
      mention.changed(untracked(text.get), next);
      afterCommit.changed();
      text.set(next);
    });
  };
  /** What the list of mentions goes above: the frame around the field. */
  const frame = signal<ViewRef | null>(null);
  const frameWidth = signal(0);
  const activeRow = signal<ViewRef | null>(null);
  const height = signal<number | undefined>(undefined);
  let compositionEnded = () => {};

  const compositionChanged = (now: boolean) => {
    gate.update(now);
    composing.set(now);
    if (now) return;
    afterCommit.ended();
    compositionEnded();
  };

  /** Puts the mention in place of what was written for it. */
  const put = (option: MentionOption) => {
    const edit = mention.pick(option);
    if (edit) handle.replace(edit.start, edit.end, edit.text);
  };
  const pick = (option: MentionOption) => {
    // A press on the list may have taken the focus (a browser's does).
    handle.focus();
    // Letters being composed are part of what the mention replaces: they
    // reach the text first.
    if (untracked(composing)) afterCommit.start(() => put(option));
    else put(option);
  };

  /** Return in the field: takes the mention its list offers, else goes on. */
  const pressReturn = (other: boolean) => {
    if (!gate.returnSends()) return;
    const choice = untracked(mention.choice);
    if (choice) pick(choice);
    else on.onReturn(other);
  };
  // The field would submit on these keys too, as on Return alone: while it
  // has the focus they come here instead.
  const focused = signal(false);
  effect(() => {
    if (!focused() || !on.otherKeys?.()) return;
    const press = () => pressReturn(true);
    const keys = untracked(() =>
      keymap.bind(
        { 'mod+enter': press, 'ctrl+enter': press },
        { when: 'always', overFocused: true },
      ),
    );
    cleanup(keys);
  });

  const list = (
    <If when={mention.open() ? frame() : null}>
      {(anchor) => (
        <MentionList
          anchor={anchor()}
          width={frameWidth()}
          label={props.mentions?.labels?.list ?? 'Mentions'}
          options={mention.matches()}
          note={mention.note()}
          active={mention.active()}
          onActive={mention.activate}
          onPick={pick}
          onClose={mention.close}
          onLeave={mention.leave}
          follows={mention.follows}
          onActiveRow={(row) => activeRow.set(row)}
        />
      )}
    </If>
  );

  const takesFiles = () => !mobileLook && props.onPasteFiles !== undefined;
  // The field would write a copied file's name beside the attachment, so it
  // leaves every paste to this.
  const pasted = (event: PasteEvent) =>
    takePaste(event, {
      attach: (files) => props.onPasteFiles?.(files),
      insert: handle.insert,
      composing: () => untracked(composing),
      afterCommit: afterCommit.start,
    });

  /** The input, as tall as its text. */
  const input = (className: string): JSX.Element => (
    <Input
      class={className}
      style={{ height: height() }}
      multiline
      // Return sends where there is a keyboard with Shift; a touch
      // keyboard's Return starts a line, as in Messages.
      submitBehavior={touch ? 'newline' : 'submit'}
      value={text.get()}
      onChange={(event) => set(event.value)}
      ref={(ref) => handle.bind(ref)}
      pasteBehavior={takesFiles() ? 'report' : 'insert'}
      onPaste={takesFiles() ? pasted : undefined}
      onCompositionChange={(event) => compositionChanged(event.composing)}
      onSelectionChange={(event) => mention.caretAt(event.start, event.end)}
      onSubmit={() => pressReturn(false)}
      onFocus={() => focused.set(true)}
      onBlur={() => focused.set(false)}
      accessibilityActiveDescendant={
        mention.choice() && !mobileLook ? activeRow() : null
      }
      onContentSizeChange={(event) =>
        height.set(Math.min(event.size.height, COMPOSER_MAX_HEIGHT))
      }
      placeholder={props.placeholder}
      maxLength={props.maxLength}
      // oxlint-disable-next-line jsx-a11y/no-autofocus -- the App asks for it, on a page to write in
      autoFocus={props.autoFocus === true && !touch}
      disabled={props.disabled}
      // In a browser, NSH 0.11.0 takes text in an `Input` that is only disabled.
      readonly={props.disabled === true}
      accessibilityLabel={props.label}
    />
  );

  return {
    get: text.get,
    set,
    mention,
    composing,
    frame,
    frameWidth,
    list,
    input,
    focus: handle.focus,
    blur: handle.blur,
    /** Hears each composition's end, after the text it left. */
    onCompositionEnd(run: () => void) {
      compositionEnded = run;
    },
  };
}
