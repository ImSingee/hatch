/** Every version of a notification, newest first, on a desk: in the panel
 * beside the timeline and in the delivery log. */
import { Text, View, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import { Button, Each, If, Skeleton } from '@hatch/ui';
import type {
  NotificationAnswer,
  NotificationDetail,
} from '../../core/notifications';
import type {
  VersionChange,
  VersionEntry,
} from '../../core/shared/versions.gen';
import type { Ctx } from '../context';
import { NotificationBody, asksInline } from '../notification-parts';
import { createVersions } from '../NotificationHistory';
import type { Version } from '../NotificationHistory';
import type { NotificationActions } from '../Notifications';
import { answeredText, NotificationUrl } from './notification-words';
import { Code, Words, stampText } from './parts';

const dayStamp = (iso: string) => stampText(iso).slice(5);

function fieldName(change: VersionChange): string {
  switch (change) {
    case 'status':
      return t('web.notifications.versions.field.status');
    case 'format':
      return t('web.notifications.versions.field.format');
    case 'title':
      return t('web.notifications.versions.field.title');
    case 'summary':
      return t('web.notifications.versions.field.summary');
    case 'body':
      return t('web.notifications.versions.field.body');
    case 'content':
      return t('web.notifications.versions.field.content');
    case 'link':
      return t('web.notifications.versions.field.link');
    case 'data':
      return t('web.notifications.versions.field.data');
    case 'question':
      return t('web.notifications.versions.field.question');
    case 'questionRemoved':
      return t('web.notifications.versions.field.questionRemoved');
  }
}

export function NotificationVersions(props: {
  ctx: Ctx;
  id: string;
  actions: NotificationActions;
  /** With each version's data, too. */
  data?: boolean;
}) {
  const { ctx, id, actions } = props;
  const state = createVersions(ctx, id, actions.state, {
    compareData: props.data,
  });
  const failure = () => (
    <View
      role="alert"
      class="flex-row flex-wrap items-center justify-between gap-2"
    >
      <Words size="sm">{t('web.notifications.versions.loadFailed')}</Words>
      <Button
        size="sm"
        label={t('web.common.tryAgain')}
        onPress={() => void state.load()}
      />
    </View>
  );
  return (
    <If
      when={state.current()}
      else={
        <If when={state.failed() || state.gone()} else={<Skeleton lines={3} />}>
          {failure()}
        </If>
      }
    >
      {(item) => (
        <View class="gap-4 self-stretch">
          <If when={item().recalledAt}>
            {(at) => (
              <View class="rounded-(--radius-md) bg-surface-sunken px-3 py-2.5">
                <Words size="sm">
                  {t('web.notifications.versions.recalledNote', {
                    source: item().sourceName,
                    time: dayStamp(at()),
                  })}
                </Words>
              </View>
            )}
          </If>
          <Each of={state.versions()} key={(entry) => entry.key}>
            {(entry) => (
              <VersionItem
                entry={entry}
                item={item}
                answer={() =>
                  entry().lastOfRound
                    ? state.answerOf(entry().replyRound)
                    : undefined
                }
                data={props.data === true}
                actions={actions}
              />
            )}
          </Each>
          <If when={state.failed()}>{failure()}</If>
          <If when={state.hasMore()}>
            <View class="items-start">
              <Button
                label={t('web.notifications.versions.more')}
                loading={state.loadingMore()}
                onPress={() => void state.more()}
              />
            </View>
          </If>
        </View>
      )}
    </If>
  );
}

function VersionItem(props: {
  entry: () => VersionEntry<Version>;
  item: () => NotificationDetail;
  answer: () => NotificationAnswer | null | undefined;
  data: boolean;
  actions: NotificationActions;
}) {
  const { entry, item } = props;
  const original = () => !entry().current && entry().number === 1;
  const label = () =>
    entry().current
      ? item().recalledAt
        ? t('web.notifications.versions.beforeRecall')
        : t('web.notifications.versions.current')
      : original()
        ? t('web.notifications.versions.original')
        : t('web.notifications.versions.version', { number: entry().number });
  const when = () => {
    const { from, to, current } = entry();
    if (!to)
      return t('web.notifications.versions.since', { time: dayStamp(from) });
    const span = { from: dayStamp(from), to: dayStamp(to) };
    return current && item().recalledAt
      ? t('web.notifications.versions.untilRecall', span)
      : t('web.notifications.versions.range', span);
  };
  return (
    <View class="gap-1.5 self-stretch">
      <View class="flex-row flex-wrap items-center gap-x-2 gap-y-1">
        <View
          class={`h-5.5 justify-center rounded-full px-2 ${entry().current ? 'bg-primary-tint' : original() ? 'bg-foreground' : 'bg-surface-sunken'}`}
        >
          <Text
            class={`text-caption font-heading ${entry().current ? 'text-primary-strong' : original() ? 'text-background' : 'text-neutral-strong'}`}
          >
            {label()}
          </Text>
        </View>
        <Words size="xs" tone="muted">
          {when()}
        </Words>
      </View>
      <If when={entry().changes.length > 0}>
        <Words size="xs" tone="muted" strong>
          {t('web.notifications.versions.changes', {
            fields: entry().changes.map(fieldName).join(' · '),
          })}
        </Words>
      </If>
      <View
        class={`gap-2 rounded-(--radius-lg) border border-hairline px-3.5 py-3 ${entry().current ? 'bg-card' : 'bg-surface-sunken'}`}
      >
        <Each of={[`${entry().key} ${props.answer()?.respondedAt ?? ''}`]}>
          {() => {
            const shown = untracked(entry);
            return (
              <NotificationBody
                shown={shown}
                answer={untracked(props.answer) ?? null}
                editedAt={shown.current ? untracked(item).editedAt : shown.to}
                onLinkPress={props.actions.openLink}
                selectable
                bare
              />
            );
          }}
        </Each>
        <If when={entry().url}>
          {(url) => (
            <NotificationUrl url={url()} open={props.actions.openLink} />
          )}
        </If>
        <If
          when={
            entry().reply &&
            (!asksInline(entry().content, entry().reply) ||
              props.answer() !== undefined)
              ? entry().reply
              : null
          }
        >
          {(reply) => (
            <View class="gap-1.5 border-t border-hairline pt-2">
              <Each
                of={asksInline(entry().content, reply()) ? [] : reply().fields}
                key={(field) => field.id}
              >
                {(field) => (
                  <View class="gap-0.5">
                    <If when={field().label}>
                      <Words size="sm" strong>
                        {t('web.notifications.versions.question', {
                          label: field().label,
                        })}
                      </Words>
                    </If>
                    <Words size="xs" tone="muted">
                      {(() => {
                        const shown = field();
                        return shown.type === 'text'
                          ? t('web.notifications.versions.textAnswer')
                          : t('web.notifications.versions.options', {
                              options: shown.options
                                .map((option) => option.label)
                                .join(' / '),
                            });
                      })()}
                    </Words>
                  </View>
                )}
              </Each>
              <If when={props.answer() !== undefined}>
                <Text
                  class={`text-control-sm font-strong ${props.answer() ? 'text-success-strong' : 'text-muted-foreground'}`}
                >
                  {(() => {
                    const answer = props.answer();
                    if (answer) return answeredText(reply(), answer);
                    return entry().current && !item().recalledAt
                      ? t('web.notifications.versions.notAnswered')
                      : t('web.notifications.versions.noAnswer');
                  })()}
                </Text>
              </If>
            </View>
          )}
        </If>
        <If when={props.data ? entry().data : null}>
          {(data) => (
            <View class="gap-1">
              <Words size="xs" tone="muted">
                {t('web.notifications.detail.data')}
              </Words>
              <Code text={data()} />
            </View>
          )}
        </If>
      </View>
    </View>
  );
}
