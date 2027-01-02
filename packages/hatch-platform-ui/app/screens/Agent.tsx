/**
 * The Agent's chats: a paged list by days, with a search over all of them
 * (unread and status marks, rename and delete from a swipe or the context
 * menu), beside the open chat on wide panes, before it on narrow ones
 * (`ListDetailPage`).
 */
import {
  Storage,
  Text,
  View,
  cleanup,
  computed,
  effect,
  locale,
  platform,
  untracked,
} from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Button,
  Dialog,
  Each,
  IconAlertTriangle,
  IconMessages,
  IconPencil,
  IconPlus,
  IconSearch,
  IconTrash,
  IconButton,
  ListDetailPage,
  TextField,
  Toast,
  onScreen,
  signal,
} from '@hatch/ui';
import {
  Glyph,
  ListBodyContext,
  PlainRowsContext,
  SectionsContext,
  deskPhone,
  ThreadPlaceContext,
} from '@hatch/ui/surfaces';
import type { ThreadPlace } from '@hatch/ui/surfaces';
import { DeskModeContext } from './desk-mode';
import { AgentWindow } from './desk/AgentWindow';
import { OnDesk } from './OnDesk';
import { UiError } from '../core/errors';
import { oneAtATime } from '../core/promises';
import {
  EMPTY_LIST,
  EMPTY_READ_STATE,
  appendPage,
  goneFrom,
  isUnread,
  markSeen,
  readReadState,
  readStateKey,
  refreshFirstPage,
  removeSession,
  withBaseline,
  withCreated,
} from '../core/sessions';
import type { AppTarget } from '../core/apps';
import type { ReadState, SessionList } from '../core/sessions';
import type { SessionSummary } from '../core/types';
import { createChat, createDraft } from './chat-state';
import type { ChatDraft, ChatState } from './chat-state';
import { createNewChat } from './new-chat-state';
import type { NewChatSeed } from './new-chat-state';
import { chatName, chatStatus } from './chat-row';
import type { Screens } from './screens';
import type { Ctx } from './context';
import { titleSearch } from './Search';
import {
  chatErrorText,
  clockTime,
  dayTitle,
  errorText,
  isCancelled,
} from './context';

/** Chats per page. */
const PAGE = 30;
/** Chats per page while a search reads the rest: the most the instance
 * gives. */
const SEARCH_PAGE = 100;
/** How often the first page is read again: the list follows runs and
 * other devices. */
const REFRESH_MS = 10_000;
/** The longest title the instance takes. */
const MAX_TITLE = 200;
/** Longer than iOS takes to slide a page away. */
const SLIDE_MS = 700;

type Row = SessionSummary & { unread: boolean };

const calendarDay = () => new Date().toDateString();

/** A chat to show: by its id, or `null` for the list; `create`: the page a
 * new one starts on, with these words in its message. `at` tells one request
 * from the next. */
export type ChatRequest = {
  chatId: string | null;
  create?: NewChatSeed;
  at: number;
};

