/**
 * Server-only: test Apps, where a change is tried before the App people use
 * gets it.
 *
 * A test App is an ordinary App (its own id, address, source repository,
 * deployments, databases, KV, files and webhook secret) that names the App it
 * was made from and is deleted after a while. It starts with that App's
 * source and empty data, and runs the same source: a manifest naming the
 * source App is accepted for it, so commits move between the two unchanged.
 *
 * What differs keeps it apart from what people use:
 * - its schedules do not fire (a job or task can be run by hand);
 * - its notifications are recorded but sent to no device or webhook;
 * - it reads the Data Tables its `appAccess` grants and reaches nothing else
 *   of another App;
 * - native capabilities start ungranted.
 */
import { and, asc, eq, isNotNull, lte } from 'drizzle-orm';
import { ulid } from 'ulid';
import { APP_SLUG_MAX_LENGTH } from '~/app-identity';
import { db, schema } from '~/db';
import { testAppName } from '~/test-app';
import { AppError } from '~server/errors';
import { publishPlatformEvent } from '~server/platform-events';
import { appSlugExists, claimAppSlug } from './access';
import { withAppDataCutoverLock } from './data-table/provision';
import { appDeployLock } from './deploy';
import { copyAppMaster, ensureAppRepo } from './git';
import { readAppIcon, setAppIcon } from './icon';
import { deleteTestApp } from './manage';
import { isValidAppSlug } from './manifest';

const HOUR_MS = 60 * 60 * 1000;
export const TEST_APP_DEFAULT_TTL_MS = 24 * HOUR_MS;
export const TEST_APP_MIN_TTL_MS = 10 * 60 * 1000;
export const TEST_APP_MAX_TTL_MS = 7 * 24 * HOUR_MS;
/** Test Apps one App may have at a time. */
export const TEST_APPS_PER_APP = 5;

const SWEEP_INTERVAL_MS = 60 * 1000;

export type TestAppOf = {
  source: { id: string; slug: string; name: string };
  expiresAt: string;
};

/** What the test Apps among `rows` are of, by test App id. */
export async function testAppsOf(
  rows: readonly {
    id: string;
    testSourceAppId: string | null;
    testExpiresAt: Date | null;
  }[],
): Promise<Map<string, TestAppOf>> {
  const ids = rows.flatMap((row) => row.testSourceAppId ?? []);
  if (ids.length === 0) return new Map();
  const sources = await db.query.apps.findMany({
    where: { id: { in: ids } },
    columns: { id: true, slug: true, name: true },
  });
  const byId = new Map(sources.map((source) => [source.id, source]));
  return new Map(
    rows.flatMap((row) => {
      const source = row.testSourceAppId && byId.get(row.testSourceAppId);
      return source && row.testExpiresAt
        ? [[row.id, { source, expiresAt: row.testExpiresAt.toISOString() }]]
        : [];
    }),
  );
}

function assertTtl(ttlMs: number): void {
  if (
    !Number.isFinite(ttlMs) ||
    ttlMs < TEST_APP_MIN_TTL_MS ||
    ttlMs > TEST_APP_MAX_TTL_MS
  ) {
    throw new AppError('A test App lives from 10 minutes to 7 days.', 400);
  }
}

/** `<slug>-test`, or the first free `<slug>-test-<n>`. */
async function freeTestSlug(sourceSlug: string): Promise<string> {
  for (let n = 1; ; n += 1) {
    const suffix = n === 1 ? '-test' : `-test-${n}`;
    const slug =
      sourceSlug.slice(0, APP_SLUG_MAX_LENGTH - suffix.length) + suffix;
    if (!(await appSlugExists(slug))) return slug;
  }
}

/**
 * Create a test App of `sourceId` with the source on its master, its icon,
 * AI model picks and themes. Nothing is deployed and no data is copied.
 */
