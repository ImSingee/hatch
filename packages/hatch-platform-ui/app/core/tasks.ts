/**
 * An App's tasks and their runs, as `AppService` answers them
 * (`ListAppTasks`, `ListAppTaskRuns`, `GetAppTaskRun`). Pure readers of the
 * Connect JSON answers, which leave out a false, a zero and an empty text,
 * and write a `uint64` as a string.
 */
import type { JsonSchema } from './run-form';
import { UiError } from './errors';
import { record } from './types';
import type { JsonValue } from './types';

/** Others may come from a newer instance: they read as ended. */
export type RunStatus =
  | 'queued'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'canceled'
  | (string & {});

export type TaskSchedule = {
  name: string;
  /** As cron writes it. */
  schedule: string;
  nextRun: string | null;
};

export type AppTask = {
  name: string;
  /** The backend method it runs. */
  method: string;
  /** What to call it: its title, else its name. */
  title: string;
  description: string;
  inputSchema: JsonSchema | null;
  schedules: readonly TaskSchedule[];
  /** Where others start it, as a path of the instance; `null`: off. */
  webhookPath: string | null;
  queued: number;
  running: number;
  latestRun: { id: string; status: RunStatus; createdAt: string } | null;
};

export type AppTasks = {
  /** The App runs tasks now: it is deployed, not archived and has some. */
  available: boolean;
  /** Runs at once, over all its tasks. */
  concurrency: number;
  queued: number;
  running: number;
  tasks: readonly AppTask[];
};

export type TaskRun = {
  id: string;
  task: string;
  /** `manual`, `cron`, `webhook` or `app`. */
  trigger: string;
  schedule: string | null;
  status: RunStatus;
  version: number | null;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  durationMs: number | null;
  steps: number;
};

/** A run with the App it belongs to (`ListTaskRuns`). */
export type AppRun = TaskRun & {
  app: { id: string; slug: string; name: string };
};

export type AppRunPage = {
  /** Newest first. */
  items: readonly AppRun[];
  nextCursor: string | null;
};

export type TaskRunPage = {
  /** Newest first. */
  items: readonly TaskRun[];
  nextCursor: string | null;
};

export type TaskRunStep = {
  /** The step's place in the run and which try this is. */
  key: string;
  name: string;
  status: 'running' | 'succeeded' | 'failed';
  attempt: number;
  /** `null`: it recorded none. */
  output: JsonValue;
  error: string | null;
  durationMs: number | null;
};

export type TaskRunDetail = TaskRun & {
  input: JsonValue;
  /** `null`: none yet, or it recorded none. */
  output: JsonValue;
  log: string | null;
  /** Its place among the App's runs that wait, `1` next; `null` once it
   * started. */
  queuePosition: number | null;
  /** Every try of every step, in order. */
  attempts: readonly TaskRunStep[];
};

type Fields = Record<string, unknown>;

const text = (value: unknown): string =>
  typeof value === 'string' ? value : '';
const textOrNull = (value: unknown): string | null => text(value) || null;
function countOrNull(value: unknown): number | null {
  const number = typeof value === 'string' && value ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) ? number : null;
}
const count = (value: unknown): number => countOrNull(value) ?? 0;
const entries = (value: unknown): Fields[] =>
  Array.isArray(value) ? value.filter(record) : [];

function invalid(what: string): UiError {
  return new UiError('invalid_response', `The instance sent no ${what}.`);
}

/** Whether it still changes by itself. */
export const isActiveRun = (run: { status: RunStatus }): boolean =>
  run.status === 'queued' || run.status === 'running';

export function readAppTasks(value: unknown): AppTasks {
  if (!record(value)) throw invalid('tasks');
  return {
    available: value.available === true,
    concurrency: count(value.concurrency),
    queued: count(value.queued),
    running: count(value.running),
    tasks: entries(value.tasks).flatMap((task) => {
      const name = text(task.name);
      if (!name) return [];
      const latest = record(task.latestRun) ? task.latestRun : null;
      return [
        {
          name,
          method: text(task.method),
          title: text(task.title) || name,
          description: text(task.description),
          inputSchema: record(task.inputSchema)
            ? (task.inputSchema as JsonSchema)
            : null,
          schedules: entries(task.cron).map((job) => ({
            name: text(job.name),
            schedule: text(job.schedule),
            nextRun: textOrNull(job.nextRun),
          })),
          webhookPath:
            task.webhook === true ? textOrNull(task.webhookPath) : null,
          queued: count(task.queued),
          running: count(task.running),
          latestRun:
            latest && text(latest.id)
              ? {
                  id: text(latest.id),
                  status: text(latest.status),
                  createdAt: text(latest.createdAt),
                }
              : null,
        },
      ];
    }),
  };
}

