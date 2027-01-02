/**
 * A chat: the thread of messages, the Agent's live reply, its question
 * and its request for environment values, the replay of a failed turn,
 * the messages waiting while it works, and the composer with attachments,
 * mentions of Apps, the model and how long it thinks. It fills its pane (`ListDetailPage`'s
 * `detailScroll={false}`).
 */
import { Image, View, effect, signal, untracked } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import { t } from 'nsh/i18n';
import {
  AskCard,
  AttachmentStrip,
  Avatar,
  Button,
  ChatMessage,
  ChatThread,
  Each,
  EmptyState,
  IconAlertTriangle,
  IconDownload,
  IconMessages,
  If,
  List,
  ListItem,
  Row,
  Stack,
  Text,
} from '@hatch/ui';
import type { Attachment } from '@hatch/ui';
import { markdownAsCopied, deskPhone } from '@hatch/ui/surfaces';
import type { AppTarget } from '../core/apps';
import type { ChatItem, NoticeKind } from '../core/transcript';
import type { WorkItem } from '../core/work';
import { ChatComposer, ComposerDrop } from './chat-composer';
import type { ChatState } from './chat-state';
import { ChatTexts } from './chat-text';
import type { Ctx } from './context';
import { chatErrorText, randomId } from './context';
import { openableLink } from '../core/links';
import { ChatProblem, EnvCard, PendingTray, RetryRow } from './chat-parts';
import { CHAT_COLUMN } from './chat-composer';
import { ChatSteps, ChatWork, stepLine, workText } from './chat-steps';
import { DeskModeContext } from './desk-mode';
import {
  ChatHead,
  DeployedApps,
  ReplyNotice,
  WaitingMessages,
} from './desk/chat';

function noticeText(notice: NoticeKind, detail: string | null): string {
  switch (notice) {
    case 'failed':
      return detail ? t('chat.failedWith', { detail }) : t('chat.failed');
    case 'cut_short':
      return t('chat.cutShort');
    case 'ended_before_tools':
      return t('chat.endedBeforeTools');
    case 'ended_early':
      return t('chat.endedEarly');
    case 'reconnecting':
      return t('chat.reconnecting');
  }
}

const isFailure = (item: ChatItem | undefined) =>
  item?.kind === 'notice' && item.notice === 'failed';

/** The view of a chat whose state (`createChat`) its owner keeps, so the
 * view can be built again without losing a draft or the followed run. */
