/** Shared database operations for browser server functions and interactive HTTP clients. */
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db, schema } from '~/db';
import type { AgentThinkingLevel, JsonValue } from '~/db/schema';
import { nextUserTurn } from '~agent/user-turns';
import {
  ACTIVE_STATUSES,
  getActiveAgentRun,
  getSessionRetryState,
  isAutoRetryStatus,
  listSessionRunTimings,
  type ActiveAgentRun,
  type SessionRetryState,
  type SessionRunTiming,
} from './agent-runs';
import {
  listSessionPendingMessages,
  type SessionPendingMessages,
} from './agent-pending-store';
import { thinkingLevelSchema } from '~agent/protocol';

/**
 * What a chat is doing, for list badges: a run is working, a run waits for
 * the user (an open question or environment request), the latest run failed
 * or was interrupted (`AGENT_AUTO_RETRY_STATUSES`) and none is active, or
 * nothing is going on.
 */
export type SessionActivity = 'working' | 'needs_input' | 'failed' | 'idle';

export type SessionSummary = {
  id: string;
  title: string;
  appIds: string[];
  providerId: string | null;
  modelId: string | null;
  messageCount: number;
  updatedAt: string;
  activity: SessionActivity;
};

/** One page of chats, newest activity first. */
export type SessionPage = {
  sessions: SessionSummary[];
  /** Set when more chats follow; pass it back as `cursor`. */
  nextCursor: string | null;
};

export type SessionDetail = {
  id: string;
  title: string;
  appIds: string[];
  providerId: string | null;
  modelId: string | null;
  /** Thinking level the chat last ran with; null uses the model default. */
  thinkingLevel: AgentThinkingLevel | null;
  /** Runner whose workspace holds this chat; null until a run is accepted. */
  runnerId: string | null;
  /** Changes whenever the persisted session is mutated; used as a Retry CAS. */
  updatedAt: string;
  messages: JsonValue[];
  activeRun: ActiveAgentRun | null;
  /** Newest run per user turn, read in the same snapshot as `messages`. */
  runs: SessionRunTiming[];
  /** The failed latest turn and its automatic retry, if it can be replayed. */
  retry: SessionRetryState | null;
  /** Messages sent while a run was working that are not delivered yet. */
  pending: SessionPendingMessages;
  /** Server clock when the snapshot was read, for live timer alignment. */
  serverTime: string;
};

/** Every chat, newest activity first (the Web list and unpaged clients). */
export async function listSessionSummaries(
  data: { appId?: string } = {},
): Promise<SessionSummary[]> {
  return (await listSessionPage(data)).sessions;
}

/** Cursor of a page: where the last chat of the previous page sorted. */
type SessionCursor = { updatedAt: string; id: string };

function encodeCursor(cursor: SessionCursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}

/**
 * A `YYYY-MM-DDTHH:MI:SS.ffffff` time that names a real instant PostgreSQL
 * accepts: no month 13, February 30th, hour 24 or year 0.
 */
function isCursorTime(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}$/.test(text)) return false;
  // JavaScript rolls impossible fields over to a later instant, so a value
  // that changes on the round trip was never a real one.
  const milliseconds = text.slice(0, 23);
  const date = new Date(`${milliseconds}Z`);
  return (
    !text.startsWith('0000') &&
    !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 23) === milliseconds
  );
}

/** The cursor a previous page returned, or null when it is not one. */
export function decodeSessionCursor(text: string): SessionCursor | null {
  try {
    const value = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));
    if (
      typeof value?.updatedAt === 'string' &&
      isCursorTime(value.updatedAt) &&
      typeof value.id === 'string' &&
      value.id.length > 0 &&
      value.id.length <= 200 &&
      // PostgreSQL text cannot hold NUL, so comparing with one fails.
      !value.id.includes('\0')
    )
      return { updatedAt: value.updatedAt, id: value.id };
  } catch {
    // Not a cursor this server wrote.
  }
  return null;
}

/**
 * Chats newest activity first (ties by id), `limit` at a time after
 * `cursor`; without `limit`, every chat after the cursor. Paging walks a
 * keyset, so a chat that gets new activity while a client pages moves to
 * the top instead of shifting the pages after it.
 */
export async function listSessionPage(data: {
  appId?: string;
  limit?: number;
  cursor?: SessionCursor | null;
}): Promise<SessionPage> {
  // Count messages in SQL: pulling every session's full messages JSONB just
  // to call .length made this list scale with total chat history size.
  const sessions = schema.agentSessions;
  const selection = {
    id: sessions.id,
    title: sessions.title,
    providerId: sessions.providerId,
    modelId: sessions.modelId,
    messageCount: sql<number>`case
        when jsonb_typeof(${sessions.messages}) = 'array'
        then jsonb_array_length(${sessions.messages})
        else 0 end`,
    updatedAt: sessions.updatedAt,
    // Microseconds, which a JavaScript Date would drop.
    sortKey: sql<string>`to_char(${sessions.updatedAt}, 'YYYY-MM-DD"T"HH24:MI:SS.US')`,
  };
  const after = data.cursor
    ? sql`(${sessions.updatedAt}, ${sessions.id}) < (${data.cursor.updatedAt}::timestamp, ${data.cursor.id})`
    : undefined;
  const base =
    data.appId !== undefined
      ? db
          .select(selection)
          .from(sessions)
          .innerJoin(
            schema.agentSessionApps,
            and(
              eq(schema.agentSessionApps.sessionId, sessions.id),
              eq(schema.agentSessionApps.appId, data.appId),
            ),
          )
          .where(after)
      : db.select(selection).from(sessions).where(after);
  const ordered = base.orderBy(desc(sessions.updatedAt), desc(sessions.id));
  const fetched = data.limit
    ? await ordered.limit(data.limit + 1)
    : await ordered;
  const rows =
    data.limit && fetched.length > data.limit
      ? fetched.slice(0, data.limit)
      : fetched;
  const last = rows.at(-1);
  const nextCursor =
    data.limit && fetched.length > data.limit && last
      ? encodeCursor({ updatedAt: last.sortKey, id: last.id })
      : null;
  const ids = rows.map((row) => row.id);
  const [associations, activities] = await Promise.all([
    ids.length === 0
      ? []
      : db
          .select({
            sessionId: schema.agentSessionApps.sessionId,
            appId: schema.agentSessionApps.appId,
          })
          .from(schema.agentSessionApps)
          .where(inArray(schema.agentSessionApps.sessionId, ids)),
    sessionActivities(ids),
  ]);
  const appIdsBySession = new Map<string, string[]>();
  for (const association of associations) {
    const appIds = appIdsBySession.get(association.sessionId) ?? [];
    appIds.push(association.appId);
    appIdsBySession.set(association.sessionId, appIds);
  }
  return {
    sessions: rows.map((session) => ({
      id: session.id,
      title: session.title,
      appIds: (appIdsBySession.get(session.id) ?? []).sort(),
      providerId: session.providerId,
      modelId: session.modelId,
      messageCount: session.messageCount,
      updatedAt: session.updatedAt.toISOString(),
      activity: activities.get(session.id) ?? 'idle',
    })),
    nextCursor,
  };
}

