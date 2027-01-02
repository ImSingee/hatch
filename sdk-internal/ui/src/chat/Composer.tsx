import {
  Image,
  Scroll,
  Text,
  View,
  announce,
  cleanup,
  computed,
  effect,
  keyboardFrame,
  signal,
  untracked,
} from 'nsh';
import type { Bounds, JSX, ScrollRef } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import { Each, If } from '../core/control';
import {
  UNNAMED_LIST,
  byLook,
  deskPhone,
  keyboardHost,
  largeText,
  mobileLook,
  touch,
  webRuntime,
} from '../core/env';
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
import { TooltipBubble } from '../feedback/Tooltip';
import { IconButton } from '../input/Button';
import {
  attachmentUploading,
  canSend,
  compositionHoldsSend,
  sendAfterComposition,
  uploadHoldsSend,
} from './rules';
import type { Attachment, PastedFiles } from './rules';
import { FIELD_TEXT, after, messageField } from './message-field';
import type { ComposerMentions } from './message-field';
import { trimMentioned } from './mentions';
import type { ComposerMention, MentionOption } from './mentions';

export type {
  Attachment,
  ComposerMention,
  ComposerMentions,
  MentionOption,
  PastedFiles,
};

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
  /**
   * Sends the message the other way while the Agent answers, as `onSend`
   * does it the usual one: for a chat where a message can wait its turn or
   * steer the answer. Command+Return (Ctrl+Return) calls it; say so in
   * `sendHint`. While nothing runs, those keys send with `onSend`.
   */
  onSendOther?: ComposerProps['onSend'];
  /** What the send button does, where its name does not say it: a tooltip on
   * the desktops. */
  sendHint?: string;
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
  /** Controls at the end of that row, beside the send button. On phones they
   * follow `tools`. */
  endTools?: JSX.Element;
  /** Typing `@` offers these to mention. */
  mentions?: ComposerMentions;
  disabled?: boolean;
  /** The widest it gets, in points. */
  maxWidth?: number;
  /** The field takes the focus as it appears, for a page the user opened to
   * write in. Not on touch, where the keyboard would cover the page. */
  autoFocus?: boolean;
  /** The built-in button names, in the App's language. */
  labels?: ComposerLabels;
};

/** The frame around the field: on the web and the desktops a bordered box
 * with the field above a row of tools; on iOS a capsule, on Android
 * Material's filled bar, with the buttons beside the field, or below it when
 * there are tools. */
const FRAME = byLook({
  // The Desk's sheet over the ground: the words above, the tools under them.
  // A tool's touch area is 9 points wider than what it shows, so what shows
  // is 11 points from the sheet's edges.
  phone:
    'flex-1 flex-row items-end rounded-(--radius-sheet) bg-card px-1 pb-0.5 pt-2.5 shadow-dock',
  web: 'self-stretch gap-1.5 rounded-(--radius-xl) border border-composer-border bg-card pb-2.5 pl-3.5 pr-2.5 pt-3 shadow-card focus-within:border-control-border',
  ios: 'min-h-9 flex-1 flex-row items-end gap-1 rounded-(--radius-xl) border border-hairline bg-card py-0.5 pl-3.5 pr-1',
  android:
    'min-h-12 flex-1 flex-row items-end gap-1 rounded-(--radius-xl) bg-muted py-1.5 pl-4 pr-1.5',
  macos:
    'self-stretch gap-1 rounded-(--radius-lg) border border-control-border bg-card p-1.5 focus-within:border-primary',
  windows:
    'self-stretch gap-1 rounded-(--radius-sm) border border-control-border bg-card p-1.5 focus-within:border-b-2 focus-within:border-b-primary',
});

/** The field's padding inside the frame, around the input: the input
 * itself is as tall as its text, and two lines at least on the web. */
const FIELD_PAD = byLook({
  phone: 'px-3.5 pt-1',
  web: 'pr-1',
  ios: 'py-1.5',
  android: 'py-1.5',
  macos: 'px-1 py-0.5',
  windows: 'px-1 py-0.5',
});

