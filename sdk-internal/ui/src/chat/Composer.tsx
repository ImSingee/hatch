import {
  Scroll,
  Text,
  View,
  announce,
  batch,
  cleanup,
  computed,
  effect,
  keyboardFrame,
  keymap,
  signal,
  untracked,
} from 'nsh';
import type {
  Bounds,
  InputRef,
  JSX,
  PasteEvent,
  ScrollRef,
  ViewRef,
} from 'nsh';
import { Button as BaseButton, Input } from 'nsh/base';
import { Each, If } from '../core/control';
import {
  UNNAMED_LIST,
  byLook,
  keyboardHost,
  largeText,
  mobileLook,
  touch,
  webRuntime,
} from '../core/env';
import { COMPOSER_MAX_HEIGHT } from '../core/metrics';
import { rowScroll } from '../core/row-scroll';
import { SurfaceContext } from '../core/surface';
import { FOCUS_RING } from '../core/styles';
import type { IconData } from '../core/types';
import { Spinner } from '../display/Spinner';
import { Glyph } from '../icons/Icon';
import type { GlyphColor } from '../icons/Icon';
import {
  IconAlertCircle,
  IconArrowUp,
  IconFile,
  IconPaperclip,
  IconPhoto,
  IconPlayerStop,
  IconX,
} from '../icons/icons.gen';
import { IconButton } from '../input/Button';
import { bindField } from '../input/form-context';
import {
  attachmentUploading,
  canSend,
  compositionGate,
  compositionHoldsSend,
  editAfterComposition,
  takePaste,
  sendAfterComposition,
  uploadHoldsSend,
} from './rules';
import type { Attachment, PastedFiles } from './rules';
import { MentionList } from './MentionList';
import {
  caretAfterEdit,
  matchMentions,
  mentionQuery,
  mentionText,
  mentionsIn,
  moveMentions,
  onlyMentions,
  trimMentioned,
} from './mentions';
import type { ComposerMention, MentionOption } from './mentions';

export type { Attachment, ComposerMention, MentionOption, PastedFiles };

/** The composer's built-in words, for an App in another language. */
export type ComposerLabels = {
  /** Default "Send". */
  send?: string;
  /** Default "Stop". */
  stop?: string;
  /** Default "Attach files". */
  attach?: string;
  /** An attachment's remove button; default "Remove {name}". */
  remove?: (name: string) => string;
  /** What a send says while an attachment uploads; default "An attachment
   * is still uploading. Send again once it is ready." */
  uploading?: string;
};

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

export type ComposerProps = {
  /** What screen readers call the field: "Message". It shows no label. */
  label: string;
  /** "Ask anything", "Reply to the Agent". */
  placeholder?: string;
  /** The text, when the App controls it (a draft kept across screens). */
  value?: string;
  onChange?: (value: string) => void;
  /**
   * Send the message. The text comes trimmed. The field empties once it
   * returns, unless it returns `false`; a promise keeps the text, and the
   * send button busy, until it settles, then takes the sent text out of
   * the field unless it gives `false` or rejects: what the user typed
   * meanwhile stays. With `mentions`, the second argument has the places
   * of the text that mention something, in order: `@` and the name, from
   * `start` on.
   */
  onSend:
    | ((text: string) => boolean | void | Promise<boolean | void>)
    | ((
        text: string,
        mentions: ComposerMention[],
      ) => boolean | void | Promise<boolean | void>);
  /** The Agent is answering: the send button becomes a stop button. */
  running?: boolean;
  /** Stop the answer. Without it, the composer only waits while running. */
  onStop?: () => void;
  /** A message can be sent while the Agent answers (it waits its turn):
   * the stop and send buttons show side by side. */
  sendWhileRunning?: boolean;
  /** Attachments of the message, shown above the text. No message goes
   * while one uploads or has failed: a send during an upload says so until
   * it is ready, and the user sends again. */
  attachments?: readonly Attachment[];
  /** Adds a remove button to each attachment: the App drops it from
   * `attachments`. */
  onRemoveAttachment?: (id: string) => void;
  /** Adds an attach button: call `device.pickFiles` or `device.pickPhotos`
   * of `@hatch/app/native` in it, before anything else. */
  onAttach?: () => void;
  /** Takes the files pasted into the field, on the web and the desktops:
   * add them to `attachments`. Text still goes into the field. Without it
   * a paste is text only. */
  onPasteFiles?: (pasted: PastedFiles) => void;
  /** Controls of the App's beside the text: a model picker, a mode. Small
   * buttons and selects. They sit in a row under the text. */
  tools?: JSX.Element;
  /** Typing `@` offers these to mention. */
  mentions?: ComposerMentions;
  disabled?: boolean;
  /** The field takes the focus as it appears, for a page the user opened to
   * write in. Not on touch, where the keyboard would cover the page. */
  autoFocus?: boolean;
  /** The built-in button names, in the App's language. */
  labels?: ComposerLabels;
};

