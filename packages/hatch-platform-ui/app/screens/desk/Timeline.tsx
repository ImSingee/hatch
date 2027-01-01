/** Every notification in one stream, in a window on a desk: oldest at the
 * top, with what an edited one said before in a panel beside it. */
import { Scroll, Text, View, locale, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import { t } from 'nsh/i18n';
import {
  Avatar,
  Button,
  ChatThread,
  Each,
  Icon,
  IconAlertTriangle,
  IconArrowDown,
  IconArrowUp,
  IconBell,
  IconButton,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconX,
  If,
  Skeleton,
  Tooltip,
} from '@hatch/ui';
import { IconArrowBackUp, IconBellOff } from './icons';
import type { ChatThreadProps } from '@hatch/ui';
import { currentPane } from '@hatch/ui/surfaces';
import type { NotificationSummary } from '../../core/notifications';
import {
  hasInlineInputs,
  notificationHeadline,
} from '../../core/shared/content.gen';
import type { TimelineRow } from '../../core/shared/timeline.gen';
import type { Ctx } from '../context';
import { errorText } from '../context';
import {
  NotificationBody,
  asksInline,
  contentKey,
  kindName,
} from '../notification-parts';
import type { NotificationActions } from '../Notifications';
import { Empty } from './kit';
import { NotificationVersions } from './NotificationVersions';
import {
  AskedForm,
  NotificationUrl,
  VersionsButton,
  answeredText,
  asksFirst,
} from './notification-words';
import { Words, stampText } from './parts';

const FOCUS = 'focus-visible:outline-2 focus-visible:outline-ring';
/** The narrowest window that has the versions beside the stream. */
const BESIDE_FROM = 760;

type Row = TimelineRow<NotificationSummary>;
type Shown = Row | { kind: 'edge'; key: string };

/** What the stream works out, for either look of it. */
export type StreamView = {
  rows: () => readonly Row[];
  loading: () => boolean;
  /** Older ones are there. */
  hasEarlier: () => boolean;
  failed: () => unknown;
  reload: () => void;
  /** How many were unread as it opened, while a jump to them helps. */
  jumpCount: () => number;
  jumping: () => boolean;
  jump: () => void;
  unread: () => number;
  quietOpen: {
    (): ReadonlySet<string>;
    set: (next: ReadonlySet<string>) => void;
  };
  thread: Pick<
    ChatThreadProps<Row>,
    'onLoadOlder' | 'loadingOlder' | 'onViewable' | 'scrollTo'
  >;
};

export function Timeline(props: {
  ctx: Ctx;
  actions: NotificationActions;
  stream: StreamView;
  /** The one whose versions show beside the stream. */
  versionsOf: () => string | null;
  closeVersions: () => void;
  onSetUp: () => void;
}) {
  const { ctx, actions, stream } = props;
  const pane = currentPane();
  const beside = () => pane.width() > BESIDE_FROM;
  const open = () => {
    const id = props.versionsOf();
    return id
      ? (actions.state.items().find((item) => item.id === id) ?? null)
      : null;
  };
  const rows = (): Shown[] =>
    stream.rows().length > 0
      ? [{ kind: 'edge', key: 'edge' }, ...stream.rows()]
      : [];
  return (
    <View
      class="flex-1 flex-row self-stretch bg-surface-window"
      style={{ minHeight: 0 }}
    >
      <View class="min-w-0 flex-1 self-stretch" style={{ minHeight: 0 }}>
        <If
          when={rows().length > 0}
          else={
            <Scroll class="flex-1 self-stretch">
              <If
                when={!stream.loading() || stream.failed()}
                else={
                  <View class="p-7">
                    <Skeleton lines={4} />
                  </View>
                }
              >
                <If
                  when={stream.failed()}
                  else={
                    <Empty
                      icon={IconBell}
                      title={t('web.notifications.timeline.emptyTitle')}
                      text={t('web.notifications.timeline.emptyBody')}
                      actions={
                        <Button
                          label={t('web.notifications.timeline.setUp')}
                          onPress={props.onSetUp}
                        />
                      }
                    />
                  }
                >
                  <Empty
                    tone="danger"
                    icon={IconAlertTriangle}
                    title={t('notifications.loadFailed')}
                    text={errorText(stream.failed())}
                    actions={
                      <Button
                        label={t('web.common.tryAgain')}
                        onPress={stream.reload}
                      />
                    }
                  />
                </If>
              </If>
            </Scroll>
          }
        >
          <ChatThread<Shown>
            label={t('web.notifications.timeline.label')}
            items={rows()}
            getKey={(row) => row.key}
            rest="start"
            maxWidth={696}
            {...stream.thread}
            renderItem={(row) => (
              <Each of={[row().kind]}>
                {(kind) => (
                  <TimelineRowView
                    ctx={ctx}
                    kind={untracked(kind)}
                    row={row}
                    actions={actions}
                    stream={stream}
                    versionsOf={props.versionsOf}
                  />
                )}
              </Each>
            )}
          />
          <If when={stream.jumpCount() > 0}>
            <View class="absolute inset-x-0 top-3 items-center">
              <BaseButton
                class={`h-8.5 flex-row items-center gap-2 rounded-full border border-hairline bg-card px-4 shadow-window hover:bg-surface-hover ${FOCUS}`}
                disabled={stream.jumping()}
                onPress={stream.jump}
              >
                <Icon icon={IconArrowUp} size="sm" tone="accent" />
                <Text class="text-control-sm font-heading text-foreground">
                  {stream.jumpCount() === 1
                    ? t('web.notifications.timeline.unreadJump.one', {
                        count: 1,
                      })
                    : t('web.notifications.timeline.unreadJump.other', {
                        count: stream.jumpCount(),
                      })}
                </Text>
              </BaseButton>
            </View>
          </If>
        </If>
      </View>
      <If when={open()}>
        {(item) => (
          <View
            // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no section element; the role is its landmark.
            role="region"
            accessibilityLabel={t('web.notifications.versions.title')}
            class={
              beside()
                ? 'self-stretch border-l border-hairline bg-card'
                : 'absolute inset-0 z-10 bg-card'
            }
            style={
              beside() ? { width: Math.min(420, pane.width() * 0.42) } : {}
            }
          >
            <View class="flex-row items-start gap-2.5 border-b border-hairline pb-3 pl-5 pr-3.5 pt-4">
              <View class="min-w-0 flex-1 gap-0.5">
                <Words size="xs" tone="muted" strong>
                  {item().earlierVersions === 0
                    ? t('web.notifications.versions.count.one', { count: 1 })
                    : t('web.notifications.versions.count.other', {
                        count: item().earlierVersions + 1,
                      })}
                </Words>
                <Text
                  // oxlint-disable-next-line jsx-a11y/aria-role -- NSH's role for headings.
                  role="header"
                  accessibilityLevel={2}
                  class="text-subsection font-heading text-foreground"
                >
                  {notificationHeadline(item())}
                </Text>
                <Words size="xs" tone="muted">
                  {item().sourceName}
                </Words>
              </View>
              <IconButton
                icon={IconX}
                label={t('web.notifications.versions.close')}
                onPress={props.closeVersions}
              />
            </View>
            <Scroll class="flex-1 self-stretch" contentClass="px-5 pb-7 pt-4">
              <Each of={[item().id]} key={(id) => id}>
                {(id) => (
                  <NotificationVersions
                    ctx={ctx}
                    id={untracked(id)}
                    actions={actions}
                  />
                )}
              </Each>
            </Scroll>
          </View>
        )}
      </If>
    </View>
  );
}

const clock = (iso: string) => stampText(iso).slice(11);

function Time(props: { at: string }) {
  return (
    <Tooltip label={stampText(props.at, true)}>
      <Words size="xs" tone="muted">
        {clock(props.at)}
      </Words>
    </Tooltip>
  );
}

function dayName(iso: string): string {
  const date = new Date(iso);
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === now.toDateString())
    return t('web.notifications.timeline.today');
  if (date.toDateString() === yesterday.toDateString())
    return t('web.notifications.timeline.yesterday');
  return new Intl.DateTimeFormat(locale(), {
    month: 'short',
    day: 'numeric',
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  }).format(date);
}

