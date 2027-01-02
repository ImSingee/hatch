/** Server-only: cron scheduler that triggers app backends on schedule. */
import {
  appCompatibility,
  appCompatibilityRuntimeMessage,
} from '~/app-compatibility';
import { EmptyFilter } from 'drizzle-orm/relations';
import { db, schema } from '~/db';
import { createCronScheduler } from '~server/cron-scheduler';
import { AppError } from '~server/errors';
import {
  HATCH_SIGNATURE_HEADER,
  HATCH_TIMESTAMP_HEADER,
  hatchSignature,
} from '../secrets';
import type { CronJob, NormalizedManifest } from './manifest';
import { testSourceAppId } from './access';
import { nextRun, parseCron } from './cron-expr';
import { BackendDeploymentChangedError, callAppBackend } from './runtime';
import { ensureTaskScheduler, reloadTaskScheduler } from './tasks/scheduler';

async function log(
  appId: string,
  level: 'info' | 'error',
  message: string,
  data?: Record<string, unknown>,
): Promise<void> {
  try {
    await db.insert(schema.logs).values({
      appId,
      source: 'cron',
      level,
      message,
      data: (data ?? null) as never,
    });
  } catch {
    /* logging is best-effort */
  }
}

type CronRunResult = {
  status: number | null;
  ok: boolean;
  target: string | null;
  detail: string | null;
  durationMs: number;
};

/**
 * Persist one structured cron-run record for the app's trigger-history panel.
 * Best-effort: a history write must never break (or fail) the actual cron call.
 */
async function recordCronRun(
  appId: string,
  jobName: string,
  trigger: AppCronRunView['trigger'],
  result: CronRunResult,
): Promise<AppCronRunView> {
  const values = {
    jobName,
    trigger,
    ...result,
    detail: result.detail ? result.detail.slice(0, 1000) : null,
  };
  try {
    const [row] = await db
      .insert(schema.appCronRuns)
      .values({ appId, ...values })
      .returning();
    return cronRunView(row);
  } catch {
    /* history is best-effort */
    return { ...values, id: null, createdAt: new Date().toISOString() };
  }
}

/**
 * Read declared cron jobs from an app's current deployment for inspection and
 * lookup. Scheduling and invocation enforce compatibility separately.
 */
async function cronJobsFor(appId: string): Promise<CronJob[]> {
  const app = await db.query.apps.findFirst({
    where: { id: appId },
  });
  if (
    !app ||
    app.status !== 'deployed' ||
    !app.capabilities?.cron ||
    !app.currentDeploymentId
  ) {
    return [];
  }
  const deployment = await db.query.deployments.findFirst({
    where: { id: app.currentDeploymentId as string },
  });
  const manifest = deployment?.manifestNormalized as NormalizedManifest | null;
  return manifest?.cron ?? [];
}

/**
 * Resolve what the platform needs to invoke an app's cron target: the deployed
 * RPC service name (for `method` jobs) and the per-app signing secret used to
 * sign the call. Read fresh at fire time so a redeploy is picked up.
 */
async function cronInvokeContext(appId: string): Promise<{
  service?: string;
  signingSecret?: string;
  deploymentId?: string;
}> {
  const app = await db.query.apps.findFirst({
    where: { id: appId },
    columns: { signingSecret: true, currentDeploymentId: true },
  });
  if (!app?.currentDeploymentId) return {};
  const deployment = await db.query.deployments.findFirst({
    where: { id: app.currentDeploymentId as string },
    columns: { manifestNormalized: true, compatibilityVersion: true },
  });
  if (!deployment) return {};
  const compatibility = appCompatibility(deployment.compatibilityVersion);
  if (!compatibility.isSupported) {
    throw new AppError(appCompatibilityRuntimeMessage(compatibility), 503);
  }
  const manifest = deployment?.manifestNormalized as NormalizedManifest | null;
  return {
    service: manifest?.rpc?.service,
    signingSecret: app.signingSecret ?? undefined,
    deploymentId: app.currentDeploymentId,
  };
}

/**
 * Invoke a cron job's target. Preferred `method` jobs call the app's declared
 * Connect RPC method with an empty request; legacy `path` jobs POST the raw
 * path with a small JSON payload. Both carry an HMAC signature (over the job
 * name + timestamp) so the backend can verify the call came from the platform.
 */
async function invokeCron(
  appId: string,
  job: CronJob,
): Promise<{ status: number; body: string; target: string }> {
  try {
    return await invokeCronOnce(appId, job);
  } catch (error) {
    // A deploy or rollback committed after the invoke context was read.
    // Nothing reached a backend yet: fire against the new deployment.
    if (!(error instanceof BackendDeploymentChangedError)) throw error;
    return invokeCronOnce(appId, job);
  }
}

