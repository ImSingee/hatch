/**
 * A new chat with the Agent, started on the Desk, and the chats that changed
 * last. A chat goes on in the Agent. What is written stays while the window
 * has no room for it (`shown`); the instance is asked nothing then.
 */
import { View, effect, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Button,
  EmptyState,
  IconSettings,
  If,
  List,
  ListItem,
  Section,
  Stack,
  onScreen,
} from '@hatch/ui';
import { ChatComposer, ComposerDrop } from './chat-composer';
import { ChatProblem } from './chat-parts';
import { chatName, chatStatus } from './chat-row';
import { clockTime, dayTitle } from './context';
import type { Ctx } from './context';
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
  return (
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
            compact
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
