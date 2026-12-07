import { eq } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const adminUrl = process.env.HATCH_POSTGRES_TEST_DATABASE_URL;

vi.mock('~server/agent-runner/hub', () => ({
  RunDispatchUncertainError: class extends Error {},
  RunNotStartedError: class extends Error {},
  connectedRunnerCount: () => 1,
  listConnectedRunners: () => [{ runnerId: 'runner-pg' }],
  dispatchRun: async (
    _payload: unknown,
    plan: {
      assign(runnerId: string): Promise<void>;
      finalize(runnerId: string): Promise<string>;
    },
  ) => {
    await plan.assign('runner-pg');
    await plan.finalize('runner-pg');
    return 'runner-pg';
  },
  sendRunCancel: () => false,
  sendRunSteer: () => true,
  waitForRunFinished: async () => {},
}));

/**
 * Pending-message delivery locks rows through a join and filters claims with
 * a subquery; these run the real migrations and the production postgres.js
 * driver, which PGlite does not exercise.
 */
describe.skipIf(!adminUrl)('pending messages on PostgreSQL', () => {
  const database = `hatch_pending_${process.pid}_${Date.now()}`;
  let admin: postgres.Sql;
  let databaseUrl: string;
  let platform: typeof import('~/db');
  let runs: typeof import('./agent-runs');
  let pending: typeof import('./agent-pending-messages');

  beforeAll(async () => {
    admin = postgres(adminUrl!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database "${database}"`);
    const url = new URL(adminUrl!);
    url.pathname = `/${database}`;
    databaseUrl = url.toString();
    vi.stubEnv('DATABASE_URL', url.toString());
    const { runMigrations } = await import('~/db/migrate');
    await runMigrations();
    platform = await import('~/db');
    runs = await import('./agent-runs');
    pending = await import('./agent-pending-messages');
  }, 60_000);

  afterAll(async () => {
    await runs?.pendingDispatchesSettled();
    await platform?.db.$client.end({ timeout: 1 });
    await admin?.unsafe(`drop database if exists "${database}" with (force)`);
    await admin?.end();
    vi.unstubAllEnvs();
  }, 30_000);

  it('claims, settles and redelivers steer messages', async () => {
    const { db, schema } = platform;
    await db.insert(schema.user).values({
      id: 'user-pg',
      name: 'Ada',
      email: 'ada@pg.test',
    });
    await db.insert(schema.agentProviders).values({
      id: 'provider-pg',
      name: 'Provider',
      apiType: 'openai-responses',
      baseUrl: 'https://api.example.test/v1',
      apiKey: 'key',
    });
    await db.insert(schema.agentModels).values({
      providerId: 'provider-pg',
      modelId: 'model-pg',
      name: 'Model',
      contextWindow: 128_000,
      maxTokens: 8_192,
    });
    await db.insert(schema.agentSessions).values({ id: 'session-pg' });
    const model = { providerId: 'provider-pg', modelId: 'model-pg' };
    const { runId } = await runs.startAgentRun({
      sessionId: 'session-pg',
      content: [{ type: 'text', text: 'Build it' }],
      ...model,
      userId: 'user-pg',
    });
    for (const text of ['Use blue', 'And dark']) {
      await pending.enqueuePendingMessage({
        sessionId: 'session-pg',
        userId: 'user-pg',
        ...model,
        message: { content: [{ type: 'text', text }] },
      });
    }
    const claimed = await runs.claimSteerMessages('runner-pg', runId);
    expect(claimed.map((message) => message.userText)).toEqual([
      'Use blue',
      'And dark',
    ]);
    await runs.ingestRunnerEvent('runner-pg', {
      runId,
      runnerSeq: 1,
      event: {
        type: 'user_message',
        pendingId: claimed[0].id,
        text: 'Use blue',
        images: [],
      },
    });
    // Stopped before the report: the run's claims return to the tray.
    await runs.cancelAgentRun(runId);
    await runs.pendingDispatchesSettled();
    const tray = await pending.getPendingMessages('session-pg');
    expect(tray.paused).toBe(true);
    expect(tray.messages.map((message) => message.status)).toEqual([
      'pending',
      'pending',
    ]);

    const resumed = await pending.resumePendingMessages('session-pg');
    expect(resumed.startedRunId).not.toBeNull();
    expect(resumed.pending).toEqual({ paused: false, messages: [] });
    const next = await runs.getAgentRun(resumed.startedRunId!);
    expect(next?.input).toMatchObject({ userText: 'Use blue\n\nAnd dark' });
    expect(next?.userId).toBe('user-pg');
  });

  it('delivers a message sent twice at once only once', async () => {
    const { db, schema } = platform;
    await db
      .insert(schema.user)
      .values({ id: 'user-pg', name: 'Ada', email: 'ada@pg.test' })
      .onConflictDoNothing();
    await db
      .insert(schema.agentProviders)
      .values({
        id: 'provider-pg',
        name: 'Provider',
        apiType: 'openai-responses',
        baseUrl: 'https://api.example.test/v1',
        apiKey: 'key',
      })
      .onConflictDoNothing();
    await db
      .insert(schema.agentModels)
      .values({
        providerId: 'provider-pg',
        modelId: 'model-pg',
        name: 'Model',
        contextWindow: 128_000,
        maxTokens: 8_192,
      })
      .onConflictDoNothing();
    const model = { providerId: 'provider-pg', modelId: 'model-pg' };
    const content = [{ type: 'text' as const, text: 'Build it' }];
    const start = (sessionId: string) =>
      runs.startAgentRun({
        sessionId,
        content,
        ...model,
        userId: 'user-pg',
        clientMessageId: 'draft-pg-0001',
      });
    const enqueue = (sessionId: string) =>
      pending.enqueuePendingMessage({
        sessionId,
        userId: 'user-pg',
        ...model,
        message: { content },
        clientMessageId: 'draft-pg-0001',
      });
    const delivered = async (sessionId: string) => {
      const session = await db.query.agentSessions.findFirst({
        where: { id: sessionId },
      });
      return {
        runs: (await db.query.agentRuns.findMany({ where: { sessionId } }))
          .length,
        userMessages: (session!.messages as { role?: string }[]).filter(
          (message) => message.role === 'user',
        ).length,
        pending: (await pending.getPendingMessages(sessionId)).messages.length,
      };
    };

    // Two starts race on the session lock; the second returns the first run.
    await db.insert(schema.agentSessions).values({ id: 'session-pg-starts' });
    const [a, b] = await Promise.all([
      start('session-pg-starts'),
      start('session-pg-starts'),
    ]);
    expect(b.runId).toBe(a.runId);
    expect(await delivered('session-pg-starts')).toEqual({
      runs: 1,
      userMessages: 1,
      pending: 0,
    });

    // A start and an enqueue of the same message race.
    await db.insert(schema.agentSessions).values({ id: 'session-pg-mixed' });
    await Promise.allSettled([
      start('session-pg-mixed'),
      enqueue('session-pg-mixed'),
    ]);
    await runs.pendingDispatchesSettled();
    expect(await delivered('session-pg-mixed')).toEqual({
      runs: 1,
      userMessages: 1,
      pending: 0,
    });

    // The primary key holds even without the session lock.
    await expect(
      db.insert(schema.agentMessageReceipts).values({
        sessionId: 'session-pg-starts',
        clientMessageId: 'draft-pg-0001',
        fingerprint: 'other',
      }),
    ).rejects.toMatchObject({ cause: { code: '23505' } });
  });

  it('starts one run for a send resent under another model', async () => {
    // A client whose resend found its model disabled sends the same message
    // again with the current default, while the first copy may still be on
    // its way in. The receipt leaves the model out, so either copy settles
    // the other, with its files attached once.
    const { db, schema } = platform;
    await db
      .insert(schema.user)
      .values({ id: 'user-pg', name: 'Ada', email: 'ada@pg.test' })
      .onConflictDoNothing();
    await db
      .insert(schema.agentProviders)
      .values({
        id: 'provider-pg',
        name: 'Provider',
        apiType: 'openai-responses',
        baseUrl: 'https://api.example.test/v1',
        apiKey: 'key',
      })
      .onConflictDoNothing();
    await db
      .insert(schema.agentModels)
      .values(
        ['model-pg', 'model-pg-next'].map((modelId) => ({
          providerId: 'provider-pg',
          modelId,
          name: modelId,
          contextWindow: 128_000,
          maxTokens: 8_192,
        })),
      )
      .onConflictDoNothing();
    const sessionId = 'session-pg-models';
    await db.insert(schema.agentSessions).values({ id: sessionId });
    await db.insert(schema.agentAttachments).values({
      id: 'attachment-pg-1',
      sessionId,
      name: 'beds.txt',
      contentType: 'text/plain',
      size: 3,
    });
    const start = (modelId: string) =>
      runs.startAgentRun({
        sessionId,
        content: [{ type: 'text' as const, text: 'Plant these' }],
        attachmentIds: ['attachment-pg-1'],
        providerId: 'provider-pg',
        modelId,
        userId: 'user-pg',
        clientMessageId: 'draft-pg-models',
      });

    const [first, resent] = await Promise.all([
      start('model-pg'),
      start('model-pg-next'),
    ]);
    expect(resent.runId).toBe(first.runId);
    // A copy arriving after the run started is the same message too.
    expect((await start('model-pg')).runId).toBe(first.runId);
    const session = await db.query.agentSessions.findFirst({
      where: { id: sessionId },
    });
    expect(
      (session!.messages as { role?: string }[]).filter(
        (message) => message.role === 'user',
      ),
    ).toHaveLength(1);
    expect(
      await db.query.agentRuns.findMany({ where: { sessionId } }),
    ).toHaveLength(1);
  });

  it('starts one run when a send held past its model check is resent under another model', async () => {
    // The first copy passed its model check and waits for the chat; then
    // its model is disabled, its resend is refused, and the client sends
    // the message under the new default. The first copy still lands.
    const { db, schema } = platform;
    await db
      .insert(schema.user)
      .values({ id: 'user-pg', name: 'Ada', email: 'ada@pg.test' })
      .onConflictDoNothing();
    await db
      .insert(schema.agentProviders)
      .values({
        id: 'provider-pg',
        name: 'Provider',
        apiType: 'openai-responses',
        baseUrl: 'https://api.example.test/v1',
        apiKey: 'key',
      })
      .onConflictDoNothing();
    await db
      .insert(schema.agentModels)
      .values(
        ['model-pg-held', 'model-pg-default'].map((modelId) => ({
          providerId: 'provider-pg',
          modelId,
          name: modelId,
          contextWindow: 128_000,
          maxTokens: 8_192,
        })),
      )
      .onConflictDoNothing();
    const sessionId = 'session-pg-held';
    await db.insert(schema.agentSessions).values({ id: sessionId });
    await db.insert(schema.agentAttachments).values({
      id: 'attachment-pg-held',
      sessionId,
      name: 'beds.txt',
      contentType: 'text/plain',
      size: 3,
    });
    const send = (modelId: string) =>
      runs.startAgentRun({
        sessionId,
        content: [{ type: 'text' as const, text: 'Plant these' }],
        attachmentIds: ['attachment-pg-held'],
        providerId: 'provider-pg',
        modelId,
        userId: 'user-pg',
        clientMessageId: 'draft-pg-held',
      });
    const waiting = async (count: number) => {
      for (let tries = 0; tries < 200; tries += 1) {
        const [{ waiters }] = await admin<{ waiters: number }[]>`
          select count(*)::int as waiters from pg_stat_activity
          where datname = ${database} and wait_event_type = 'Lock'`;
        if (waiters >= count) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error(`fewer than ${count} starts wait for the chat`);
    };

    // Hold the chat's row, so a start that passed its checks waits there.
    const holder = postgres(databaseUrl, { max: 1, onnotice: () => {} });
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked = () => {};
    const isLocked = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const holding = holder.begin(async (sql) => {
      await sql`select id from agent_sessions where id = ${sessionId} for update`;
      locked();
      await released;
    });
    try {
      await isLocked;
      const first = send('model-pg-held');
      await waiting(1);
      await db
        .update(schema.agentModels)
        .set({ enabled: false })
        .where(eq(schema.agentModels.modelId, 'model-pg-held'));
      await expect(send('model-pg-held')).rejects.toMatchObject({
        code: 'agent.modelUnavailable',
      });
      const resent = send('model-pg-default');
      await waiting(2);
      release();
      await holding;
      const [a, b] = await Promise.all([first, resent]);
      expect(b.runId).toBe(a.runId);
    } finally {
      release();
      await holding.catch(() => {});
      await holder.end();
    }
    const session = await db.query.agentSessions.findFirst({
      where: { id: sessionId },
    });
    expect(
      (session!.messages as { role?: string }[]).filter(
        (message) => message.role === 'user',
      ),
    ).toHaveLength(1);
    expect(
      await db.query.agentRuns.findMany({ where: { sessionId } }),
    ).toHaveLength(1);
    const [attachment] = await db.query.agentAttachments.findMany({
      where: { id: 'attachment-pg-held' },
    });
    expect(attachment?.attachedAt).not.toBeNull();
  });
});