/** The round send and stop buttons: 32 points on the web and the
 * desktops, 32 in iOS's capsule (its touch area is 44), Material's
 * 40-point icon button, 26 on the Desk's phone pages (`PHONE_SLOP`). */
const ROUND = byLook({
  phone: 'size-6.5',
  web: 'size-8 pointer-coarse:size-10',
  ios: 'size-8',
  android: 'size-10',
  macos: 'size-7',
  windows: 'size-7',
});

const FIELD_MIN = byLook({
  web: 'min-h-10 pointer-coarse:min-h-12',
  ios: '',
  android: '',
  macos: '',
  windows: '',
});

/** The row of tools under the field. On the web the first icon lines up
 * with the text: its button's space goes past the text's edge. */
const TOOLS_ROW = byLook({
  web: '-ml-1.5 gap-1',
  ios: 'gap-1',
  android: 'gap-1',
  macos: 'gap-1',
  windows: 'gap-1',
});

/** While there is nothing to send, the send button is a neutral circle on
 * the web, and the accent at part strength on the other looks. */
const NEUTRAL_IDLE = byLook({
  phone: true,
  web: true,
  ios: false,
  android: false,
  macos: false,
  windows: false,
});

/** The row under the field on touch screens, and its send and stop buttons.
 * The Desk's tools bring their touch area with them; the buttons keep
 * the space around them for theirs, so that Stop's and Send's do not meet. */
const TOUCH_ROW = byLook({
  phone: {
    row: '',
    lead: '',
    buttons: 'shrink-0 flex-row gap-4 py-2.25 pl-2 pr-1.75',
  },
  web: { row: '', lead: '', buttons: '' },
  ios: { row: 'gap-1', lead: '-ml-2', buttons: 'shrink-0 flex-row gap-1' },
  android: { row: 'gap-1', lead: '-ml-2', buttons: 'shrink-0 flex-row gap-1' },
  macos: { row: '', lead: '', buttons: '' },
  windows: { row: '', lead: '', buttons: '' },
});

/** An element was given: `undefined` or a condition's `false` is none. */
function hasElements(element: JSX.Element): boolean {
  return Array.isArray(element)
    ? element.some(hasElements)
    : element !== undefined && element !== null && typeof element !== 'boolean';
}

/**
 * The field a message is written in, with its send and stop button. It
 * starts one line tall (two on the web) and grows with the text. On the web and the
 * desktops Return sends and Shift+Return starts a new line; on touch
 * screens Return starts a new line and the send button sends. A Return
 * never sends while an input method composes, nor the Return that picks
 * its candidate (pinyin, kana). On Android, whose keyboards compose the
 * word being typed, the send button ends the composition and sends the
 * text as shown, in a browser on an Android device too; on iOS and the
 * desktops it waits for the composition to end (`compositionHoldsSend`).
 */