function readRun(value: unknown): TaskRun | null {
  if (!record(value) || !text(value.id)) return null;
  return {
    id: text(value.id),
    task: text(value.task),
    trigger: text(value.trigger),
    schedule: textOrNull(value.cronName),
    status: text(value.status),
    version: countOrNull(value.version),
    error: textOrNull(value.error),
    createdAt: text(value.createdAt),
    startedAt: textOrNull(value.startedAt),
    durationMs: countOrNull(value.durationMs),
    steps: count(value.stepCount),
  };
}

export function readTaskRuns(value: unknown): TaskRunPage {
  if (!record(value)) throw invalid('runs');
  return {
    items: entries(value.runs).flatMap((entry) => readRun(entry) ?? []),
    nextCursor: textOrNull(value.nextCursor),
  };
}

export function readAppRuns(value: unknown): AppRunPage {
  if (!record(value)) throw invalid('runs');
  return {
    items: entries(value.runs).flatMap((entry) => {
      const run = readRun(entry.run);
      const app = {
        id: text(entry.appId),
        slug: text(entry.appSlug),
        name: text(entry.appName),
      };
      return run && app.id && app.slug ? { ...run, app } : [];
    }),
    nextCursor: textOrNull(value.nextCursor),
  };
}

export function readTaskRun(value: unknown): TaskRunDetail {
  const run = record(value) && record(value.run) ? value.run : null;
  const summary = readRun(run?.summary);
  if (!run || !summary) throw invalid('run');
  return {
    ...summary,
    input: (run.input ?? null) as JsonValue,
    output: (run.output ?? null) as JsonValue,
    log: textOrNull(run.log),
    queuePosition: countOrNull(run.queuePosition),
    attempts: entries(run.steps).map((step) => {
      const attempt = Math.max(1, count(step.attempt));
      const status = text(step.status);
      return {
        key: `${count(step.seq)}-${attempt}`,
        name: text(step.name),
        status:
          status === 'running' || status === 'failed' ? status : 'succeeded',
        attempt,
        output: (step.output ?? null) as JsonValue,
        error: textOrNull(step.error),
        durationMs: countOrNull(step.durationMs),
      };
    }),
  };
}

/** `RunAppTask`'s answer. `rejected`: the instance did not take the input,
 * which the failed run says. */
export function readStartedRun(value: unknown): {
  runId: string;
  rejected: boolean;
} {
  const runId = record(value) ? text(value.runId) : '';
  if (!record(value) || !runId) throw invalid('run');
  return { runId, rejected: value.status === 'failed' };
}

/** What the platform itself writes as a run's or a step's error, in English
 * (`src/server/apps/tasks/service.ts`); `null`: the App's own words. */
export type PlatformRunError =
  | { kind: 'canceled' | 'failed' | 'restarted' | 'interrupted' }
  | { kind: 'timedOut'; minutes: number };

export function platformRunError(error: string): PlatformRunError | null {
  switch (error) {
    case 'Canceled':
      return { kind: 'canceled' };
    case 'Run failed':
      return { kind: 'failed' };
    case 'Platform restarted':
      return { kind: 'restarted' };
    case 'Task run was interrupted because the platform restarted.':
      return { kind: 'interrupted' };
    default: {
      const minutes = /^Run timed out after (\d+) minutes?$/.exec(error)?.[1];
      return minutes ? { kind: 'timedOut', minutes: Number(minutes) } : null;
    }
  }
}

/** How long a run or a step took: "840ms", "3.2s", "41s", "2m 5s". */
export function runDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const seconds = ms / 1000;
  if (seconds < 9.95) return `${seconds.toFixed(1)}s`;
  const whole = Math.round(seconds);
  if (whole < 60) return `${whole}s`;
  const minutes = Math.floor(whole / 60);
  return minutes < 60
    ? `${minutes}m ${whole % 60}s`
    : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
