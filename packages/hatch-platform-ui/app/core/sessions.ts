/**
 * The chat list: pages merged as they load, and what is unread on this
 * device.
 *
 * `ListSessions` pages newest first by `updatedAt`. A chat that changes
 * while the list pages moves to the top: a later page may carry it again,
 * or its newer copy may arrive by a refresh of the first page. The list
 * keeps one row per chat, its newest copy, in the instance's order.
 */
import type { SessionSummary } from './types';

export type SessionList = {
  sessions: SessionSummary[];
  /** The next page's cursor; `null` once every page loaded. */
  nextCursor: string | null;
};

export const EMPTY_LIST: SessionList = { sessions: [], nextCursor: null };

function newer(a: SessionSummary, b: SessionSummary): boolean {
  return Date.parse(a.updatedAt) > Date.parse(b.updatedAt);
}

/** Newest first, as the instance orders them (`updatedAt`, then id). */
function order(a: SessionSummary, b: SessionSummary): number {
  const byTime = Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
  if (byTime) return byTime;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

function merge(
  rows: readonly SessionSummary[],
  incoming: readonly SessionSummary[],
): SessionSummary[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  for (const row of incoming) {
    const known = byId.get(row.id);
    if (!known || !newer(known, row)) byId.set(row.id, row);
  }
  return [...byId.values()].sort(order);
}

/**
 * Appends the page read from `from`. A page asked for before a refresh
 * moved the list's end no longer follows on from it (chats may lie
 * between): `null`, and the list pages on from where it ends now.
 */
export function appendPage(
  list: SessionList,
  page: SessionList,
  from: string | null,
): SessionList | null {
  if (list.nextCursor !== from) return null;
  return {
    sessions: merge(list.sessions, page.sessions),
    nextCursor: page.nextCursor,
  };
}

/**
 * Takes a fresh first page in. The rows it carries replace theirs; rows it
 * does not carry stay when they are older than its last row (later pages
 * loaded before), and go when they would sit among its rows (they were
 * deleted, or changed and are newer, which the first page would show).
 * The cursor is kept while older pages stay loaded. They stay only while
 * the page reaches them: it carries a row unchanged since they were read.
 * Below such a row no chat can have come in (new and changed chats go to
 * the top); without one, chats may lie between, and the list pages on
 * from the fresh page. The open chat (`open`) stays listed all the same
 * when the page cannot have dropped it as deleted, so it stays open.
 */
export function refreshFirstPage(
  list: SessionList,
  page: SessionList,
  open: string | null = null,
): SessionList {
  const carried = new Set(page.sessions.map((row) => row.id));
  const oldest = page.sessions.at(-1);
  // Without a next page the first page is the whole list.
  if (!oldest || page.nextCursor === null) return { ...page };
  const before = new Map(list.sessions.map((row) => [row.id, row.updatedAt]));
  const reaches = page.sessions.some(
    (row) => before.get(row.id) === row.updatedAt,
  );
  if (!reaches) {
    const kept = list.sessions.filter(
      (row) =>
        row.id === open && !carried.has(row.id) && order(oldest, row) < 0,
    );
    return {
      sessions: merge(page.sessions, kept),
      nextCursor: page.nextCursor,
    };
  }
  const older = list.sessions.filter(
    (row) => !carried.has(row.id) && order(oldest, row) < 0,
  );
  const loadedPastFirst = older.length > 0;
  return {
    sessions: merge(page.sessions, older),
    nextCursor: loadedPastFirst ? list.nextCursor : page.nextCursor,
  };
}

/**
 * The chats of `list` that are gone, as a fresh first page tells: it carries
 * every chat down to its last row, and all of them when none follows. Of an
 * older chat it says nothing.
 */
export function goneFrom(list: SessionList, page: SessionList): string[] {
  const carried = new Set(page.sessions.map((row) => row.id));
  const oldest = page.nextCursor === null ? null : page.sessions.at(-1);
  return list.sessions
    .filter(
      (row) => !carried.has(row.id) && (!oldest || order(row, oldest) < 0),
    )
    .map((row) => row.id);
}

/**
 * Lists a chat this device created before a read of the list carries it
 * (the read after creating it failed), so it can be opened. It goes first,
 * at the newest change listed so far, in the instance's clock; the next
 * read that carries it puts its own row in its place.
 */
export function withCreated(
  list: SessionList,
  id: string,
  model: { providerId: string; modelId: string },
): SessionList {
  if (list.sessions.some((row) => row.id === id)) return list;
  const newest = list.sessions[0]?.updatedAt ?? new Date(0).toISOString();
  const row: SessionSummary = {
    id,
    title: '',
    appIds: [],
    providerId: model.providerId,
    modelId: model.modelId,
    messageCount: 0,
    updatedAt: newest,
    activity: 'idle',
  };
  return { ...list, sessions: merge(list.sessions, [row]) };
}

/** Drops a chat this device deleted. */
export function removeSession(list: SessionList, id: string): SessionList {
  return { ...list, sessions: list.sessions.filter((row) => row.id !== id) };
}

/**
 * Per chat, the `updatedAt` this device last showed it at. A chat is
 * unread when the instance changed it after that, and it is not open.
 * `baseline`: chats changed at or before it were never unread here (set on
 * the first sync, so a new device starts with nothing unread).
 */
export type ReadState = {
  baseline: string | null;
  seen: Record<string, string>;
};

export const EMPTY_READ_STATE: ReadState = { baseline: null, seen: {} };

/** At most this many chats keep a mark; the oldest marks go first, and
 * the baseline moves up to the newest of them, so their chats stay read. */
export const MAX_MARKS = 500;

export function isUnread(state: ReadState, row: SessionSummary): boolean {
  if (state.baseline === null) return false;
  const seen = state.seen[row.id] ?? state.baseline;
  return Date.parse(row.updatedAt) > Date.parse(seen);
}

/** Marks a chat read as of `updatedAt` (never moving a mark back). */
export function markSeen(
  state: ReadState,
  id: string,
  updatedAt: string,
): ReadState {
  const current = state.seen[id];
  if (current && Date.parse(current) >= Date.parse(updatedAt)) return state;
  const seen = { ...state.seen, [id]: updatedAt };
  const ids = Object.keys(seen);
  let baseline = state.baseline;
  if (ids.length > MAX_MARKS) {
    for (const stale of ids
      .sort((a, b) => Date.parse(seen[a]) - Date.parse(seen[b]))
      .slice(0, ids.length - MAX_MARKS)) {
      if (baseline === null || Date.parse(seen[stale]) > Date.parse(baseline))
        baseline = seen[stale];
      delete seen[stale];
    }
  }
  return { baseline, seen };
}

/** The first sync on this device: nothing listed so far is unread. The
 * baseline is the newest change the instance listed, in its own clock (a
 * device clock that runs fast would hide new chats); with no chats, every
 * chat to come is new. */
export function withBaseline(
  state: ReadState,
  rows: readonly SessionSummary[],
): ReadState {
  if (state.baseline !== null) return state;
  const latest = rows.reduce(
    (time, row) =>
      Date.parse(row.updatedAt) > Date.parse(time) ? row.updatedAt : time,
    EPOCH,
  );
  return { ...state, baseline: latest };
}

const EPOCH = new Date(0).toISOString();

/** Reads a stored read state; anything unreadable starts over. */
export function readReadState(text: string | null): ReadState {
  if (!text) return EMPTY_READ_STATE;
  try {
    const value = JSON.parse(text) as unknown;
    if (typeof value !== 'object' || value === null) return EMPTY_READ_STATE;
    const { baseline, seen } = value as Record<string, unknown>;
    if (
      (baseline !== null &&
        (typeof baseline !== 'string' ||
          !Number.isFinite(Date.parse(baseline)))) ||
      typeof seen !== 'object' ||
      seen === null ||
      Array.isArray(seen)
    )
      return EMPTY_READ_STATE;
    const marks: Record<string, string> = {};
    for (const [id, time] of Object.entries(seen))
      if (typeof time === 'string' && Number.isFinite(Date.parse(time)))
        marks[id] = time;
    return { baseline, seen: marks };
  } catch {
    return EMPTY_READ_STATE;
  }
}

/** The storage key of an instance's read state (one per user there). */
export function readStateKey(origin: string, userId: string): string {
  return `hatch.platform-ui.read:${origin}:${userId}`;
}
