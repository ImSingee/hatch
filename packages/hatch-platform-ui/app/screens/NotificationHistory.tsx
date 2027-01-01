/**
 * Every version of a notification, newest first, as the phone lists them:
 * what it says now (or said when it was recalled) and each version an edit
 * replaced, in full, with the answer its question took and what changed
 * from the version before.
 */
import { cleanup } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Badge,
  Button,
  Card,
  Each,
  EmptyState,
  IconAlertTriangle,
  IconBell,
  If,
  Page,
  Row,
  Skeleton,
  Stack,
  Text,
  Toast,
  signal,
} from '@hatch/ui';
import { UiError } from '../core/errors';
import type {
  NotificationAnswer,
  NotificationDetail,
  NotificationVersion,
} from '../core/notifications';
import { oneAtATime } from '../core/promises';
import { notificationHeadline } from '../core/shared/content.gen';
import type { ReplyForm } from '../core/shared/reply.gen';
import { buildVersionList } from '../core/shared/versions.gen';
import type {
  VersionChange,
  VersionContent,
  VersionEntry,
} from '../core/shared/versions.gen';
import type { Ctx } from './context';
import { errorText, isCancelled } from './context';
import type { NotificationActions } from './Notifications';
import type { NotificationsState } from './notifications-state';
import {
  NotificationBody,
  answerText,
  asksInline,
  notificationTime,
} from './notification-parts';
import { RetryNote } from './RetryNote';

/** A version as this page lists it. */
export type Version = VersionContent & {
  key: string;
  from: string;
  to: string | null;
  text: string | null;
  data: string | null;
};

function changeLabel(change: VersionChange): string {
  switch (change) {
    case 'status':
      return t('notifications.change.status');
    case 'format':
      return t('notifications.change.format');
    case 'title':
      return t('notifications.change.title');
    case 'summary':
      return t('notifications.change.summary');
    case 'body':
      return t('notifications.change.body');
    case 'content':
      return t('notifications.change.content');
    case 'link':
      return t('notifications.change.link');
    case 'data':
      return t('notifications.change.data');
    case 'question':
      return t('notifications.change.question');
    default:
      return t('notifications.change.questionRemoved');
  }
}

function version(
  key: string,
  from: string,
  to: string | null,
  value: NotificationDetail | NotificationVersion,
): Version {
  return {
    key,
    from,
    to,
    format: value.format,
    title: value.title,
    body: value.body,
    summary: value.summary,
    content: value.content,
    text: value.text,
    url: value.url,
    reply: value.reply,
    replyRound: value.replyRound,
    data: value.data,
  };
}

/** A notification's versions as they are read, kept current until the
 * component that made this is gone. */
