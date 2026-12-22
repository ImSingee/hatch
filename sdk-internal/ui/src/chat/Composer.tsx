import {
  Scroll,
  Text,
  View,
  cleanup,
  keyboardFrame,
  signal,
  untracked,
} from 'nsh';
import type { InputRef, JSX } from 'nsh';
import { Button as BaseButton, Input } from 'nsh/base';
import { Each, If } from '../core/control';
import {
  byLook,
  keyboardHost,
  largeText,
  mobileLook,
  touch,
  webRuntime,
} from '../core/env';
import { COMPOSER_MAX_HEIGHT } from '../core/metrics';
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
  sendAfterComposition,
} from './rules';
import type { Attachment } from './rules';

export type { Attachment };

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
   * meanwhile stays.
   */
  onSend: (text: string) => boolean | void | Promise<boolean | void>;
  /** The Agent is answering: the send button becomes a stop button. */
  running?: boolean;
  /** Stop the answer. Without it, the composer only waits while running. */
  onStop?: () => void;
  /** A message can be sent while the Agent answers (it waits its turn):
   * the stop and send buttons show side by side. */
  sendWhileRunning?: boolean;
  /** Attachments of the message, shown above the text. A message waits
   * while one uploads or has failed. */
  attachments?: readonly Attachment[];
  /** Adds a remove button to each attachment: the App drops it from
   * `attachments`. */
  onRemoveAttachment?: (id: string) => void;
  /** Adds an attach button: open the App's file or photo picker. */
  onAttach?: () => void;
  /** Controls of the App's beside the text: a model picker, a mode. Small
   * buttons and selects; on iOS and Android they sit in the capsule. */
  tools?: JSX.Element;
  disabled?: boolean;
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
 * Material's filled bar. */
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
  const field = bindField<string>(null, props, '');
  const gate = compositionGate();
  const composing = signal(false);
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
  const ready = () => canSend(state());
  // While running without queueing, the button stops; otherwise it sends.
  const showStop = () => running() && props.onStop !== undefined;
  const showSend = () => !running() || props.sendWhileRunning === true;

  const deliver = () => {
    const text = untracked(field.get);
    const result = props.onSend(text.trim());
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

  const handle = inputHandle();
  const afterComposition = sendAfterComposition({
    blur: handle.blur,
    focus: handle.focus,
    send: () => {
      if (untracked(ready)) deliver();
    },
    keyboardShown: () => untracked(keyboardFrame).height > 0,
    after: (ms, run) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
    // A browser's tap ends after the press: see `sendAfterComposition`.
    refocus: !webRuntime,
  });
  cleanup(() => afterComposition.cancel());

  const send = () => {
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
    if (!now) afterComposition.compositionEnded();
  };

  const input = (
    <View
      class={`${!mobileLook ? 'self-stretch' : largeText() ? 'w-full' : 'flex-1'} ${FIELD_PAD}`}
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
        onCompositionChange={(event) => compositionChanged(event.composing)}
        onSubmit={() => {
          if (gate.returnSends()) send();
        }}
        onContentSizeChange={(event) =>
          height.set(Math.min(event.size.height, COMPOSER_MAX_HEIGHT))
        }
        placeholder={props.placeholder}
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
          disabled={!ready()}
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
    <If when={attachments().length > 0}>
      <AttachmentStrip
        attachments={attachments()}
        onRemove={props.onRemoveAttachment}
        removeLabel={props.labels?.remove}
        disabled={props.disabled}
      />
    </If>
  );

  if (mobileLook) {
    return (
      <View class="self-stretch gap-2 px-3 py-2">
        {strip}
        <View class="flex-row items-end gap-2">
          {attach}
          <SurfaceContext.Provider value="card">
            <View
              // Beside large tools the field would hold a few letters: it
              // takes a line of its own, with the tools below it.
              class={`${FRAME} ${largeText() ? 'flex-wrap' : ''}`}
            >
              {input}
              <View
                class={`flex-row items-end gap-1 ${largeText() ? 'w-full justify-end' : 'min-w-0 shrink'}`}
              >
                {props.tools}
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
          <View class={FRAME}>
            {strip}
            {input}
            <View class="flex-row items-center gap-1">
              {attach}
              {props.tools}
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
      class={`${ROUND} items-center justify-center rounded-full transition-opacity disabled:opacity-40 active:opacity-70 ${props.kind === 'send' ? 'bg-primary' : 'bg-foreground'} ${FOCUS_RING}`}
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
 * remove button. A failed one says why in red.
 */
export function AttachmentStrip(props: AttachmentStripProps): JSX.Element {
  return (
    <Scroll
      horizontal
      scrollbar={false}
      keyboardShouldPersistTaps="handled"
      class="self-stretch grow-0"
    >
      <View
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no list element; the role is its list.
        role="list"
        class="flex-row gap-2"
      >
        <Each of={props.attachments} key={(attachment) => attachment.id}>
          {(attachment) => (
            <AttachmentChip
              attachment={attachment()}
              onRemove={props.onRemove}
              removeLabel={props.removeLabel}
              disabled={props.disabled}
            />
          )}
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
                class={`${CHIP_TEXT.detail} truncate ${failed() ? 'text-danger-strong' : 'text-muted-foreground'}`}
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