export function Agent(props: {
  ctx: Ctx;
  Chat: Screens['Chat'];
  NewChat: Screens['NewChat'];
  /** Opens an App a chat built. */
  openApp: (target: AppTarget) => void;
  /** A chat to open, from a link or New App: kept until the Agent takes it. */
  opening?: () => ChatRequest | null;
  /** The Agent cannot run: no Runner is connected. */
  runnerOffline: () => boolean;
  /** Shows the page about the Runner. */
  openRunner: () => void;
  onOpening?: () => void;
  /** The user opened the chat `id`, or deleted it. */
  onTaken?: (id: string) => void;
}) {
  const { ctx } = props;
  /** In a window on a desk the list holds all chats at once. */
  const desk = DeskModeContext();
  const list = signal<SessionList>(EMPTY_LIST);
  const loading = signal(true);
  const loadingMore = signal(false);
  const loadFailed = signal<unknown>(null);
  /** Why the search does not go on through the older chats. */
  const olderFailed = signal<unknown>(null);
  const query = signal('');
  const needle = computed(() => query().trim().toLocaleLowerCase(locale()));
  /** Whether some chats are not there yet for the search. */
  const searchingOn = computed(
    () =>
      (needle() !== '' || desk()) &&
      list().nextCursor !== null &&
      olderFailed() === null,
  );
  /** Follows the calendar: the headings name days from today. */
  const today = signal(calendarDay());
  const read = signal<ReadState>(EMPTY_READ_STATE);
  const selected = signal<string | null>(null);
  const renaming = signal<Row | null>(null);
  const title = signal('');
  const saving = signal(false);
  /** In one column, the page a new chat starts on covers the list. */
  const starting = signal(false);
  /** Counts the times the user asked for it. */
  const asked = signal(0);
  const storageKey = readStateKey(ctx.instance.origin, ctx.user.id);
  /** False while another section (Apps) shows: the Agent stays mounted and
   * refreshes, but nobody sees the open chat. */
  const shown = onScreen();
  ctx.showsAt(() => {
    const id = openId();
    if (seeking() !== null || (id === null && unread() !== null))
      return undefined;
    return id === null ? null : `/agent/${encodeURIComponent(id)}`;
  });
  let readLoaded = false;

  /** What storage holds, so an unchanged state (each list refresh) is not
   * written again. */
  const stored = signal<string | null>(null);
  const saveRead = (next: ReadState) => {
    read.set(next);
    if (!readLoaded) return;
    const text = JSON.stringify(next);
    if (text === untracked(stored)) return;
    stored.set(text);
    Storage.setItem(storageKey, text).catch(() => {
      // A full storage keeps this session's marks only.
      stored.set(null);
    });
  };

  /** In a narrow window on a desk, the list of chats covers the open one. */
  const listCovers = signal(false);
  /** Whether the user sees the open chat: no App fills the screen over it,
   * and no list. */
  const watched = () => shown() && !ctx.host.covered() && !listCovers();
  /** The open chat is read up to its latest change, while it shows. */
  const markOpenSeen = () => {
    if (!untracked(watched)) return;
    const open = untracked(selected);
    const row = list().sessions.find((session) => session.id === open);
    if (row) saveRead(markSeen(read(), row.id, row.updatedAt));
  };

  /** What is not sent yet in each chat, kept while the user is in another:
   * its text, files and picks. */
  const drafts = new Map<string, ChatDraft>();
  /** The opened chats that a list read to its end does not have. One that
   * goes on may have them further down. */
  const missing = ({ sessions, nextCursor }: SessionList) =>
    nextCursor === null
      ? [...drafts.keys()].filter(
          (id) => !sessions.some((row) => row.id === id),
        )
      : [];
  /** Chats known to be gone, deleted elsewhere: what was typed in one can
   * neither be sent nor cleared any more. */
  const gone = signal<ReadonlySet<string>>(new Set());
  const sawGone = (
    ids: readonly string[],
    listed: readonly SessionSummary[] = [],
  ) => {
    const next = new Set([...untracked(gone), ...ids]);
    for (const row of listed) next.delete(row.id);
    gone.set(next);
  };

  /** How often the list was read. */
  const listReads = signal(0);
  const refresh = oneAtATime(() =>
    ctx.instance
      .listSessions({ limit: PAGE })
      .then((page) => {
        sawGone([...goneFrom(list(), page), ...missing(page)], page.sessions);
        list.set(refreshFirstPage(list(), page, selected()));
        saveRead(withBaseline(read(), page.sessions));
        markOpenSeen();
        // A chat whose first message has not gone has nothing to read.
        const waiting = page.sessions.find(
          (row) => row.messageCount === 0 && newChat.waitsIn(row.id),
        );
        if (waiting) saveRead(markSeen(read(), waiting.id, waiting.updatedAt));
        loadFailed.set(null);
        olderFailed.set(null);
        listReads.set(untracked(listReads) + 1);
      })
      .catch((error) => {
        if (!isCancelled(error)) loadFailed.set(error);
      })
      .finally(() => {
        loading.set(false);
      }),
  );

  /** `quiet`: nobody asked, so nobody is told that it failed. A search says
   * so itself. */
  const more = (quiet = false) => {
    const cursor = list().nextCursor;
    if (!cursor || loadingMore() || loading()) return;
    loadingMore.set(true);
    let stale = false;
    ctx.instance
      .listSessions({
        limit: untracked(needle) || untracked(desk) ? SEARCH_PAGE : PAGE,
        cursor,
      })
      .then((page) => {
        const next = appendPage(list(), page, cursor);
        if (next) {
          list.set(next);
          sawGone(missing(next), page.sessions);
        } else stale = true;
      })
      .catch((error) => {
        // A cancelled read too: the search would ask again at once.
        olderFailed.set(error);
        if (!quiet && !untracked(needle) && !isCancelled(error))
          Toast.error(t('agent.loadFailed'), errorText(error));
      })
      .finally(() => {
        loadingMore.set(false);
        // A refresh moved the list's end meanwhile: read on from there.
        if (stale) more(quiet);
      });
  };

  // The instance has no search: the list is read on until it has every chat.
  effect(() => {
    if (searchingOn() && !loading() && !loadingMore())
      untracked(() => more(true));
  });
  const searchFor = (value: string) => {
    olderFailed.set(null);
    query.set(value);
  };

  Storage.getItem(storageKey)
    .then((text) => {
      stored.set(text);
      read.set(readReadState(text));
    })
    .catch(() => undefined)
    .finally(() => {
      readLoaded = true;
      void refresh();
    });
  const loadModels = () => void ctx.models.load().catch(() => undefined);
  const timer = setInterval(() => {
    today.set(calendarDay());
    void refresh();
    // One added elsewhere: nothing can be sent before it is there.
    if (untracked(ctx.models.catalog)?.models.length === 0) loadModels();
  }, REFRESH_MS);
  cleanup(() => clearInterval(timer));
  // Back to the Agent: what the open chat shows now is seen.
  effect(() => {
    if (watched()) untracked(markOpenSeen);
  });

  /** The chat a link asked for, while the list is read on to find it. Past
   * the last page the first page is read again, for a chat made since the
   * list was read. A chat on no page (gone, or never this user's) shows the
   * list, with the chat open before closed; so does a page that fails,
   * until the list can be read again. Any chat the user opens or starts
   * meanwhile ends the search. */
  const seeking = signal<string | null>(null);
  /** The chat that was not found while part of the list could not be read. */
  const unread = signal<string | null>(null);
  /** Shows a chat, or none. */
  const show = (id: string | null) => {
    // Leaving a chat marks what it showed as read.
    markOpenSeen();
    selected.set(id);
    markOpenSeen();
    if (id === null) return;
    starting.set(false);
    // The user takes a chat whose first message did not go from here on.
    newChat.forget(id);
    props.onTaken?.(id);
  };
  /** The user's pick, which wins over a link still looking for its chat. */
  const select = (id: string | null) => {
    seeking.set(null);
    unread.set(null);
    show(id);
  };

  /** The search that runs. `askedFrom`: the page it last asked for;
   * `quiet`: it looks again, which nobody asked for. A read again ends only
   * its own search. */
  let search: { askedFrom: string | null; quiet: boolean } = {
    askedFrom: null,
    quiet: false,
  };
  /** Whether this search read the first page again: not yet, reading, or
   * read. */
  const reread = signal<'no' | 'reading' | 'read'>('no');
  // The list was read: looks again for the chat a failure hid.
  effect(() => {
    listReads();
    const id = untracked(unread);
    if (id === null) return;
    search = { askedFrom: null, quiet: true };
    untracked(() => {
      reread.set('read');
      unread.set(null);
      seeking.set(id);
    });
  });
  effect(() => {
    const request = props.opening?.();
    if (!request) return;
    untracked(() => {
      search = { askedFrom: null, quiet: false };
      reread.set('no');
      unread.set(null);
      seeking.set(request.chatId);
      // The Agent's own page, or a chat to start: the list, with no chat
      // open over it. What is typed would go to that one.
      if (request.chatId === null) {
        show(null);
        starting.set(false);
      }
      if (request.create) create(request.create);
      props.onOpening?.();
    });
  });
  effect(() => {
    const id = seeking();
    const first = reread();
    if (id === null || loading() || loadingMore() || first === 'reading')
      return;
    const { sessions, nextCursor } = list();
    untracked(() => {
      if (sessions.some((row) => row.id === id)) {
        seeking.set(null);
        show(id);
      } else if (nextCursor !== null && nextCursor !== search.askedFrom) {
        search.askedFrom = nextCursor;
        more(search.quiet);
      } else if (first === 'no') {
        reread.set('reading');
        const mine = search;
        void refresh().finally(() => {
          if (mine === search) reread.set('read');
        });
      } else {
        // Not on any page: the list, not the chat open before. A list that
        // goes on was asked for its next page, which did not come.
        unread.set(nextCursor !== null || loadFailed() !== null ? id : null);
        seeking.set(null);
        show(null);
      }
    });
  });

  const startRename = (row: Row) => {
    title.set(row.title);
    renaming.set(row);
  };
  const saveRename = async () => {
    const row = renaming();
    const next = title().trim();
    if (!row || !next) return;
    // The chat as this device last listed it, and what it had seen.
    const before = list().sessions.find((session) => session.id === row.id);
    const seenBefore = read();
    saving.set(true);
    try {
      await ctx.instance.renameSession(row.id, next.slice(0, MAX_TITLE));
      renaming.set(null);
      if (untracked(desk)) Toast.success(t('web.agent.sessions.renamed'));
      await refresh();
      // A rename changes the chat: what was read stays read, when nothing
      // but the rename changed (another device may have added a reply).
      const renamed = list().sessions.find((session) => session.id === row.id);
      if (
        before &&
        renamed &&
        !isUnread(seenBefore, before) &&
        renamed.messageCount === before.messageCount &&
        renamed.activity === before.activity
      )
        saveRead(markSeen(read(), row.id, renamed.updatedAt));
    } catch (error) {
      Toast.error(t('agent.renameFailed'), chatErrorText(error));
    } finally {
      saving.set(false);
    }
  };

  const remove = async (row: Row) => {
    const confirmed = await AlertDialog.confirm({
      ...(untracked(desk)
        ? {
            title: t('web.agent.sessions.deleteTitle'),
            description: t('web.agent.sessions.deleteConfirm', {
              title: chatName(row),
            }),
          }
        : {
            title: t('agent.deleteTitle', { title: chatName(row) }),
            description: t('agent.deleteDescription'),
          }),
      confirmLabel: t('agent.delete'),
      cancelLabel: t('agent.cancel'),
      destructive: true,
    });
    if (!confirmed) return;
    try {
      await ctx.instance.deleteSession(row.id);
    } catch (error) {
      if (!(error instanceof UiError && error.code === 'not_found')) {
        Toast.error(t('agent.deleteFailed'), chatErrorText(error));
        return;
      }
      // Gone already: it leaves the list all the same. An instance from
      // before chats could be deleted answers an unknown method the same
      // way, so the chat is read to tell the two apart.
      try {
        await ctx.instance.session(row.id);
        Toast.error(t('agent.deleteFailed'), t('agent.deleteUnsupported'));
        return;
      } catch (gone) {
        if (!(gone instanceof UiError && gone.code === 'not_found')) {
          Toast.error(t('agent.deleteFailed'), chatErrorText(gone));
          return;
        }
      }
    }
    if (selected() === row.id) selected.set(null);
    drafts.delete(row.id);
    newChat.forget(row.id);
    props.onTaken?.(row.id);
    list.set(removeSession(list(), row.id));
    Toast.success(t('agent.deleted'));
    // A read of the list may have been out since before the deletion:
    // wait for one made after it, so the chat does not come back.
    await refresh();
    list.set(removeSession(list(), row.id));
  };

  /** Outside its page as an open chat's state is, and for the same
   * reasons; the message goes on being sent when the user leaves it. */
  const newChat = createNewChat(ctx, {
    // The page may show because no chat is open.
    onSending: () => starting.set(true),
    async onStarted(id, model) {
      await refresh();
      // Listed even when that read failed, so the new chat opens.
      list.set(withCreated(list(), id, model));
      // Elsewhere by now: the chat waits in the list.
      if (!untracked(starting) || untracked(openId) !== null) return;
      query.set('');
      select(id);
    },
  });
  // The user writes a new chat: the one of a link, looked for again meanwhile,
  // would open over it.
  effect(() => {
    newChat.text();
    newChat.uploads();
    untracked(() => {
      unread.set(null);
      if (search.quiet) seeking.set(null);
    });
  });
  /** Shows the page a new chat starts on, with what was typed there before
   * unless something else is asked for. */
  const create = (seed: NewChatSeed = {}) => {
    select(null);
    starting.set(true);
    asked.set(untracked(asked) + 1);
    loadModels();
    if (seed.prompt !== undefined || seed.appId !== undefined)
      void newChat.seed(seed);
  };

  /** The open chat's state lives here, beside the layout: `ListDetailPage`
   * builds the detail view again when the pane crosses the wide/narrow
   * width, and the draft, its attachments and the followed run stay. It
   * goes when another chat opens or the chat leaves the list. */
  const openId = computed(() => {
    const id = selected();
    return id !== null && list().sessions.some((row) => row.id === id)
      ? id
      : null;
  });
  const draftOf = (id: string) => {
    const kept = drafts.get(id) ?? createDraft();
    drafts.set(id, kept);
    return kept;
  };
  const opened = signal<{
    id: string;
    chat: ChatState;
    /** Where its reader is. */
    reading: { place: ThreadPlace | null };
  } | null>(null);
  effect(() => {
    const open = opened();
    const error = open?.chat.loadError();
    if (open && error instanceof UiError && error.code === 'not_found')
      untracked(() => sawGone([open.id]));
  });
  ctx.holdsUnsaved(() => {
    // A chat's draft is made as it opens, and goes with the chat.
    opened();
    list();
    return (
      newChat.unsent() ||
      [...drafts].some(
        ([id, draft]) =>
          (draft.text().trim() !== '' || draft.uploads().length > 0) &&
          !gone().has(id),
      )
    );
  });
  effect(() => {
    const id = openId();
    // On an iPhone the chat's page slides away with what it shows.
    if (id === null && deskPhone && platform.os === 'ios') {
      const gone = setTimeout(() => opened.set(null), SLIDE_MS);
      return () => clearTimeout(gone);
    }
    return untracked(() => {
      if (id === null) return opened.set(null);
      const chat = createChat(
        ctx,
        id,
        () => void refresh(),
        () => {
          const summary = list().sessions.find((session) => session.id === id);
          return summary ? `${summary.updatedAt} ${summary.activity}` : null;
        },
        draftOf(id),
      );
      opened.set({ id, chat, reading: { place: null } });
    });
  });

  const chatOf = (id: string): ChatState[] => {
    const open = opened();
    return open?.id === id ? [open.chat] : [];
  };

  const rows = (): Row[] =>
    list().sessions.map((row) => ({
      ...row,
      unread: row.id !== selected() && isUnread(read(), row),
    }));

  /** On a phone the search field shows when it is asked for. */
  const searching = signal(false);
  const findButton = titleSearch();
  const sections = SectionsContext();
  const opener = () => {
    const id = openId();
    return list().sessions.find((row) => row.id === id) ?? null;
  };
  const inWindow = () => (
    <AgentWindow
      chats={{
        all: () => list().sessions,
        loading,
        failed: () => (list().sessions.length === 0 ? loadFailed() : null),
        open: opener,
        seeking: () => seeking() !== null && !search.quiet,
        select,
        create: () => create(),
        rename: (row) => startRename({ ...row, unread: false }),
        remove: (row) => void remove({ ...row, unread: false }),
        today,
      }}
      onCovered={(covered) => listCovers.set(covered)}
      start={() => <props.NewChat ctx={ctx} chat={newChat} asked={asked} />}
      chat={() => (
        <Each of={opened() ? [opened()!] : []} key={({ id }) => id}>
          {(one) => (
            <props.Chat
              ctx={ctx}
              chat={untracked(one).chat}
              openApp={props.openApp}
            />
          )}
        </Each>
      )}
    />
  );
  const page = () => (
    <ListDetailPage
      title={t('agent.title')}
      actions={
        <>
          {findButton()}
          {deskPhone ? (
            <IconButton
              icon={IconSearch}
              label={t('agent.search')}
              selected={searching()}
              onPress={() => {
                if (untracked(searching)) searchFor('');
                searching.set(!untracked(searching));
              }}
            />
          ) : (
            <IconButton
              icon={IconPlus}
              label={t('agent.newChat')}
              onPress={() => create()}
            />
          )}
        </>
      }
      items={rows()}
      getKey={(row) => row.id}
      group={(row) => {
        today();
        return dayTitle(row.updatedAt);
      }}
      search={{
        value: query(),
        onChange: searchFor,
        label: t('agent.search'),
        matches: (row) =>
          chatName(row).toLocaleLowerCase(locale()).includes(needle()),
      }}
      notice={
        needle() && olderFailed()
          ? {
              title: t('agent.searchIncomplete'),
              description: errorText(olderFailed()),
              action: {
                label: t('app.retry'),
                onPress: () => olderFailed.set(null),
              },
            }
          : // Elsewhere it shows by the sections, which have no room for it
            // at the bottom.
            sections() === null && props.runnerOffline()
            ? {
                title: t('runner.offlineTitle'),
                description: t('runner.offlineDescription'),
                action: {
                  label: t('runner.openStatus'),
                  onPress: props.openRunner,
                },
              }
            : undefined
      }
      loading={loading()}
      loadingMore={loadingMore() || searchingOn()}
      onEndReached={() => {
        if (!needle()) more();
      }}
      selectedKey={selected()}
      onSelect={select}
      empty={
        loadFailed() && list().sessions.length === 0
          ? {
              icon: IconAlertTriangle,
              title: t('agent.loadFailed'),
              description: errorText(loadFailed()),
              action: {
                label: t('app.retry'),
                onPress: () => void refresh(),
              },
            }
          : needle() && list().sessions.length > 0
            ? {
                icon: IconMessages,
                title: t('agent.noMatchTitle'),
                description: t('agent.noMatchDescription'),
                compact: true,
              }
            : {
                icon: IconMessages,
                title: t('agent.emptyTitle'),
                description: t('agent.emptyDescription'),
                action: {
                  label: t('agent.newChat'),
                  onPress: () => create(),
                },
              }
      }
      renderItem={(row) => ({
        title: chatName(row),
        value: clockTime(row.updatedAt),
        status: chatStatus(row),
        badge: row.unread
          ? { label: t('agent.unread'), tone: 'accent' }
          : undefined,
        swipeActions: [
          {
            label: t('agent.rename'),
            icon: IconPencil,
            onPress: () => startRename(row),
          },
          {
            label: t('agent.delete'),
            icon: IconTrash,
            destructive: true,
            onPress: () => void remove(row),
          },
        ],
        menu: [
          {
            label: t('agent.rename'),
            icon: IconPencil,
            onSelect: () => startRename(row),
          },
          'separator',
          {
            label: t('agent.delete'),
            icon: IconTrash,
            destructive: true,
            onSelect: () => void remove(row),
          },
        ],
      })}
      start={{
        title: t('agent.newChat'),
        open: starting(),
        onClose: () => starting.set(false),
        render: () => <props.NewChat ctx={ctx} chat={newChat} asked={asked} />,
      }}
      // Looking again leaves what shows: the user may be writing there.
      detailLoading={seeking() !== null && !search.quiet}
      detailTitle={chatName}
      detailScroll={false}
      renderDetail={(row) => (
        <Each of={chatOf(row().id)}>
          {(chat) => (
            <ThreadPlaceContext.Provider
              value={untracked(opened)?.reading ?? null}
            >
              <props.Chat ctx={ctx} chat={chat()} openApp={props.openApp} />
            </ThreadPlaceContext.Provider>
          )}
        </Each>
      )}
    />
  );
  /** On a phone: the card that starts a chat, then the chats by day on the
   * ground itself. */
  const inPage = () =>
    deskPhone ? (
      <ListBodyContext.Provider
        value={{
          eyebrow: () => {
            const { sessions, nextCursor } = list();
            return sessions.length === 0
              ? undefined
              : nextCursor !== null
                ? t('agent.countMore', { count: sessions.length })
                : sessions.length === 1
                  ? t('agent.count.one')
                  : t('agent.count.other', { count: sessions.length });
          },
          top: () => <StartCard onPress={() => create()} />,
          noSearch: () => !searching(),
          onRefresh: refresh,
        }}
      >
        <PlainRowsContext.Provider value>{page()}</PlainRowsContext.Provider>
      </ListBodyContext.Provider>
    ) : (
      page()
    );
  return (
    <>
      <OnDesk desk={inWindow} else={inPage} />
      <Dialog
        open={renaming() !== null}
        onOpenChange={(open) => {
          if (!open) renaming.set(null);
        }}
        title={t('agent.renameTitle')}
        // The dialog closes itself (its close button, the sheet's Cancel,
        // Escape), so Save is its only action.
        actions={
          <Button
            label={t('agent.save')}
            kind="primary"
            loading={saving()}
            disabled={!title().trim()}
            onPress={() => void saveRename()}
          />
        }
      >
        <TextField
          label={t('agent.titleLabel')}
          value={title()}
          onChange={(value) => title.set(value)}
          onSubmit={() => void saveRename()}
          maxLength={MAX_TITLE}
        />
      </Dialog>
    </>
  );
}

/** Starts a chat, over the list of a phone. */
function StartCard(props: { onPress: () => void }) {
  return (
    <BaseButton
      accessibilityLabel={t('agent.newChat')}
      onPress={props.onPress}
      class="flex-row items-center gap-4 self-stretch rounded-(--radius-window) bg-card p-4.5 shadow-dock active:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
    >
      <View class="min-w-0 flex-1 gap-1">
        <Text class="text-ios-title-2 font-heading text-foreground">
          {t('agent.start.title')}
        </Text>
        <Text class="text-control font-body text-muted-foreground">
          {t('agent.start.lead')}
        </Text>
      </View>
      <View class="size-11 items-center justify-center rounded-full bg-primary">
        <Glyph icon={IconPlus} size="lg" color="primary-foreground" />
      </View>
    </BaseButton>
  );
}
