/**
 * The composer of a chat, and of the page a new one starts on: attachments,
 * mentions of Apps, the model and how long it thinks.
 */
import { cleanup, effect, keymap, platform } from 'nsh';
import type { JSX } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Composer,
  IconCamera,
  IconFile,
  IconPaperclip,
  IconPhoto,
  Menu,
} from '@hatch/ui';
import type { Attachment, ComposerMention } from '@hatch/ui';
import type { MessageMode } from '../core/account';
import type { MessageImage } from '../core/instance';
import type { PickSource } from '../host/api';
import { handedFiles } from '../host/handed';
import type { Handed } from '../host/handed';
import { FileDropArea } from './chat-files';
import { ModelMenu, appMentions } from './chat-parts';
import type { ChatState } from './chat-state';
import type { Ctx } from './context';
import { DeskModeContext } from './desk-mode';
import { waits } from './uploads-state';
import type { Upload } from './uploads-state';
import { ComposerToolsContext } from '@hatch/ui/surfaces';

/** The web has the model beside the send button, the clients beside the
 * attachments. */
const WEB = platform.os === 'web';

/** What the composer needs of a chat, or of one that is not made yet. */
export type ComposerState = Pick<
  ChatState,
  | 'text'
  | 'mentions'
  | 'uploads'
  | 'attachPicked'
  | 'attachHanded'
  | 'removeUpload'
  | 'report'
  | 'model'
  | 'pick'
  | 'send'
>;

/** As the Web UI writes it: `812 B`, `3.4 KB`, `1.2 MB`. */
function fileSize(size: number): string {
  if (size < 1024) return t('chat.sizeBytes', { size });
  if (size < 1024 * 1024)
    return t('chat.sizeKilobytes', { size: (size / 1024).toFixed(1) });
  return t('chat.size', { size: (size / (1024 * 1024)).toFixed(1) });
}

const UPLOAD_FAILURE: Record<NonNullable<Upload['failed']>, () => string> = {
  too_large: () => t('chat.tooLarge'),
  limit: () => t('chat.attachLimit'),
  full: () => t('chat.photosFull'),
  photo: () => t('chat.photoUnusable'),
  folder: () => t('chat.folder'),
  remote: () => t('chat.remote'),
  unreadable: () => t('chat.unreadable'),
  upload: () => t('chat.uploadFailed'),
};

/** The address of each photo, made once: the uploads are drawn again with
 * every step of their progress, and a photo has megabytes. */
const addresses = new WeakMap<MessageImage, string>();
function addressOf(photo: MessageImage): string {
  let address = addresses.get(photo);
  if (address === undefined) {
    // Joined, as NSH's canvas draws no image whose address was added up.
    address = ['data:', photo.mimeType, ';base64,', photo.data].join('');
    addresses.set(photo, address);
  }
  return address;
}

/** What the send button does while the Agent works. */
const SEND_HINT: Record<MessageMode, (shortcut: string) => string> = {
  queue: (shortcut) => t('chat.sendWhileBusy.queue', { shortcut }),
  steer: (shortcut) => t('chat.sendWhileBusy.steer', { shortcut }),
};

function attachmentOf(upload: Upload): Attachment {
  return {
    id: upload.id,
    name: upload.name,
    kind: upload.image ? 'image' : 'file',
    ...(upload.inline ? { src: addressOf(upload.inline) } : {}),
    // The size of a folder, or of a file that cannot be read, is unknown.
    ...(upload.size > 0 ? { detail: fileSize(upload.size) } : {}),
    ...(upload.failed
      ? { error: UPLOAD_FAILURE[upload.failed]() }
      : !waits(upload)
        ? {}
        : { progress: upload.progress }),
  };
}

const SOURCE_LABEL: Record<PickSource, () => string> = {
  photos: () => t('chat.photos'),
  files: () => t('chat.files'),
  camera: () => t('chat.camera'),
};
const SOURCE_ICON = {
  photos: IconPhoto,
  files: IconFile,
  camera: IconCamera,
};

/** Files pasted into the field or dropped on the chat. */
const take = (chat: ComposerState, handed: Handed) =>
  void chat.attachHanded(handedFiles(handed));

