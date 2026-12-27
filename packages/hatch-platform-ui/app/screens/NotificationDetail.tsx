/**
 * One notification, as the phone's detail shows it: its states, the whole
 * content with its question or answer, its link, its summary and source,
 * and where it was delivered. It follows the platform events, so an edit,
 * an answer elsewhere or a delivery shows as it happens.
 */
import { View, cleanup, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Badge,
  Button,
  Card,
  Each,
  EmptyState,
  IconAlertTriangle,
  IconBell,
  IconExternalLink,
  IconHistory,
  IconTrash,
  IconButton,
  If,
  Page,
  Row,
  Section,
  Skeleton,
  Stack,
  Text,
  signal,
} from '@hatch/ui';
import * as CardUi from '@hatch/ui/card';
import { UiError } from '../core/errors';
import type { NotificationDetail as Detail } from '../core/notifications';
import { oneAtATime } from '../core/promises';
import { notificationHeadline } from '../core/shared/content.gen';
import { contentToMarkup } from '../core/shared/text.gen';
import type { Ctx } from './context';
import { errorText, isCancelled } from './context';
import type { NotificationActions } from './Notifications';
import {
  Drafted,
  NotificationBody,
  answerText,
  asksInline,
  cardLabels,
  contentKey,
  deliveryBadge,
  destinationLabel,
  notificationTime,
  priorityBadge,
  sourceLine,
  statusBadge,
} from './notification-parts';
import { RetryNote } from './RetryNote';

export function NotificationDetail(props: {
  ctx: Ctx;
  id: string;
  actions: NotificationActions;
  /** It was deleted here: its pages leave, wherever they are on the
   * stack (others may have been pushed meanwhile). */
  onGone: () => void;
}) {
  const { ctx, id, actions } = props;
  ctx.showsAt(() => `/notifications/log/${encodeURIComponent(id)}`);
  const detail = signal<Detail | null>(null);
  const failed = signal<unknown>(null);
  /** Deleted elsewhere, or expired from history. */
  const gone = signal(false);
  const deleting = signal(false);
  const controller = new AbortController();
  cleanup(() => controller.abort());

  const load = oneAtATime(async () => {
    try {
      detail.set(await ctx.instance.notification(id, controller.signal));
      failed.set(null);
    } catch (error) {
      if (isCancelled(error)) return;
      if (error instanceof UiError && error.code === 'not_found')
        gone.set(true);
      else failed.set(error);
    }
  });
  void load();
  cleanup(
    actions.state.onEvent((event) => {
      if (event.type === 'notification.read') return;
      if (event.type === 'resync' || event.notificationId === id) void load();
    }),
  );

  const remove = async (item: Detail) => {
    deleting.set(true);
    try {
      if (
        await actions.remove({
          id: item.id,
          headline: notificationHeadline(item),
        })
      )
        props.onGone();
    } finally {
      deleting.set(false);
    }
  };

  const title = () => {
    const item = detail();
    return item ? notificationHeadline(item) : t('notifications.detailTitle');
  };

  return (
    <Page
      title={title()}
      description={detail() ? sourceLine(detail()!) : undefined}
      width="narrow"
      actions={
        <If when={gone() ? null : detail()}>
          {(item) => (
            <IconButton
              icon={IconTrash}
              label={t('notifications.delete')}
              disabled={deleting()}
              onPress={() => void remove(item())}
            />
          )}
        </If>
      }
    >
      <If
        when={!gone()}
        else={
          <EmptyState
            icon={IconBell}
            title={t('notifications.notFoundTitle')}
            description={t('notifications.notFoundDescription')}
          />
        }
      >
        <If
          when={detail()}
          else={
            failed() ? (
              <EmptyState
                icon={IconAlertTriangle}
                title={t('notifications.detailFailed')}
                description={errorText(failed())}
                action={{ label: t('app.retry'), onPress: () => void load() }}
              />
            ) : (
              <Stack gap="md" align="stretch">
                <Skeleton lines={2} />
                <Skeleton shape="block" />
              </Stack>
            )
          }
        >
          {(item) => (
            <Stack gap="lg" align="stretch">
              {/* Read again and failed: what was read stays, under it. */}
              <If when={failed()}>
                {(error) => (
                  <RetryNote
                    title={t('notifications.detailRefreshFailed')}
                    description={errorText(error())}
                    onRetry={() => void load()}
                  />
                )}
              </If>
              <Body item={item} actions={actions} />
            </Stack>
          )}
        </If>
      </If>
    </Page>
  );
}

