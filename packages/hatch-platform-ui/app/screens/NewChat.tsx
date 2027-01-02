/**
 * The page a new chat starts on: what the Agent does, some ideas and the
 * composer. An idea fills the message, for the user to change and send; the
 * chat is made when it is sent (`new-chat-state.ts`).
 */
import { Scroll, Text as BaseText, View, signal, untracked } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import { t } from 'nsh/i18n';
import {
  Button,
  Each,
  EmptyState,
  Heading,
  IconSettings,
  If,
  List,
  ListItem,
  Section,
  Stack,
  Text,
} from '@hatch/ui';
import { Glyph, deskPhone } from '@hatch/ui/surfaces';
import { IconPlugConnected } from './desk/icons';
import { ChatComposer, ComposerDrop } from './chat-composer';
import { ChatProblem } from './chat-parts';
import type { Ctx } from './context';
import { ColorTile, Empty, Group } from './desk/kit';
import { OnDesk } from './OnDesk';
import { IDEAS } from './ideas';
import type { NewChatState } from './new-chat-state';

/** The example Apps' colours, in the order of `IDEAS`. */
const IDEA_COLORS = ['green', 'blue', 'orange', 'violet'] as const;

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
  const toSettings = () => {
    ctx
      .openUrl(`${ctx.instance.origin}/settings/providers`)
      .catch((error) => chat.report(null, error));
  };
  /** A window on a desk has the message under the words, and the examples
   * under that. */
  const onDesk = () => (
    <ComposerDrop
      chat={chat}
      enabled={!noModels() && !chat.seeding() && !chat.sending()}
    >
      <Scroll
        class="flex-1 self-stretch"
        contentClass="px-10 py-10"
        keyboardShouldPersistTaps="handled"
      >
        <View class="w-full max-w-185 gap-5.5 self-center">
          <View>
            <BaseText
              // oxlint-disable-next-line jsx-a11y/aria-role -- NSH's role for headings.
              role="header"
              accessibilityLevel={2}
              class="text-display font-heading text-foreground"
            >
              {t('web.agent.newChat.title')}
            </BaseText>
            <BaseText class="text-body text-muted-foreground">
              {t('web.agent.newChat.lead')}
            </BaseText>
          </View>
          <If
            when={noModels()}
            else={
              <>
                <View class="-mx-4">
                  <View class="px-4">
                    <ChatProblem chat={chat} />
                  </View>
                  <Each of={[props.asked() + picked()]} key={(times) => times}>
                    {() => (
                      <ChatComposer
                        ctx={ctx}
                        chat={chat}
                        placeholder={t('web.agent.newChat.placeholder')}
                        // oxlint-disable-next-line jsx-a11y/no-autofocus -- a page to write in
                        autoFocus
                        disabled={chat.seeding()}
                      />
                    )}
                  </Each>
                </View>
                <Group title={t('web.agent.newChat.examples')}>
                  <View class="flex-row flex-wrap gap-2.5">
                    <Each of={IDEAS}>
                      {(idea, index) => (
                        <BaseButton
                          class="min-w-0 flex-1 flex-row items-center gap-3 rounded-(--radius-lg) border border-hairline bg-muted px-3.5 py-3 hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-ring"
                          style={{ flexBasis: 300 }}
                          disabled={chat.sending()}
                          onPress={() => {
                            chat.write(untracked(idea).text());
                            picked.set(untracked(picked) + 1);
                          }}
                        >
                          <ColorTile
                            size={34}
                            icon={idea().icon}
                            color={IDEA_COLORS[index() % IDEA_COLORS.length]}
                          />
                          <BaseText class="min-w-0 flex-1 text-body font-label text-foreground">
                            {idea().text()}
                          </BaseText>
                        </BaseButton>
                      )}
                    </Each>
                  </View>
                </Group>
              </>
            }
          >
            <Empty
              variant="dashed"
              icon={IconPlugConnected}
              title={t('web.agent.newChat.noProvider.title')}
              text={t('web.agent.newChat.noProvider.body')}
              actions={
                <Button
                  kind="primary"
                  icon={IconPlugConnected}
                  label={t('web.agent.newChat.noProvider.action')}
                  onPress={toSettings}
                />
              }
            />
          </If>
        </View>
      </Scroll>
    </ComposerDrop>
  );
  const plain = () => (
    <ComposerDrop
      chat={chat}
      enabled={!noModels() && !chat.seeding() && !chat.sending()}
    >
      <Scroll
        class="flex-1 self-stretch"
        contentClass={`grow px-4 ${deskPhone ? 'pt-9 pb-6' : 'justify-center py-6'}`}
        keyboardShouldPersistTaps="handled"
      >
        <View class="w-full max-w-3xl gap-6 self-center">
          <Stack gap={deskPhone ? 'md' : 'sm'}>
            <Heading level={deskPhone ? 1 : 2}>
              {deskPhone ? t('agent.start.title') : t('newChat.title')}
            </Heading>
            <Text tone="muted">
              {deskPhone ? t('agent.start.lead') : t('newChat.lead')}
            </Text>
          </Stack>
          <If
            when={noModels()}
            else={
              deskPhone ? (
                <View class="gap-2">
                  <Each of={IDEAS}>
                    {(idea) => (
                      <BaseButton
                        class="min-h-11 flex-row items-center gap-3 rounded-(--radius-lg) bg-card px-4 py-2.5 active:bg-muted"
                        disabled={chat.sending()}
                        onPress={() => {
                          chat.write(untracked(idea).text());
                          picked.set(picked() + 1);
                        }}
                      >
                        <Glyph
                          icon={idea().icon}
                          size="sm"
                          color="primary-strong"
                        />
                        <BaseText class="min-w-0 flex-1 text-control font-strong text-foreground">
                          {idea().text()}
                        </BaseText>
                      </BaseButton>
                    )}
                  </Each>
                </View>
              ) : (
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
              )
            }
          >
            <EmptyState
              icon={IconSettings}
              title={t('newChat.noModelsTitle')}
              description={t('newChat.noModelsDescription')}
              action={{
                label: t('newChat.openSettings'),
                onPress: toSettings,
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
  return <OnDesk desk={onDesk} else={plain} />;
}
