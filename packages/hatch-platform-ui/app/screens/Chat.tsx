/**
 * A chat: the thread of messages, the Agent's live reply, its question
 * and its request for environment values, the replay of a failed turn,
 * the messages waiting while it works, and the composer with attachments,
 * mentions of Apps, the model and how long it thinks. It fills its pane (`ListDetailPage`'s
 * `detailScroll={false}`).
 */
import {
  Image,
  View,
  computed,
  effect,
  platform,
  signal,
  untracked,
} from 'nsh';
import { t } from 'nsh/i18n';
import {
  AskCard,
  AttachmentStrip,
  Button,
  ChatMessage,
  ChatThread,
  Composer,
  Each,
  EmptyState,
  IconAlertTriangle,
  IconCamera,
  IconDownload,
  IconFile,
  IconMessages,
  IconPaperclip,
  IconPhoto,
  If,
  List,
  ListItem,
  Menu,
  Row,
  Text,
} from '@hatch/ui';
import type { Attachment, MentionOption } from '@hatch/ui';
import { markdownAsCopied } from '@hatch/ui/surfaces';
import type { AppTarget } from '../core/apps';
import { MAX_MENTIONS } from '../core/mentions';
import type { ChatItem, NoticeKind } from '../core/transcript';
import type { PickSource } from '../host/api';
import { handedFiles } from '../host/handed';
import type { Handed } from '../host/handed';
import { ready } from './chat-state';
import { FileDropArea } from './chat-files';
import type { ChatState, Upload } from './chat-state';
import { ChatTexts } from './chat-text';
import type { Ctx } from './context';
import { chatErrorText, randomId } from './context';
import { openableLink } from '../core/links';
import {
  ChatProblem,
  EnvCard,
  ModelMenu,
  PendingTray,
  RetryRow,
} from './chat-parts';
import { ChatSteps, stepLine } from './chat-steps';

function noticeText(notice: NoticeKind, detail: string | null): string {
  switch (notice) {
    case 'compacting':
      return t('chat.compacting');
    case 'compacted':
      return t('chat.compacted');
    case 'compact_failed':
      return t('chat.compactFailed');
    case 'stopped':
      return t('chat.stopped');
    case 'failed':
      return detail ? t('chat.failedWith', { detail }) : t('chat.failed');
    case 'cut_short':
      return t('chat.cutShort');
    case 'reconnecting':
      return t('chat.reconnecting');
  }
}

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