async function invokeCronOnce(
  appId: string,
  job: CronJob,
): Promise<{ status: number; body: string; target: string }> {
  const firedAt = new Date().toISOString();
  const timestamp = String(Date.now());
  const { service, signingSecret, deploymentId } =
    await cronInvokeContext(appId);

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'x-hatch-cron': job.name,
    [HATCH_TIMESTAMP_HEADER]: timestamp,
  };
  // Sign the job name; the backend reconstructs it from the x-hatch-cron header.
  if (signingSecret) {
    headers[HATCH_SIGNATURE_HEADER] = hatchSignature(
      signingSecret,
      timestamp,
      job.name,
    );
  }

  let target: string;
  let body: string;
  if (job.method) {
    if (!service) {
      throw new Error(
        `app has no deployed RPC service to call method "${job.method}"`,
      );
    }
    // Connect unary over JSON: POST /<fully-qualified-service>/<method> with an
    // empty request. Cron handlers read metadata from the x-hatch-* headers.
    target = `/${service}/${job.method}`;
    headers['connect-protocol-version'] = '1';
    body = '{}';
  } else {
    target = job.path as string;
    body = JSON.stringify({ job: job.name, firedAt });
  }

  const res = await callAppBackend(
    appId,
    target,
    {
      method: 'POST',
      headers,
      body,
    },
    deploymentId,
  );
  return { ...res, target };
}

/** Invoke a job and record the outcome, also when nothing answered. */
async function runAndRecord(
  appId: string,
  job: CronJob,
  trigger: AppCronRunView['trigger'],
): Promise<{ run: AppCronRunView; body: string; error?: Error }> {
  const startedAt = Date.now();
  const record = async (
    result: Pick<CronRunResult, 'status' | 'ok' | 'target' | 'detail'>,
  ) =>
    recordCronRun(appId, job.name, trigger, {
      ...result,
      durationMs: Date.now() - startedAt,
    });
  let res: Awaited<ReturnType<typeof invokeCron>>;
  try {
    res = await invokeCron(appId, job);
  } catch (cause) {
    const error = cause as Error;
    const detail = error.message;
    const run = await record({ status: null, ok: false, target: null, detail });
    return { run, body: '', error };
  }
  const { status, target, body } = res;
  const ok = status >= 200 && status < 300;
  return { run: await record({ status, ok, target, detail: body }), body };
}

async function fire(appId: string, job: CronJob): Promise<void> {
  const { run, body, error } = await runAndRecord(appId, job, 'scheduled');
  if (error) {
    await log(appId, 'error', `cron "${job.name}" failed`, {
      error: error.message,
    });
    return;
  }
  await log(
    appId,
    run.ok ? 'info' : 'error',
    `cron "${job.name}" → ${run.target} (${run.status})`,
    { status: run.status, body: body.slice(0, 500) },
  );
}

const scheduler = createCronScheduler<CronJob>({
  globalKey: '__hatchScheduler__',
  jobKey: (appId, job) => `${appId}::${job.name}`,
  schedule: (job) => job.schedule,
  fire,
  onInvalidSchedule: (appId, job, error) => {
    void log(appId, 'error', `invalid cron for "${job.name}"`, {
      schedule: job.schedule,
      error: error.message,
    });
  },
  loadJobs: async () => {
    const apps = await db.query.apps.findMany({
      // A test App's schedules never fire; see test-apps.ts.
      where: { status: 'deployed', testSourceAppId: { isNull: true } },
      columns: { id: true, capabilities: true, currentDeploymentId: true },
    });
    const cronApps = apps.filter(
      (app) => app.capabilities?.cron && app.currentDeploymentId,
    );
    if (cronApps.length === 0) return [];
    // One batched manifest lookup instead of cronJobsFor()'s 2 queries per app.
    const deployments = await db.query.deployments.findMany({
      where: {
        id: {
          in: cronApps.map((app) => app.currentDeploymentId as string),
        },
      },
      columns: {
        id: true,
        manifestNormalized: true,
        compatibilityVersion: true,
      },
    });
    const manifestByDeploymentId = new Map(
      deployments
        .filter(
          (deployment) =>
            appCompatibility(deployment.compatibilityVersion).isSupported,
        )
        .map((deployment) => [
          deployment.id,
          deployment.manifestNormalized as NormalizedManifest | null,
        ]),
    );
    return cronApps.map((app) => ({
      ownerId: app.id,
      jobs:
        manifestByDeploymentId.get(app.currentDeploymentId as string)?.cron ??
        [],
    }));
  },
});

