import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppCapabilities, JsonObject } from '~/db/schema';

const { root } = vi.hoisted(() => ({ root: { dir: '' } }));
root.dir = await mkdtemp(path.join(os.tmpdir(), 'hatch-test-apps-'));
vi.stubEnv('HATCH_DATA_DIR', root.dir);
vi.stubEnv('SECRET', 'test-apps-secret-of-at-least-32-characters');

const mocks = vi.hoisted(() => ({
  dropAppDatabase: vi.fn<(id: string) => Promise<void>>(async () => {}),
}));

vi.mock('~/db', async () => {
  const { createTestDb } = await import('~/db/test-db');
  return createTestDb();
});
// The physical databases need a server; the locks and rows are under test.
vi.mock('./provision', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  dropAppDatabase: mocks.dropAppDatabase,
}));
vi.mock('./data-table/provision', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  withAppDataCutoverLock: (_id: string, fn: () => Promise<unknown>) => fn(),
}));

const { db, schema } = await import('~/db');
const { LATEST_APP_COMPATIBILITY_VERSION } =
  await import('~/app-compatibility');
const { appRepoDir } = await import('~agent/paths');
const { ensureAppRepo, appMasterCommit } = await import('./git');
const { deleteApp, deleteTestApp, setAppArchived } = await import('./manage');
const { loadTaskCronJobs } = await import('./tasks/service');
const { listCronJobs } = await import('./scheduler');
const { ingestNotification } = await import('../notifications/ingest');
const {
  TEST_APPS_PER_APP,
  createTestApp,
  setTestAppLifetime,
  sweepExpiredTestApps,
} = await import('./test-apps');