/** What each chat's newest run says about it (`SessionActivity`). */
async function sessionActivities(
  ids: string[],
): Promise<Map<string, SessionActivity>> {
  const result = new Map<string, SessionActivity>();
  if (ids.length === 0) return result;
  const runs = schema.agentRuns;
  const sessions = schema.agentSessions;
  // One probe of `agent_runs_session_latest_idx` per listed chat: the newest
  // run only, however many runs a chat has had.
  const latest = db
    .select({
      status: runs.status,
      pendingAsk: runs.pendingAsk,
      pendingAnswer: runs.pendingAnswer,
      pendingEnvRequest: runs.pendingEnvRequest,
    })
    .from(runs)
    .where(eq(runs.sessionId, sessions.id))
    .orderBy(desc(runs.createdAt), desc(runs.id))
    .limit(1)
    .as('latest_run');
  const rows = await db
    .select({
      sessionId: sessions.id,
      status: latest.status,
      pendingAsk: latest.pendingAsk,
      pendingAnswer: latest.pendingAnswer,
      pendingEnvRequest: latest.pendingEnvRequest,
    })
    .from(sessions)
    .crossJoinLateral(latest)
    .where(inArray(sessions.id, ids));
  for (const row of rows) {
    if (ACTIVE_STATUSES.includes(row.status)) {
      const askId = row.pendingAsk?.askId;
      // An answer saved but not yet taken in by the run no longer waits.
      const waitsForAnswer =
        typeof askId === 'string' && row.pendingAnswer?.askId !== askId;
      result.set(
        row.sessionId,
        waitsForAnswer || row.pendingEnvRequest ? 'needs_input' : 'working',
      );
    } else if (isAutoRetryStatus(row.status))
      result.set(row.sessionId, 'failed');
  }
  return result;
}

export async function loadSessionDetail(
  id: string,
): Promise<SessionDetail | null> {
  // One snapshot for the transcript and its runs. A run that completes has
  // its transcript persisted before it turns `completed`, so a completed run
  // seen here guarantees `messages` holds its reply. Cancellation and
  // interruption can turn a run terminal before (or without) its partial
  // transcript; the chat waits for the reply itself in those cases.
  return db.transaction(
    async (tx) => {
      const row = await tx.query.agentSessions.findFirst({
        where: { id },
      });
      if (!row) return null;
      const [associations, active, runs, retry, pending] = await Promise.all([
        tx
          .select({ appId: schema.agentSessionApps.appId })
          .from(schema.agentSessionApps)
          .where(eq(schema.agentSessionApps.sessionId, row.id)),
        getActiveAgentRun(row.id, tx),
        listSessionRunTimings(row.id, tx),
        getSessionRetryState(row.id, row.messages, tx),
        listSessionPendingMessages(row.id, tx),
      ]);
      // A run created before runs recorded their user turn still answers the
      // last user message of this same snapshot: no other run can append one
      // while it is active.
      const lastUserTurn = nextUserTurn(row.messages) - 1;
      const activeRun =
        active && active.userTurn === null && lastUserTurn >= 0
          ? { ...active, userTurn: lastUserTurn }
          : active;
      return {
        id: row.id,
        title: row.title,
        appIds: associations.map((association) => association.appId).sort(),
        providerId: row.providerId,
        modelId: row.modelId,
        thinkingLevel: row.thinkingLevel,
        runnerId: row.workspaceRunnerId,
        updatedAt: row.updatedAt.toISOString(),
        messages: row.messages,
        activeRun,
        runs,
        // An active run supersedes any failure still recorded on older runs.
        retry: activeRun ? null : retry,
        pending,
        serverTime: new Date().toISOString(),
      };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

export async function insertAgentSession(data: {
  title?: string;
  providerId?: string | null;
  modelId?: string | null;
  /**
   * Level the first run uses unless the client names one; a level the model
   * no longer offers falls back to its default then.
   */
  thinkingLevel?: string | null;
}) {
  const level = thinkingLevelSchema.safeParse(data.thinkingLevel);
  const [row] = await db
    .insert(schema.agentSessions)
    .values({
      title: data.title?.trim() || 'New chat',
      providerId: data.providerId ?? null,
      modelId: data.modelId ?? null,
      thinkingLevel:
        data.providerId && data.modelId && level.success ? level.data : null,
    })
    .returning();
  return { id: row.id };
}