function attachmentOf(upload: Upload): Attachment {
  return {
    id: upload.id,
    name: upload.name,
    kind: upload.image ? 'image' : 'file',
    // The size of a folder, or of a file that cannot be read, is unknown.
    ...(upload.size > 0 ? { detail: fileSize(upload.size) } : {}),
    ...(upload.failed
      ? { error: UPLOAD_FAILURE[upload.failed]() }
      : ready(upload)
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

/** The view of a chat whose state (`createChat`) its owner keeps, so the
 * view can be built again without losing a draft or the followed run. */
export function Chat(props: {
  ctx: Ctx;
  chat: ChatState;
  openApp: (target: AppTarget) => void;
}) {
  const { chat } = props;
  // Kept in the chat, not in the card: the thread remakes a row that
  // scrolled far away.
  const drafts = chat.askDrafts;
  const openUrl = (link: string) => {
    const url = openableLink(link, props.ctx.instance.origin);
    if (!url) {
      chat.report(null, () => t('error.linkBlocked'));
      return;
    }
    props.ctx.openUrl(url).catch((error) => chat.report(null, error));
  };
  const { download } = props.ctx.host;
  const save = (id: string) => {
    download?.(
      `${props.ctx.instance.origin}/api/agent/attachments/${encodeURIComponent(id)}`,
    ).catch((error) => chat.report(null, error));
  };
  const pick = (source: PickSource) => {
    chat
      .attachPicked(
        SOURCE_LABEL[source](),
        source !== 'files',
        props.ctx.host.pick(source),
      )
      .catch((error) => chat.report(null, error));
  };
  /** Files pasted into the field or dropped on the chat. */
  const take = (handed: Handed) => {
    void chat.attachHanded(handedFiles(handed));
  };

  const { mentionApps } = props.ctx;
  // The Apps the chat built show by name and icon, from the same list.
  effect(() => {
    const built = chat.detail()?.appIds ?? [];
    const known = mentionApps.apps();
    if (built.some((id) => !known?.some((app) => app.id === id)))
      untracked(() => void mentionApps.load());
  });

  const mentionable = computed((): MentionOption[] =>
    (mentionApps.apps() ?? []).map((app) => ({
      id: app.id,
      name: app.name,
      detail: `/${app.slug}`,
      src: (app.iconPath && mentionApps.icons()[app.iconPath]) || undefined,
    })),
  );

  const renderRow = (item: () => ChatItem) => {
    // A row keeps its kind; the props read `item()` as a reply streams.
    const kind = item().kind;
    if (kind === 'user') {
      const user = item() as Extract<ChatItem, { kind: 'user' }>;
      // A file is a button where the host can save it.
      const saved = user.files.flatMap(({ id, name }) =>
        download && id !== null ? [{ id, name }] : [],
      );
      const files: Attachment[] = [
        ...user.files
          .filter(({ id }) => !download || id === null)
          .map(({ name }, index) => ({
            id: `f${index}`,
            name,
            kind: 'file' as const,
          })),
        ...user.images
          .filter((image) => image.data === null)
          .map((_, index) => ({
            id: `i${index}`,
            name: t('chat.image'),
            kind: 'image' as const,
          })),
      ];
      const pictures = user.images.filter((image) => image.data !== null);
      return (
        // oxlint-disable-next-line jsx-a11y/aria-role -- `ChatMessage` takes who wrote the message, not an ARIA role.
        <ChatMessage role="user" text={user.text} mentions={user.mentions}>
          {pictures.length ? (
            <View class="flex-row flex-wrap justify-end gap-2">
              <Each of={pictures} key={(_, index) => index}>
                {(picture) => (
                  <Image
                    src={[
                      'data:',
                      picture().mimeType,
                      ';base64,',
                      picture().data,
                    ].join('')}
                    accessibilityLabel={t('chat.image')}
                    class="h-40 w-50 rounded-(--radius-md) bg-muted object-cover"
                  />
                )}
              </Each>
            </View>
          ) : undefined}
          {files.length ? <AttachmentStrip attachments={files} /> : undefined}
          {saved.length ? (
            <Row gap="xs" wrap>
              <Each of={saved} key={(file) => file.id}>
                {(file) => (
                  <Button
                    label={t('chat.download', { name: file().name })}
                    icon={IconDownload}
                    size="sm"
                    onPress={() => save(file().id)}
                  />
                )}
              </Each>
            </Row>
          ) : undefined}
        </ChatMessage>
      );
    }
    if (kind === 'ask') {
      const ask = () => item() as Extract<ChatItem, { kind: 'ask' }>;
      return (
        <AskCard
          title={t('chat.askTitle')}
          questions={ask().questions}
          answers={chat.answers()[ask().askId]}
          disabled={ask().answered && !chat.answers()[ask().askId]}
          draft={drafts()[ask().askId] ?? {}}
          onDraftChange={(next) =>
            drafts.set({ ...drafts(), [ask().askId]: next })
          }
          submitting={chat.answering()}
          onSubmit={(given) => {
            chat
              .answer(ask().askId, given)
              .catch((error) => chat.report(null, error));
          }}
          labels={{
            submit: t('chat.askSubmit'),
            other: t('chat.askOther'),
            otherAnswer: t('chat.askOtherAnswer'),
          }}
        />
      );
    }
    if (kind === 'steps')
      return (
        <ChatSteps
          chat={chat}
          steps={() => (item() as Extract<ChatItem, { kind: 'steps' }>).steps}
        />
      );
    if (kind === 'env')
      return (
        <EnvCard
          chat={chat}
          item={() => item() as Extract<ChatItem, { kind: 'env' }>}
        />
      );
    if (kind === 'app') {
      const { appId } = item() as Extract<ChatItem, { kind: 'app' }>;
      return (
        // None for an App that is gone or archived since.
        <Each
          of={(mentionApps.apps() ?? []).filter(
            (app) => app.id === appId && app.status !== 'archived',
          )}
          key={(app) => app.id}
        >
          {(app) => (
            <List>
              <ListItem
                title={app().name}
                description={t('chat.workedOnHere')}
                avatar={{
                  name: app().name,
                  src:
                    (app().iconPath &&
                      mentionApps.icons()[app().iconPath ?? '']) ||
                    undefined,
                  shape: 'tile',
                  colorKey: app().id,
                }}
                onPress={() =>
                  props.openApp({ appId, slug: app().slug, route: '' })
                }
              />
            </List>
          )}
        </Each>
      );
    }
    if (kind === 'retry')
      return (
        <RetryRow
          chat={chat}
          retry={() => (item() as Extract<ChatItem, { kind: 'retry' }>).retry}
        />
      );
    if (kind === 'notice') {
      const notice = () => item() as Extract<ChatItem, { kind: 'notice' }>;
      return (
        <Text tone="muted">{noticeText(notice().notice, notice().detail)}</Text>
      );
    }
    const agent = () => item() as Extract<ChatItem, { kind: 'agent' }>;
    return (
      <ChatMessage
        // oxlint-disable-next-line jsx-a11y/aria-role -- `ChatMessage` takes who wrote the message, not an ARIA role.
        role="agent"
        text={agent().text}
        streaming={agent().streaming}
        onLinkPress={openUrl}
      />
    );
  };

  const { ChatText } = props.ctx.host;
  /** What the rows' test ids start with, for a host that takes the text. */
  const rows = `chat-${randomId()}`;
  const renderItem = (item: () => ChatItem) =>
    ChatText ? (
      <View testID={`${rows}/${untracked(item).key}`} class="self-stretch">
        {renderRow(item)}
      </View>
    ) : (
      renderRow(item)
    );
  /** The message the host asked for. */
  const reveal = signal<{ key: string; animated: false } | null>(null);
  const appName = (appId: string) =>
    (mentionApps.apps() ?? []).find(
      (app) => app.id === appId && app.status !== 'archived',
    )?.name ?? null;

  const conversation = () => (
    <>
      {ChatText ? (
        <ChatTexts
          chat={chat}
          rows={rows}
          Host={ChatText}
          words={{
            reply: markdownAsCopied,
            step: stepLine,
            notice: ({ notice, detail }) => noticeText(notice, detail),
            app: appName,
          }}
          onReveal={(key) => reveal.set({ key, animated: false })}
        />
      ) : null}
      <ChatThread
        label={t('chat.label')}
        scrollTo={reveal()}
        items={chat.items()}
        getKey={(item) => item.key}
        renderItem={renderItem}
        empty={
          <If when={chat.detail() !== null}>
            <EmptyState
              icon={IconMessages}
              tone="accent"
              title={t('chat.emptyTitle')}
              description={t('chat.emptyDescription')}
            />
          </If>
        }
      />
      {/* Inset as the thread is, and no wider than the composer. */}
      <View class="self-stretch px-4">
        <View class="w-full max-w-3xl gap-2 self-center">
          <PendingTray chat={chat} />
          <ChatProblem chat={chat} />
        </View>
      </View>
      <Composer
        label={t('chat.message')}
        placeholder={
          chat.busy() ? t('chat.placeholderRunning') : t('chat.placeholder')
        }
        value={chat.text()}
        onChange={(value) => chat.text.set(value)}
        mentions={{
          options: mentionable(),
          state: mentionApps.state(),
          value: chat.mentions(),
          onChange: (mentions) => chat.mentions.set(mentions),
          onOpen: () => void mentionApps.load(),
          max: MAX_MENTIONS,
          // The instance refuses a message of mentions alone.
          needsText: true,
          labels: {
            list: t('chat.mention.label'),
            loading: t('chat.mention.loading'),
            failed: t('chat.mention.failed'),
            empty: t('chat.mention.empty'),
            noMatches: t('chat.mention.noMatches'),
          },
        }}
        running={chat.running()}
        sendWhileRunning
        onStop={() => {
          chat.stop().catch((error) => chat.report(null, error));
        }}
        attachments={chat.uploads().map(attachmentOf)}
        onRemoveAttachment={chat.removeUpload}
        // Phones attach from their pickers.
        onPasteFiles={platform.desktop ? take : undefined}
        disabled={chat.detail() === null}
        tools={
          <>
            <Menu
              label={t('chat.attach')}
              icon={IconPaperclip}
              items={props.ctx.host.sources().map((source) => ({
                label: SOURCE_LABEL[source](),
                icon: SOURCE_ICON[source],
                onSelect: () => pick(source),
              }))}
            />
            <ModelMenu ctx={props.ctx} chat={chat} />
          </>
        }
        onSend={(text, mentions) =>
          chat.send(text, mentions).catch((error) => {
            chat.report(null, error);
            return false;
          })
        }
        labels={{
          send: t('chat.send'),
          stop: t('chat.stop'),
          attach: t('chat.attach'),
          remove: (name) => t('chat.remove', { name }),
          uploading: t('chat.uploading'),
        }}
      />
    </>
  );

  return (
    <If
      when={chat.detail() !== null || chat.loadError() === null}
      else={
        <EmptyState
          icon={IconAlertTriangle}
          title={t('chat.loadFailed')}
          description={chatErrorText(chat.loadError())}
          action={{ label: t('app.retry'), onPress: () => void chat.reload() }}
        />
      }
    >
      {platform.desktop ? (
        <FileDropArea
          enabled={chat.detail() !== null}
          onFiles={take}
          onLinks={(links) =>
            chat.text.set(
              [chat.text().trimEnd(), ...links].filter(Boolean).join(' '),
            )
          }
        >
          {conversation()}
        </FileDropArea>
      ) : (
        conversation()
      )}
    </If>
  );
}