/**
 * Start the App schedulers once (idempotent): RPC cron jobs and task
 * schedules. Safe to call from any server entry.
 */
export function ensureScheduler(): void {
  scheduler.ensure();
  ensureTaskScheduler();
}

/**
 * Reload every App schedule, RPC cron jobs and task schedules alike (call
 * after a deploy, rollback, archive, restore or delete).
 */
export async function reloadScheduler(): Promise<void> {
  await Promise.all([scheduler.reload(), reloadTaskScheduler()]);
}

/**
 * Run a cron job now and return its recorded run. A run that failed, also one
 * whose backend never answered, is a result; `error` then has the cause.
 */
export async function runCronJob(
  appId: string,
  jobName: string,
): Promise<{ run: AppCronRunView; body: string; error?: Error }> {
  const jobs = await cronJobsFor(appId);
  const job = jobs.find((j) => j.name === jobName);
  if (!job) {
    throw new AppError(`Cron job "${jobName}" not found.`, 404, {
      code: 'ops.cron.jobNotFound',
      params: { name: jobName },
    });
  }
  const result = await runAndRecord(appId, job, 'manual');
  const { run, error } = result;
  if (error) {
    await log(appId, 'error', `cron "${job.name}" manual run failed`, {
      error: error.message,
    });
  } else {
    await log(
      appId,
      run.ok ? 'info' : 'error',
      `cron "${job.name}" run manually (${run.status})`,
      { status: run.status },
    );
  }
  return result;
}

/** `runCronJob` for the Web UI, which shows a missing answer as an error. */
export async function runCronJobNow(
  appId: string,
  jobName: string,
): Promise<{ status: number; body: string }> {
  const { run, body, error } = await runCronJob(appId, jobName);
  if (error) throw error;
  return { status: run.status as number, body };
}

export type AppCronRunView = {
  /** Null only for a run whose history entry could not be written. */
  id: string | null;
  jobName: string;
  trigger: 'scheduled' | 'manual';
  /** HTTP status the backend returned, or null if the call threw first. */
  status: number | null;
  ok: boolean;
  target: string | null;
  detail: string | null;
  durationMs: number | null;
  createdAt: string;
};

function cronRunView(row: typeof schema.appCronRuns.$inferSelect) {
  return {
    id: row.id,
    jobName: row.jobName,
    trigger: row.trigger,
    status: row.status,
    ok: row.ok,
    target: row.target,
    detail: row.detail,
    durationMs: row.durationMs,
    createdAt: row.createdAt.toISOString(),
  };
}

/** One page of an app's cron runs, newest first, after the run `cursor`. */
export async function listCronRunsPage(
  appId: string,
  options: { jobName?: string; limit?: number; cursor?: string } = {},
): Promise<{ runs: AppCronRunView[]; nextCursor: string | null }> {
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
  const rows = await db.query.appCronRuns.findMany({
    where: {
      appId,
      jobName: options.jobName ?? EmptyFilter,
      id: options.cursor ? { lt: options.cursor } : EmptyFilter,
    },
    // Ids are ULIDs, so they order by time and, unlike a timestamp, are a
    // cursor that names exactly one run.
    orderBy: { id: 'desc' },
    limit: limit + 1,
  });
  const page = rows.slice(0, limit);
  return {
    runs: page.map(cronRunView),
    nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
  };
}

/** An app's 50 latest cron runs, for the trigger-history panel. */
export async function listCronRuns(appId: string): Promise<AppCronRunView[]> {
  return (await listCronRunsPage(appId)).runs;
}

export type CronJobView = {
  name: string;
  schedule: string;
  /** RPC method invoked on schedule (new-style jobs), else null. */
  method: string | null;
  /** Legacy raw backend path POSTed on schedule, else null. */
  path: string | null;
  nextRun: string | null;
};

/** List an app's cron jobs with their next computed run time (for UI). */
export async function listCronJobs(appId: string): Promise<CronJobView[]> {
  const jobs = await cronJobsFor(appId);
  const scheduled = !(await testSourceAppId(appId));
  return jobs.map((job) => {
    let next: string | null = null;
    try {
      if (scheduled)
        next = nextRun(parseCron(job.schedule))?.toISOString() ?? null;
    } catch {
      next = null;
    }
    return {
      name: job.name,
      schedule: job.schedule,
      method: job.method ?? null,
      path: job.path ?? null,
      nextRun: next,
    };
  });
}