function TimelineRowView(props: {
  ctx: Ctx;
  kind: Shown['kind'];
  row: () => Shown;
  actions: NotificationActions;
  stream: StreamView;
  versionsOf: () => string | null;
}) {
  const { row, actions, stream } = props;
  /** The row while it is of this kind. */
  const as = <K extends Shown['kind']>(kind: K) => {
    const shown = row();
    return shown.kind === kind
      ? (shown as Extract<Shown, { kind: K }>)
      : undefined;
  };
  switch (props.kind) {
    case 'edge':
      return (
        <Text class="text-center text-caption font-strong text-muted-foreground">
          {stream.hasEarlier()
            ? t('web.notifications.timeline.loadingOlder')
            : t('web.notifications.timeline.start')}
        </Text>
      );
    case 'day':
      return (
        <Divided>
          <Text class="text-eyebrow font-heading tracking-eyebrow text-muted-foreground">
            {dayName(as('day')?.date ?? '')}
          </Text>
        </Divided>
      );
    case 'unread':
      return (
        <Divided accent>
          <Text class="text-eyebrow font-heading tracking-eyebrow text-primary-strong">
            {stream.unread() === 1
              ? t('web.notifications.timeline.unreadDivider.one', { count: 1 })
              : t('web.notifications.timeline.unreadDivider.other', {
                  count: stream.unread(),
                })}
          </Text>
        </Divided>
      );
    case 'moved':
      return (
        <View class="flex-row items-center gap-1.5 pl-9">
          <Icon icon={IconArrowDown} size="xs" tone="muted" />
          <Words size="xs" tone="muted">
            {(() => {
              const names = as('moved')?.sourceNames ?? [];
              return names.length === 1
                ? t('web.notifications.timeline.moved', { source: names[0] })
                : t('web.notifications.timeline.movedMany.other', {
                    count: names.length,
                  });
            })()}
          </Words>
        </View>
      );
    case 'recalled':
      return (
        <If when={as('recalled')?.item}>
          {(item) => (
            <BaseButton
              class={`ml-7 min-h-9 flex-row items-center gap-2 self-stretch rounded-(--radius-md) px-2 hover:bg-surface-hover selected:bg-primary-tint ${FOCUS}`}
              selected={props.versionsOf() === item().id}
              onPress={() => actions.history(untracked(item).id)}
            >
              <Icon icon={IconArrowBackUp} size="sm" tone="muted" />
              <Text class="min-w-0 flex-1 truncate text-control-sm text-muted-foreground">
                {t('web.notifications.timeline.recalled', {
                  source: item().sourceName,
                  title: notificationHeadline(item()),
                })}
              </Text>
              <Text class="text-control-sm font-heading text-primary-strong">
                {t('web.notifications.versions.openRecalled')}
              </Text>
              <View class="self-center">
                <Time at={item().activityAt} />
              </View>
            </BaseButton>
          )}
        </If>
      );
    case 'quiet':
      return (
        <QuietGroup
          items={() => as('quiet')?.items ?? []}
          rowKey={untracked(row).key}
          actions={actions}
          open={stream.quietOpen}
        />
      );
    default:
      return (
        <Each of={as('item') ? [as('item')!.item] : []} key={contentKey}>
          {(item) => (
            <Entry
              ctx={props.ctx}
              item={untracked(item)}
              actions={actions}
              versionsOf={props.versionsOf}
            />
          )}
        </Each>
      );
  }
}

