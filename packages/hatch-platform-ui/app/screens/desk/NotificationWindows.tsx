/** Notifications in windows on a desk: the timeline, and the delivery log
 * with the one open beside the list. */
import { Scroll, Text, View, cleanup, signal, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import { t } from 'nsh/i18n';
import {
  Button,
  Each,
  Icon,
  IconAlertTriangle,
  IconBell,
  IconButton,
  IconCopy,
  IconDotsVertical,
  IconMessages,
  IconRefresh,
  IconSettings,
  IconTrash,
  If,
  Select,
  Skeleton,
  Toast,
  Tooltip,
} from '@hatch/ui';
import { IconListDetails } from './icons';
import type { SelectOption } from '@hatch/ui';
import { TriggerMenu, currentPane } from '@hatch/ui/surfaces';
import { contentRevision, kindsOf } from '../../core/notifications';
import type {
  NotificationDelivery,
  NotificationDetail,
  NotificationSummary,
} from '../../core/notifications';
import {
  hasInlineInputs,
  notificationHeadline,
} from '../../core/shared/content.gen';
import { describeAnswers } from '../../core/shared/reply.gen';
import { contentToMarkup } from '../../core/shared/text.gen';
import { errorText, relativeTime } from '../context';
import type { Ctx } from '../context';
import { createNotificationLog } from '../notification-log-state';
import {
  NotificationBody,
  asksInline,
  contentKey,
  kindName,
} from '../notification-parts';
import { createDetail } from '../NotificationDetail';
import type { NotificationActions } from '../Notifications';
import { Empty, SmallButton, WindowBody } from './kit';
import { NotificationVersions } from './NotificationVersions';
import {
  AskedForm,
  DeliveryMark,
  FormatMark,
  Mark,
  NotificationUrl,
  PriorityMark,
  ReplyMark,
  RevisionMark,
  STATUSES,
  StatusMark,
  asksFirst,
  destinationKind,
  priorityText,
  sourceIcon,
  statusLabel,
} from './notification-words';
import {
  Code,
  CopyValue,
  Rich,
  Table,
  When,
  Words,
  copierOf,
  stampText,
} from './parts';
import { Timeline } from './Timeline';
import type { StreamView } from './Timeline';
import { claimWindow } from './windows';

const FOCUS = 'focus-visible:outline-2 focus-visible:outline-ring';
/** The narrowest window that has the list beside the one open. */
const BESIDE_FROM = 800;

const removal = (item: NotificationSummary) => ({
  id: item.id,
  headline: notificationHeadline(item),
  delivered:
    !item.recalledAt &&
    (item.status === 'delivered' || item.status === 'partial'),
});

export function TimelineWindow(props: {
  ctx: Ctx;
  actions: NotificationActions;
  stream: StreamView;
  versionsOf: () => string | null;
  closeVersions: () => void;
  onLog: () => void;
  onSetUp: () => void;
}) {
  claimWindow(() => ({
    title: t('web.nav.notifications'),
    icon: { kind: 'page', icon: IconBell, color: 'amber' },
    tools: () => (
      <SmallButton
        icon={IconListDetails}
        label={t('web.notifications.timeline.deliveryLog')}
        name={t('web.notifications.timeline.deliveryLog')}
        onPress={props.onLog}
      />
    ),
  }));
  return (
    <Timeline
      ctx={props.ctx}
      actions={props.actions}
      stream={props.stream}
      versionsOf={props.versionsOf}
      closeVersions={props.closeVersions}
      onSetUp={props.onSetUp}
    />
  );
}

export function LogWindow(props: {
  ctx: Ctx;
  actions: NotificationActions;
  /** The one open beside the list. */
  open: () => string | null;
  onTimeline: () => void;
  onSettings: () => void;
  /** The one open was deleted. */
  onGone: () => void;
}) {
  const { ctx, actions } = props;
  const pane = currentPane();
  const beside = () => pane.width() > BESIDE_FROM;
  const headline = signal<string | null>(null);
  ctx.showsAt(() => {
    const id = props.open();
    return id
      ? `/notifications/log/${encodeURIComponent(id)}`
      : '/notifications/log';
  });
  claimWindow(() => ({
    title: t('web.notifications.timeline.deliveryLog'),
    tab:
      (props.open() && headline()) ||
      t('web.notifications.timeline.deliveryLog'),
    icon: { kind: 'page', icon: IconBell, color: 'amber' },
    tools: () => (
      <>
        <SmallButton
          icon={IconMessages}
          label={t('web.notifications.timeline.timeline')}
          name={t('web.notifications.timeline.timeline')}
          onPress={props.onTimeline}
        />
        <SmallButton
          icon={IconSettings}
          label={t('web.notifications.window.deliverySettings')}
          name={t('web.notifications.window.deliverySettings')}
          onPress={props.onSettings}
        />
      </>
    ),
    closeTo: props.open()
      ? {
          path: '/notifications/log',
          label: t('web.notifications.timeline.deliveryLog'),
        }
      : { path: '/notifications', label: t('web.nav.notifications') },
  }));
  return (
    <View class="flex-1 flex-row self-stretch" style={{ minHeight: 0 }}>
      <If when={beside() || !props.open()}>
        <View
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no section element; the role is its landmark.
          role="region"
          accessibilityLabel={t('web.notifications.window.allNotifications')}
          class={`self-stretch bg-muted ${beside() ? 'border-r border-hairline' : 'flex-1'}`}
          style={beside() ? { width: 380 } : { minWidth: 0 }}
        >
          <LogList
            ctx={ctx}
            actions={actions}
            open={props.open}
            onSettings={props.onSettings}
          />
        </View>
      </If>
      <If when={beside() || props.open()}>
        <View
          class="min-w-0 flex-1 self-stretch bg-card"
          style={{ minHeight: 0 }}
        >
          <Each of={[props.open()]} key={(id) => id ?? 'none'}>
            {(id) => {
              const shown = untracked(id);
              return shown ? (
                <LogDetail
                  ctx={ctx}
                  id={shown}
                  actions={actions}
                  onHeadline={(text) => headline.set(text)}
                  onGone={props.onGone}
                />
              ) : (
                <Empty
                  icon={IconBell}
                  title={t('web.notifications.window.pickTitle')}
                  text={t('web.notifications.window.pickBody')}
                />
              );
            }}
          </Each>
        </View>
      </If>
    </View>
  );
}

function LogList(props: {
  ctx: Ctx;
  actions: NotificationActions;
  open: () => string | null;
  onSettings: () => void;
}) {
  const { actions } = props;
  const log = createNotificationLog(props.ctx, actions.state);
  cleanup(log.dispose);
  const sources = (): SelectOption[] => {
    const known = log.sources();
    return [
      ...(known?.apps ?? []).map(({ id, name }) => ({
        value: `app:${id}`,
        label: name,
        group: t('web.notifications.history.source.apps'),
      })),
      ...(known?.channels ?? []).map(({ id, name }) => ({
        value: `channel:${id}`,
        label: name,
        group: t('web.notifications.history.source.channels'),
      })),
      {
        value: 'user',
        label: t('web.notifications.history.source.user'),
        group: 'Hatch',
      },
      {
        value: 'platform',
        label: t('web.notifications.history.source.platform'),
        group: 'Hatch',
      },
    ];
  };
  const kinds = (): SelectOption[] => {
    const known = log.sources();
    return known
      ? kindsOf(known, log.filters().source).map(({ kind, name }) => ({
          value: kind,
          label: `${name} · ${kind}`,
        }))
      : [];
  };
  const half = (select: () => JSX.Element) => (
    <View style={{ flexGrow: 1, flexBasis: 140, minWidth: 0 }}>{select()}</View>
  );
  return (
    <>
      <View class="flex-row flex-wrap gap-2 px-3 pb-2.5 pt-3.5">
        {half(() => (
          <Select
            labelHidden
            label={t('web.notifications.history.filter.source')}
            placeholder={t('web.notifications.history.filter.allSources')}
            options={sources()}
            value={log.filters().source}
            onChange={(source) => log.filter({ source })}
            searchable
            clearable
          />
        ))}
        {half(() => (
          <Select
            labelHidden
            label={t('web.notifications.history.filter.kind')}
            placeholder={t('web.notifications.history.filter.allKinds')}
            options={kinds()}
            value={log.filters().kind}
            onChange={(kind) => log.filter({ kind })}
            disabled={kinds().length === 0}
            searchable
            clearable
          />
        ))}
        {half(() => (
          <Select
            labelHidden
            label={t('web.notifications.history.filter.status')}
            placeholder={t('web.notifications.history.filter.anyStatus')}
            options={STATUSES.map((status) => ({
              value: status,
              label: statusLabel(status),
            }))}
            value={log.filters().status}
            onChange={(status) => log.filter({ status })}
            clearable
          />
        ))}
        {half(() => (
          <Select
            labelHidden
            label={t('web.notifications.history.filter.replyState')}
            placeholder={t('web.notifications.history.filter.anyReplyState')}
            options={[
              {
                value: 'awaiting',
                label: t('web.notifications.badge.awaiting'),
              },
              {
                value: 'answered',
                label: t('web.notifications.badge.answered'),
              },
            ]}
            value={log.filters().replyState}
            onChange={(replyState) => log.filter({ replyState })}
            clearable
          />
        ))}
      </View>
      <Scroll
        class="flex-1 self-stretch"
        contentClass="gap-0.5 px-2.5 pb-3.5"
        accessibilityLabel={t('web.notifications.history.list')}
      >
        <If
          when={log.items().length > 0}
          else={
            log.failed() ? (
              <Empty
                variant="dashed"
                tone="danger"
                icon={IconAlertTriangle}
                title={t('notifications.loadFailed')}
                text={errorText(log.failed())}
                actions={
                  <Button
                    label={t('web.common.tryAgain')}
                    onPress={() => void log.reload()}
                  />
                }
              />
            ) : log.loading() || log.hasMore() ? (
              <View class="p-3">
                <Skeleton lines={5} />
              </View>
            ) : (
              <Empty
                variant="dashed"
                icon={IconBell}
                title={
                  log.filtered()
                    ? t('web.notifications.history.empty.filteredTitle')
                    : t('web.notifications.history.empty.title')
                }
                text={
                  log.filtered()
                    ? t('web.notifications.history.empty.filteredBody')
                    : t('web.notifications.history.empty.body')
                }
                actions={
                  log.filtered() ? undefined : (
                    <Button
                      label={t('web.notifications.history.empty.setUp')}
                      onPress={props.onSettings}
                    />
                  )
                }
              />
            )
          }
        >
          <Each of={log.items()} key={(item) => item.id}>
            {(item) => (
              <LogRow
                item={item}
                current={props.open() === item().id}
                actions={actions}
              />
            )}
          </Each>
          <If when={log.hasMore()}>
            <View class="items-center pt-2.5">
              <Button
                label={t('web.notifications.history.loadMore')}
                loading={log.loadingMore()}
                onPress={() => void log.loadMore()}
              />
            </View>
          </If>
        </If>
      </Scroll>
    </>
  );
}

function LogRow(props: {
  item: () => NotificationSummary;
  current: boolean;
  actions: NotificationActions;
}) {
  const { item, actions } = props;
  return (
    <View
      class={`flex-row items-start gap-1 rounded-(--radius-md) ${props.current ? 'bg-card shadow-card' : 'hover:bg-surface-hover'}`}
    >
      <BaseButton
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no link element; the role is its link.
        role="link"
        class={`min-w-0 flex-1 gap-1 rounded-(--radius-md) py-2.5 pl-3 pr-1 ${FOCUS}`}
        selected={props.current}
        onPress={() => actions.open(untracked(item).id)}
      >
        <View class="flex-row items-baseline gap-2">
          <Text class="min-w-0 flex-1 truncate text-body font-label text-foreground">
            {notificationHeadline(item())}
          </Text>
          <Tooltip label={stampText(item().createdAt, true)}>
            <Words size="xs" tone="muted" strong>
              {relativeTime(item().createdAt)}
            </Words>
          </Tooltip>
        </View>
        <View class="flex-row items-center gap-1.5">
          <Icon icon={sourceIcon(item().sourceType)} size="sm" tone="muted" />
          <Words size="xs" tone="muted" cut>
            {[
              item().sourceName,
              kindName(item()),
              item().format === 'text' && !item().summary ? item().body : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </Words>
        </View>
        <If when={item().format === 'text' ? item().summary : null}>
          {(summary) => (
            <Words size="sm" cut>
              {summary()}
            </Words>
          )}
        </If>
        <View class="flex-row flex-wrap gap-1">
          <StatusMark status={item().status} />
          <FormatMark format={item().format} />
          <PriorityMark priority={item().priority} />
          <RevisionMark item={item()} />
          <ReplyMark item={item()} />
        </View>
      </BaseButton>
      <View class="pr-1.5 pt-2">
        <TriggerMenu
          end
          trigger={
            <View
              class={`size-6.5 items-center justify-center rounded-(--radius-sm) hover:bg-surface-pressed ${FOCUS}`}
              accessibilityLabel={t('web.notifications.actionsFor', {
                name: notificationHeadline(item()),
              })}
            >
              <Icon icon={IconDotsVertical} size="sm" tone="muted" />
            </View>
          }
          items={[
            {
              label: t('web.common.delete'),
              icon: IconTrash,
              destructive: true,
              onSelect: () => void actions.remove(removal(untracked(item))),
            },
          ]}
        />
      </View>
    </View>
  );
}

function LogDetail(props: {
  ctx: Ctx;
  id: string;
  actions: NotificationActions;
  onHeadline: (text: string | null) => void;
  onGone: () => void;
}) {
  const { ctx, id, actions } = props;
  const { detail, failed, gone, load } = createDetail(ctx, id, actions.state);
  const deleting = signal(false);
  cleanup(() => props.onHeadline(null));
  /** Deleted in another place while it was open. */
  cleanup(
    actions.state.onEvent((event) => {
      if (event.type !== 'notification.deleted' || event.notificationId !== id)
        return;
      if (!untracked(deleting))
        Toast.show({
          title: t('web.notifications.detail.deletedElsewhere'),
          tone: 'info',
        });
      props.onGone();
    }),
  );
  const remove = async () => {
    const item = untracked(detail);
    if (!item) return;
    deleting.set(true);
    try {
      if (await actions.remove(removal(item))) props.onGone();
    } finally {
      deleting.set(false);
    }
  };
  return (
    <If
      when={detail()}
      else={
        <If
          when={gone() || failed()}
          else={
            <View class="p-7">
              <Skeleton lines={5} />
            </View>
          }
        >
          <Empty
            icon={gone() ? IconBell : IconAlertTriangle}
            tone={gone() ? 'neutral' : 'danger'}
            title={
              gone()
                ? t('notifications.notFoundTitle')
                : t('notifications.detailFailed')
            }
            text={
              gone()
                ? t('notifications.notFoundDescription')
                : errorText(failed())
            }
            actions={
              gone() ? undefined : (
                <Button
                  label={t('web.common.tryAgain')}
                  onPress={() => void load()}
                />
              )
            }
          />
        </If>
      }
    >
      {(item) => (
        <>
          <View class="min-h-15 flex-row flex-wrap items-center justify-between gap-2.5 self-stretch border-b border-hairline px-5 py-2.5">
            <View class="min-w-0 flex-1 gap-0.5" style={{ flexBasis: 240 }}>
              <Text
                // oxlint-disable-next-line jsx-a11y/aria-role -- NSH's role for headings.
                role="header"
                accessibilityLevel={2}
                class="text-subsection font-heading text-foreground"
              >
                {(() => {
                  const text = notificationHeadline(item());
                  props.onHeadline(text);
                  return text;
                })()}
              </Text>
              <Words size="xs" tone="muted">
                {t('web.notifications.detail.kindFromSource', {
                  kind: kindName(item()),
                  source: item().sourceName,
                })}
              </Words>
            </View>
            <Button
              icon={IconTrash}
              kind="danger-tint"
              label={t('web.common.delete')}
              loading={deleting()}
              onPress={() => void remove()}
            />
          </View>
          <WindowBody
            tone="sheet"
            size={920}
            label={notificationHeadline(item())}
          >
            <DetailBody ctx={ctx} item={item} actions={actions} />
          </WindowBody>
        </>
      )}
    </If>
  );
}

/** A fact of it: its name, then what it is. */
function Line(props: {
  label: string;
  value?: string;
  children?: JSX.Element;
}) {
  return (
    <View class="flex-row items-baseline gap-4">
      <View style={{ width: 96, flexShrink: 0 }}>
        <Words tone="muted">{props.label}</Words>
      </View>
      <View class="min-w-0 flex-1 flex-row items-center gap-3">
        {props.value === undefined ? null : <Words>{props.value}</Words>}
        {props.children}
      </View>
    </View>
  );
}

function Part(props: { title: string; children: JSX.Element }) {
  return (
    <View
      class="gap-3 self-stretch border-t border-hairline pt-6"
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no section element; the role is its group.
      role="group"
      accessibilityLabel={props.title}
    >
      <Text
        // oxlint-disable-next-line jsx-a11y/aria-role -- NSH's role for headings.
        role="header"
        accessibilityLevel={3}
        class="text-section font-heading text-foreground"
      >
        {props.title}
      </Text>
      {props.children}
    </View>
  );
}

function DetailBody(props: {
  ctx: Ctx;
  item: () => NotificationDetail;
  actions: NotificationActions;
}) {
  const { ctx, item, actions } = props;
  const count = (...statuses: string[]) =>
    item().deliveries.filter(({ status }) => statuses.includes(status)).length;
  const summary = () => {
    const counts = {
      succeeded: count('succeeded'),
      pending: count('pending', 'in_progress'),
      failed: count('failed'),
    };
    const canceled = count('canceled');
    return canceled > 0
      ? t('web.notifications.detail.summaryWithCanceled', {
          ...counts,
          canceled,
        })
      : t('web.notifications.detail.summary', counts);
  };
  const sourceName = () => {
    const { sourceType, sourceName: name } = item();
    switch (sourceType) {
      case 'platform':
        return t('web.notifications.detail.testSource', { name });
      case 'app':
        return `${t('web.notifications.destinationType.app')} · ${name}`;
      case 'channel':
        return `${t('web.notifications.channels.column.channel')} · ${name}`;
      default:
        return `${t('web.notifications.detail.sourceUser')} · ${name}`;
    }
  };
  const source = () => {
    const shown = item();
    if (shown.format === 'markdown') return shown.markdown;
    return shown.format === 'card' && shown.content
      ? contentToMarkup(shown.content)
      : null;
  };
  const sourceLabel = () =>
    item().format === 'markdown'
      ? t('web.notifications.detail.markdownSource')
      : t('web.notifications.detail.cardMarkup');
  const copy = copierOf(ctx);
  const retry = (deliveryId: string) =>
    actions.state.retry(untracked(item).id, deliveryId);
  return (
    <View class="gap-6 self-stretch">
      <View class="gap-4">
        <View class="flex-row flex-wrap items-center gap-2">
          <StatusMark status={item().status} />
          <RevisionMark item={item()} />
          <ReplyMark item={item()} />
          <Words tone="muted">{summary()}</Words>
        </View>
        <View class="gap-2">
          <Line
            label={t('web.notifications.detail.source')}
            value={sourceName()}
          />
          <Line
            label={t('web.notifications.kind.text')}
            value={`${kindName(item())} (${item().kind})`}
          />
          <Line
            label={t('web.notifications.detail.priority')}
            value={priorityText(item().priority)}
          />
          <Line
            label={t('web.notifications.detail.occurred')}
            value={stampText(item().occurredAt, true)}
          />
          <Line
            label={t('web.notifications.detail.received')}
            value={stampText(item().createdAt, true)}
          />
          <If when={item().editedAt}>
            {(at) => (
              <Line
                label={t('web.notifications.badge.edited')}
                value={stampText(at(), true)}
              />
            )}
          </If>
          <If when={item().recalledAt}>
            {(at) => (
              <Line
                label={t('web.notifications.badge.recalled')}
                value={t('web.notifications.detail.recalledAt', {
                  time: stampText(at(), true),
                })}
              />
            )}
          </If>
          <If when={item().dedupeKey}>
            {(key) => (
              <Line label={t('web.notifications.detail.dedupeKey')}>
                <Words mono>{key()}</Words>
              </Line>
            )}
          </If>
          <Line label={t('web.notifications.detail.id')}>
            <CopyValue ctx={ctx} value={item().id} />
          </Line>
          <If when={item().url}>
            {(url) => (
              <Line label={t('web.notifications.detail.link')}>
                <NotificationUrl url={url()} open={actions.openLink} />
                <If when={item().autoOpenUrl}>
                  <Tooltip label={t('web.notifications.detail.opensOnTapHint')}>
                    <Mark label={t('web.notifications.detail.opensOnTap')} />
                  </Tooltip>
                </If>
              </Line>
            )}
          </If>
        </View>
        <If when={item().format !== 'text' || item().body}>
          <Each of={[item()]} key={contentKey}>
            {(current) => (
              <DetailContent item={untracked(current)} actions={actions} />
            )}
          </Each>
        </If>
        <View class="gap-1">
          <Words strong>{t('web.notifications.detail.pushText')}</Words>
          <Words tone={item().summary ? 'default' : 'muted'}>
            {item().summary ?? t('web.notifications.detail.pushTextDefault')}
          </Words>
        </View>
        <If when={source()}>
          {(text) => (
            <View class="gap-1.5">
              <View class="flex-row items-center justify-between gap-2">
                <Words strong>{sourceLabel()}</Words>
                {copy ? (
                  <IconButton
                    size="sm"
                    icon={IconCopy}
                    label={t('web.notifications.detail.copySource', {
                      label: sourceLabel(),
                    })}
                    onPress={() => copy(untracked(text))}
                  />
                ) : null}
              </View>
              <Code text={text()} />
            </View>
          )}
        </If>
        <If when={item().data}>
          {(data) => (
            <View class="gap-1.5">
              <Words strong>{t('web.notifications.detail.data')}</Words>
              <Code text={data()} />
            </View>
          )}
        </If>
      </View>
      <If when={item().earlierVersions > 0 || item().recalledAt}>
        <Part title={t('web.notifications.versions.sectionTitle')}>
          {untracked(() => (
            <NotificationVersions
              ctx={ctx}
              id={item().id}
              actions={actions}
              data
            />
          ))}
        </Part>
      </If>
      <If when={item().reply || item().responseDeliveries.length > 0}>
        <Part
          title={
            item().reply
              ? t('web.notifications.detail.reply')
              : t('web.notifications.detail.answerDeliveries')
          }
        >
          <Each of={item().reply ? [item()] : []} key={contentKey}>
            {(current) => (
              <DetailReply item={untracked(current)} actions={actions} />
            )}
          </Each>
          <If when={item().response || item().responseDeliveries.length > 0}>
            <View class="gap-2">
              <If when={item().reply}>
                <Words strong>
                  {t('web.notifications.detail.answerDeliveries')}
                </Words>
              </If>
              <Deliveries
                label={t('web.notifications.detail.answerDeliveries')}
                none={t('web.notifications.detail.noResponseRoute')}
                deliveries={item().responseDeliveries}
                revision={contentRevision(item())}
                retry={retry}
              />
            </View>
          </If>
        </Part>
      </If>
      <Part title={t('web.notifications.detail.deliveries')}>
        <Deliveries
          label={t('web.notifications.detail.deliveries')}
          none={t('web.notifications.detail.noRoute')}
          deliveries={item().deliveries}
          revision={contentRevision(item())}
          retry={retry}
        />
      </Part>
    </View>
  );
}

/** What it says: a text's body, or its card, answered there when it asks. */
function DetailContent(props: {
  item: NotificationDetail;
  actions: NotificationActions;
}) {
  const { item, actions } = props;
  if (item.format === 'text') return <Words>{item.body ?? ''}</Words>;
  const inline = asksInline(item.content, item.reply);
  const open = Boolean(item.reply && !item.response && !item.recalledAt);
  return (
    <View class="rounded-(--radius-lg) border border-hairline px-4 py-3.5">
      <NotificationBody
        shown={item}
        answer={item.response}
        editedAt={item.editedAt}
        onSubmit={
          open && inline
            ? asksFirst(item.reply, actions.submit(item.id, item.replyRound))
            : undefined
        }
        draft={open && inline ? actions.draft(item) : undefined}
        onLinkPress={actions.openLink}
        selectable
        bare
      />
    </View>
  );
}

function answeredBy(via: string): string {
  switch (via) {
    case 'push':
      return t('web.notifications.reply.answeredBy.push');
    case 'mobile':
      return t('web.notifications.reply.answeredBy.mobile');
    case 'desktop':
      return t('web.notifications.reply.answeredBy.desktop');
    case 'cli':
      return t('web.notifications.reply.answeredBy.cli');
    default:
      return t('web.notifications.reply.answeredBy.web');
  }
}

/** Its question: still to answer, answered, or closed by the recall. */
function DetailReply(props: {
  item: NotificationDetail;
  actions: NotificationActions;
}) {
  const { item, actions } = props;
  const { reply, response } = item;
  if (!reply) return null;
  if (response) {
    const lines = describeAnswers(reply, response.answers);
    return (
      <View class="gap-3 rounded-(--radius-md) border border-hairline p-4">
        <Rich
          text={answeredBy(response.via)
            .replace(
              '<name/>',
              () => `<name>${response.respondedByName}</name>`,
            )
            .replace('<time/>', () => relativeTime(response.respondedAt))}
        />
        <View class="gap-1.5">
          {/* oxlint-disable-next-line react/jsx-key -- NSH has no key for a list that stays as it is. */}
          {reply.fields.map((field) => {
            const line = lines.find(({ fieldId }) => fieldId === field.id);
            return (
              <View class="flex-row items-baseline gap-4">
                <View style={{ width: 160, flexShrink: 0 }}>
                  <Words tone="muted">{field.label}</Words>
                </View>
                <View class="min-w-0 flex-1">
                  <Words tone={line ? 'default' : 'muted'}>
                    {line?.value ?? t('web.notifications.reply.noAnswer')}
                  </Words>
                </View>
              </View>
            );
          })}
        </View>
      </View>
    );
  }
  if (item.recalledAt)
    return <Words tone="muted">{t('web.notifications.reply.recalled')}</Words>;
  return item.content && hasInlineInputs(item.content) ? (
    <Words tone="muted">{t('web.notifications.detail.answerInCard')}</Words>
  ) : (
    <AskedForm item={item} actions={actions} draft={actions.draft(item)} />
  );
}

function Deliveries(props: {
  label: string;
  /** What to say when there is none. */
  none: string;
  deliveries: readonly NotificationDelivery[];
  revision: number;
  retry: (id: string) => Promise<void>;
}) {
  const retrying = signal<ReadonlySet<string>>(new Set());
  const retry = async (id: string) => {
    retrying.set(new Set([...untracked(retrying), id]));
    try {
      await props.retry(id);
      Toast.success(t('web.notifications.detail.retried'));
    } catch (error) {
      Toast.error(t('web.notifications.detail.retryFailed'), errorText(error));
    } finally {
      const next = new Set(untracked(retrying));
      next.delete(id);
      retrying.set(next);
    }
  };
  /** An Agent's chat has no record to lose. */
  const there = (delivery: NotificationDelivery) =>
    Boolean(delivery.destinationId) || delivery.destinationType === 'agent';
  const cell = (delivery: () => NotificationDelivery, column: string) => {
    switch (column) {
      case 'destination':
        return (
          <View class="min-w-0 flex-row items-center gap-2">
            <Icon
              icon={destinationKind(delivery().destinationType).icon}
              tone="muted"
            />
            <View class="min-w-0 flex-1">
              <Words strong cut>
                {delivery().destinationName}
              </Words>
              <Words size="xs" tone="muted">
                {there(delivery())
                  ? destinationKind(delivery().destinationType).label
                  : t('web.notifications.detail.destinationRemoved', {
                      type: destinationKind(delivery().destinationType).label,
                    })}
              </Words>
            </View>
          </View>
        );
      case 'status':
        return <DeliveryMark status={delivery().status} />;
      case 'attempts':
        return <Words tone="muted">{String(delivery().attempts)}</Words>;
      case 'outcome':
        return <Outcome delivery={delivery()} revision={props.revision} />;
      default:
        return (
          <If when={delivery().status === 'failed' && there(delivery())}>
            <Button
              size="sm"
              icon={IconRefresh}
              label={t('web.common.retry')}
              loading={retrying().has(delivery().id)}
              onPress={() => void retry(untracked(delivery).id)}
            />
          </If>
        );
    }
  };
  return (
    <If
      when={props.deliveries.length > 0}
      else={<Words tone="muted">{props.none}</Words>}
    >
      <Table
        label={props.label}
        headed
        bare
        minWidth={620}
        columns={[
          {
            key: 'destination',
            title: t('web.notifications.destinations.column.destination'),
          },
          { key: 'status', title: t('web.common.status'), width: 130 },
          {
            key: 'attempts',
            title: t('web.notifications.detail.attempts'),
            width: 80,
          },
          { key: 'outcome', title: t('web.notifications.detail.outcome') },
          { key: 'actions', width: 110, end: true },
        ]}
        rows={props.deliveries}
        rowKey={(delivery) => delivery.id}
        cell={cell}
      />
    </If>
  );
}

function Outcome(props: { delivery: NotificationDelivery; revision: number }) {
  const lines = (): { label: string; value: string; error?: boolean }[] => {
    const { delivery, revision } = props;
    const { status, deliveredRevision: received } = delivery;
    return [
      status === 'canceled'
        ? {
            label: t('web.notifications.badge.recalled'),
            value: t('web.notifications.outcome.recalledBeforeDelivery'),
          }
        : revision > 1 && received !== null
          ? {
              label: t('web.notifications.outcome.changes'),
              value:
                received >= revision
                  ? t('web.notifications.outcome.changesReceived')
                  : status === 'succeeded'
                    ? t('web.notifications.outcome.changesNotSent')
                    : status === 'failed'
                      ? t('web.notifications.outcome.changesFailed')
                      : t('web.notifications.outcome.changesSending'),
            }
          : null,
      delivery.result
        ? {
            label:
              delivery.destinationType === 'app'
                ? t('web.notifications.outcome.appResult')
                : t('web.notifications.outcome.result'),
            value: delivery.result,
          }
        : null,
      delivery.lastError
        ? {
            label: t('web.notifications.outcome.error'),
            value: delivery.lastError,
            error: true,
          }
        : null,
      delivery.httpStatus === null
        ? null
        : {
            label: t('web.notifications.outcome.http'),
            value: String(delivery.httpStatus),
          },
    ].filter((line) => line !== null);
  };
  const next = () =>
    props.delivery.status === 'pending' && props.delivery.attempts > 0
      ? props.delivery.nextAttemptAt
      : null;
  return (
    <If
      when={lines().length > 0 || next() || props.delivery.completedAt}
      else={<Words tone="muted">—</Words>}
    >
      <View class="min-w-0 gap-0.5">
        <Each of={lines()} key={(line) => `${line.label} ${line.value}`}>
          {(line) => (
            <Text
              class="text-caption text-foreground"
              style={{ userSelect: 'text' }}
            >
              <Text class="text-muted-foreground">
                {`${t('web.notifications.outcome.lineLabel', { label: line().label })} `}
              </Text>
              <Text class={line().error ? 'text-danger-strong' : ''}>
                {line().value}
              </Text>
            </Text>
          )}
        </Each>
        <If
          when={next()}
          else={
            <If when={props.delivery.completedAt}>
              {(at) => <When at={at()} />}
            </If>
          }
        >
          {(at) => (
            <Words size="xs" tone="muted">
              {t('web.notifications.outcome.nextAttempt', {
                when: relativeTime(at()),
              })}
            </Words>
          )}
        </If>
      </View>
    </If>
  );
}
