/**
 * A new chat with the Agent, started on the Desk, and the chats that changed
 * last. A chat goes on in the Agent. What is written stays while the window
 * has no room for it (`shown`); the instance is asked nothing then.
 */
import { Text, View, effect, locale, untracked } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import { t } from 'nsh/i18n';
import {
  Button,
  Each,
  EmptyState,
  Icon,
  IconArrowUpRight,
  IconButton,
  IconSettings,
  IconSparkles,
  If,
  List,
  ListItem,
  Section,
  Skeleton,
  Stack,
  onScreen,
} from '@hatch/ui';
import { IconPlugConnected } from './desk/icons';
import { ChatComposer, ComposerDrop } from './chat-composer';
import { ChatProblem } from './chat-parts';
import { chatName, chatStatus } from './chat-row';
import { clockTime, dayTitle } from './context';
import type { Ctx } from './context';
import { DeskModeContext } from './desk-mode';
import { ColorTile } from './desk/kit';
import type { SessionSummary } from '../core/types';
import { createNewChat } from './new-chat-state';
import { createRead } from './read';
import { ReadPart } from './ReadPart';

const SHOWN = 3;
/** How often they are read: they follow runs and other devices. */
const READ_MS = 15_000;

type Props = {
  ctx: Ctx;
  /** Whether there is room for it. */
  shown: () => boolean;
  /** Shows a chat in the Agent, or the list of all (`null`). */
  openChat: (id: string | null) => void;
  /** The chat the user opened or deleted last in the Agent. */
  taken: () => string | null;
};

export function QuickChat(props: Props) {
  const { ctx } = props;
  const { models } = ctx;
  const seen = onScreen();
  void models.load().catch(() => undefined);
  /** The instance answered that it has no model. */
  const noModels = () => models.catalog()?.models.length === 0;
  const chat = createNewChat(ctx, {
    onSending: () => undefined,
    async onStarted(id) {
      // Elsewhere by now: the chat waits in the list.
      if (untracked(() => seen() && !ctx.host.covered())) props.openChat(id);
    },
  });
  ctx.holdsUnsaved(chat.unsent);
  // The user goes on in the Agent with a chat whose first message did not
  // go: the next message from here starts another.
  effect(() => {
    const id = props.taken();
    if (id !== null) untracked(() => chat.forget(id));
  });
  const windows = DeskModeContext();
  return windows() ? (
    <QuickChatPanel {...props} chat={chat} noModels={noModels} />
  ) : (
    <Stack gap="lg" align="stretch">
      <Section title={t('desk.quickChat.title')}>
        <If
          when={noModels()}
          else={
            <ComposerDrop chat={chat} enabled={!chat.sending()}>
              <ChatProblem chat={chat} />
              {/* In line with the list under it, without its own margins. */}
              <View class="-mx-4">
                <ChatComposer
                  ctx={ctx}
                  chat={chat}
                  placeholder={t('newChat.placeholder')}
                />
              </View>
            </ComposerDrop>
          }
        >
          <EmptyState
            icon={IconSettings}
            title={t('newChat.noModelsTitle')}
            description={t('newChat.noModelsDescription')}
            action={{
              label: t('newChat.openSettings'),
              onPress: () => {
                ctx
                  .openUrl(`${ctx.instance.origin}/settings/providers`)
                  .catch((error) => chat.report(null, error));
              },
            }}
          />
        </If>
      </Section>
      <If when={props.shown()}>
        <RecentChats
          ctx={ctx}
          openChat={props.openChat}
          problem={chat.problem}
        />
      </If>
    </Stack>
  );
}

function RecentChats(
  props: Pick<Props, 'ctx' | 'openChat'> & {
    /** Why the message did not go. */
    problem: () => unknown;
  },
) {
  const { ctx } = props;
  const read = createRead(
    ctx,
    async (stop) => {
      // A model added elsewhere: nothing can be written before it is known.
      if (untracked(ctx.models.catalog)?.models.length === 0)
        void ctx.models.load().catch(() => undefined);
      return (await ctx.instance.listSessions({ limit: SHOWN }, stop)).sessions;
    },
    { every: () => READ_MS },
  );
  // The chat is there all the same, and may have the message after all.
  effect(() => {
    if (props.problem()) void untracked(read.follow);
  });
  return (
    <ReadPart
      title={t('desk.quickChat.recent')}
      read={read}
      failedTitle={t('agent.loadFailed')}
      actions={
        <Button
          kind="subtle"
          size="sm"
          label={t('desk.quickChat.all')}
          onPress={() => props.openChat(null)}
        />
      }
    >
      {(chats) => (
        <List
          items={chats()}
          getKey={(chat) => chat.id}
          empty={t('desk.quickChat.none')}
          renderItem={(chat) => (
            <ListItem
              title={chatName(chat())}
              description={`${dayTitle(chat().updatedAt)} · ${clockTime(chat().updatedAt)}`}
              status={chatStatus(chat())}
              onPress={() => props.openChat(chat().id)}
            />
          )}
        />
      )}
    </ReadPart>
  );
}

/** The same as a window beside the widgets, as the React UI has it: the
 * latest chats, what to do here, and the message. */