export async function createTestApp(
  sourceId: string,
  options: { slug?: string; ttlMs?: number; sessionId?: string } = {},
): Promise<{ id: string; slug: string }> {
  const ttlMs = options.ttlMs ?? TEST_APP_DEFAULT_TTL_MS;
  assertTtl(ttlMs);
  if (
    options.slug !== undefined &&
    (options.slug.length > APP_SLUG_MAX_LENGTH || !isValidAppSlug(options.slug))
  ) {
    throw new AppError('The slug of the test App is invalid.', 400, {
      code: 'app.slug.invalid',
    });
  }
  const source = await db.query.apps.findFirst({
    where: { id: sourceId },
    columns: { id: true, slug: true, testSourceAppId: true },
  });
  if (!source) {
    throw new AppError(`App "${sourceId}" not found.`, 404, {
      code: 'app.notFoundWithId',
      params: { id: sourceId },
    });
  }
  if (source.testSourceAppId) {
    throw new AppError(
      `"${source.slug}" is a test App. Make another one from the App it tests.`,
      409,
    );
  }
  const slug = options.slug ?? (await freeTestSlug(source.slug));
  const taken = () =>
    new AppError(`Slug "${slug}" is already in use.`, 409, {
      code: 'app.slug.taken',
      params: { slug },
    });
  if (await appSlugExists(slug)) throw taken();

  const id = ulid().toLowerCase();
  // The row comes first: what is on disk without one is never cleaned up.
  let committed = false;
  const make = async () => {
    await db.transaction(async (tx) => {
      // Held against the source being deleted or archived and against another
      // request passing the limit at the same time.
      const [locked] = await tx
        .select()
        .from(schema.apps)
        .where(eq(schema.apps.id, sourceId))
        .for('update');
      if (!locked || locked.status === 'archived') {
        throw new AppError('The App is archived or was deleted.', 409);
      }
      const existing = await tx.query.apps.findMany({
        where: { testSourceAppId: sourceId },
        columns: { slug: true },
      });
      if (existing.length >= TEST_APPS_PER_APP) {
        throw new AppError(
          `The App already has ${existing.length} test Apps (${existing
            .map((app) => app.slug)
            .join(', ')}). Delete one first.`,
          409,
        );
      }
      const [created] = await tx
        .insert(schema.apps)
        .values({
          id,
          slug,
          name: testAppName(locked.name),
          description: locked.description,
          status: 'draft',
          testSourceAppId: sourceId,
          testExpiresAt: new Date(Date.now() + ttlMs),
        })
        .onConflictDoNothing()
        .returning({ id: schema.apps.id });
      if (!created) throw taken();
      await claimAppSlug(tx, slug);
      if (options.sessionId) {
        await tx
          .insert(schema.agentSessionApps)
          .values({ sessionId: options.sessionId, appId: id });
      }
      const [roles, themes] = await Promise.all([
        tx
          .select()
          .from(schema.appAiRoleBindings)
          .where(eq(schema.appAiRoleBindings.appId, sourceId)),
        tx
          .select()
          .from(schema.userAppThemes)
          .where(eq(schema.userAppThemes.appId, sourceId)),
      ]);
      if (roles.length > 0) {
        await tx
          .insert(schema.appAiRoleBindings)
          .values(roles.map((role) => ({ ...role, appId: id })));
      }
      if (themes.length > 0) {
        await tx
          .insert(schema.userAppThemes)
          .values(themes.map((theme) => ({ ...theme, appId: id })));
      }
    });

    committed = true;
    const repoPath = await ensureAppRepo(id);
    const commit = await copyAppMaster(sourceId, id);
    await db
      .update(schema.apps)
      .set({ repoPath, currentSourceCommit: commit })
      .where(eq(schema.apps.id, id));
    // Looks only: a missing icon is no reason to fail.
    await readAppIcon(sourceId, 256)
      .then((icon) => icon && setAppIcon(id, icon.body))
      .catch((error) => {
        console.error(`[apps] could not copy the icon to ${id}:`, error);
      });
  };
  try {
    // Deleting the App or its source waits for these, so neither goes away
    // while files are still being written for them.
    await appDeployLock.withLock(id, () => withAppDataCutoverLock(id, make));
  } catch (error) {
    if (committed) {
      await deleteTestApp(id).catch((cleanup) => {
        console.error(`[apps] could not remove test App ${id}:`, cleanup);
      });
    }
    throw error;
  }
  publishPlatformEvent({ type: 'apps.updated' });
  return { id, slug };
}

/** Make a test App live for `ttlMs` from now, longer or shorter than before. */
export async function setTestAppLifetime(
  id: string,
  ttlMs: number,
): Promise<void> {
  assertTtl(ttlMs);
  // Deleting holds these too, so a test App that is being deleted is gone by
  // the time this looks, instead of taking a longer life it will not have.
  const [updated] = await appDeployLock.withLock(id, () =>
    withAppDataCutoverLock(id, () =>
      db
        .update(schema.apps)
        .set({ testExpiresAt: new Date(Date.now() + ttlMs) })
        .where(
          and(eq(schema.apps.id, id), isNotNull(schema.apps.testSourceAppId)),
        )
        .returning({ id: schema.apps.id }),
    ),
  );
  if (!updated) throw new AppError('This App is not a test App.', 409);
  publishPlatformEvent({ type: 'apps.updated' });
}

/** Delete the test Apps whose time is over; one that fails is tried again. */
export async function sweepExpiredTestApps(): Promise<void> {
  const expired = await db
    .select({ id: schema.apps.id })
    .from(schema.apps)
    .where(lte(schema.apps.testExpiresAt, new Date()))
    .orderBy(asc(schema.apps.testExpiresAt));
  for (const { id } of expired) {
    await deleteTestApp(id, { onlyExpired: true }).catch((error) => {
      console.error(`[apps] could not delete expired test App ${id}:`, error);
    });
  }
}

type SweepGlobal = typeof globalThis & { __hatchTestAppSweep__?: boolean };

/** Start the sweep once per process; the first pass runs at once. */
export function ensureTestAppSweep(): void {
  const g = globalThis as SweepGlobal;
  if (g.__hatchTestAppSweep__) return;
  g.__hatchTestAppSweep__ = true;
  let running = false;
  const sweep = async () => {
    // Deleting waits for a release in progress, so a pass may take longer
    // than the interval.
    if (running) return;
    running = true;
    try {
      await sweepExpiredTestApps();
    } catch (error) {
      console.error('[apps] test App sweep failed:', error);
    } finally {
      running = false;
    }
  };
  void sweep();
  setInterval(() => void sweep(), SWEEP_INTERVAL_MS).unref?.();
}
