/** The Agent in a window on a desk: the chats beside the one that shows, or
 * the page a new one starts on. */
import {
  Scroll,
  Text,
  View,
  cleanup,
  effect,
  platform,
  signal,
  untracked,
} from 'nsh';
import type { JSX } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import { t } from 'nsh/i18n';
import {
  Each,
  Icon,
  IconButton,
  IconDots,
  IconMessages,
  IconPencil,
  IconPlus,
  IconSearch,
  IconSparkles,
  IconTrash,
  If,
  Skeleton,
  TextField,
} from '@hatch/ui';
import {
  Glyph,
  PaneLayout,
  TriggerMenu,
  currentPane,
} from '@hatch/ui/surfaces';
import type { SessionSummary } from '../../core/types';
import { chatName } from '../chat-row';
import { dayTitle, errorText } from '../context';
import { Empty } from './kit';
import { Words } from './parts';
import { claimWindow } from './windows';

const RAIL_WIDTH = 272;
/** The narrowest window that has the chats beside the one open. */
const RAIL_FROM = 739;
const FOCUS = 'focus-visible:outline-2 focus-visible:outline-ring';

type Chats = {
  /** Newest first. */
  all: () => readonly SessionSummary[];
  loading: () => boolean;
  failed: () => unknown;
  /** The one open; `null` on the page a new one starts on. */
  open: () => SessionSummary | null;
  /** A link's chat is being looked for. */
  seeking: () => boolean;
  select: (id: string) => void;
  create: () => void;
  rename: (chat: SessionSummary) => void;
  remove: (chat: SessionSummary) => void;
  /** Changes as the day does. */
  today: () => unknown;
};

type DayGroup = { day: string; chats: SessionSummary[] };

export function AgentWindow(props: {
  chats: Chats;
  chat: () => JSX.Element;
  start: () => JSX.Element;
  /** Whether the list of chats covers the one open. */
  onCovered: (covered: boolean) => void;
}) {
  const { chats } = props;
  const pane = currentPane();
  const beside = () => pane.width() >= RAIL_FROM;
  /** In a narrow window the chats cover the one open. */
  const listed = signal(false);
  effect(() => props.onCovered(!beside() && listed()));
  cleanup(() => props.onCovered(false));
  claimWindow(() => {
    const open = chats.open();
    return {
      title: t('web.nav.agent'),
      tab: open ? chatName(open) : t('web.nav.agent'),
      icon: { kind: 'page', icon: IconSparkles, color: 'primary' },
      maxWidth: 1360,
    };
  });
  const list = () => (
    <ChatList
      chats={chats}
      onPicked={() => {
        listed.set(false);
      }}
    />
  );
  return (
    <View
      class={`flex-1 self-stretch ${beside() ? 'flex-row' : ''}`}
      style={{ minHeight: 0 }}
    >
      <If
        when={beside()}
        else={
          <View class="flex-row items-center gap-2.5 self-stretch border-b border-hairline bg-muted px-3 py-2">
            <IconButton
              icon={IconMessages}
              label={t('web.agent.layout.openChats')}
              selected={listed()}
              onPress={() => listed.set(!untracked(listed))}
            />
            <Text class="truncate text-control-sm font-heading text-foreground">
              {chats.open()
                ? t('web.agent.chat.fallbackTitle')
                : t('web.agent.sessions.new')}
            </Text>
          </View>
        }
      >
        <View
          class="self-stretch border-r border-hairline bg-muted"
          style={{ width: RAIL_WIDTH }}
        >
          {untracked(list)}
        </View>
      </If>
      <View
        class="min-w-0 flex-1 self-stretch bg-card"
        style={{ minHeight: 0 }}
      >
        <If when={!beside() && listed()}>
          <View class="absolute inset-0 z-10 bg-muted">{untracked(list)}</View>
        </If>
        <PaneLayout
          width={() => pane.width() - (beside() ? RAIL_WIDTH : 0)}
          fold={() => null}
          corner
        >
          <If
            when={!chats.seeking()}
            else={
              <View class="p-6">
                <Skeleton lines={4} />
              </View>
            }
          >
            <If when={chats.open() !== null} else={props.start()}>
              {props.chat()}
            </If>
          </If>
        </PaneLayout>
      </View>
    </View>
  );
}