export function Composer(props: ComposerProps): JSX.Element {
  const field = messageField(props, {
    onReturn: (other) => send(other),
    otherKeys: () => props.onSendOther !== undefined,
  });
  const { mention, composing } = field;
  const sending = signal(false);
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

  const deliver = (other = false) => {
    const text = untracked(field.get);
    // A handler may have a second parameter of its own: it gets mentions
    // only when the App asked for them.
    const onSend: (
      text: string,
      ...mentions: ComposerMention[][]
    ) => ReturnType<ComposerProps['onSend']> =
      (other && untracked(running) ? props.onSendOther : undefined) ??
      props.onSend;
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
    blur: field.blur,
    focus: field.focus,
    send: () => {
      if (untracked(ready)) deliver();
    },
    keyboardShown: () => untracked(keyboardFrame).height > 0,
    after,
    // A browser's tap ends after the press: see `sendAfterComposition`.
    refocus: !webRuntime,
  });
  cleanup(() => afterComposition.cancel());
  field.onCompositionEnd(() => afterComposition.compositionEnded());

  const send = (other = false) => {
    if (untracked(() => uploadHoldsSend(state()))) {
      refused.set(true);
      // iOS reads no live region out.
      if (keyboardHost === 'ios') announce(untracked(refusal));
      return;
    }
    if (!untracked(ready)) return;
    if (!untracked(composing)) {
      deliver(other);
      return;
    }
    // Only the button sends while composing (a Return waits): end the
    // composition with the text as shown, then send what it committed.
    afterComposition.start();
  };

  // Beside tools or large buttons a phone's field would hold a few letters:
  // it takes a line of its own, with them below it.
  const tools = computed(() => props.tools);
  const endTools = computed(() => props.endTools);
  const stacked = () =>
    largeText() || hasElements(tools()) || hasElements(endTools());

  const input = (
    <View
      class={`${!mobileLook ? 'self-stretch' : stacked() ? 'w-full' : 'flex-1'} ${FIELD_PAD}`}
    >
      {field.input(`self-stretch ${FIELD_TEXT} ${FIELD_MIN}`)}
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
          hint={props.sendHint}
          onPress={() => send()}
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
        <ChipRow
          inset={deskPhone ? 'px-4.5' : ''}
          attachments={attachments()}
          onRemove={props.onRemoveAttachment}
          removeLabel={props.labels?.remove}
          disabled={props.disabled}
        />
      </If>
      {/* There before it has words, as a screen reader may read only what
          changes in a live region; out of the flow until then. */}
      <View
        class={
          held() ? `self-stretch ${deskPhone ? 'px-4.5' : 'px-1'}` : 'absolute'
        }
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
        {deskPhone ? null : strip}
        <View class="flex-row items-end gap-2">
          {attach}
          <SurfaceContext.Provider value="card">
            <View
              class={`${FRAME} ${stacked() ? 'flex-wrap' : ''}`}
              ref={(ref) => field.frame.set(ref)}
              onLayout={(event) =>
                field.frameWidth.set(event.bounds.size.width)
              }
            >
              {field.list}
              {/* On the Desk's sheet the files are part of the message: in
                  line with its text, and scrolling to the sheet's edges. */}
              <If when={deskPhone && (attachments().length > 0 || held())}>
                <View class="-mx-1 -mt-2.5 w-full grow gap-1.5 overflow-hidden rounded-t-(--radius-sheet) pb-2 pt-3">
                  {strip}
                </View>
              </If>
              {input}
              <View
                class={`flex-row ${TOUCH_ROW.row} ${stacked() ? 'w-full items-center' : 'min-w-0 shrink items-end'}`}
              >
                <View
                  // An icon button's space around its icon goes past the
                  // text's edge, so that the icon lines up with the text.
                  class={`min-w-0 shrink flex-row items-center ${TOUCH_ROW.row} ${stacked() ? `${TOUCH_ROW.lead} flex-1` : ''}`}
                >
                  {tools()}
                  {endTools()}
                </View>
                <View class={TOUCH_ROW.buttons}>{buttons}</View>
              </View>
            </View>
          </SurfaceContext.Provider>
        </View>
      </View>
    );
  }
  return (
    <View class="self-stretch px-4 pb-3 pt-1">
      <View
        class="w-full max-w-3xl self-center"
        style={{ maxWidth: props.maxWidth }}
      >
        <SurfaceContext.Provider value="card">
          <View
            class={FRAME}
            ref={(ref) => field.frame.set(ref)}
            onLayout={(event) => field.frameWidth.set(event.bounds.size.width)}
          >
            {field.list}
            {strip}
            {input}
            <View class={`flex-row items-center ${TOOLS_ROW}`}>
              {attach}
              {tools()}
              <View class="flex-1" />
              {endTools()}
              {buttons}
            </View>
          </View>
        </SurfaceContext.Provider>
      </View>
    </View>
  );
}

/** The touch area around the buttons on the Desk's phone pages: 44 points
 * tall, and as wide as the space between Stop and Send lets it. */
const PHONE_SLOP = { top: 9, bottom: 9, left: 8, right: 8 };

