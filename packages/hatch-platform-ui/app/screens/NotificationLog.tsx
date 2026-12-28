/**
 * The delivery log: every notification the instance keeps, last received
 * first, with how its deliveries went, by source, kind, delivery status and
 * reply state. One opens its detail, where a failed delivery can be retried.
 */
import { View, cleanup } from 'nsh';
import { t } from 'nsh/i18n';
import {
  EmptyState,
  IconAlertTriangle,
  IconBell,
  IconTrash,
  If,
  List,
  ListItem,
  Page,
  Select,
  Toast,
} from '@hatch/ui';
import type { SelectOption } from '@hatch/ui';
import { kindsOf } from '../core/notifications';
import type { NotificationSummary } from '../core/notifications';
import { notificationHeadline } from '../core/shared/content.gen';
import type { Ctx } from './context';
import { errorText, isCancelled } from './context';
import type { NotificationActions } from './Notifications';
import { createNotificationLog } from './notification-log-state';
import {
  kindName,
  notificationTime,
  priorityBadge,
  statusBadge,
} from './notification-parts';
import { RetryNote } from './RetryNote';

const STATUSES = ['unrouted', 'pending', 'delivered', 'partial', 'failed'];

/** A row's line: when it came and where from, then what sets it apart. */
function rowLine(item: NotificationSummary): string {
  return [
    notificationTime(item.createdAt),
    item.sourceName,
    kindName(item),
    priorityBadge(item.priority)?.label,
    item.recalledAt
      ? t('notifications.recalled')
      : item.editedAt
        ? t('notifications.edited.badge')
        : null,
    item.respondedAt
      ? t('notifications.answeredBadge')
      : item.reply && !item.recalledAt
        ? t('notifications.awaitingBadge')
        : null,
  ]
    .filter((part, index, parts) => part && parts.indexOf(part) === index)
    .join(' · ');
}

export function NotificationLog(props: {
  ctx: Ctx;
  actions: NotificationActions;
}) {
  const { ctx, actions } = props;
  ctx.showsAt(() => '/notifications/log');
  const log = createNotificationLog(ctx, actions.state);
  cleanup(log.dispose);

  const sources = (): SelectOption[] => {
    const known = log.sources();
    const named = (
      type: string,
      group: string,
      senders: readonly { id: string; name: string }[] = [],
    ) =>
      senders.map(({ id, name }) => ({
        value: `${type}:${id}`,
        label: name,
        group,
      }));
    return [
      ...named('app', t('notifications.log.apps'), known?.apps),
      ...named('channel', t('notifications.log.channels'), known?.channels),
      {
        value: 'user',
        label: t('notifications.log.people'),
        group: t('app.name'),
      },
      {
        value: 'platform',
        label: t('notifications.log.platform'),
        group: t('app.name'),
      },
    ];
  };
  const kinds = (): SelectOption[] => {
    const known = log.sources();
    return known
      ? kindsOf(known, log.filters().source).map(({ kind, name }) => ({
          value: kind,
          label: name === kind ? kind : `${name} · ${kind}`,
        }))
      : [];
  };

  const setUp = () =>
    void ctx
      .openUrl(`${ctx.instance.origin}/settings/notifications`)
      .catch((error) => {
        if (!isCancelled(error))
          Toast.error(t('notifications.linkFailed'), errorText(error));
      });

  const nothing = () =>
    !log.loading() && log.items().length === 0 && !log.hasMore();

  return (
    <Page title={t('notifications.log.title')} onRefresh={log.reload}>
      <View class="flex-row flex-wrap gap-3 self-stretch">
        <View class="min-w-0 flex-1 basis-36">
          <Select
            label={t('notifications.log.source')}
            placeholder={t('notifications.log.anySource')}
            options={sources()}
            value={log.filters().source}
            onChange={(source) => log.filter({ source })}
            searchable
            clearable
          />
        </View>
        <View class="min-w-0 flex-1 basis-36">
          <Select
            label={t('notifications.log.kind')}
            placeholder={t('notifications.log.anyKind')}
            options={kinds()}
            value={log.filters().kind}
            onChange={(kind) => log.filter({ kind })}
            disabled={kinds().length === 0}
            searchable
            clearable
          />
        </View>
        <View class="min-w-0 flex-1 basis-36">
          <Select
            label={t('notifications.log.status')}
            placeholder={t('notifications.log.anyStatus')}
            options={STATUSES.map((status) => ({
              value: status,
              label: statusBadge(status).label,
            }))}
            value={log.filters().status}
            onChange={(status) => log.filter({ status })}
            clearable
          />
        </View>
        <View class="min-w-0 flex-1 basis-36">
          <Select
            label={t('notifications.log.reply')}
            placeholder={t('notifications.log.anyReply')}
            options={[
              { value: 'awaiting', label: t('notifications.awaitingBadge') },
              { value: 'answered', label: t('notifications.answeredBadge') },
            ]}
            value={log.filters().replyState}
            onChange={(replyState) => log.filter({ replyState })}
            clearable
          />
        </View>
      </View>
      <If when={log.items().length > 0 ? log.failed() : null}>
        {(error) => (
          <RetryNote
            title={t('notifications.refreshFailed')}
            description={errorText(error())}
            onRetry={() => void log.reload()}
          />
        )}
      </If>
      <If
        when={!nothing()}
        else={
          log.failed() ? (
            <EmptyState
              icon={IconAlertTriangle}
              title={t('notifications.loadFailed')}
              description={errorText(log.failed())}
              action={{
                label: t('app.retry'),
                onPress: () => void log.reload(),
              }}
            />
          ) : log.filtered() ? (
            <EmptyState
              icon={IconBell}
              title={t('notifications.log.noMatchTitle')}
              description={t('notifications.log.noMatchDescription')}
            />
          ) : (
            <EmptyState
              icon={IconBell}
              title={t('notifications.emptyTitle')}
              description={t('notifications.log.emptyDescription')}
              action={{ label: t('notifications.log.setUp'), onPress: setUp }}
            />
          )
        }
      >
        <List
          items={log.items()}
          getKey={(item) => item.id}
          loading={log.loading()}
          loadingMore={log.loadingMore()}
          onEndReached={log.reachedEnd}
          renderItem={(item) => (
            <ListItem
              title={notificationHeadline(item())}
              description={rowLine(item())}
              badge={statusBadge(item().status)}
              onPress={() => actions.open(item().id)}
              menu={[
                {
                  label: t('notifications.delete'),
                  icon: IconTrash,
                  destructive: true,
                  onSelect: () =>
                    void actions.remove({
                      id: item().id,
                      headline: notificationHeadline(item()),
                    }),
                },
              ]}
            />
          )}
        />
        <If when={log.moreFailed()}>
          {(error) => (
            <RetryNote
              title={t('app.loadMoreFailed')}
              description={errorText(error())}
              onRetry={() => void log.loadMore()}
            />
          )}
        </If>
      </If>
    </Page>
  );
}
