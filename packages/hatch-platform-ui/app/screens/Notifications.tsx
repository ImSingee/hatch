/**
 * The Notifications section, as the phone and the Desk show it: every
 * notification in one stream, oldest at the top, opening at the newest.
 * What was unread when the section showed is marked, with a jump back to
 * it, and reaching the newest marks everything read on every device. A
 * notification opens its detail (its answers, deliveries and source), its
 * versions, the delivery log and the section's settings (this device's
 * push) on a stack.
 */
import { Text as BaseText, View, effect, lifecycle, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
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
  IconListCheck,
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
  memo,
  onScreen,
  signal,
} from '@hatch/ui';
import { PhonePageContext, RowMenu, deskPhone } from '@hatch/ui/surfaces';
import type { MenuEntry } from '@hatch/ui';
import type { AppTarget } from '../core/apps';
import { UiError, isCancelled } from '../core/errors';
import { notificationLink } from '../core/links';
import type { NotificationSummary } from '../core/notifications';
import { notificationHeadline } from '../core/shared/content.gen';
import { buildTimelineRows } from '../core/shared/timeline.gen';
import type { TimelineRow } from '../core/shared/timeline.gen';
import type { ReplyAnswers } from '../core/shared/reply.gen';
import type { Ctx } from './context';
import { titleSearch } from './Search';
import { errorText } from './context';
import { NotificationDetail } from './NotificationDetail';
import { NotificationHistory } from './NotificationHistory';
import { NotificationLog } from './NotificationLog';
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
import type { NotificationsState } from './notifications-state';
import type { Screens } from './screens';
import { DeskModeContext } from './desk-mode';
import { LogWindow, TimelineWindow } from './desk/NotificationWindows';
import type { StreamView } from './desk/Timeline';
import { OnDesk } from './OnDesk';

/** How long the newest must stay on screen before it counts as read. */
const READ_AFTER_MS = 600;
/** How often a mark that failed is asked again. */
const MARK_RETRIES = 4;

type Route =
  | { name: 'stream' }
  | { name: 'detail'; id: string }
  | { name: 'history'; id: string }
  | { name: 'log' }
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
  remove: (item: {
    id: string;
    headline: string;
    /** Destinations have it, and keep their copies. */
    delivered?: boolean;
  }) => Promise<boolean>;
  /** What the user entered in a card not answered yet, for the version
   * and question it showed: a stream row that scrolled away is made again,
   * and the detail shows the same card. */
  draft: (item: Parameters<typeof contentKey>[0]) => CardDraft;
};