function Divided(props: { accent?: boolean; children: JSX.Element }) {
  const line = () =>
    `h-px flex-1 ${props.accent ? 'bg-primary' : 'bg-hairline'}`;
  return (
    <View class="flex-row items-center gap-3 self-stretch">
      <View class={line()} />
      {props.children}
      <View class={line()} />
    </View>
  );
}

/** A person's picture, or the App's or the channel's tile. */
function SourceTile(props: { item: NotificationSummary }) {
  const { item } = props;
  return (
    <Avatar
      name={item.sourceName || '?'}
      shape={item.sourceType === 'user' ? 'circle' : 'tile'}
      colorKey={item.sourceId ?? item.sourceName}
      size="sm"
    />
  );
}

function Entry(props: {
  ctx: Ctx;
  item: NotificationSummary;
  actions: NotificationActions;
  versionsOf: () => string | null;
}) {
  const { item, actions } = props;
  const text = item.format === 'text';
  /** What a person says is a bubble, anything else a card. */
  const bubble = text && item.sourceType === 'user' && !item.reply && !item.url;
  const inline = asksInline(item.content, item.reply);
  const open = Boolean(item.reply && !item.response && !item.recalledAt);
  const draft = open ? actions.draft(item) : undefined;
  const kind = kindName(item);
  return (
    <View
      class="flex-row items-start gap-2.5 self-stretch"
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no article element; the role is its group.
      role="group"
      accessibilityLabel={`${item.sourceName}: ${notificationHeadline(item)}`}
    >
      <SourceTile item={item} />
      <View class="min-w-0 flex-1 gap-1.5">
        <View class="flex-row items-baseline gap-2">
          <Text class="min-w-0 shrink truncate text-control-sm font-label text-foreground">
            {kind === item.sourceName
              ? item.sourceName
              : `${item.sourceName} · ${kind}`}
          </Text>
          <Time at={item.activityAt} />
        </View>
        <View
          class={
            bubble
              ? 'gap-1 self-start rounded-(--radius-xl) rounded-tl-(--radius-xs) bg-surface-sunken px-3.5 py-2.5'
              : 'gap-2 self-stretch rounded-(--radius-xl) border border-hairline bg-card px-4 py-3.5'
          }
        >
          <NotificationBody
            shown={item}
            answer={item.response}
            editedAt={item.editedAt}
            onSubmit={
              open && inline
                ? asksFirst(
                    item.reply,
                    actions.submit(item.id, item.replyRound),
                  )
                : undefined
            }
            draft={inline ? draft : undefined}
            onLinkPress={actions.openLink}
            selectable
            bare
          />
          {item.url ? (
            <NotificationUrl url={item.url} open={actions.openLink} />
          ) : null}
          {item.reply && item.response ? (
            <View class="flex-row items-center gap-1.5">
              <Icon icon={IconCheck} size="sm" tone="success" />
              <Words size="sm">
                {answeredText(item.reply, item.response, props.ctx.user.id)}
              </Words>
            </View>
          ) : item.reply && item.recalledAt ? (
            <Words size="sm" tone="muted">
              {t('web.notifications.reply.recalled')}
            </Words>
          ) : open && !(item.content && hasInlineInputs(item.content)) ? (
            <AskedForm item={item} actions={actions} draft={draft} />
          ) : null}
          {item.earlierVersions > 0 ? (
            <VersionsButton
              count={item.earlierVersions}
              open={props.versionsOf() === item.id}
              onPress={() => actions.history(item.id)}
            />
          ) : null}
        </View>
      </View>
    </View>
  );
}