function QuickChatPanel(
  props: Props & {
    chat: ReturnType<typeof createNewChat>;
    noModels: () => boolean;
  },
) {
  const { ctx, chat } = props;
  /** What was read last: nothing is asked while it does not show. */
  let last: SessionSummary[] | null = null;
  const read = createRead(
    ctx,
    async (stop) => {
      if (last && !untracked(props.shown)) return last;
      if (untracked(ctx.models.catalog)?.models.length === 0)
        void ctx.models.load().catch(() => undefined);
      // oxlint-disable-next-line react/immutability -- NSH runs a component once; this is its state.
      last = (await ctx.instance.listSessions({ limit: SHOWN }, stop)).sessions;
      return last;
    },
    { every: () => (props.shown() ? READ_MS : Infinity) },
  );
  let shown = untracked(props.shown);
  effect(() => {
    const now = props.shown();
    if (now && !shown) void untracked(read.follow);
    shown = now;
  });
  effect(() => {
    if (chat.problem()) void untracked(read.follow);
  });
  const when = (value: string) =>
    new Intl.DateTimeFormat(locale(), {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(new Date(value));
  return (
    <View
      class="flex-1 self-stretch overflow-hidden rounded-(--radius-window) bg-card shadow-window"
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no section element; the role is its landmark.
      role="region"
      accessibilityLabel={t('web.quickChat.title')}
    >
      <View class="h-11.5 flex-row items-center gap-2.5 border-b border-hairline bg-muted pl-4 pr-2.5">
        <ColorTile icon={IconSparkles} color="primary" />
        <Text
          // oxlint-disable-next-line jsx-a11y/aria-role -- NSH's role for headings.
          role="header"
          accessibilityLevel={2}
          class="flex-1 text-body font-heading text-foreground"
        >
          {t('web.quickChat.title')}
        </Text>
        <IconButton
          icon={IconArrowUpRight}
          size="sm"
          label={t('web.quickChat.openWindow')}
          onPress={() => props.openChat(null)}
        />
      </View>
      <View class="gap-0.5 border-b border-hairline px-2.5 pb-2.5 pt-3.5">
        <View class="flex-row items-center justify-between px-3 pb-1.5">
          <Text class="text-eyebrow font-heading uppercase tracking-eyebrow text-muted-foreground">
            {t('web.quickChat.recent')}
          </Text>
          <BaseButton
            // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no link element; the role is its link.
            role="link"
            class="rounded-(--radius-xs) focus-visible:outline-2 focus-visible:outline-ring"
            onPress={() => props.openChat(null)}
          >
            <Text class="text-caption font-label text-primary-strong">
              {t('web.quickChat.allSessions')}
            </Text>
          </BaseButton>
        </View>
        <If
          when={read.value() !== null || read.failed() !== null}
          else={
            <View class="px-3 py-2">
              <Skeleton lines={3} />
            </View>
          }
        >
          <If when={(read.value() ?? []).length === 0}>
            <Text class="px-3 py-1.5 text-control-sm text-muted-foreground">
              {t('web.quickChat.noSessions')}
            </Text>
          </If>
          <Each of={read.value() ?? []} key={(entry) => entry.id}>
            {(entry) => (
              <BaseButton
                // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no link element; the role is its link.
                role="link"
                class="gap-0.5 rounded-(--radius-lg) px-3 py-2.5 hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                onPress={() => props.openChat(entry().id)}
              >
                <Text class="truncate text-body font-label text-foreground">
                  {entry().title
                    ? chatName(entry())
                    : t('web.quickChat.newChat')}
                </Text>
                <Text class="text-caption font-strong text-muted-foreground">
                  {when(entry().updatedAt)}
                </Text>
              </BaseButton>
            )}
          </Each>
        </If>
      </View>
      <View
        class="flex-1 items-center justify-center gap-2.5 px-8 py-5"
        style={{ minHeight: 0 }}
      >
        <View class="size-16 items-center justify-center rounded-(--radius-window) bg-muted">
          <Icon icon={IconSparkles} size="2xl" tone="accent" />
        </View>
        <Text
          // oxlint-disable-next-line jsx-a11y/aria-role -- NSH's role for headings.
          role="header"
          accessibilityLevel={3}
          class="mt-1.5 text-center text-section font-heading text-foreground"
        >
          {t('web.quickChat.promptTitle')}
        </Text>
        <Text class="max-w-75 text-center text-control-sm font-strong text-muted-foreground">
          {t('web.quickChat.promptBody')}
        </Text>
      </View>
      <If
        when={props.noModels()}
        else={
          <View class="grow-0">
            <ComposerDrop chat={chat} enabled={!chat.sending()}>
              <ChatProblem chat={chat} />
              <ChatComposer
                ctx={ctx}
                chat={chat}
                placeholder={t('web.quickChat.placeholder')}
              />
            </ComposerDrop>
          </View>
        }
      >
        <View class="mx-4 mb-4 items-center gap-2 rounded-(--radius-xl) border-2 border-dashed border-hairline p-4">
          <Icon icon={IconPlugConnected} size="lg" />
          <Text class="text-control-sm font-label text-foreground">
            {t('web.quickChat.connectProvider')}
          </Text>
          <Button
            size="sm"
            label={t('web.quickChat.goToSettings')}
            onPress={() => {
              ctx
                .openUrl(`${ctx.instance.origin}/settings/providers`)
                .catch((error) => chat.report(null, error));
            }}
          />
        </View>
      </If>
    </View>
  );
}
