/**
 * A chat: the thread of messages, the Agent's live reply, its question
 * and its request for environment values, the replay of a failed turn,
 * the messages waiting while it works, and the composer with attachments,
 * mentions of Apps, the model and how long it thinks. It fills its pane (`ListDetailPage`'s
 * `detailScroll={false}`).
 */
import { View, computed, platform } from 'nsh';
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
  Menu,
  Row,
  Text,
} from '@hatch/ui';
import type { Attachment, MentionOption } from '@hatch/ui';
import { MAX_MENTIONS } from '../core/mentions';
import type { ChatItem, NoticeKind, Step } from '../core/transcript';
import type { PickSource } from '../host/api';
import { handedFiles } from '../host/handed';
import type { Handed } from '../host/handed';
import { ready } from './chat-state';
import { FileDropArea } from './chat-files';
import type { ChatState, Upload } from './chat-state';
import type { Ctx } from './context';
import { errorText } from './context';
import { openableLink } from '../core/links';
import {
  ChatProblem,
  EnvCard,
  ModelMenu,
  PendingTray,
  RetryRow,
} from './chat-parts';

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

/** The name of a tool the platform Agent has, in the user's language. */
function knownTool(name: string): string | null {
  switch (name) {
    case 'list_files':
      return t('chat.tool.list_files');
    case 'read_file':
      return t('chat.tool.read_file');
    case 'edit_file':
      return t('chat.tool.edit_file');
    case 'write_file':
      return t('chat.tool.write_file');
    case 'run_command':
      return t('chat.tool.run_command');
    case 'download_attachment':
      return t('chat.tool.download_attachment');
    case 'list_apps':
      return t('chat.tool.list_apps');
    case 'get_app':
      return t('chat.tool.get_app');
    case 'checkout_app':
      return t('chat.tool.checkout_app');
    case 'create_app':
      return t('chat.tool.create_app');
    case 'deploy_app':
      return t('chat.tool.deploy_app');
    case 'rollback_app':
      return t('chat.tool.rollback_app');
    case 'query_app_db':
      return t('chat.tool.query_app_db');
    case 'query_app_data_table':
      return t('chat.tool.query_app_data_table');
    case 'query_app_kv':
      return t('chat.tool.query_app_kv');
    case 'report_deployed_apps':
      return t('chat.tool.report_deployed_apps');
    case 'web_search':
      return t('chat.tool.web_search');
    case 'web_fetch':
      return t('chat.tool.web_fetch');
    case 'ask':
      return t('chat.tool.ask');
    case 'request_env':
      return t('chat.tool.request_env');
    default:
      return null;
  }
}

/** A step's name, as the Web UI names it: what the call is for, else the
 * tool's own name, else the one the instance sent, else its id. */
function stepLabel(step: Step): string {
  if (step.kind === 'thinking') return t('chat.thinking');
  return step.purpose ?? knownTool(step.name) ?? step.label ?? step.name;
}

/** Steps as a Markdown list: each tool or thinking, and how it went. */
function stepsText(steps: readonly Step[]): string {
  return steps
    .map((step) => {
      const label = stepLabel(step);
      const state =
        step.state === 'running'
          ? ` · ${t('chat.stepRunning')}`
          : step.state === 'failed'
            ? ` · ${t('chat.stepFailed')}`
            : '';
      return `- \`${label.replace(/`/g, "'")}\`${state}`;
    })
    .join('\n');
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
export function Chat(props: { ctx: Ctx; chat: ChatState }) {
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
    props.ctx.host.pick(source).then(
      (files) => chat.attach(files),
      (error) => chat.report(null, error),
    );
  };
  /** Files pasted into the field or dropped on the chat. */
  const take = (handed: Handed) => {
    handedFiles(handed).then(
      (files) => chat.attach(files),
      (error) => chat.report(null, error),
    );
  };

  const { mentionApps } = props.ctx;
  const mentionable = computed((): MentionOption[] =>
    (mentionApps.apps() ?? []).map((app) => ({
      id: app.id,
      name: app.name,
      detail: `/${app.slug}`,
      src: (app.iconPath && mentionApps.icons()[app.iconPath]) || undefined,
    })),
  );

  const renderItem = (item: () => ChatItem) => {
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
        ...Array.from({ length: user.images }, (_, index) => ({
          id: `i${index}`,
          name: t('chat.image'),
          kind: 'image' as const,
        })),
      ];
      return (
        // oxlint-disable-next-line jsx-a11y/aria-role -- `ChatMessage` takes who wrote the message, not an ARIA role.
        <ChatMessage role="user" text={user.text} mentions={user.mentions}>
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
    if (kind === 'steps') {
      return (
        <ChatMessage
          // oxlint-disable-next-line jsx-a11y/aria-role -- `ChatMessage` takes who wrote the message, not an ARIA role.
          role="agent"
          text={stepsText(
            (item() as Extract<ChatItem, { kind: 'steps' }>).steps,
          )}
        />
      );
    }
    if (kind === 'env')
      return (
        <EnvCard
          chat={chat}
          item={() => item() as Extract<ChatItem, { kind: 'env' }>}
        />
      );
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

  const conversation = () => (
    <>
      <ChatThread
        label={t('chat.label')}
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
          description={errorText(chat.loadError())}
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