/** Low priority ones in one line that opens. */
function QuietGroup(props: {
  items: () => readonly NotificationSummary[];
  rowKey: string;
  actions: NotificationActions;
  open: StreamView['quietOpen'];
}) {
  const { items } = props;
  const open = () => props.open().has(props.rowKey);
  const toggle = () => {
    const next = new Set(untracked(props.open));
    if (!next.delete(props.rowKey)) next.add(props.rowKey);
    props.open.set(next);
  };
  return (
    <View class="flex-row items-start gap-2.5 self-stretch">
      <View class="size-6.5 items-center justify-center rounded-(--radius-sm) bg-surface-sunken">
        <Icon icon={IconBellOff} size="sm" tone="muted" />
      </View>
      <View class="min-w-0 flex-1 overflow-hidden rounded-(--radius-lg) border border-hairline bg-card">
        <BaseButton
          class={`min-h-10 flex-row items-center gap-2.5 px-3.5 hover:bg-surface-hover ${FOCUS}`}
          accessibilityState={{ expanded: open() }}
          onPress={toggle}
        >
          <Text class="min-w-0 flex-1 text-control-sm font-label text-neutral-strong">
            {items().length === 1
              ? t('web.notifications.timeline.quiet.one', { count: 1 })
              : t('web.notifications.timeline.quiet.other', {
                  count: items().length,
                })}
          </Text>
          <Time at={items().at(-1)?.activityAt ?? ''} />
          <Icon
            icon={open() ? IconChevronDown : IconChevronRight}
            size="sm"
            tone="muted"
          />
        </BaseButton>
        <If when={open()}>
          <Each of={items()} key={(item) => item.id}>
            {(item) => (
              <BaseButton
                // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no link element; the role is its link.
                role="link"
                class={`min-h-10 flex-row items-center gap-2.5 border-t border-hairline px-3.5 hover:bg-surface-hover ${FOCUS}`}
                onPress={() => props.actions.open(untracked(item).id)}
              >
                <Text class="text-control-sm font-label text-foreground">
                  {item().sourceName}
                </Text>
                <Text class="min-w-0 flex-1 truncate text-control-sm text-foreground">
                  {notificationHeadline(item())}
                </Text>
                <Time at={item().activityAt} />
                <Icon icon={IconChevronRight} size="sm" tone="muted" />
              </BaseButton>
            )}
          </Each>
        </If>
      </View>
    </View>
  );
}
