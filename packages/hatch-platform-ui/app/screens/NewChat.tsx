/**
 * The page a new chat starts on: what the Agent does, some ideas and the
 * composer. An idea fills the message, for the user to change and send; the
 * chat is made when it is sent (`new-chat-state.ts`).
 */
import { Scroll, View, signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Each,
  EmptyState,
  Heading,
  IconBookmark,
  IconChartBar,
  IconListCheck,
  IconReceipt,
  IconSettings,
  If,
  List,
  ListItem,
  Section,
  Stack,
  Text,
} from '@hatch/ui';
import { ChatComposer, ComposerDrop } from './chat-composer';
import { ChatProblem } from './chat-parts';
import type { Ctx } from './context';
import type { NewChatState } from './new-chat-state';

const IDEAS = [
  { icon: IconListCheck, text: () => t('newChat.ideas.habits') },
  { icon: IconBookmark, text: () => t('newChat.ideas.bookmarks') },
  { icon: IconChartBar, text: () => t('newChat.ideas.workouts') },
  { icon: IconReceipt, text: () => t('newChat.ideas.expenses') },
];

export function NewChat(props: {
  ctx: Ctx;
  chat: NewChatState;
  /** Counts the times the user asked for a new chat: each puts the focus in
   * the message. 0: the page shows because no chat is open. */
  asked: () => number;
}) {
  const { ctx, chat } = props;
  const { models } = ctx;
  void models.load().catch(() => undefined);
  /** Counts the ideas picked: the user goes on in the message then too. */
  const picked = signal(0);
  /** The instance answered that it has no model. */
  const noModels = () => models.catalog()?.models.length === 0;
  return (
    <ComposerDrop
      chat={chat}
      enabled={!noModels() && !chat.seeding() && !chat.sending()}
    >
      <Scroll
        class="flex-1 self-stretch"
        contentClass="grow justify-center px-4 py-6"
        keyboardShouldPersistTaps="handled"
      >
        <View class="w-full max-w-3xl gap-6 self-center">
          <Stack gap="sm">
            <Heading level={2}>{t('newChat.title')}</Heading>
            <Text tone="muted">{t('newChat.lead')}</Text>
          </Stack>
          <If
            when={noModels()}
            else={
              <Section title={t('newChat.ideas.title')} gap="sm">
                <List>
                  <Each of={IDEAS}>
                    {(idea) => (
                      <ListItem
                        icon={idea().icon}
                        title={idea().text()}
                        disabled={chat.sending()}
                        onPress={() => {
                          chat.write(untracked(idea).text());
                          picked.set(picked() + 1);
                        }}
                      />
                    )}
                  </Each>
                </List>
              </Section>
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
        </View>
      </Scroll>
      <View class="self-stretch px-4">
        <View class="w-full max-w-3xl self-center">
          <ChatProblem chat={chat} />
        </View>
      </View>
      <If when={!noModels()}>
        {/* Made again each time it is to take the focus. */}
        <Each of={[props.asked() + picked()]} key={(times) => times}>
          {(times) => (
            <ChatComposer
              ctx={ctx}
              chat={chat}
              placeholder={t('newChat.placeholder')}
              // oxlint-disable-next-line jsx-a11y/no-autofocus -- the user asked for a page to write in
              autoFocus={untracked(times) > 0}
              disabled={chat.seeding()}
            />
          )}
        </Each>
      </If>
    </ComposerDrop>
  );
}