export function createVersions(
  ctx: Ctx,
  id: string,
  state: Pick<NotificationsState, 'onEvent'>,
  /** Compares the data its sender attached, too. */
  options: { compareData?: boolean } = {},
) {
  const current = signal<NotificationDetail | null>(null);
  const earlier = signal<NotificationVersion[]>([]);
  const answers = signal<NotificationAnswer[]>([]);
  const cursor = signal<string | null>(null);
  const failed = signal<unknown>(null);
  const gone = signal(false);
  const loadingMore = signal(false);
  const controller = new AbortController();
  cleanup(() => controller.abort());

  const fail = (error: unknown) => {
    if (isCancelled(error)) return;
    if (error instanceof UiError && error.code === 'not_found') gone.set(true);
    else failed.set(error);
  };

  /** Counts the first pages shown: a page Show earlier asked before one
   * replaced the list follows a cursor that list no longer gives. */
  const shown = { count: 0, cursor: null as string | null };

  // Read again whole after an edit: kept versions are never paired with a
  // newer notification.
  const load = oneAtATime(async () => {
    try {
      let item: NotificationDetail;
      let page: Awaited<ReturnType<typeof ctx.instance.notificationVersions>>;
      for (let attempt = 1; ; attempt += 1) {
        item = await ctx.instance.notification(id, controller.signal);
        page = await ctx.instance.notificationVersions(
          id,
          null,
          controller.signal,
        );
        // An edit between the two reads kept the version read as current:
        // read both again, so none shows twice and the new one is there.
        // So does an answer to the current round that only one of them has
        // (the instance reads versions and answers apart, so the page may
        // carry the answer to a version an edit made after it read them).
        const newest = page.versions[0]?.revision ?? 0;
        const answered =
          page.answers.find((answer) => answer.round === item.replyRound)
            ?.respondedAt ?? null;
        if (newest < item.revision && answered === item.respondedAt) break;
        // Edits kept landing: what was shown stays, under Try again.
        if (attempt === 3)
          throw new UiError('conflict', 'The history kept changing.');
      }
      const kept = earlier();
      // An answer or a recall saves a revision but no version: only a new
      // version moves the pages.
      const unchanged =
        current()?.earlierVersions === item.earlierVersions &&
        page.nextCursor === shown.cursor &&
        page.versions.every(
          (entry, index) => kept[index]?.revision === entry.revision,
        );
      current.set(item);
      if (unchanged) {
        // The same first page: the earlier pages shown, and where Show
        // earlier goes on, stand. Its answers are the newest.
        const rounds = new Set(page.answers.map((answer) => answer.round));
        answers.set([
          ...page.answers,
          ...answers().filter((answer) => !rounds.has(answer.round)),
        ]);
      } else {
        shown.count += 1;
        shown.cursor = page.nextCursor;
        earlier.set(page.versions);
        answers.set(page.answers);
        cursor.set(page.nextCursor);
      }
      failed.set(null);
    } catch (error) {
      fail(error);
    }
  });
  void load();
  cleanup(
    state.onEvent((event) => {
      if (event.type === 'notification.read') return;
      if (event.type === 'resync' || event.notificationId === id) void load();
    }),
  );

  const more = async () => {
    if (!cursor() || loadingMore()) return;
    loadingMore.set(true);
    try {
      // Twice at most: once more after the history is read again.
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        const from = cursor();
        if (!from) return;
        const read = shown.count;
        let page: Awaited<ReturnType<typeof ctx.instance.notificationVersions>>;
        try {
          page = await ctx.instance.notificationVersions(
            id,
            from,
            controller.signal,
          );
        } catch (error) {
          if (!isCancelled(error) && read === shown.count)
            Toast.error(t('notifications.versionsFailed'), errorText(error));
          return;
        }
        // Another first page replaced the list meanwhile: its own cursor
        // stands, and Show earlier goes on from there.
        if (read !== shown.count) return;
        // An answer to the current round this notification was not read
        // with may answer a version an edit made since: read it all again
        // rather than show it on the version shown. An answer leaves the
        // first page as it was, so the earlier page is asked again from
        // where it stands; a new version replaces the list.
        const item = current();
        const theirs = page.answers.find(
          (answer) => answer.round === item?.replyRound,
        );
        if (item && theirs && theirs.respondedAt !== item.respondedAt) {
          await load();
          if (read !== shown.count || failed()) return;
          continue;
        }
        earlier.set([...earlier(), ...page.versions]);
        answers.set([...answers(), ...page.answers]);
        cursor.set(page.nextCursor);
        return;
      }
    } finally {
      loadingMore.set(false);
    }
  };

  const versions = (): VersionEntry<Version>[] => {
    const item = current();
    if (!item) return [];
    return buildVersionList<Version>(
      // Keyed by its revision: an edit while the page shows draws it anew.
      version(
        `current ${item.revision}`,
        item.activityAt,
        item.recalledAt,
        item,
      ),
      earlier().map((kept) =>
        version(String(kept.revision), kept.activityAt, kept.replacedAt, kept),
      ),
      {
        total: item.earlierVersions + 1,
        compareData: options.compareData,
      },
    );
  };
  const answerOf = (round: number): NotificationAnswer | null => {
    const item = current();
    if (item?.response?.round === round) return item.response;
    return answers().find((answer) => answer.round === round) ?? null;
  };

  return {
    current,
    failed,
    gone,
    hasMore: () => cursor() !== null,
    loadingMore,
    load,
    more,
    versions,
    answerOf,
  };
}

export function NotificationHistory(props: {
  ctx: Ctx;
  id: string;
  actions: NotificationActions;
}) {
  const { ctx, id, actions } = props;
  ctx.showsAt(() => `/notifications/log/${encodeURIComponent(id)}`);
  const {
    current,
    failed,
    gone,
    hasMore,
    loadingMore,
    load,
    more,
    versions,
    answerOf,
  } = createVersions(ctx, id, actions.state);

  return (
    <Page
      title={
        current()
          ? notificationHeadline(current()!)
          : t('notifications.history.title')
      }
      description={
        current()
          ? t('notifications.history.count', {
              count: String(current()!.earlierVersions + 1),
            })
          : undefined
      }
      width="narrow"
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
          when={current()}
          else={
            failed() ? (
              <EmptyState
                icon={IconAlertTriangle}
                title={t('notifications.versionsFailed')}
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
              <If when={item().recalledAt}>
                {(at) => (
                  <Card padding="sm">
                    <Text size="sm" tone="muted">
                      {t('notifications.history.recalled', {
                        name: item().sourceName,
                        time: notificationTime(at()),
                      })}
                    </Text>
                  </Card>
                )}
              </If>
              <Each of={versions()} key={(entry) => entry.key}>
                {(entry) => (
                  <VersionView
                    entry={entry}
                    item={item}
                    answer={() =>
                      entry().lastOfRound
                        ? answerOf(entry().replyRound)
                        : undefined
                    }
                    actions={actions}
                  />
                )}
              </Each>
              <If when={hasMore()}>
                <Row>
                  <Button
                    kind="default"
                    label={t('notifications.history.showEarlier')}
                    loading={loadingMore()}
                    onPress={() => void more()}
                  />
                </Row>
              </If>
            </Stack>
          )}
        </If>
      </If>
    </Page>
  );
}

