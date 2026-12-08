/**
 * The Notifications section, as the phone and the Desk show it: every
 * notification in one stream, oldest at the top, opening at the newest.
 * What was unread when the section showed is marked, with a jump back to
 * it, and reaching the newest marks everything read on every device. A
 * notification opens its detail (its answers, deliveries and source), its
 * versions, and the section's settings (this device's push) on a stack.
 */
import { View, effect, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Avatar,
  Button,
  Card,
  ChatThread,
  Each,
  EmptyState,
  IconAlertTriangle,
  IconArrowUp,
  IconBell,
  IconChevronDown,
  IconChevronRight,
  IconChevronUp,
  IconExternalLink,
  IconHistory,
  IconMessage,
  IconPencil,
  IconSettings,
  IconTrash,
  IconButton,
  If,
  List,
  ListItem,
  Menu,
  NavStack,
  Page,
  Row,
  Skeleton,
  Stack,
  Text,
  Toast,
  createNavStack,
  onScreen,
  signal,
} from '@hatch/ui';
import type { MenuEntry } from '@hatch/ui';
import type { AppTarget } from '../core/apps';
import { UiError } from '../core/errors';
import { notificationLink } from '../core/links';
import type {
  NotificationReadState,
  NotificationSummary,
} from '../core/notifications';
import { notificationHeadline } from '../core/shared/content.gen';
import { buildTimelineRows } from '../core/shared/timeline.gen';
import type { TimelineRow } from '../core/shared/timeline.gen';
import type { ReplyAnswers } from '../core/shared/reply.gen';
import type { Ctx } from './context';
import { errorText } from './context';
import { NotificationDetail } from './NotificationDetail';
import { NotificationHistory } from './NotificationHistory';
import { NotificationSettings } from './NotificationSettings';
import {
  NotificationBody,
  answerText,
  asksInline,
  clockTime,
  contentKey,
  dayLabel,
  sourceLine,
} from './notification-parts';
import type { CardDraft } from './notification-parts';
import { JUMP_PAGES } from './notifications-state';
import type { NotificationsState } from './notifications-state';

/** How long the newest must stay on screen before it counts as read. */
const READ_AFTER_MS = 600;
/** How often a mark that failed is asked again. */
const MARK_RETRIES = 4;

type Route =
  | { name: 'stream' }
  | { name: 'detail'; id: string }
  | { name: 'history'; id: string }
  | { name: 'settings' };

/** What every page of the section does with a notification. */
export type NotificationActions = {
  state: NotificationsState;
  open: (id: string) => void;
  history: (id: string) => void;
  /** Opens a link the notification carries, here or outside. */
  openLink: (href: string) => void;
  /** The answer to the round the notification asked when it was shown;
   * a rejection's message shows on the card. */
  submit: (
    id: string,
    round: number,
  ) => (answers: ReplyAnswers) => Promise<void>;
  /** Asks, then deletes; whether it was deleted. */
  remove: (item: { id: string; headline: string }) => Promise<boolean>;
  /** What the user entered in a card not answered yet, for the version
   * and question it showed: a stream row that scrolled away is made again,
   * and the detail shows the same card. */
  draft: (item: Parameters<typeof contentKey>[0]) => CardDraft;
};