/** The text of the field, in the look's body size. */
const FIELD_TEXT = byLook({
  web: 'text-body text-foreground placeholder:text-muted-foreground pointer-coarse:text-body-lg',
  ios: 'text-ios-body font-regular text-foreground placeholder:text-muted-foreground',
  android:
    'text-m3-body-lg font-regular text-foreground placeholder:text-muted-foreground',
  macos:
    'text-mac-body font-regular text-foreground placeholder:text-muted-foreground',
  windows:
    'text-win-body font-regular text-foreground placeholder:text-muted-foreground',
});

/** The frame around the field: on the web and the desktops a bordered box
 * with the field above a row of tools; on iOS a capsule, on Android
 * Material's filled bar, with the buttons beside the field, or below it when
 * there are tools. */
const FRAME = byLook({
  web: 'self-stretch gap-1.5 rounded-(--radius-xl) border border-control-border bg-card p-2 focus-within:border-ring',
  ios: 'min-h-9 flex-1 flex-row items-end gap-1 rounded-(--radius-xl) border border-hairline bg-card py-0.5 pl-3.5 pr-1',
  android:
    'min-h-12 flex-1 flex-row items-end gap-1 rounded-(--radius-xl) bg-muted py-1.5 pl-4 pr-1.5',
  macos:
    'self-stretch gap-1 rounded-(--radius-lg) border border-control-border bg-card p-1.5 focus-within:border-primary',
  windows:
    'self-stretch gap-1 rounded-(--radius-sm) border border-control-border bg-card p-1.5 focus-within:border-b-2 focus-within:border-b-primary',
});

/** The field's padding inside the frame, around the input: the input
 * itself is as tall as its text. */
const FIELD_PAD = byLook({
  web: 'px-1.5 py-1',
  ios: 'py-1.5',
  android: 'py-1.5',
  macos: 'px-1 py-0.5',
  windows: 'px-1 py-0.5',
});

/** The round send and stop buttons: 32 points on the web and the
 * desktops, 32 in iOS's capsule (its touch area is 44), Material's
 * 40-point icon button. */
const ROUND = byLook({
  web: 'size-8 pointer-coarse:size-10',
  ios: 'size-8',
  android: 'size-10',
  macos: 'size-7',
  windows: 'size-7',
});

/** An element was given: `undefined` or a condition's `false` is none. */
function hasElements(element: JSX.Element): boolean {
  return Array.isArray(element)
    ? element.some(hasElements)
    : element !== undefined && element !== null && typeof element !== 'boolean';
}

