/**
 * `hatch app cron run` and `app cron runs`: run a job of the manifest's `cron`
 * list now, and read the history of its scheduled and manual runs.
 */
import { parseArgs } from 'node:util';
import { type AppCronRunView, platformClient } from './client';
import { configPath, type Profile, resolveCredential } from './config';
import { CliError, argumentsError, withDeadline } from './error';

export type CronCommand = {
  /** App id or current slug. */
  id: string;
  json: boolean;
  timeoutMs: number;
  config?: string;
  profile?: string;
} & (
  | { action: 'run'; job: string }
  | { action: 'runs'; job?: string; limit?: number; cursor?: string }
);

/** The platform gives the backend 5 minutes to answer, plus its start. */
const RUN_TIMEOUT_SECONDS = 360;

function invalid(message: string): CliError {
  return new CliError('invalid_arguments', message);
}

/** Validate arguments locally; nothing is sent until this succeeds. */
export function parseCronCommand(
  args: readonly string[],
  offset: number,
): CronCommand {
  const action = args[offset + 2];
  if (action !== 'run' && action !== 'runs')
    throw invalid(
      'Use hatch app cron run or hatch app cron runs. See hatch help app cron.',
    );
  let parsed;
  try {
    parsed = parseArgs({
      args: [...args.slice(0, offset), ...args.slice(offset + 3)],
      options: {
        json: { type: 'boolean' },
        config: { type: 'string' },
        profile: { type: 'string' },
        workdir: { type: 'string' },
        timeout: { type: 'string' },
        job: { type: 'string' },
        limit: { type: 'string' },
        cursor: { type: 'string' },
      },
      allowPositionals: true,
    });
  } catch (error) {
    throw argumentsError(error, `app cron ${action}`);
  }
  const { values: v, positionals } = parsed;
  if (
    positionals.length !== (action === 'run' ? 2 : 1) ||
    positionals.some((value) => !value)
  )
    throw invalid(
      action === 'run'
        ? 'Supply an App ID or slug and a cron job name to app cron run. hatch app get <id> --json lists the jobs in ops.cron.jobs.'
        : 'Supply exactly one App ID or slug to app cron runs; filter by job with --job.',
    );
  if (action === 'run')
    for (const flag of ['job', 'limit', 'cursor'] as const)
      if (v[flag] !== undefined)
        throw invalid(`--${flag} applies only to app cron runs.`);
  if (v.job === '') throw invalid('--job must be a cron job name.');
  const limit = v.limit === undefined ? undefined : Number(v.limit);
  if (
    limit !== undefined &&
    (!/^[0-9]+$/.test(v.limit as string) || limit < 1 || limit > 200)
  )
    throw invalid('--limit must be an integer between 1 and 200.');
  if (v.cursor === '' || (v.cursor?.length ?? 0) > 191)
    throw invalid('--cursor must be the nextCursor of the previous page.');

  const seconds =
    v.timeout === undefined
      ? action === 'run'
        ? RUN_TIMEOUT_SECONDS
        : 30
      : Number(v.timeout);
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 3600)
    throw new CliError(
      'invalid_timeout',
      '--timeout must be between 0 and 3600 seconds.',
    );
  if (
    v.profile !== undefined &&
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(v.profile)
  )
    throw invalid('Invalid profile name.');
  if (v.config === '') throw invalid('--config must not be empty.');
  const common = {
    id: positionals[0],
    json: v.json === true,
    timeoutMs: Math.ceil(seconds * 1000),
    config: v.config,
    profile: v.profile,
  };
  return action === 'run'
    ? { action, job: positionals[1], ...common }
    : { action, job: v.job, limit, cursor: v.cursor, ...common };
}

export function cronRunText(run: AppCronRunView): string {
  return [
    run.id ?? '(not recorded)',
    run.job,
    run.ok ? 'ok' : 'failed',
    run.status === null ? 'no response' : `HTTP ${run.status}`,
    run.trigger,
    run.createdAt,
    ...(run.durationMs === null ? [] : [`${run.durationMs}ms`]),
    ...(run.ok || !run.detail ? [] : [`error: ${run.detail.split('\n')[0]}`]),
  ].join('  ');
}

export async function runCron(
  args: readonly string[],
  offset: number,
  signal: AbortSignal,
) {
  const command = parseCronCommand(args, offset);
  const credential = await resolveCredential(
    process.env,
    configPath(process.env, command.config),
    command.profile,
  );
  await withDeadline(signal, command.timeoutMs, (deadline) =>
    requestCron(command, credential, deadline),
  );
}

async function requestCron(
  command: CronCommand,
  credential: Profile,
  deadline: AbortSignal,
) {
  const { cron } = platformClient(credential, command.timeoutMs, deadline).apps;
  const write = (json: unknown, text: string) =>
    process.stdout.write(
      command.json ? `${JSON.stringify(json)}\n` : `${text}\n`,
    );
  if (command.action === 'runs') {
    const { id, job, limit, cursor } = command;
    const page = await cron.runs({ id, job, limit, cursor });
    write(
      page,
      [
        ...(page.runs.length ? page.runs.map(cronRunText) : ['No runs.']),
        ...(page.nextCursor === null
          ? []
          : [`next cursor: ${page.nextCursor}`]),
      ].join('\n'),
    );
    return;
  }
  const run = await cron.run({ id: command.id, job: command.job });
  if (run.ok) {
    write(run, cronRunText(run) + (run.detail ? `\n${run.detail}` : ''));
    return;
  }
  // With --json the error envelope is the only stdout document.
  if (!command.json) process.stdout.write(`${cronRunText(run)}\n`);
  throw new CliError(
    'cron_run_failed',
    `Cron job ${run.job} failed${run.status === null ? '' : ` with HTTP ${run.status}`}${run.detail ? `: ${run.detail.split('\n')[0]}` : '.'}`,
    6,
    undefined,
    { run },
  );
}