function Body(props: { item: () => Detail; actions: NotificationActions }) {
  const { item, actions } = props;
  const source = () => {
    const current = item();
    if (current.format === 'markdown') return current.markdown;
    if (current.format === 'card' && current.content)
      return contentToMarkup(current.content);
    return null;
  };
  return (
    <Stack gap="lg" align="stretch">
      <Stack gap="sm" align="stretch">
        <Row gap="xs" wrap>
          <Badge {...statusBadge(item().status)} />
          <If when={priorityBadge(item().priority)}>
            {(badge) => <Badge {...badge()} />}
          </If>
          <If when={item().recalledAt || item().editedAt}>
            <Badge
              label={
                item().recalledAt
                  ? t('notifications.recalled')
                  : t('notifications.edited.badge')
              }
              tone={item().recalledAt ? 'warning' : 'info'}
            />
          </If>
          <If when={item().reply && !item().recalledAt}>
            <Badge
              label={
                item().respondedAt
                  ? t('notifications.answeredBadge')
                  : t('notifications.awaitingBadge')
              }
              tone={item().respondedAt ? 'success' : 'accent'}
            />
          </If>
          <Text size="sm" tone="muted">
            {notificationTime(item().occurredAt)}
          </Text>
        </Row>
        <If when={item().priority <= -2}>
          <Text size="sm" tone="muted">
            {t('notifications.lowestNote')}
          </Text>
        </If>
        <If
          when={item().recalledAt}
          else={
            <If when={item().editedAt}>
              {(at) => (
                <Text size="sm" tone="muted">
                  {t('notifications.editedNote', {
                    time: notificationTime(at()),
                  })}
                </Text>
              )}
            </If>
          }
        >
          {(at) => (
            <Text size="sm" tone="muted">
              {t('notifications.recalledNote', {
                time: notificationTime(at()),
              })}
            </Text>
          )}
        </If>
        <If when={item().earlierVersions > 0 || item().recalledAt}>
          <Row>
            <Button
              kind="default"
              size="sm"
              icon={IconHistory}
              label={
                item().recalledAt
                  ? t('notifications.viewEveryVersion')
                  : t('notifications.viewEarlierVersions')
              }
              onPress={() => actions.history(item().id)}
            />
          </Row>
        </If>
      </Stack>
      {/* Built again only for a new version, question or answer: a draft
          stays while deliveries update. */}
      <Each of={[item()]} key={contentKey}>
        {(current) => <Content item={current()} actions={actions} />}
      </Each>
      <If when={item().url}>
        {(url) => (
          <Button
            kind="default"
            icon={IconExternalLink}
            label={t('notifications.openLink')}
            fullWidth
            onPress={() => actions.openLink(url())}
          />
        )}
      </If>
      <If when={item().summary}>
        {(summary) => (
          <Section
            title={t('notifications.summary')}
            description={t('notifications.summaryDescription')}
          >
            <Card>
              <Text selectable>{summary()}</Text>
            </Card>
          </Section>
        )}
      </If>
      <If when={source()}>
        {(text) => (
          <Section
            title={
              item().format === 'markdown'
                ? t('notifications.markdownSource')
                : t('notifications.cardMarkup')
            }
          >
            <Card>
              <Text mono size="sm" selectable>
                {text()}
              </Text>
            </Card>
          </Section>
        )}
      </If>
      <Section
        title={t('notifications.deliveries', {
          count: String(item().deliveries.length),
        })}
      >
        <If
          when={item().deliveries.length > 0}
          else={
            <Text size="sm" tone="muted">
              {t('notifications.noDeliveries')}
            </Text>
          }
        >
          <Card gap="md">
            <Each of={item().deliveries} key={(delivery) => delivery.id}>
              {(delivery, index) => (
                <Stack gap="md" align="stretch">
                  <If when={index() > 0}>
                    <View class="h-px self-stretch bg-hairline" />
                  </If>
                  <Stack gap="xs" align="stretch">
                    <Row gap="sm" justify="between">
                      <Stack gap="none" grow>
                        <Text weight="strong">
                          {delivery().destinationName}
                        </Text>
                        <Text size="sm" tone="muted">
                          {delivery().attempts > 1
                            ? t('notifications.deliveryAttempts', {
                                kind: destinationLabel(
                                  delivery().destinationType,
                                ),
                                count: String(delivery().attempts),
                              })
                            : destinationLabel(delivery().destinationType)}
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
                  </Stack>
                </Stack>
              )}
            </Each>
          </Card>
        </If>
      </Section>
    </Stack>
  );
}

/** The content and its question, for one version of the notification. */
function Content(props: { item: Detail; actions: NotificationActions }) {
  const { item, actions } = props;
  const inline = asksInline(item.content, item.reply);
  const open = Boolean(item.reply && !item.response && !item.recalledAt);
  const submit = actions.submit(item.id, item.replyRound);
  const draft = open ? actions.draft(item) : undefined;
  return (
    <Stack gap="md" align="stretch">
      <NotificationBody
        shown={item}
        answer={item.response}
        editedAt={item.editedAt}
        onSubmit={open && inline ? submit : undefined}
        draft={inline ? draft : undefined}
        onLinkPress={actions.openLink}
        selectable
      />
      {item.reply && item.response ? (
        <Card>
          <Text tone="success" weight="strong">
            {answerText(item.reply, item.response)}
          </Text>
        </Card>
      ) : open && !inline && item.reply ? (
        <Drafted draft={draft}>
          {() => (
            <CardUi.ReplyCard
              form={item.reply!}
              labels={cardLabels()}
              onSubmit={submit}
              draft={draft ? untracked(draft.draft) : undefined}
              onChange={draft?.onChange}
              onLinkPress={actions.openLink}
            />
          )}
        </Drafted>
      ) : null}
    </Stack>
  );
}