function VersionView(props: {
  entry: () => VersionEntry<Version>;
  item: () => NotificationDetail;
  /** The round's answer on the last version of a round: `null` when it
   * took none; `undefined` on the others. */
  answer: () => NotificationAnswer | null | undefined;
  actions: NotificationActions;
}) {
  const { entry, item } = props;
  const label = () => {
    const shown = entry();
    if (shown.current)
      return item().recalledAt
        ? t('notifications.history.beforeRecall')
        : t('notifications.history.current');
    return shown.number === 1
      ? t('notifications.history.original')
      : t('notifications.history.version', { number: String(shown.number) });
  };
  const when = () => {
    const shown = entry();
    return shown.to
      ? t('notifications.history.between', {
          from: notificationTime(shown.from),
          to: notificationTime(shown.to),
        })
      : t('notifications.history.since', {
          time: notificationTime(shown.from),
        });
  };
  return (
    <Stack gap="sm" align="stretch">
      <Row gap="sm" wrap>
        <Badge
          label={label()}
          tone={
            entry().current
              ? 'info'
              : entry().number === 1
                ? 'neutral'
                : 'accent'
          }
        />
        <Text size="sm" tone="muted">
          {when()}
        </Text>
      </Row>
      <If when={entry().changes.length > 0}>
        <Text size="sm" weight="strong">
          {t('notifications.history.changed', {
            changes: entry().changes.map(changeLabel).join(' · '),
          })}
        </Text>
      </If>
      {/* Built again only when its answer arrives: a kept version never
          changes. */}
      <Each of={[`${entry().key} ${props.answer()?.respondedAt ?? ''}`]}>
        {() => {
          const shown = entry();
          return (
            <NotificationBody
              shown={shown}
              answer={props.answer() ?? null}
              // A kept version was edited when it was replaced.
              editedAt={shown.current ? item().editedAt : shown.to}
              onLinkPress={props.actions.openLink}
              selectable
            />
          );
        }}
      </Each>
      <If when={entry().url}>
        {(url) => (
          <Text size="sm" tone="muted" selectable>
            {url()}
          </Text>
        )}
      </If>
      <If when={entry().reply}>
        {(reply) => (
          <Question
            reply={reply()}
            inline={asksInline(entry().content, reply())}
            answer={props.answer()}
            open={entry().current && !item().recalledAt}
          />
        )}
      </If>
    </Stack>
  );
}

/** The question a version asked and, when it took it, its answer. */
function Question(props: {
  reply: ReplyForm;
  /** The card asked it inside itself, where its inputs already show. */
  inline: boolean;
  answer: NotificationAnswer | null | undefined;
  open: boolean;
}) {
  return (
    <Stack gap="xs" align="stretch">
      <Each
        of={props.inline ? [] : props.reply.fields}
        key={(field) => field.id}
      >
        {(field) => (
          <Stack gap="none">
            <Text size="sm" weight="strong">
              {t('notifications.history.question', {
                label: field().label || t('notifications.history.chooseOne'),
              })}
            </Text>
            <Text size="sm" tone="muted">
              {(() => {
                const shown = field();
                return shown.type === 'text'
                  ? t('notifications.history.answeredInWriting')
                  : t('notifications.history.options', {
                      options: shown.options
                        .map((option) => option.label)
                        .join(' / '),
                    });
              })()}
            </Text>
          </Stack>
        )}
      </Each>
      {props.answer === undefined ? null : props.answer ? (
        <Text size="sm" tone="success" weight="strong">
          {answerText(props.reply, props.answer)}
        </Text>
      ) : (
        <Text size="sm" tone="muted">
          {props.open
            ? t('notifications.history.notAnswered')
            : t('notifications.history.nobodyAnswered')}
        </Text>
      )}
    </Stack>
  );
}