export function Notifications(props: {
  ctx: Ctx;
  state: NotificationsState;
  /** Opens an App in the Apps section, at its route. */
  openApp: (target: AppTarget) => void;
  /** A notification to show, from an opened push: kept until the section
   * shows it, which may be the first thing it does. */
  opening?: () => { notificationId: string } | null;
  /** The notification was shown. */
  onOpening?: () => void;
}) {
  const { ctx, state } = props;
  const nav = createNavStack<Route>([{ name: 'stream' }]);
  /** The section shows (whichever of its pages is on top). */
  const section = onScreen();

  // On the stack the user left, so back returns there; once only when it
  // already shows.
  effect(() => {
    const request = props.opening?.();
    if (!request) return;
    untracked(() => {
      const top = nav.routes().at(-1);
      if (top?.name !== 'detail' || top.id !== request.notificationId)
        nav.push({ name: 'detail', id: request.notificationId });
      props.onOpening?.();
    });
  });

  /** A deleted notification's pages leave the stack, wherever they are:
   * a page pushed above them meanwhile (another notification, opened from
   * a push) stays on top. */
  const leave = (id: string) =>
    nav.setRoutes(
      untracked(nav.routes).filter(
        (route) =>
          (route.name !== 'detail' && route.name !== 'history') ||
          route.id !== id,
      ),
    );

  const openLink = (href: string) => {
    const link = notificationLink(href, ctx.instance.origin);
    if (!link) {
      Toast.error(t('notifications.linkBlocked'));
      return;
    }
    if (link.kind === 'notification') {
      nav.push({ name: 'detail', id: link.id });
      return;
    }
    // An App opens in the Apps section where the host runs Apps, else its
    // page on the instance.
    if (link.kind === 'app' && ctx.host.apps) {
      props.openApp({ appId: null, slug: link.slug, route: link.route });
      return;
    }
    const url =
      link.kind === 'app'
        ? `${ctx.instance.origin}/app/${encodeURIComponent(link.slug)}/${
            link.route ? `#${link.route}` : ''
          }`
        : link.url;
    ctx.host
      .openUrl(url)
      .catch((error) =>
        Toast.error(t('notifications.linkFailed'), errorText(error)),
      );
  };

  /** Drafts by `contentKey`: a new version, question or answer starts
   * afresh. */
  const drafts = new Map<string, ReplyAnswers>();
  const counter = () => signal(0);
  /** How many times each draft changed, for the cards that show it. */
  const changes = new Map<string, ReturnType<typeof counter>>();
  const changesOf = (key: string) => {
    let count = changes.get(key);
    if (!count) {
      count = counter();
      changes.set(key, count);
    }
    return count;
  };

  const actions: NotificationActions = {
    state,
    draft: (item) => {
      const key = contentKey(item);
      const count = changesOf(key);
      const taken = untracked(count);
      let own = 0;
      return {
        draft: () => drafts.get(key) ?? null,
        onChange: (answers) => {
          drafts.set(key, answers);
          // Counted as its own before the count moves: the card that
          // made the change is not made again under the user's hands.
          own += 1;
          count.set(untracked(count) + 1);
        },
        elsewhere: () => count() - taken - own,
      };
    },
    open: (id) => nav.push({ name: 'detail', id }),
    history: (id) => nav.push({ name: 'history', id }),
    openLink,
    submit: (id, round) => async (answers) => {
      try {
        await state.respond(id, round, answers);
        for (const key of drafts.keys())
          if (key.startsWith(`${id} `)) drafts.delete(key);
      } catch (error) {
        if (error instanceof UiError && error.code === 'conflict') {
          // Answered elsewhere, or a new question: the reload shows which.
          // The card keeps its question until then: it was not answered.
          Toast.show({
            title: t('notifications.answerConflict'),
            tone: 'info',
          });
          throw new Error(t('notifications.answerConflict'), { cause: error });
        }
        throw new Error(errorText(error), { cause: error });
      }
    },
    remove: async (item) => {
      const confirmed = await AlertDialog.confirm({
        title: t('notifications.deleteTitle', { title: item.headline }),
        description: t('notifications.deleteDescription'),
        confirmLabel: t('notifications.delete'),
        cancelLabel: t('notifications.cancel'),
        destructive: true,
      });
      if (!confirmed) return false;
      try {
        await state.remove(item.id);
        Toast.success(t('notifications.deleted'));
        return true;
      } catch (error) {
        Toast.error(t('notifications.deleteFailed'), errorText(error));
        return false;
      }
    },
  };

  return (
    <NavStack stack={nav}>
      {(route) => {
        switch (route.name) {
          case 'detail':
            return (
              <NotificationDetail
                ctx={ctx}
                id={route.id}
                actions={actions}
                onGone={() => leave(route.id)}
              />
            );
          case 'history':
            return (
              <NotificationHistory ctx={ctx} id={route.id} actions={actions} />
            );
          case 'settings':
            return <NotificationSettings ctx={ctx} />;
          default:
            return (
              <Stream
                actions={actions}
                section={section}
                onSettings={() => nav.push({ name: 'settings' })}
              />
            );
        }
      }}
    </NavStack>
  );
}

/** The quiet groups opened, by row key. */
type OpenGroups = {
  (): ReadonlySet<string>;
  set: (next: ReadonlySet<string>) => void;
};

/** A point in timeline order: activity time, then id. */
type Position = { at: number; id: string };

function positionOf(item: NotificationSummary): Position {
  return { at: Date.parse(item.activityAt), id: item.id };
}

/** Whether `a` comes after `b` in timeline order. */
function isAfter(a: Position, b: Position): boolean {
  return a.at === b.at ? a.id > b.id : a.at > b.at;
}

/**
 * The notifications that were unread when the section showed, as far as
 * the stream lists them: past the read position then and counted by the
 * instance, among what the stream first listed while it showed or loaded
 * since from older pages. Each keeps its place here when an edit later
 * moves it, and one that arrives later is not among them.
 */
type Baseline = {
  listed: ReadonlySet<string>;
  /** The oldest one listed then. */
  oldest: Position;
  /** What was listed reached the read position: no unread one lay in
   * older pages. */
  complete: boolean;
  unread: ReadonlyMap<string, Position>;
};

/** Where the unread notifications started when the section showed. */
type Opened = {
  /** The read state it was taken from. */
  from: NotificationReadState;
  /** The read position then; `null` when the instance did not say, and
   * the instance's count stands as it was. */
  readThrough: Position | null;
  firstUnreadId: string | null;
  count: number;
  /** `null` until the stream lists notifications. */
  baseline: Baseline | null;
};

function readPosition(read: NotificationReadState): Position | null {
  const at =
    read.readThroughAt === null ? Number.NaN : Date.parse(read.readThroughAt);
  if (Number.isNaN(at)) return null;
  // With no notification read yet, nothing at that very time is unread.
  return { at, id: read.readThroughId ?? '\uffff' };
}

/** `items` (oldest first) as the stream first listed them while the
 * section showed. `older`: older pages are not loaded. `counts`: whether
 * the instance counts one past the read position as unread. */
function baselineOf(
  opened: Opened,
  readThrough: Position,
  items: readonly NotificationSummary[],
  older: boolean,
  counts: (item: NotificationSummary) => boolean,
): Baseline {
  const listed = new Set(items.map((item) => item.id));
  const oldest = positionOf(items[0]!);
  return {
    listed,
    oldest,
    complete:
      !older ||
      !isAfter(oldest, readThrough) ||
      (opened.firstUnreadId !== null && listed.has(opened.firstUnreadId)),
    unread: new Map(
      items
        .filter(
          (item) => counts(item) && isAfter(positionOf(item), readThrough),
        )
        .map((item) => [item.id, positionOf(item)]),
    ),
  };
}

/** `baseline` with the unread ones loaded since from older pages; the same
 * object when there are none. */
function withOlder(
  baseline: Baseline,
  readThrough: Position,
  items: readonly NotificationSummary[],
  counts: (item: NotificationSummary) => boolean,
): Baseline {
  const found = items.filter((item) => {
    const at = positionOf(item);
    return (
      !baseline.listed.has(item.id) &&
      !baseline.unread.has(item.id) &&
      isAfter(baseline.oldest, at) &&
      isAfter(at, readThrough) &&
      counts(item)
    );
  });
  if (found.length === 0) return baseline;
  const unread = new Map(baseline.unread);
  for (const item of found) unread.set(item.id, positionOf(item));
  return { ...baseline, unread };
}

/**
 * The unread marker: what was unread when the section showed, less what is
 * known to be deleted since, whenever and in whatever order the deletion
 * and the reads arrived. Unread ones in older pages not loaded count as
 * the instance counted them then, less the first of them when it is
 * deleted (the one unread there the section knows by name).
 */
type Marker = {
  count: number;
  /** The first unread one, where it is known: `null` while it lies in
   * older pages not loaded and was deleted, or with none left. */
  firstUnreadId: string | null;
  /** The first unread one was deleted in older pages not loaded, and
   * others unread are there: older pages load to find them. */
  olderUnread: boolean;
  /** The oldest unread one loaded: the first, once no older page is
   * left to hold another. */
  oldestLoaded: string | null;
};

function unreadMarker(
  opened: Opened | null,
  deleted: ReadonlySet<string>,
): Marker {
  const none = { olderUnread: false, oldestLoaded: null };
  if (!opened) return { count: 0, firstUnreadId: null, ...none };
  const { baseline } = opened;
  if (!baseline || opened.firstUnreadId === null)
    return {
      count: opened.count,
      firstUnreadId: opened.firstUnreadId,
      ...none,
    };
  const first = opened.firstUnreadId;
  const left = [...baseline.unread].filter(([id]) => !deleted.has(id));
  const firstGone = deleted.has(first) && !baseline.unread.has(first);
  const beyond = baseline.complete
    ? 0
    : Math.max(opened.count - baseline.unread.size - (firstGone ? 1 : 0), 0);
  const count = left.length + beyond;
  const oldest =
    left.reduce<[string, Position] | null>(
      (found, entry) =>
        found === null || isAfter(found[1], entry[1]) ? entry : found,
      null,
    )?.[0] ?? null;
  if (count === 0) return { count, firstUnreadId: null, ...none };
  if (beyond === 0) return { count, firstUnreadId: oldest, ...none };
  if (!firstGone) return { count, firstUnreadId: first, ...none };
  return {
    count,
    firstUnreadId: null,
    olderUnread: true,
    oldestLoaded: oldest,
  };
}

function Stream(props: {
  actions: NotificationActions;
  section: () => boolean;
  onSettings: () => void;
}) {
  const { actions } = props;
  const { state } = actions;
  /** The stream is the top page of the shown section. */
  const shown = onScreen();
  const opened = signal<Opened | null>(null);
  const jumped = signal(false);
  const jumping = signal(false);
  const scrollTo = signal<{ key: string } | null>(null);
  /** The rows on screen, as the thread last reported them. */
  const viewable = signal<readonly string[]>([]);
  const quietOpen = signal<ReadonlySet<string>>(new Set());

  // Each time the section shows, what is unread then is marked; while it is
  // away, notifications that move are not marked. It is taken from a read
  // state asked for after every deletion known, and until the stream lists
  // notifications it follows a newer one the user has not read past: what
  // it counts and what is listed agree on every deletion. What the stream
  // first lists then, and what older pages add, is what was unread.
  effect(() => {
    if (!props.section()) {
      untracked(() => opened.set(null));
      return;
    }
    const read = state.readState();
    const current = state.readCurrent();
    const items = state.items();
    untracked(() => {
      const before = opened();
      let marked = before;
      if (
        read &&
        current &&
        (!marked ||
          (!marked.baseline &&
            marked.from !== read &&
            marked.from.readThroughId === read.readThroughId &&
            marked.from.readThroughAt === read.readThroughAt))
      )
        marked = {
          from: read,
          readThrough: readPosition(read),
          firstUnreadId: read.firstUnreadId,
          count: read.unreadCount,
          baseline: null,
        };
      if (!marked) return;
      const { readThrough } = marked;
      if (readThrough && items.length > 0 && (marked.baseline || current)) {
        const baseline = withOlder(
          marked.baseline ??
            baselineOf(
              marked,
              readThrough,
              items,
              state.hasEarlier(),
              state.countsUnread,
            ),
          readThrough,
          items,
          state.countsUnread,
        );
        if (baseline !== marked.baseline) marked = { ...marked, baseline };
      }
      if (marked === before) return;
      opened.set(marked);
      if (before) return;
      jumped.set(false);
      state.clearMarkers();
    });
  });

  /** What was unread when the section showed, less what was deleted. */
  const marker = () => unreadMarker(opened(), state.deleted());

  /** Where the unread divider stands: the first unread one, or, when it
   * was deleted in older pages, the oldest loaded once none are left. */
  const firstUnread = () =>
    marker().firstUnreadId ??
    (state.hasEarlier() ? null : marker().oldestLoaded);
  const rows = () =>
    buildTimelineRows(state.items(), state.markers(), firstUnread());
  /** The newest row is on screen: one added since the thread last
   * reported is not, until it reports it. A quiet group is one row: a
   * notification joining the last one counts as shown while the group's
   * row shows, though in an opened, long group it may be below the
   * screen (low priority only; a closed group shows its count). */
  const atEnd = () => {
    const last = rows().at(-1)?.key;
    return last !== undefined && viewable().includes(last);
  };

  // The newest on screen for a moment marks the stream read through it. A
  // mark that failed is asked again a few times, waiting longer each time,
  // while that newest one still shows; once they run out, the stream
  // showing it again, or a read state read since, starts them over.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const failedMarks = signal({ key: '', count: 0 });
  const noFailures = () => {
    if (untracked(failedMarks).count > 0)
      failedMarks.set({ key: '', count: 0 });
  };
  effect(() => {
    state.readState();
    untracked(noFailures);
  });
  effect(() => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    if (!shown() || !atEnd()) {
      untracked(noFailures);
      return;
    }
    if (state.unread() === 0) return;
    const newest = state.items().at(-1);
    if (!newest) return;
    const key = `${newest.id} ${newest.activityAt}`;
    const failed = failedMarks();
    const failures = failed.key === key ? failed.count : 0;
    if (failures > MARK_RETRIES) return;
    timer = setTimeout(
      () => {
        timer = undefined;
        if (!untracked(atEnd) || !untracked(shown)) return;
        void state.markRead(newest).then((marked) => {
          if (!marked) failedMarks.set({ key, count: failures + 1 });
        });
      },
      READ_AFTER_MS * 2 ** failures,
    );
  });

  const jump = async () => {
    if (jumping()) return;
    jumping.set(true);
    try {
      // The first unread one was deleted in older pages: they load until
      // the unread ones there are found, or they run out.
      for (
        let page = 0;
        marker().olderUnread &&
        page < JUMP_PAGES &&
        (await state.loadEarlier());
        page += 1
      );
      const id = firstUnread();
      if (id && (await state.loadUntil(id))) {
        jumped.set(true);
        scrollTo.set({ key: 'unread' });
      } else Toast.show({ title: t('notifications.jumpTooFar'), tone: 'info' });
    } catch (error) {
      Toast.error(t('notifications.loadFailed'), errorText(error));
    } finally {
      jumping.set(false);
    }
  };

  const loadOlder = () => {
    if (!state.hasEarlier()) return;
    state
      .loadEarlier()
      .catch((error) =>
        Toast.error(t('notifications.loadFailed'), errorText(error)),
      );
  };

  const unreadCount = () => marker().count;

  return (
    <Page
      title={t('notifications.title')}
      scroll={false}
      actions={
        <IconButton
          icon={IconSettings}
          label={t('notifications.settings.title')}
          onPress={props.onSettings}
        />
      }
    >
      <If
        when={
          unreadCount() > 0 &&
          !jumped() &&
          (marker().firstUnreadId !== null || marker().olderUnread)
        }
      >
        <Row justify="center">
          <Button
            kind="tint"
            size="sm"
            icon={IconArrowUp}
            loading={jumping()}
            label={
              unreadCount() === 1
                ? t('notifications.jump.one')
                : t('notifications.jump.other', {
                    count: String(unreadCount()),
                  })
            }
            onPress={() => void jump()}
          />
        </Row>
      </If>
      <If when={Boolean(state.loadFailed()) && state.items().length > 0}>
        <Card padding="sm">
          <Row justify="between" wrap>
            <Text size="sm" tone="danger">
              {t('notifications.refreshFailed')}
            </Text>
            <Button
              size="sm"
              label={t('app.retry')}
              onPress={() => void state.reload()}
            />
          </Row>
        </Card>
      </If>
      <ChatThread
        label={t('notifications.title')}
        items={rows()}
        getKey={(row) => row.key}
        onLoadOlder={loadOlder}
        loadingOlder={state.loadingEarlier()}
        onViewable={(keys) => {
          viewable.set(keys);
          if (keys.includes('unread')) jumped.set(true);
        }}
        scrollTo={scrollTo()}
        empty={
          state.loading() ? (
            <Stack gap="md" align="stretch">
              <Skeleton />
              <Skeleton />
              <Skeleton />
            </Stack>
          ) : state.loadFailed() ? (
            <EmptyState
              icon={IconAlertTriangle}
              title={t('notifications.loadFailed')}
              description={errorText(state.loadFailed())}
              action={{
                label: t('app.retry'),
                onPress: () => void state.reload(),
              }}
            />
          ) : (
            <EmptyState
              icon={IconBell}
              title={t('notifications.emptyTitle')}
              description={t('notifications.emptyDescription')}
            />
          )
        }
        renderItem={(row) => (
          // A row keeps its key when a notification is recalled: what it
          // shows is built again for its new kind.
          <Each of={[row().kind]}>
            {(kind) => (
              <TimelineRowView
                kind={kind()}
                row={row}
                actions={actions}
                unread={unreadCount}
                quietOpen={quietOpen}
              />
            )}
          </Each>
        )}
      />
    </Page>
  );
}

function TimelineRowView(props: {
  kind: TimelineRow['kind'];
  row: () => TimelineRow<NotificationSummary>;
  actions: NotificationActions;
  unread: () => number;
  quietOpen: OpenGroups;
}) {
  const { row, actions } = props;
  switch (props.kind) {
    case 'day':
      return (
        <Divided>
          <Text size="sm" tone="muted">
            {(() => {
              const current = row();
              return current.kind === 'day' ? dayLabel(current.date) : '';
            })()}
          </Text>
        </Divided>
      );
    case 'unread':
      return (
        <Divided accent>
          <Text size="sm" tone="accent" weight="strong">
            {props.unread() === 1
              ? t('notifications.unreadBelow.one')
              : t('notifications.unreadBelow.other', {
                  count: String(props.unread()),
                })}
          </Text>
        </Divided>
      );
    case 'moved':
      return (
        <Row gap="xs" justify="center">
          <Text size="sm" tone="muted">
            {(() => {
              const current = row();
              if (current.kind !== 'moved') return '';
              return current.sourceNames.length === 1
                ? t('notifications.movedOne', { name: current.sourceNames[0] })
                : t('notifications.movedMany', {
                    count: String(current.sourceNames.length),
                  });
            })()}
          </Text>
        </Row>
      );
    case 'recalled': {
      const current = untracked(row);
      if (current.kind !== 'recalled') return null;
      const item = current.item;
      return (
        <Row gap="sm" wrap>
          <Text size="sm" tone="muted">
            {t('notifications.recalledLine', {
              name: item.sourceName,
              headline: notificationHeadline(item),
            })}
          </Text>
          <Button
            kind="subtle"
            size="sm"
            icon={IconHistory}
            label={t('notifications.viewOriginal')}
            onPress={() => actions.history(item.id)}
          />
        </Row>
      );
    }
    case 'quiet':
      return <QuietGroup row={row} actions={actions} open={props.quietOpen} />;
    default:
      return (
        // Built again only for a new version, question or answer: a draft
        // in its card stays while the stream reloads around it.
        <Each
          of={(() => {
            const current = row();
            return current.kind === 'item' ? [current.item] : [];
          })()}
          key={contentKey}
        >
          {(item) => <Entry item={untracked(item)} actions={actions} />}
        </Each>
      );
  }
}

function Divided(props: { accent?: boolean; children: JSX.Element }) {
  const line = props.accent
    ? 'h-px flex-1 bg-primary'
    : 'h-px flex-1 bg-hairline';
  return (
    <Row gap="sm">
      <View class={line} />
      {props.children}
      <View class={line} />
    </Row>
  );
}

/** Low priority notifications that ask nothing, in one group a press
 * opens. */
function QuietGroup(props: {
  row: () => TimelineRow<NotificationSummary>;
  actions: NotificationActions;
  open: OpenGroups;
}) {
  const key = untracked(props.row).key;
  const items = () => {
    const current = props.row();
    return current.kind === 'quiet' ? current.items : [];
  };
  const isOpen = () => props.open().has(key);
  const toggle = () => {
    const next = new Set(untracked(props.open));
    if (next.has(key)) next.delete(key);
    else next.add(key);
    props.open.set(next);
  };
  return (
    <Card padding="sm">
      <Stack gap="xs">
        <Row justify="between">
          <Button
            kind="subtle"
            size="sm"
            icon={IconBell}
            iconEnd={isOpen() ? IconChevronUp : IconChevronDown}
            label={
              items().length === 1
                ? t('notifications.quiet.one')
                : t('notifications.quiet.other', {
                    count: String(items().length),
                  })
            }
            onPress={toggle}
          />
          <Text size="sm" tone="muted">
            {clockTime(items().at(-1)?.activityAt ?? '')}
          </Text>
        </Row>
        <If when={isOpen()}>
          <List
            items={items()}
            getKey={(item) => item.id}
            renderItem={(item) => (
              <ListItem
                title={notificationHeadline(item())}
                description={item().sourceName}
                value={clockTime(item().activityAt)}
                onPress={() => props.actions.open(item().id)}
                menu={[
                  {
                    label: t('notifications.delete'),
                    icon: IconTrash,
                    destructive: true,
                    onSelect: () =>
                      void props.actions.remove({
                        id: item().id,
                        headline: notificationHeadline(item()),
                      }),
                  },
                ]}
              />
            )}
          />
        </If>
      </Stack>
    </Card>
  );
}

/** One notification: who sent it and when, its content and its answer,
 * built once per version of it. */
function Entry(props: {
  item: NotificationSummary;
  actions: NotificationActions;
}) {
  const { item, actions } = props;
  const inline = asksInline(item.content, item.reply);
  const awaiting = Boolean(item.reply && !item.response && !item.recalledAt);
  const draft = awaiting && inline ? actions.draft(item) : undefined;
  const headline = notificationHeadline(item);
  const menu: MenuEntry[] = [
    {
      label: t('notifications.details'),
      icon: IconChevronRight,
      onSelect: () => actions.open(item.id),
    },
    ...(item.url
      ? [
          {
            label: t('notifications.openLink'),
            icon: IconExternalLink,
            onSelect: () => actions.openLink(item.url!),
          },
        ]
      : []),
    ...(item.earlierVersions > 0
      ? [
          {
            label: t('notifications.viewHistory'),
            icon: IconHistory,
            onSelect: () => actions.history(item.id),
          },
        ]
      : []),
    'separator',
    {
      label: t('notifications.delete'),
      icon: IconTrash,
      destructive: true,
      onSelect: () => void actions.remove({ id: item.id, headline }),
    },
  ];
  return (
    <Stack gap="sm">
      <Row gap="sm">
        <Avatar
          size="sm"
          name={item.sourceName || '?'}
          shape={item.sourceType === 'user' ? 'circle' : 'tile'}
          colorKey={item.sourceId ?? item.sourceName}
        />
        <Row gap="sm" grow>
          <Text size="sm" weight="strong" lines={1}>
            {sourceLine(item)}
          </Text>
          <Text size="sm" tone="muted">
            {clockTime(item.activityAt)}
          </Text>
        </Row>
        <Menu
          label={t('notifications.more', { title: headline })}
          items={menu}
        />
      </Row>
      <NotificationBody
        shown={item}
        answer={item.response}
        editedAt={item.editedAt}
        onSubmit={
          awaiting && inline
            ? actions.submit(item.id, item.replyRound)
            : undefined
        }
        draft={draft}
        onLinkPress={actions.openLink}
      />
      {awaiting && !inline ? (
        <Row>
          <Button
            kind="tint"
            size="sm"
            icon={IconMessage}
            label={t('notifications.answer')}
            onPress={() => actions.open(item.id)}
          />
        </Row>
      ) : item.reply && item.response ? (
        <Text size="sm" tone="success">
          {answerText(item.reply, item.response)}
        </Text>
      ) : null}
      <Row gap="xs" wrap>
        {item.url ? (
          <Button
            kind="subtle"
            size="sm"
            icon={IconExternalLink}
            label={t('notifications.openLink')}
            onPress={() => actions.openLink(item.url!)}
          />
        ) : null}
        {item.earlierVersions > 0 ? (
          <Button
            kind="subtle"
            size="sm"
            icon={IconPencil}
            label={
              item.earlierVersions === 1
                ? t('notifications.edited.one')
                : t('notifications.edited.other', {
                    count: String(item.earlierVersions),
                  })
            }
            onPress={() => actions.history(item.id)}
          />
        ) : null}
        <Button
          kind="subtle"
          size="sm"
          iconEnd={IconChevronRight}
          label={t('notifications.details')}
          onPress={() => actions.open(item.id)}
        />
      </Row>
    </Stack>
  );
}