export function Notifications(props: {
  ctx: Ctx;
  /** The notification settings. */
  Settings: Screens['DeliverySettings'];
  state: NotificationsState;
  /** Opens an App in the Apps section, at its route. */
  openApp: (target: AppTarget) => void;
  /** A notification to show, from an opened push or a link: kept until
   * the section shows it, which may be the first thing it does. `null`: the
   * stream, with no page over it (a link to the section), or its delivery
   * log (`log`). */
  opening?: () => { notificationId: string | null; log?: true } | null;
  /** The notification was shown. */
  onOpening?: () => void;
}) {
  const { ctx, state, Settings } = props;
  const nav = createNavStack<Route>([{ name: 'stream' }]);
  /** In a window on a desk: the log is beside the one open, and what an
   * edited one said before shows beside the stream. */
  const desk = DeskModeContext();
  const versionsOf = signal<string | null>(null);
  /** The section shows (whichever of its pages is on top). */
  const section = onScreen();

  // On the stack the user left, so back returns there; once only when it
  // already shows.
  effect(() => {
    const request = props.opening?.();
    if (!request) return;
    untracked(() => {
      const top = nav.routes().at(-1);
      const id = request.notificationId;
      if (request.log) {
        if (top?.name !== 'log')
          nav.setRoutes([{ name: 'stream' }, { name: 'log' }]);
      } else if (id === null) nav.popToRoot();
      else if (top?.name !== 'detail' || top.id !== id)
        nav.push({ name: 'detail', id });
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
    ctx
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
    open: (id) =>
      untracked(desk)
        ? nav.setRoutes([
            { name: 'stream' },
            { name: 'log' },
            { name: 'detail', id },
          ])
        : nav.push({ name: 'detail', id }),
    history: (id) =>
      untracked(desk)
        ? versionsOf.set(untracked(versionsOf) === id ? null : id)
        : nav.push({ name: 'history', id }),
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
        ...(untracked(desk)
          ? {
              title: t('web.notifications.delete.title'),
              description: [
                item.headline,
                t('web.notifications.delete.body'),
                item.delivered
                  ? t('web.notifications.delete.delivered')
                  : t('web.notifications.delete.undelivered'),
              ].join('\n\n'),
            }
          : {
              title: t('notifications.deleteTitle', { title: item.headline }),
              description: t('notifications.deleteDescription'),
            }),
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

  const toSettings = () =>
    void ctx
      .openUrl(`${ctx.instance.origin}/settings/notifications`)
      .catch((error) => Toast.error(errorText(error)));
  const inWindow = () => {
    const top = () => nav.routes().at(-1);
    const openId = () => {
      const route = top();
      return route?.name === 'detail' || route?.name === 'history'
        ? route.id
        : null;
    };
    const inLog = memo(() => openId() !== null || top()?.name === 'log');
    return (
      <If
        when={inLog()}
        else={
          <Stream
            actions={actions}
            section={section}
            covered={ctx.host.covered}
            onLog={() => nav.push({ name: 'log' })}
            onSettings={toSettings}
            window={(stream) => (
              <TimelineWindow
                ctx={ctx}
                actions={actions}
                stream={stream}
                versionsOf={versionsOf}
                closeVersions={() => versionsOf.set(null)}
                onLog={() => nav.push({ name: 'log' })}
                onSetUp={toSettings}
              />
            )}
          />
        }
      >
        {() => (
          <LogWindow
            ctx={ctx}
            actions={actions}
            open={openId}
            onTimeline={() => nav.popToRoot()}
            onSettings={toSettings}
            onGone={() => nav.setRoutes([{ name: 'stream' }, { name: 'log' }])}
          />
        )}
      </If>
    );
  };
  const inPages = () => (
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
          case 'log':
            return (
              <NotificationLog
                ctx={ctx}
                actions={actions}
                onSettings={() => nav.push({ name: 'settings' })}
              />
            );
          case 'settings':
            ctx.showsAt(() => '/settings/notifications');
            return <Settings ctx={ctx} />;
          default:
            return (
              <Stream
                actions={actions}
                section={section}
                covered={ctx.host.covered}
                onLog={() => nav.push({ name: 'log' })}
                onSettings={() => nav.push({ name: 'settings' })}
              />
            );
        }
      }}
    </NavStack>
  );
  return <OnDesk desk={inWindow} else={inPages} />;
}

/** The quiet groups opened, by row key. */
type OpenGroups = {
  (): ReadonlySet<string>;
  set: (next: ReadonlySet<string>) => void;
};

function Stream(props: {
  actions: NotificationActions;
  section: () => boolean;
  /** An App fills the screen over the UI. */
  covered: () => boolean;
  onLog: () => void;
  onSettings: () => void;
  /** Draws it in a window on a desk. */
  window?: (stream: StreamView) => JSX.Element;
}) {
  const { actions } = props;
  const { state } = actions;
  /** The stream is the top page of the shown section. */
  const shown = onScreen();
  /** Counts the times the stream stopped showing: a jump answers only to
   * the view it was pressed in. */
  const hides = signal(0);
  effect(() => {
    if (!shown()) hides.set(untracked(hides) + 1);
  });
  const jumped = signal(false);
  const jumping = signal(false);
  const scrollTo = signal<{ key: string } | null>(null);
  /** The rows on screen, as the thread last reported them. */
  const viewable = signal<readonly string[]>([]);
  const quietOpen = signal<ReadonlySet<string>>(new Set());

  // Each time the section shows, the marker counts from where the reader
  // had read then (once the read state is known), and the stream shows the
  // instance's count and first unread one from there; while it is away,
  // nothing is marked.
  effect(() => {
    const read = state.readState();
    if (!props.section()) {
      untracked(state.closeMarker);
      return;
    }
    if (!read) return;
    untracked(() => {
      if (!state.openMarker(read)) return;
      jumped.set(false);
      state.clearMarkers();
    });
  });

  const marker = () => state.marker();
  /** The first unread one: the divider stands over it once it is listed. */
  const firstUnread = () => marker()?.firstUnreadId ?? null;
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

  /** Someone may be looking: the page is on screen, and the app in use. A
   * desktop window stays open behind others, or closed, with this section
   * selected, and an App may fill the screen over it; what arrives then is
   * still to be read. */
  const watched = () => shown() && lifecycle() === 'active' && !props.covered();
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
    if (!watched() || !atEnd()) {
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
        if (!untracked(atEnd) || !untracked(watched)) return;
        void state.markRead(newest).then((marked) => {
          if (!marked) failedMarks.set({ key, count: failures + 1 });
        });
      },
      READ_AFTER_MS * 2 ** failures,
    );
  });

  const jump = async () => {
    // Not from another page over the stream (Try again on its toast).
    if (jumping() || !untracked(shown)) return;
    jumping.set(true);
    const view = untracked(hides);
    /** The stream stopped showing since: the jump's outcome is dropped. */
    const left = () => untracked(hides) !== view || !untracked(shown);
    try {
      const id = await state.loadUntilUnread();
      if (left()) return;
      if (id === undefined)
        Toast.show({ title: t('notifications.jumpTooFar'), tone: 'info' });
      else if (id !== null) {
        jumped.set(true);
        scrollTo.set({ key: 'unread' });
      }
    } catch (error) {
      if (isCancelled(error) || left()) return;
      Toast.show({
        title: t('notifications.loadFailed'),
        description: errorText(error),
        tone: 'danger',
        action: { label: t('app.retry'), onPress: () => void jump() },
      });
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

  const unreadCount = () => marker()?.unreadCount ?? 0;

  const inWindow = props.window;
  if (inWindow)
    return inWindow({
      rows,
      loading: state.loading,
      hasEarlier: state.hasEarlier,
      failed: () => state.loadFailed(),
      reload: () => void state.reload(),
      jumpCount: () =>
        !jumped() && firstUnread() !== null ? unreadCount() : 0,
      jumping,
      jump: () => void jump(),
      unread: unreadCount,
      quietOpen,
      thread: {
        onLoadOlder: loadOlder,
        get loadingOlder() {
          return state.loadingEarlier();
        },
        onViewable: (keys) => {
          viewable.set(keys);
          if (keys.includes('unread')) jumped.set(true);
        },
        get scrollTo() {
          return scrollTo();
        },
      },
    });
  const findButton = titleSearch();
  return (
    <PhonePageContext.Provider value={deskPhone ? { underBar: true } : {}}>
      <Page
        title={t('notifications.title')}
        scroll={false}
        actions={
          <>
            {findButton()}
            <IconButton
              icon={IconListCheck}
              label={t('notifications.log.title')}
              onPress={props.onLog}
            />
            <IconButton
              icon={IconSettings}
              label={t('notifications.settings.title')}
              onPress={props.onSettings}
            />
          </>
        }
      >
        <If when={unreadCount() > 0 && !jumped() && firstUnread() !== null}>
          <JumpPlace>
            <Button
              kind={deskPhone ? 'default' : 'tint'}
              size={deskPhone ? 'md' : 'sm'}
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
          </JumpPlace>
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
    </PhonePageContext.Provider>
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

/** The way back to what is unread: over the stream on a phone, so that it
 * does not move as the button goes. */
function JumpPlace(props: { children: JSX.Element }) {
  return deskPhone ? (
    <View class="z-10 h-0 items-center self-stretch">
      <View class="absolute top-2 rounded-(--radius-md) bg-card shadow-dock">
        {props.children}
      </View>
    </View>
  ) : (
    <Row justify="center">{props.children}</Row>
  );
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
  const body = () => (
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
      bubble={item.sourceType === 'user' && !item.reply && !item.url}
    />
  );
  const edited = () =>
    item.earlierVersions === 1
      ? t('notifications.edited.one')
      : t('notifications.edited.other', {
          count: String(item.earlierVersions),
        });
  if (deskPhone)
    return (
      <View class="flex-row items-start gap-2.5 self-stretch">
        <View class="mt-px">
          <Avatar
            size="sm"
            name={item.sourceName || '?'}
            shape={item.sourceType === 'user' ? 'circle' : 'tile'}
            colorKey={item.sourceId ?? item.sourceName}
            decorative
          />
        </View>
        <View class="min-w-0 flex-1 gap-1.25">
          {/* A card with answers and links of its own cannot be a button: the
              line over it always opens the notification. */}
          <BaseButton
            accessibilityLabel={`${headline}, ${sourceLine(item)}, ${clockTime(item.activityAt)}`}
            onPress={() => actions.open(item.id)}
            hitSlop={8}
            class="min-h-7 flex-row items-center gap-2 self-stretch active:opacity-60"
          >
            <BaseText class="min-w-0 shrink truncate text-ios-caption font-label text-foreground">
              {sourceLine(item)}
            </BaseText>
            <BaseText class="text-ios-caption font-label text-muted-foreground">
              {clockTime(item.activityAt)}
            </BaseText>
          </BaseButton>
          <RowMenu entries={menu}>
            {item.format === 'text' ? (
              <BaseButton
                accessibilityLabel={headline}
                onPress={() => actions.open(item.id)}
                class="self-stretch active:opacity-85"
              >
                {body()}
              </BaseButton>
            ) : (
              body()
            )}
          </RowMenu>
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
          {item.earlierVersions > 0 ? (
            <View class="-ml-3.5 self-start">
              <Button
                kind="subtle"
                size="sm"
                icon={IconPencil}
                label={edited()}
                onPress={() => actions.history(item.id)}
              />
            </View>
          ) : null}
        </View>
      </View>
    );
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
      {body()}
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
            label={edited()}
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
