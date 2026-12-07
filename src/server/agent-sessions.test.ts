import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JsonObject } from '~/db/schema';

const dataDir = await mkdtemp(path.join(tmpdir(), 'hatch-agent-sessions-'));
process.env.HATCH_DATA_DIR = dataDir;

vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => {
    let validate = (value: unknown) => value;
    const builder = {
      middleware: () => builder,
      validator: (next: (value: never) => unknown) => {
        validate = (value) => next(value as never);
        return builder;
      },
      handler:
        (handler: (context: { data: never }) => unknown) =>
        (input: { data: unknown }) =>
          handler({ data: validate(input.data) as never }),
    };
    return builder;
  },
}));

vi.mock('~/db', async () => {
  const { createTestDb } = await import('~/db/test-db');
  return createTestDb();
});

vi.mock('./auth', () => ({ authMiddleware: {} }));

const { db, schema } = await import('~/db');
const { getSession, listSessions, renameSession } =
  await import('./agent-sessions');
const { deleteAgentSession } = await import('./agent-session-actions');
const { agentAttachmentStoreDir } = await import('~agent/paths');

afterAll(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

beforeEach(async () => {
  await db.delete(schema.agentSessions);
  await db.delete(schema.apps);

  await db.insert(schema.apps).values([
    { id: 'app-a', slug: 'app-a', name: 'App A' },
    { id: 'app-b', slug: 'app-b', name: 'App B' },
  ]);
  await db.insert(schema.agentSessions).values([
    {
      id: 'session-old',
      title: 'Older session',
      messages: [{ role: 'user', content: 'one' }],
      updatedAt: new Date('2026-08-23T10:00:00.000Z'),
    },
    {
      id: 'session-new',
      title: 'Newer session',
      messages: [
        { role: 'user', content: 'one' },
        { role: 'assistant', content: 'two' },
      ],
      updatedAt: new Date('2026-08-24T10:00:00.000Z'),
    },
    {
      id: 'session-unrelated',
      title: 'No Apps',
      updatedAt: new Date('2026-08-22T10:00:00.000Z'),
    },
  ]);
  await db.insert(schema.agentSessionApps).values([
    { sessionId: 'session-old', appId: 'app-a' },
    { sessionId: 'session-new', appId: 'app-b' },
    { sessionId: 'session-new', appId: 'app-a' },
  ]);
});

/** A run row; times are minutes after 09:00 on 2026-08-24. */
function run(
  sessionId: string,
  id: string,
  userTurn: number | null,
  status: 'running' | 'failed' | 'interrupted' | 'completed',
  startedMinute: number,
  completedMinute: number | null,
  error: string | null = null,
) {
  const at = (minute: number) =>
    new Date(Date.parse('2026-08-24T09:00:00.000Z') + minute * 60_000);
  return {
    id,
    sessionId,
    providerId: 'provider-a',
    modelId: 'model-a',
    status,
    input: (userTurn === null
      ? { userText: 'legacy' }
      : { userTurn }) as JsonObject,
    createdAt: at(startedMinute),
    completedAt: completedMinute === null ? null : at(completedMinute),
    error,
  };
}

describe('Agent session App projections', () => {
  it('returns every cumulative App id on session summaries and details', async () => {
    const sessions = await listSessions({ data: {} });

    expect(
      sessions.map(({ id, appIds, messageCount }) => ({
        id,
        appIds,
        messageCount,
      })),
    ).toEqual([
      { id: 'session-new', appIds: ['app-a', 'app-b'], messageCount: 2 },
      { id: 'session-old', appIds: ['app-a'], messageCount: 1 },
      { id: 'session-unrelated', appIds: [], messageCount: 0 },
    ]);
    await expect(getSession({ data: 'session-new' })).resolves.toMatchObject({
      id: 'session-new',
      appIds: ['app-a', 'app-b'],
      messages: [
        { role: 'user', content: 'one' },
        { role: 'assistant', content: 'two' },
      ],
    });
  });

  it('times the newest run of each user turn in the same snapshot', async () => {
    await db
      .insert(schema.agentRuns)
      .values([
        run('session-new', 'run-legacy', null, 'completed', 9, 9.5),
        run('session-new', 'run-failed', 0, 'failed', 10, 10.1, 'Old error'),
        run(
          'session-new',
          'run-retried',
          0,
          'interrupted',
          20,
          21,
          'Runner went away',
        ),
        run('session-new', 'run-active', 1, 'running', 30, null),
      ]);

    const session = await getSession({ data: 'session-new' });

    expect(session?.activeRun).toMatchObject({
      id: 'run-active',
      startedAt: '2026-08-24T09:30:00.000Z',
      userTurn: 1,
    });
    // A Retry supersedes the failed run of the same turn; a run without a
    // recorded turn is never paired with a reply by guesswork. The error is
    // what history shows when the transcript holds no reply for the turn.
    expect(session?.runs).toEqual([
      {
        id: 'run-retried',
        status: 'interrupted',
        userTurn: 0,
        startedAt: '2026-08-24T09:20:00.000Z',
        completedAt: '2026-08-24T09:21:00.000Z',
        error: 'Runner went away',
      },
      {
        id: 'run-active',
        status: 'running',
        userTurn: 1,
        startedAt: '2026-08-24T09:30:00.000Z',
        completedAt: null,
        error: null,
      },
    ]);
    expect(Number.isNaN(Date.parse(session?.serverTime ?? ''))).toBe(false);
  });

  it('binds an active run from before recorded turns to its snapshot', async () => {
    await db
      .insert(schema.agentRuns)
      .values([run('session-old', 'run-legacy', null, 'running', 30, null)]);

    const session = await getSession({ data: 'session-old' });

    // It answers the snapshot's last user message; its timing stays unknown.
    expect(session?.activeRun).toMatchObject({
      id: 'run-legacy',
      userTurn: 0,
    });
    expect(session?.runs).toEqual([]);
  });

  it('reports a chat whose latest run failed or was interrupted as failed', async () => {
    await db
      .insert(schema.agentRuns)
      .values([
        run('session-new', 'run-new-failed', 0, 'failed', 10, 11),
        run('session-new', 'run-new-interrupted', 1, 'interrupted', 20, 21),
        run('session-old', 'run-old-interrupted', 0, 'interrupted', 10, 11),
        run('session-old', 'run-old-completed', 1, 'completed', 20, 21),
      ]);

    const sessions = await listSessions({ data: {} });

    // Only the newest run counts: an interruption a later run answered is
    // over.
    expect(sessions.map(({ id, activity }) => ({ id, activity }))).toEqual([
      { id: 'session-new', activity: 'failed' },
      { id: 'session-old', activity: 'idle' },
      { id: 'session-unrelated', activity: 'idle' },
    ]);
  });

  it('filters by one App while preserving all App ids on each match', async () => {
    await expect(
      listSessions({ data: { appId: 'app-b' } }),
    ).resolves.toMatchObject([
      { id: 'session-new', appIds: ['app-a', 'app-b'] },
    ]);
    await expect(
      listSessions({ data: { appId: 'missing-app' } }),
    ).resolves.toEqual([]);
  });
});

describe('Agent session rename and delete', () => {
  it('rejects a title that trimming empties and keeps the stored title', async () => {
    for (const title of ['   ', '\u00a0', '\u3000\u2028\ufeff'])
      await expect(
        renameSession({ data: { id: 'session-old', title } }),
      ).rejects.toMatchObject({ status: 400 });
    expect(
      await db.query.agentSessions.findFirst({
        where: { id: 'session-old' },
        columns: { title: true },
      }),
    ).toEqual({ title: 'Older session' });
  });

  it('removes files only under the id of the chat it deleted', async () => {
    const live = '01kbz8m3q4r5s6t7v8w9x0y1z2';
    await db.insert(schema.agentSessions).values({ id: live, title: 'Live' });
    // On a case-insensitive file system both ids name the same directory.
    const caseVariant = live.toUpperCase();
    const files = [
      path.join(agentAttachmentStoreDir(live), 'live-attachment'),
      path.join(agentAttachmentStoreDir(caseVariant), 'variant-attachment'),
    ];
    for (const file of files) {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, 'bytes');
    }

    await expect(deleteAgentSession(caseVariant)).resolves.toBe(false);

    for (const file of files)
      await expect(readFile(file, 'utf8')).resolves.toBe('bytes');
    await expect(deleteAgentSession(live)).resolves.toBe(true);
    await expect(readdir(agentAttachmentStoreDir(live))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });
});