function ChatList(props: { chats: Chats; onPicked: () => void }) {
  const { chats } = props;
  const query = signal('');
  const needle = () => query().trim().toLowerCase();
  const groups = (): DayGroup[] => {
    chats.today();
    const words = needle();
    const days: DayGroup[] = [];
    for (const chat of chats.all()) {
      if (words && !chatName(chat).toLowerCase().includes(words)) continue;
      const day = dayTitle(chat.updatedAt);
      const last = days.at(-1);
      if (last?.day === day) last.chats.push(chat);
      else days.push({ day, chats: [chat] });
    }
    return days;
  };
  return (
    <>
      <View class="flex-row items-center gap-2 self-stretch px-3 pb-2 pt-3.5">
        <View class="min-w-0 flex-1">
          <TextField
            kind="search"
            icon={IconSearch}
            label={t('web.agent.sessions.search')}
            labelHidden
            placeholder={t('web.agent.sessions.search')}
            value={query()}
            onChange={(value) => query.set(value)}
          />
        </View>
        <BaseButton
          class={`size-9 items-center justify-center rounded-(--radius-md) bg-primary hover:bg-primary-pressed ${FOCUS}`}
          accessibilityLabel={t('web.agent.sessions.new')}
          onPress={() => {
            chats.create();
            props.onPicked();
          }}
        >
          <Glyph icon={IconPlus} size="sm" color="primary-foreground" />
        </BaseButton>
      </View>
      <Scroll class="flex-1 self-stretch" contentClass="px-2.5 pb-3.5">
        <If
          when={groups().length > 0}
          else={
            <View class="p-3">
              {chats.failed() ? (
                <Empty
                  tone="danger"
                  title={t('agent.loadFailed')}
                  text={errorText(chats.failed())}
                />
              ) : chats.loading() ? (
                <Skeleton lines={3} />
              ) : (
                <Words size="sm" tone="muted">
                  {needle()
                    ? t('web.agent.sessions.noMatch', { query: query().trim() })
                    : t('web.agent.sessions.empty')}
                </Words>
              )}
            </View>
          }
        >
          <Each of={groups()} key={(group) => group.day}>
            {(group) => (
              <View class="pb-3">
                <Text
                  // oxlint-disable-next-line jsx-a11y/aria-role -- NSH's role for headings.
                  role="header"
                  accessibilityLevel={2}
                  class="px-3 pb-1 pt-3 text-eyebrow font-heading uppercase tracking-eyebrow text-muted-foreground"
                >
                  {group().day}
                </Text>
                <View class="gap-0.5">
                  <Each of={group().chats} key={(chat) => chat.id}>
                    {(chat) => (
                      <ChatRow
                        chat={chat()}
                        current={chats.open()?.id === chat().id}
                        open={() => {
                          chats.select(untracked(chat).id);
                          props.onPicked();
                        }}
                        rename={() => chats.rename(untracked(chat))}
                        remove={() => chats.remove(untracked(chat))}
                      />
                    )}
                  </Each>
                </View>
              </View>
            )}
          </Each>
        </If>
      </Scroll>
    </>
  );
}

function ChatRow(props: {
  chat: SessionSummary;
  current: boolean;
  open: () => void;
  rename: () => void;
  remove: () => void;
}) {
  const menuOpen = signal(false);
  return (
    <View
      class={`group min-h-9.5 flex-row items-center rounded-(--radius-md) pr-1 ${props.current ? 'bg-card shadow-card' : 'hover:bg-surface-hover'}`}
    >
      <BaseButton
        class={`min-w-0 flex-1 self-stretch justify-center rounded-(--radius-md) pl-3 ${FOCUS}`}
        selected={props.current}
        onPress={props.open}
      >
        <Text
          class={`truncate text-control-sm text-foreground ${props.current ? 'font-heading' : 'font-strong'}`}
        >
          {chatName(props.chat)}
        </Text>
      </BaseButton>
      <View
        class={
          menuOpen() || !platform.desktop
            ? ''
            : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100'
        }
      >
        <TriggerMenu
          onOpenChange={(open) => menuOpen.set(open)}
          trigger={
            <View
              class={`size-7 items-center justify-center rounded-(--radius-sm) hover:bg-surface-pressed ${FOCUS}`}
              accessibilityLabel={t('web.agent.sessions.options')}
            >
              <Icon icon={IconDots} size="sm" tone="muted" />
            </View>
          }
          items={[
            {
              label: t('web.common.rename'),
              icon: IconPencil,
              onSelect: props.rename,
            },
            {
              label: t('web.common.delete'),
              icon: IconTrash,
              destructive: true,
              onSelect: props.remove,
            },
          ]}
        />
      </View>
    </View>
  );
}
