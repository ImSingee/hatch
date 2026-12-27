/**
 * Where a notification, or its answer, was delivered: each destination with
 * its state and what came back, and a retry for one that failed.
 */
import { View } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Badge,
  Button,
  Card,
  Each,
  IconRefresh,
  If,
  Row,
  Section,
  Stack,
  Text,
  Toast,
  signal,
} from '@hatch/ui';
import { canRetry } from '../core/notifications';
import type { NotificationDelivery } from '../core/notifications';
import { errorText, isCancelled } from './context';
import {
  deliveryBadge,
  destinationLabel,
  notificationTime,
} from './notification-parts';

/** What became of the last edit or recall at a destination; `null` when it
 * has received nothing yet, or there was none. A destination that takes them
 * is queued again for each one, so a finished delivery behind `revision`
 * never gets it. */
function changesText(
  delivery: NotificationDelivery,
  revision: number,
): string | null {
  if (revision <= 1 || delivery.deliveredRevision === null) return null;
  if (delivery.deliveredRevision >= revision)
    return t('notifications.changes.received');
  if (delivery.status === 'succeeded') return t('notifications.changes.none');
  if (delivery.status === 'failed') return t('notifications.changes.failed');
  return t('notifications.changes.sending');
}

/** What kind of destination it is, and how often it was tried. */
function kindLine(delivery: NotificationDelivery): string {
  const kind = destinationLabel(delivery.destinationType);
  return [
    delivery.attempts > 1
      ? t('notifications.deliveryAttempts', {
          kind,
          count: String(delivery.attempts),
        })
      : kind,
    delivery.destinationId === null && delivery.destinationType !== 'agent'
      ? t('notifications.destinationRemoved')
      : null,
    delivery.httpStatus === null
      ? null
      : t('notifications.httpStatus', { status: String(delivery.httpStatus) }),
  ]
    .filter(Boolean)
    .join(' · ');
}

/** When it ended, or is tried again. */
function whenText(delivery: NotificationDelivery): string {
  if (delivery.status === 'canceled')
    return t('notifications.recalledBeforeDelivery');
  if (
    delivery.status === 'pending' &&
    delivery.attempts > 0 &&
    delivery.nextAttemptAt
  )
    return t('notifications.nextAttempt', {
      time: notificationTime(delivery.nextAttemptAt),
    });
  return delivery.completedAt ? notificationTime(delivery.completedAt) : '';
}

export function NotificationDeliveries(props: {
  title: string;
  /** Shown when there is none. */
  none: string;
  deliveries: readonly NotificationDelivery[];
  /** The notification's revision now; left out for an answer's, which no
   * edit follows. */
  revision?: number;
  /** Queues a failed one again. */
  retry: (deliveryId: string) => Promise<void>;
}) {
  return (
    <Section title={props.title}>
      <If
        when={props.deliveries.length > 0}
        else={
          <Text size="sm" tone="muted">
            {props.none}
          </Text>
        }
      >
        <Card gap="md">
          <Each of={props.deliveries} key={(delivery) => delivery.id}>
            {(delivery, index) => (
              <Stack gap="md" align="stretch">
                <If when={index() > 0}>
                  <View class="h-px self-stretch bg-hairline" />
                </If>
                <Delivery
                  delivery={delivery}
                  revision={props.revision}
                  retry={props.retry}
                />
              </Stack>
            )}
          </Each>
        </Card>
      </If>
    </Section>
  );
}

function Delivery(props: {
  delivery: () => NotificationDelivery;
  revision?: number;
  retry: (deliveryId: string) => Promise<void>;
}) {
  const { delivery } = props;
  const retrying = signal(false);
  const retry = async () => {
    retrying.set(true);
    try {
      await props.retry(delivery().id);
      Toast.success(t('notifications.retried'));
    } catch (error) {
      if (!isCancelled(error))
        Toast.error(t('notifications.retryFailed'), errorText(error));
    } finally {
      retrying.set(false);
    }
  };
  return (
    <Stack gap="xs" align="stretch">
      <Row gap="sm" justify="between">
        <Stack gap="none" grow>
          <Text weight="strong">{delivery().destinationName}</Text>
          <Text size="sm" tone="muted">
            {kindLine(delivery())}
          </Text>
        </Stack>
        <Badge {...deliveryBadge(delivery().status)} />
      </Row>
      <If when={delivery().result}>
        {(result) => (
          <Text size="sm" selectable>
            {result()}
          </Text>
        )}
      </If>
      <If when={delivery().lastError}>
        {(error) => (
          <Text size="sm" tone="danger" selectable>
            {error()}
          </Text>
        )}
      </If>
      <If when={changesText(delivery(), props.revision ?? 1)}>
        {(changes) => (
          <Text size="sm" tone="muted">
            {changes()}
          </Text>
        )}
      </If>
      <If when={whenText(delivery())}>
        {(when) => (
          <Text size="sm" tone="muted">
            {when()}
          </Text>
        )}
      </If>
      <If when={canRetry(delivery())}>
        <Row>
          <Button
            size="sm"
            kind="default"
            icon={IconRefresh}
            label={t('notifications.retry')}
            loading={retrying()}
            onPress={() => void retry()}
          />
        </Row>
      </If>
    </Stack>
  );
}