/** The composer's round send or stop button. */
function RoundButton(props: {
  icon: IconData;
  label: string;
  kind: 'send' | 'stop';
  busy?: boolean;
  disabled?: boolean;
  /** Looks as when disabled, and still takes presses. */
  dimmed?: boolean;
  /** A tooltip. */
  hint?: string;
  onPress: () => void;
}): JSX.Element {
  const idle = () =>
    NEUTRAL_IDLE &&
    props.kind === 'send' &&
    props.busy !== true &&
    (props.disabled === true || props.dimmed === true);
  const color = (): GlyphColor =>
    idle()
      ? 'control-border'
      : props.kind === 'send'
        ? 'primary-foreground'
        : 'background';
  const fill = () => {
    if (idle()) return 'bg-neutral-fill';
    return `disabled:opacity-40 ${props.dimmed ? 'opacity-40' : ''} ${props.kind === 'send' ? 'bg-primary' : 'bg-foreground'}`;
  };
  return (
    <BaseButton
      onPress={() => {
        if (!props.busy) props.onPress();
      }}
      disabled={props.disabled === true && props.busy !== true}
      accessibilityLabel={props.busy ? `${props.label}, working` : props.label}
      accessibilityHint={props.hint}
      tooltip={
        touch || !props.hint ? undefined : <TooltipBubble label={props.hint} />
      }
      // A finger's target stays 44 points around the smaller circle.
      hitSlop={deskPhone ? PHONE_SLOP : mobileLook ? 6 : undefined}
      class={`${ROUND} items-center justify-center rounded-full transition-opacity active:opacity-70 ${fill()} ${FOCUS_RING}`}
    >
      <If
        when={props.busy === true}
        else={
          <Glyph
            icon={props.icon}
            size={deskPhone ? 'sm' : 'md'}
            color={color()}
          />
        }
      >
        <Spinner size={deskPhone ? 'sm' : 'md'} color={color()} />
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

/** A chip whose file is fine, and the square its icon sits in. */
const CHIP = byLook({
  phone: { box: 'border-muted bg-muted', icon: 'bg-neutral-fill' },
  web: { box: 'border-muted bg-muted', icon: 'bg-neutral-fill' },
  ios: { box: 'border-hairline bg-card', icon: 'bg-muted' },
  android: { box: 'border-hairline bg-card', icon: 'bg-muted' },
  macos: { box: 'border-hairline bg-card', icon: 'bg-muted' },
  windows: { box: 'border-hairline bg-card', icon: 'bg-muted' },
});

/**
 * The attachments of a message being written, as a row of chips that
 * scrolls sideways: each with its icon, name, size or progress, and a
 * remove button. A failed one says why in red, and comes into view.
 */
export function AttachmentStrip(props: AttachmentStripProps): JSX.Element {
  return (
    <ChipRow
      attachments={props.attachments}
      onRemove={props.onRemove}
      removeLabel={props.removeLabel}
      disabled={props.disabled}
    />
  );
}

/** `AttachmentStrip`'s row. `inset` is the space at its ends, which the chips
 * scroll through. */
function ChipRow(
  props: AttachmentStripProps & { inset?: string },
): JSX.Element {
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
        class={`flex-row items-start gap-2 ${props.inset ?? ''}`}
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
  /** The picture that could not be drawn: the icon stands for it. */
  const broken = signal<string | null>(null);
  const shownSrc = () => {
    const { src } = props.attachment;
    return src === broken() ? undefined : src;
  };
  const detail = () =>
    props.attachment.error ??
    (uploading()
      ? `${Math.round((props.attachment.progress ?? 0) * 100)}%`
      : props.attachment.detail);
  return (
    <View
      onLayout={(event) => props.onPlace(event.bounds)}
      class={`max-w-64 flex-row items-center gap-2 rounded-(--radius-md) border py-1.5 pl-2 pr-1 ${failed() ? 'border-danger bg-danger-tint' : CHIP.box}`}
    >
      <View
        class="shrink flex-row items-center gap-2"
        accessible
        accessibilityLabel={[props.attachment.name, detail()]
          .filter((part) => part)
          .join(', ')}
      >
        <View
          class={`size-8 items-center justify-center overflow-hidden rounded-(--radius-sm) ${CHIP.icon}`}
        >
          <If
            when={uploading()}
            else={
              <If
                when={failed() ? undefined : shownSrc()}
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
                {(src) => (
                  <Image
                    class="size-8 object-cover"
                    src={src()}
                    accessible={false}
                    onError={() => broken.set(src())}
                  />
                )}
              </If>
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