/** The width of a chat on a desk, in points: its text, its cards and the
 * composer. */
export const CHAT_COLUMN = 820;

export function ChatComposer(props: {
  ctx: Ctx;
  chat: ComposerState;
  placeholder: string;
  disabled?: boolean;
  autoFocus?: boolean;
  running?: boolean;
  onStop?: () => void;
}) {
  const { chat } = props;
  const pick = (source: PickSource) => {
    chat
      .attachPicked(
        SOURCE_LABEL[source](),
        source !== 'files',
        props.ctx.host.pick(source),
      )
      .catch((error) => chat.report(null, error));
  };
  const desk = DeskModeContext();
  const mentions = appMentions(props.ctx);
  effect(() => {
    if (!props.running || !(platform.desktop || desk())) return;
    const reading = new AbortController();
    cleanup(() => reading.abort());
    // `ctx.messageMode` hears the answer. The hint does without it.
    props.ctx.instance.messageMode(reading.signal).catch(() => undefined);
  });
  const hint = () => {
    if (!props.running || !(platform.desktop || desk())) return undefined;
    const now = props.ctx.messageMode();
    return now
      ? SEND_HINT[now](keymap.label('mod+enter'))
      : t('chat.sendWhileBusy.unknown');
  };
  const send = (
    text: string,
    mentions: readonly ComposerMention[],
    other = false,
  ) =>
    chat.send(text, mentions, other).catch((error) => {
      chat.report(null, error);
      return false;
    });

  return (
    <Composer
      maxWidth={desk() ? CHAT_COLUMN : undefined}
      label={t('chat.message')}
      placeholder={props.placeholder}
      value={chat.text()}
      onChange={(value) => chat.text.set(value)}
      mentions={{
        ...mentions(),
        value: chat.mentions(),
        onChange: (next) => chat.mentions.set(next),
      }}
      running={props.running}
      sendWhileRunning
      onStop={props.onStop}
      // oxlint-disable-next-line jsx-a11y/no-autofocus -- the user asked for a page to write in
      autoFocus={props.autoFocus}
      attachments={chat.uploads().map(attachmentOf)}
      onRemoveAttachment={chat.removeUpload}
      // Phones attach from their pickers.
      onPasteFiles={platform.desktop ? (files) => take(chat, files) : undefined}
      disabled={props.disabled}
      tools={
        <ComposerToolsContext.Provider value>
          <Menu
            label={t('chat.attach')}
            icon={IconPaperclip}
            items={props.ctx.host.sources().map((source) => ({
              label: SOURCE_LABEL[source](),
              icon: SOURCE_ICON[source],
              onSelect: () => pick(source),
            }))}
          />
          {WEB ? null : <ModelMenu ctx={props.ctx} chat={chat} />}
        </ComposerToolsContext.Provider>
      }
      endTools={
        WEB ? (
          <ComposerToolsContext.Provider value>
            <ModelMenu ctx={props.ctx} chat={chat} />
          </ComposerToolsContext.Provider>
        ) : undefined
      }
      onSend={(text: string, mentions: ComposerMention[]) =>
        send(text, mentions)
      }
      onSendOther={(text: string, mentions: ComposerMention[]) =>
        send(text, mentions, true)
      }
      sendHint={hint()}
      labels={{
        send: t('chat.send'),
        stop: t('chat.stop'),
        attach: t('chat.attach'),
        remove: (name) => t('chat.remove', { name }),
        uploading: t('chat.uploading'),
      }}
    />
  );
}

/** Takes what is dropped anywhere on the page into its composer. */
export function ComposerDrop(props: {
  chat: ComposerState;
  enabled: boolean;
  children?: JSX.Element;
}): JSX.Element {
  const { chat } = props;
  if (!platform.desktop) return <>{props.children}</>;
  return (
    <FileDropArea
      enabled={props.enabled}
      onFiles={(files) => take(chat, files)}
      onLinks={(links) =>
        chat.text.set(
          [chat.text().trimEnd(), ...links].filter(Boolean).join(' '),
        )
      }
    >
      {props.children}
    </FileDropArea>
  );
}