export function Chat(props: {
  ctx: Ctx;
  chat: ChatState;
  openApp: (target: AppTarget) => void;
}) {
  const { chat } = props;
  const desk = DeskModeContext();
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
  const { mentionApps } = props.ctx;
  // The Apps the chat built show by name and icon, from the same list. One
  // that is not on it is asked for once.
  const asked = new Set<string>();
  effect(() => {
    const built = [
      ...(chat.detail()?.appIds ?? []),
      ...chat
        .items()
        .flatMap((item) => (item.kind === 'deployed' ? item.apps : [])),
    ];
    const known = mentionApps.apps();
    const missing = built.filter(
      (id) =>
        !asked.has(id) &&
        !known?.some((app) => app.id === id || app.slug === id),
    );
    for (const id of missing) asked.add(id);
    if (missing.length > 0) untracked(() => void mentionApps.load());
  });

  /** The rows: a window on a desk names the Apps of the chat in its head, and
   * offers the replay in the notice of the turn that failed. */
  const rowsShown = () => {
    const all = chat.items();
    return desk()
      ? all.filter(
          (item, index) =>
            item.kind !== 'app' &&
            !(item.kind === 'retry' && isFailure(all[index - 1])),
        )
      : all.filter((item) => item.kind !== 'deployed');
  };
  const retryUnder = (key: string) => {
    const all = chat.items();
    const next = all[all.findIndex((item) => item.key === key) + 1];
    return next?.kind === 'retry' ? next.retry : null;
  };

  const renderRow = (item: () => ChatItem) => {
    // A row keeps its kind; the props read `item()` as a reply streams. A
    // browser tracks what is read here: it would make the row again with
    // each change, and the focus in it would be lost.
    const { kind } = untracked(item);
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
        <ChatMessage
          // oxlint-disable-next-line jsx-a11y/aria-role -- `ChatMessage` takes who wrote the message, not an ARIA role.
          role="user"
          text={user.text}
          mentions={user.mentions}
          fold={{
            inside: desk(),
            open: chat.openMessages().has(user.choice),
            onToggle: () => chat.toggleMessage(user.choice),
            labels: {
              open: t('chat.expandMessage'),
              close: t('chat.collapseMessage'),
            },
          }}
        >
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
    if (kind === 'work')
      return <ChatWork chat={chat} item={() => item() as WorkItem} />;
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
          {(app) =>
            deskPhone ? (
              <BaseButton
                class="flex-row items-center gap-3 self-stretch rounded-(--radius-xl) bg-card px-3 py-3 shadow-card active:bg-muted"
                onPress={() =>
                  props.openApp({ appId, slug: app().slug, route: '' })
                }
              >
                <Avatar
                  name={app().name}
                  src={
                    (app().iconPath &&
                      mentionApps.icons()[app().iconPath ?? '']) ||
                    undefined
                  }
                  colorKey={app().id}
                  shape="tile"
                  size="lg"
                  decorative
                />
                <Stack gap="none" grow>
                  <Text weight="strong">{app().name}</Text>
                  <Text size="sm" tone="muted">
                    {t('chat.workedOnHere')}
                  </Text>
                </Stack>
                <View class="pr-1.5">
                  <Text tone="accent" weight="strong">
                    {t('apps.open')}
                  </Text>
                </View>
              </BaseButton>
            ) : (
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
            )
          }
        </Each>
      );
    }
    if (kind === 'deployed')
      return (
        <DeployedApps
          ctx={props.ctx}
          apps={(item() as Extract<ChatItem, { kind: 'deployed' }>).apps}
          openApp={props.openApp}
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
      const plain = () => (
        <Text tone="muted">{noticeText(notice().notice, notice().detail)}</Text>
      );
      const why = untracked(() => notice().notice);
      return why === 'reconnecting' ? (
        plain()
      ) : (
        <If when={desk()} else={plain()}>
          <ReplyNotice
            chat={chat}
            notice={why}
            detail={notice().detail}
            retry={retryUnder(notice().key)}
          />
        </If>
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
      <If when={desk()}>
        <ChatHead ctx={props.ctx} chat={chat} openApp={props.openApp} />
      </If>
      {ChatText ? (
        <ChatTexts
          chat={chat}
          rows={rows}
          Host={ChatText}
          words={{
            reply: markdownAsCopied,
            step: stepLine,
            work: workText,
            notice: ({ notice, detail }) => noticeText(notice, detail),
            app: appName,
          }}
          onReveal={(key) => reveal.set({ key, animated: false })}
        />
      ) : null}
      <ChatThread
        label={t('chat.label')}
        scrollTo={reveal()}
        items={rowsShown()}
        rest={desk() ? 'start' : 'end'}
        maxWidth={desk() ? CHAT_COLUMN + 32 : undefined}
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
        <View
          class="w-full max-w-3xl gap-2 self-center"
          style={{ maxWidth: desk() ? CHAT_COLUMN : undefined }}
        >
          <If when={!desk()}>
            <PendingTray ctx={props.ctx} chat={chat} />
          </If>
          <ChatProblem chat={chat} />
          {/* Last, as it joins the composer. */}
          <If when={desk()}>
            <WaitingMessages ctx={props.ctx} chat={chat} />
          </If>
        </View>
      </View>
      <ChatComposer
        ctx={props.ctx}
        chat={chat}
        placeholder={
          chat.busy() ? t('chat.placeholderRunning') : t('chat.placeholder')
        }
        disabled={chat.detail() === null}
        // A retry that starts counts, as it does for where a message goes.
        running={chat.busy()}
        onStop={() => {
          chat.stop().catch((error) => chat.report(null, error));
        }}
      />
      {/* Clear of the handle the Dock leaves at the window's bottom. */}
      <If when={desk()}>
        <View class="h-2" />
      </If>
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
      <ComposerDrop chat={chat} enabled={chat.detail() !== null}>
        {conversation()}
      </ComposerDrop>
    </If>
  );
}