afterAll(async () => {
  await rm(root.dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

async function addApp(id: string) {
  await db.insert(schema.apps).values({ id, slug: id, name: 'Notes' });
  const repo = await ensureAppRepo(id);
  const work = await mkdtemp(path.join(root.dir, 'work-'));
  git(work, 'init', '-q', '-b', 'master');
  await writeFile(path.join(work, 'manifest.ts'), `export default '${id}';`);
  git(work, 'add', '.');
  git(
    work,
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@t.test',
    'commit',
    '-qm',
    'source',
  );
  git(work, 'push', '-q', repo, 'master');
  return git(work, 'rev-parse', 'HEAD');
}

/** Make `manifest` the live deployment of the App. */
async function release(id: string, manifest: JsonObject) {
  const [deployment] = await db
    .insert(schema.deployments)
    .values({
      appId: id,
      status: 'deployed',
      compatibilityVersion: LATEST_APP_COMPATIBILITY_VERSION,
      manifestNormalized: manifest,
    })
    .returning({ id: schema.deployments.id });
  await db
    .update(schema.apps)
    .set({
      status: 'deployed',
      currentDeploymentId: deployment.id,
      capabilities: { cron: true, tasks: true } as AppCapabilities,
    })
    .where(eq(schema.apps.id, id));
}

const exists = (id: string) =>
  db.query.apps.findFirst({ where: { id } }).then(Boolean);
const expire = (id: string) =>
  db
    .update(schema.apps)
    .set({ testExpiresAt: new Date(Date.now() - 1000) })
    .where(eq(schema.apps.id, id));

beforeEach(async () => {
  vi.clearAllMocks();
  await db.delete(schema.apps).where(eq(schema.apps.name, 'Notes (test)'));
  await db.delete(schema.apps);
  await db.delete(schema.notifications);
  await rm(path.join(root.dir, 'repos'), { recursive: true, force: true });
});

describe('making a test App', () => {
  it('starts with the source of the App, under its own id and address', async () => {
    const commit = await addApp('notes');
    const made = await createTestApp('notes');
    expect(made.slug).toBe('notes-test');
    expect(await appMasterCommit(made.id)).toBe(commit);
    expect(
      await db.query.apps.findFirst({ where: { id: made.id } }),
    ).toMatchObject({
      name: 'Notes (test)',
      status: 'draft',
      testSourceAppId: 'notes',
      currentSourceCommit: commit,
      dbName: null,
      webhookSecret: null,
      signingSecret: null,
    });
    expect((await createTestApp('notes')).slug).toBe('notes-test-2');
  });

  it('takes an App whose source was never pushed', async () => {
    await db
      .insert(schema.apps)
      .values({ id: 'draft', slug: 'draft', name: 'Notes' });
    const { id } = await createTestApp('draft');
    expect(await appMasterCommit(id)).toBeNull();
  });

  it('refuses a taken slug, a test App, an archived App and one too many', async () => {
    await addApp('notes');
    const first = await createTestApp('notes');
    await expect(
      createTestApp('notes', { slug: 'notes' }),
    ).rejects.toMatchObject({ code: 'app.slug.taken' });
    await expect(createTestApp(first.id)).rejects.toThrow(/is a test App/);
    await expect(createTestApp('notes', { ttlMs: 1000 })).rejects.toThrow(
      /10 minutes to 7 days/,
    );
    for (let n = 1; n < TEST_APPS_PER_APP; n += 1) await createTestApp('notes');
    await expect(createTestApp('notes')).rejects.toThrow(/Delete one first/);

    await addApp('old');
    await setAppArchived('old', true);
    await expect(createTestApp('old')).rejects.toThrow(/archived/);
  });
});

describe('the end of a test App', () => {
  it('deletes the expired ones with what they have, and no other App', async () => {
    await addApp('notes');
    const over = await createTestApp('notes');
    const running = await createTestApp('notes');
    await expire(over.id);
    await sweepExpiredTestApps();
    expect(await exists(over.id)).toBe(false);
    await expect(stat(appRepoDir(over.id))).rejects.toThrow(/ENOENT/);
    expect(mocks.dropAppDatabase).toHaveBeenCalledWith(over.id);
    expect(await exists(running.id)).toBe(true);
    expect(await exists('notes')).toBe(true);
  });

  it('keeps one whose time was extended before its turn came', async () => {
    await addApp('notes');
    const { id } = await createTestApp('notes');
    await expire(id);
    await setTestAppLifetime(id, 60 * 60 * 1000);
    await expect(deleteTestApp(id, { onlyExpired: true })).resolves.toEqual({
      deleted: false,
    });
    expect(await exists(id)).toBe(true);
  });

  it('does not extend one that is being deleted', async () => {
    await addApp('notes');
    const { id } = await createTestApp('notes');
    await expire(id);
    const deletion = deleteTestApp(id, { onlyExpired: true });
    await expect(setTestAppLifetime(id, 60 * 60 * 1000)).rejects.toThrow(
      'not a test App',
    );
    await expect(deletion).resolves.toEqual({ deleted: true });
  });

  it('never deletes or limits an App that is not a test App', async () => {
    await addApp('notes');
    await expect(deleteTestApp('notes')).resolves.toEqual({ deleted: false });
    await expect(setTestAppLifetime('notes', 60 * 60 * 1000)).rejects.toThrow(
      /not a test App/,
    );
    expect(await exists('notes')).toBe(true);
  });

  it('comes with the end of the App it tests', async () => {
    await addApp('notes');
    const { id } = await createTestApp('notes');
    await deleteApp('notes');
    expect(await exists(id)).toBe(false);
    expect(mocks.dropAppDatabase).toHaveBeenCalledWith(id);
    expect(await exists('notes')).toBe(false);
  });

  it('leaves no files when the App is deleted while one is made', async () => {
    await addApp('notes');
    // The deletion archives the source first, which refuses a new one, so start it
    // once the test App is there and its source is still being copied.
    const making = createTestApp('notes');
    await vi.waitFor(
      async () => {
        const made = await db.query.apps.findFirst({
          where: { testSourceAppId: 'notes' },
          columns: { id: true },
        });
        expect(made).toBeDefined();
      },
      { interval: 1 },
    );
    await deleteApp('notes');
    const { id } = await making;
    expect(await exists(id)).toBe(false);
    for (const app of ['notes', id]) {
      await expect(stat(appRepoDir(app))).rejects.toThrow('ENOENT');
    }
  });
});

describe('a live test App', () => {
  it('fires no schedule', async () => {
    await addApp('notes');
    const { id } = await createTestApp('notes');
    const manifest = {
      cron: [{ name: 'daily', schedule: '0 9 * * *', method: 'Daily' }],
      tasks: {
        definitions: [
          {
            name: 'digest',
            cron: [{ name: 'daily', schedule: '0 9 * * *', input: {} }],
          },
        ],
      },
    };
    await release('notes', manifest);
    await release(id, manifest);
    expect((await loadTaskCronJobs()).map((app) => app.ownerId)).toEqual([
      'notes',
    ]);
    expect((await listCronJobs('notes'))[0].nextRun).not.toBeNull();
    expect((await listCronJobs(id))[0]).toMatchObject({
      name: 'daily',
      nextRun: null,
    });
  });

  it('keeps its notifications in the history and delivers none', async () => {
    await addApp('notes');
    const { id } = await createTestApp('notes');
    const [hook] = await db
      .insert(schema.notificationDestinations)
      .values({
        type: 'webhook',
        name: 'hook',
        url: 'https://hooks.example.test/',
        secretCiphertext: 'unread',
      })
      .returning({ id: schema.notificationDestinations.id });
    await db
      .insert(schema.notificationRoutes)
      .values({ sourceType: 'any', targetDestinationId: hook.id });
    const send = (appId: string) =>
      ingestNotification({
        source: { type: 'app', appId, name: 'Notes' },
        kind: { kind: 'due', name: 'Due' },
        push: {
          format: 'text',
          title: 'Due',
          body: null,
          summary: null,
          markdown: null,
          content: null,
          url: null,
          autoOpenUrl: false,
          priority: 0,
          data: null,
          reply: null,
          dedupeKey: null,
          occurredAt: null,
        } as never,
      });
    expect((await send('notes')).deliveries).toBe(1);
    const sent = await send(id);
    expect(sent.deliveries).toBe(0);
    expect(
      await db.query.notifications.findFirst({ where: { id: sent.id } }),
    ).toMatchObject({ appId: id, title: 'Due' });
  });
});