/** Runs `run` after `ms` milliseconds; returns what cancels it. */
function after(ms: number, run: () => void): () => void {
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
  props: ComposerProps,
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
  effect(() => {
    if (written() === null) closed.set(null);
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
 * The field a message is written in, with its send and stop button. It
 * starts one line tall and grows with the text. On the web and the
 * desktops Return sends and Shift+Return starts a new line; on touch
 * screens Return starts a new line and the send button sends. A Return
 * never sends while an input method composes, nor the Return that picks
 * its candidate (pinyin, kana). On Android, whose keyboards compose the
 * word being typed, the send button ends the composition and sends the
 * text as shown, in a browser on an Android device too; on iOS and the
 * desktops it waits for the composition to end (`compositionHoldsSend`).
 */
export function Composer(props: ComposerProps): JSX.Element {
  const text = bindField<string>(null, props, '');
  const gate = compositionGate();
  const composing = signal(false);
  const mention = mentionState(props, text.get, composing);
  const handle = inputHandle();
  const afterCommit = editAfterComposition({ commit: handle.commit, after });
  cleanup(() => afterCommit.cancel());
  const field = {
    get: text.get,
    set(next: string) {
      batch(() => {
        mention.changed(untracked(text.get), next);
        afterCommit.changed();
        text.set(next);
      });
    },
  };
  /** The composer's frame, which the mentions' list goes above. */
  const frame = signal<ViewRef | null>(null);
  const frameWidth = signal(0);
  const activeRow = signal<ViewRef | null>(null);
  const sending = signal(false);
  const height = signal<number | undefined>(undefined);
  const attachments = () => props.attachments ?? [];
  const running = () => props.running === true;
  const label = (key: 'send' | 'stop' | 'attach', fallback: string) =>
    props.labels?.[key] ?? fallback;
  const state = () => ({
    text: field.get(),
    attachments: attachments(),
    composing: compositionHoldsSend(composing(), keyboardHost),
    running: running(),
    sendWhileRunning: props.sendWhileRunning === true,
    sending: sending(),
    disabled: props.disabled === true,
  });
  const ready = () => canSend(state()) && !mention.waiting();
  /** The user sent during an upload: said until none runs any more. */
  const refused = signal(false);
  const uploading = computed(() => attachments().some(attachmentUploading));
  const held = () => refused() && uploading();
  const refusal = () =>
    props.labels?.uploading ??
    'An attachment is still uploading. Send again once it is ready.';
  effect(() => {
    if (!uploading()) refused.set(false);
  });
  // While running without queueing, the button stops; otherwise it sends.
  const showStop = () => running() && props.onStop !== undefined;
  const showSend = () => !running() || props.sendWhileRunning === true;

  const deliver = () => {
    const text = untracked(field.get);
    // A handler may have a second parameter of its own: it gets mentions
    // only when the App asked for them.
    const onSend: (
      text: string,
      ...mentions: ComposerMention[][]
    ) => ReturnType<ComposerProps['onSend']> = props.onSend;
    const written = trimMentioned(text, untracked(mention.mentions));
    const result = props.mentions
      ? onSend(written.text, written.mentions)
      : onSend(written.text);
    if (result instanceof Promise) {
      sending.set(true);
      result.then(
        (accepted) => {
          sending.set(false);
          if (accepted === false) return;
          // Text typed while it was sent stays, without the sent text.
          const now = untracked(field.get);
          if (now === text) field.set('');
          else if (now.startsWith(text))
            field.set(now.slice(text.length).trimStart());
        },
        () => sending.set(false),
      );
    } else if (result !== false) {
      field.set('');
    }
  };

  const afterComposition = sendAfterComposition({
    blur: handle.blur,
    focus: handle.focus,
    send: () => {
      if (untracked(ready)) deliver();
    },
    keyboardShown: () => untracked(keyboardFrame).height > 0,
    after,
    // A browser's tap ends after the press: see `sendAfterComposition`.
    refocus: !webRuntime,
  });
  cleanup(() => afterComposition.cancel());

  const send = () => {
    if (untracked(() => uploadHoldsSend(state()))) {
      refused.set(true);
      // iOS reads no live region out.
      if (keyboardHost === 'ios') announce(untracked(refusal));
      return;
    }
    if (!untracked(ready)) return;
    if (!untracked(composing)) {
      deliver();
      return;
    }
    // Only the button sends while composing (a Return waits): end the
    // composition with the text as shown, then send what it committed.
    afterComposition.start();
  };

  const compositionChanged = (now: boolean) => {
    gate.update(now);
    composing.set(now);
    if (now) return;
    afterCommit.ended();
    afterComposition.compositionEnded();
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

  // Beside tools or large buttons a phone's field would hold a few letters:
  // it takes a line of its own, with them below it.
  const tools = computed(() => props.tools);
  const stacked = () => largeText() || hasElements(tools());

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

  const input = (
    <View
      class={`${!mobileLook ? 'self-stretch' : stacked() ? 'w-full' : 'flex-1'} ${FIELD_PAD}`}
    >
      <Input
        class={`self-stretch ${FIELD_TEXT}`}
        style={{ height: height() }}
        multiline
        // Return sends where there is a keyboard with Shift; a touch
        // keyboard's Return starts a line, as in Messages.
        submitBehavior={touch ? 'newline' : 'submit'}
        value={field.get()}
        onChange={(event) => field.set(event.value)}
        ref={(ref) => handle.bind(ref)}
        pasteBehavior={takesFiles() ? 'report' : 'insert'}
        onPaste={takesFiles() ? pasted : undefined}
        onCompositionChange={(event) => compositionChanged(event.composing)}
        onSelectionChange={(event) => mention.caretAt(event.start, event.end)}
        onSubmit={() => {
          if (!gate.returnSends()) return;
          const choice = untracked(mention.choice);
          if (choice) pick(choice);
          else send();
        }}
        accessibilityActiveDescendant={
          mention.choice() && !mobileLook ? activeRow() : null
        }
        onContentSizeChange={(event) =>
          height.set(Math.min(event.size.height, COMPOSER_MAX_HEIGHT))
        }
        placeholder={props.placeholder}
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- the App asks for it, on a page to write in
        autoFocus={props.autoFocus === true && !touch}
        disabled={props.disabled}
        accessibilityLabel={props.label}
      />
    </View>
  );

  const buttons = (
    <>
      <If when={showStop()}>
        <RoundButton
          icon={IconPlayerStop}
          label={label('stop', 'Stop')}
          kind="stop"
          disabled={props.disabled}
          onPress={() => {
            if (!props.disabled) props.onStop?.();
          }}
        />
      </If>
      <If when={showSend()}>
        <RoundButton
          icon={IconArrowUp}
          label={label('send', 'Send')}
          kind="send"
          busy={sending()}
          // A message with nothing in it hides nothing: the button stays,
          // dimmed, so the composer keeps its shape.
          disabled={!ready() && !uploadHoldsSend(state())}
          // As dimmed during an upload, but a press says why.
          dimmed={uploadHoldsSend(state())}
          onPress={send}
        />
      </If>
    </>
  );

  const attach = (
    <If when={props.onAttach !== undefined}>
      <IconButton
        icon={IconPaperclip}
        label={label('attach', 'Attach files')}
        size="sm"
        disabled={props.disabled}
        onPress={() => props.onAttach?.()}
      />
    </If>
  );

  const strip = (
    <>
      <If when={attachments().length > 0}>
        <AttachmentStrip
          attachments={attachments()}
          onRemove={props.onRemoveAttachment}
          removeLabel={props.labels?.remove}
          disabled={props.disabled}
        />
      </If>
      {/* There before it has words, as a screen reader may read only what
          changes in a live region; out of the flow until then. */}
      <View
        class={held() ? 'self-stretch px-1' : 'absolute'}
        accessibilityLiveRegion="polite"
      >
        <If when={held()}>
          <Text class={`${CHIP_TEXT.detail} text-muted-foreground`}>
            {refusal()}
          </Text>
        </If>
      </View>
    </>
  );

  if (mobileLook) {
    return (
      <View class="self-stretch gap-2 px-3 py-2">
        {strip}
        <View class="flex-row items-end gap-2">
          {attach}
          <SurfaceContext.Provider value="card">
            <View
              class={`${FRAME} ${stacked() ? 'flex-wrap' : ''}`}
              ref={(ref) => frame.set(ref)}
              onLayout={(event) => frameWidth.set(event.bounds.size.width)}
            >
              {list}
              {input}
              <View
                class={`flex-row gap-1 ${stacked() ? 'w-full items-center' : 'min-w-0 shrink items-end'}`}
              >
                <View
                  // An icon button's space around its icon goes past the
                  // text's edge, so that the icon lines up with the text.
                  class={`min-w-0 shrink flex-row items-center gap-1 ${stacked() ? '-ml-2 flex-1' : ''}`}
                >
                  {tools()}
                </View>
                {buttons}
              </View>
            </View>
          </SurfaceContext.Provider>
        </View>
      </View>
    );
  }
  return (
    <View class="self-stretch px-4 pb-3 pt-1">
      <View class="w-full max-w-3xl self-center">
        <SurfaceContext.Provider value="card">
          <View
            class={FRAME}
            ref={(ref) => frame.set(ref)}
            onLayout={(event) => frameWidth.set(event.bounds.size.width)}
          >
            {list}
            {strip}
            {input}
            <View class="flex-row items-center gap-1">
              {attach}
              {tools()}
              <View class="flex-1" />
              {buttons}
            </View>
          </View>
        </SurfaceContext.Provider>
      </View>
    </View>
  );
}

/** The composer's round send or stop button. */
function RoundButton(props: {
  icon: IconData;
  label: string;
  kind: 'send' | 'stop';
  busy?: boolean;
  disabled?: boolean;
  /** Looks as when disabled, and still takes presses. */
  dimmed?: boolean;
  onPress: () => void;
}): JSX.Element {
  const color = (): GlyphColor =>
    props.kind === 'send' ? 'primary-foreground' : 'background';
  return (
    <BaseButton
      onPress={() => {
        if (!props.busy) props.onPress();
      }}
      disabled={props.disabled === true && props.busy !== true}
      accessibilityLabel={props.busy ? `${props.label}, working` : props.label}
      // A finger's target stays 44 points around the smaller circle.
      hitSlop={mobileLook ? 6 : undefined}
      class={`${ROUND} items-center justify-center rounded-full transition-opacity disabled:opacity-40 active:opacity-70 ${props.dimmed ? 'opacity-40' : ''} ${props.kind === 'send' ? 'bg-primary' : 'bg-foreground'} ${FOCUS_RING}`}
    >
      <If
        when={props.busy === true}
        else={<Glyph icon={props.icon} size="md" color={color()} />}
      >
        <Spinner size="md" color={color()} />
      </If>
    </BaseButton>
  );
}

export type AttachmentStripProps = {
  /** The files, in the order they were added. */
  attachments: readonly Attachment[];
  /** Adds a remove button to each attachment. */
  onRemove?: (id: string) => void;
  /** The remove button's name; default "Remove {name}". */
  removeLabel?: (name: string) => string;
  /** The remove buttons take no presses. */
  disabled?: boolean;
};

/** The chip text in the look's caption size. */
const CHIP_TEXT = byLook({
  web: { name: 'text-caption font-label', detail: 'text-caption' },
  ios: {
    name: 'text-ios-footnote font-semibold',
    detail: 'text-ios-caption font-regular',
  },
  android: {
    name: 'text-m3-label-lg font-medium',
    detail: 'text-m3-body-sm font-regular',
  },
  macos: {
    name: 'text-mac-callout font-medium',
    detail: 'text-mac-callout font-regular',
  },
  windows: {
    name: 'text-win-caption font-semibold',
    detail: 'text-win-caption font-regular',
  },
});

/**
 * The attachments of a message being written, as a row of chips that
 * scrolls sideways: each with its icon, name, size or progress, and a
 * remove button. A failed one says why in red, and comes into view.
 */
export function AttachmentStrip(props: AttachmentStripProps): JSX.Element {
  const scroll = rowScroll();
  /** Where each chip sits in the row. */
  const chips = new Map<string, { x: number; width: number }>();
  const failed = new Set<string>();
  /** The one that failed last, until its chip is laid out with its reason. */
  const awaited = new Set<string>();
  effect(() => {
    const now = props.attachments
      .filter((attachment) => attachment.error !== undefined)
      .map((attachment) => attachment.id);
    const fresh = now.filter((id) => !failed.has(id)).at(-1);
    failed.clear();
    for (const id of now) failed.add(id);
    if (fresh === undefined) return;
    awaited.clear();
    awaited.add(fresh);
    const chip = chips.get(fresh);
    if (chip) scroll.center(chip, true);
  });
  return (
    <Scroll
      ref={(ref: ScrollRef) => scroll.bind(ref)}
      horizontal
      scrollbar={false}
      keyboardShouldPersistTaps="handled"
      class="self-stretch grow-0"
      onLayout={(event) => scroll.sized(event.bounds.size.width)}
    >
      <View
        role={UNNAMED_LIST}
        class="flex-row items-start gap-2"
        onLayout={(event) => scroll.filled(event.bounds.size.width)}
      >
        <Each of={props.attachments} key={(attachment) => attachment.id}>
          {(attachment) => {
            const { id } = untracked(attachment);
            cleanup(() => chips.delete(id));
            return (
              <AttachmentChip
                attachment={attachment()}
                onRemove={props.onRemove}
                removeLabel={props.removeLabel}
                disabled={props.disabled}
                onPlace={(bounds) => {
                  const chip = { x: bounds.origin.x, width: bounds.size.width };
                  chips.set(id, chip);
                  if (!awaited.delete(id)) return;
                  scroll.center(chip, false);
                }}
              />
            );
          }}
        </Each>
      </View>
    </Scroll>
  );
}

function AttachmentChip(props: {
  attachment: Attachment;
  onRemove?: (id: string) => void;
  removeLabel?: (name: string) => string;
  disabled?: boolean;
  onPlace: (bounds: Bounds) => void;
}): JSX.Element {
  const failed = () => props.attachment.error !== undefined;
  const uploading = () => attachmentUploading(props.attachment);
  const detail = () =>
    props.attachment.error ??
    (uploading()
      ? `${Math.round((props.attachment.progress ?? 0) * 100)}%`
      : props.attachment.detail);
  return (
    <View
      onLayout={(event) => props.onPlace(event.bounds)}
      class={`max-w-64 flex-row items-center gap-2 rounded-(--radius-md) border py-1.5 pl-2 pr-1 ${failed() ? 'border-danger bg-danger-tint' : 'border-hairline bg-card'}`}
    >
      <View
        class="shrink flex-row items-center gap-2"
        accessible
        accessibilityLabel={[props.attachment.name, detail()]
          .filter((part) => part)
          .join(', ')}
      >
        <View class="size-8 items-center justify-center rounded-(--radius-sm) bg-muted">
          <If
            when={uploading()}
            else={
              <Glyph
                icon={
                  failed()
                    ? IconAlertCircle
                    : props.attachment.kind === 'image'
                      ? IconPhoto
                      : IconFile
                }
                size="md"
                color={failed() ? 'danger-strong' : 'muted-foreground'}
              />
            }
          >
            <Spinner size="md" color="muted-foreground" />
          </If>
        </View>
        <View class="shrink gap-0.5">
          <Text class={`${CHIP_TEXT.name} text-foreground truncate`}>
            {props.attachment.name}
          </Text>
          <If when={detail()}>
            {(text) => (
              <Text
                class={`${CHIP_TEXT.detail} ${failed() ? 'text-danger-strong' : 'text-muted-foreground truncate'}`}
              >
                {text()}
              </Text>
            )}
          </If>
        </View>
      </View>
      <If when={props.onRemove !== undefined}>
        <IconButton
          icon={IconX}
          label={
            props.removeLabel?.(props.attachment.name) ??
            `Remove ${props.attachment.name}`
          }
          size="sm"
          disabled={props.disabled}
          onPress={() => {
            if (!props.disabled) props.onRemove?.(props.attachment.id);
          }}
        />
      </If>
    </View>
  );
}
