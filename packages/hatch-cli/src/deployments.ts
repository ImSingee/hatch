/**
 * App deployments: list, inspect, follow the log of, and cancel; the build
 * log and the files of a released version; and the queue of unfinished deployments across
 * every App.
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { configPath, resolveCredential } from './config';
import { type DeploymentView, platformClient } from './client';
import { CliError, argumentsError } from './error';
import { followDeployment } from './lifecycle';
import { exists, writeWhole } from './native-package';

const ACTIONS = [
  'list',
  'queue',
  'get',
  'logs',
  'build-log',
  'artifact',
  'cancel',
] as const;
type Action = (typeof ACTIONS)[number];

export type DeploymentsCommand = {
  action: Action;
  /** Not for `queue`, which spans every App. */
  id?: string;
  deploymentId?: string;
  limit?: number;
  /** A seq for `list`, a deployment id for `queue`. */
  cursor?: number | string;
  after: number;
  follow: boolean;
  /** For `artifact`: the file to write, `-` for stdout. */
  out?: string;
  force: boolean;
  workdir?: string;
  json: boolean;
  timeoutMs: number;
  config?: string;
  profile?: string;
};

function invalid(message: string): CliError {
  return new CliError('invalid_arguments', message);
}

/** Validate arguments locally; nothing is sent until this succeeds. */
export function parseDeploymentsCommand(
  args: readonly string[],
  offset: number,
): DeploymentsCommand {
  const action = args[offset + 2] as Action | undefined;
  if (!action || !ACTIONS.includes(action))
    throw invalid(
      'Use hatch app deployments list, queue, get, logs, build-log, artifact or cancel. See hatch help app deployments.',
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
        limit: { type: 'string' },
        cursor: { type: 'string' },
        after: { type: 'string' },
        follow: { type: 'boolean' },
        yes: { type: 'boolean' },
        out: { type: 'string' },
        force: { type: 'boolean' },
      },
      allowPositionals: true,
    });
  } catch (error) {
    throw argumentsError(error, `app deployments ${action}`);
  }
  const v = parsed.values;
  const positionals = parsed.positionals;
  const arity = action === 'queue' ? 0 : action === 'list' ? 1 : 2;
  if (positionals.length !== arity || positionals.some((p) => !p))
    throw invalid(
      action === 'queue'
        ? 'deployments queue spans every App; it takes no positional arguments.'
        : action === 'list'
          ? 'Supply exactly one App ID or slug to deployments list.'
          : `Supply an App ID or slug and a deployment ID to deployments ${action}.`,
    );
  const only = (flags: string[], allowed: Action[]) => {
    for (const flag of flags)
      if (v[flag as keyof typeof v] !== undefined && !allowed.includes(action))
        throw invalid(
          `--${flag} applies only to deployments ${allowed.join(' and ')}.`,
        );
  };
  only(['limit', 'cursor'], ['list', 'queue']);
  only(['after', 'follow'], ['logs']);
  only(['yes'], ['cancel']);
  only(['out', 'force'], ['artifact']);
  if (action === 'artifact') {
    if (!v.out) throw invalid('Supply --out <path> (or --out - for stdout).');
    if (v.out === '-' && v.json)
      throw invalid(
        '--out - writes the archive to stdout; it cannot be combined with --json.',
      );
    if (v.out === '-' && v.force)
      throw invalid('--force applies only to a file named by --out.');
  }
  if (action === 'cancel' && v.yes !== true)
    throw invalid(
      'Canceling stops the deployment for good (deploy the commit again to retry); pass --yes.',
    );
  const integer = (
    value: string | undefined,
    flag: string,
    min: number,
    max: number,
  ) => {
    if (value === undefined) return undefined;
    const number = Number(value);
    if (!/^[0-9]+$/.test(value) || number < min || number > max)
      throw invalid(`--${flag} must be an integer between ${min} and ${max}.`);
    return number;
  };
  const limit = integer(v.limit, 'limit', 1, 100);
  let cursor: number | string | undefined;
  if (action === 'queue') {
    // The `nextCursor` a previous page printed: a deployment id.
    if (v.cursor !== undefined && !/^[0-9a-z]{26}$/.test(v.cursor))
      throw invalid(
        '--cursor must be the nextCursor a previous deployments queue page printed.',
      );
    cursor = v.cursor;
  } else {
    cursor = integer(v.cursor, 'cursor', 1, 2 ** 31);
  }
  const after = integer(v.after, 'after', 0, 2 ** 31) ?? 0;
  const defaultSeconds = v.follow ? 1800 : 30;
  const seconds = v.timeout === undefined ? defaultSeconds : Number(v.timeout);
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
  return {
    action,
    id: positionals[0],
    deploymentId: positionals[1],
    limit,
    cursor,
    after,
    follow: v.follow === true,
    out: v.out,
    force: v.force === true,
    workdir: v.workdir,
    json: v.json === true,
    timeoutMs: Math.ceil(seconds * 1000),
    config: v.config,
    profile: v.profile,
  };
}

/** One line per deployment with every identifier a follow-up command needs. */
export function deploymentText(deployment: DeploymentView): string {
  return [
    deployment.deploymentId,
    deployment.status,
    `build=${deployment.build}`,
    `commit=${deployment.commit.slice(0, 12)}`,
    ...('version' in deployment && deployment.version !== undefined
      ? [`version=${deployment.version}`]
      : []),
    ...(deployment.errorCode ? [`error=${deployment.errorCode}`] : []),
    deployment.createdAt,
    JSON.stringify(deployment.message),
  ].join('  ');
}

export async function runDeployments(
  args: readonly string[],
  offset: number,
  signal: AbortSignal,
) {
  const command = parseDeploymentsCommand(args, offset);
  const { out } = command;
  const file =
    out === undefined || out === '-'
      ? null
      : path.resolve(command.workdir || '.', out);
  // Before the download, so a refusal costs none.
  if (file && !command.force && (await exists(file)))
    throw new CliError(
      'output_exists',
      `${out} already exists; pass --force to replace it.`,
      6,
    );
  const credential = await resolveCredential(
    process.env,
    configPath(process.env, command.config),
    command.profile,
  );
  const { deployments } = platformClient(
    credential,
    command.timeoutMs,
    signal,
  ).apps;
  const write = (json: unknown, text: string) =>
    process.stdout.write(
      command.json ? `${JSON.stringify(json)}\n` : `${text}\n`,
    );
  if (command.action === 'queue') {
    const page = await deployments.queue({
      limit: command.limit,
      cursor: command.cursor as string | undefined,
    });
    write(
      page,
      [
        ...page.entries.map((entry) =>
          [
            entry.queuePosition === null ? '-' : `#${entry.queuePosition}`,
            `app=${entry.appSlug}`,
            ...(entry.builderId ? [`builder=${entry.builderId}`] : []),
            deploymentText(entry.deployment),
          ].join('  '),
        ),
        ...(page.nextCursor === null ? [] : [`nextCursor: ${page.nextCursor}`]),
      ].join('\n') || 'No unfinished deployments.',
    );
    return;
  }
  if (command.action === 'list') {
    const page = await deployments.list({
      id: command.id!,
      limit: command.limit,
      cursor: command.cursor as number | undefined,
    });
    write(
      page,
      [
        ...page.deployments.map(deploymentText),
        ...(page.nextCursor === null ? [] : [`nextCursor: ${page.nextCursor}`]),
      ].join('\n') || 'No deployments.',
    );
    return;
  }
  const target = { id: command.id!, deploymentId: command.deploymentId! };
  if (command.action === 'get') {
    const deployment = await deployments.get(target);
    write(deployment, deploymentText(deployment));
    return;
  }
  if (command.action === 'build-log') {
    const release = await deployments.buildLog(target);
    write(
      release,
      [
        `${release.deploymentId}  version=${release.version}  ${release.status}`,
        ...(release.error ? [`error: ${release.error}`] : []),
        release.log ?? 'No build log was stored.',
      ].join('\n'),
    );
    return;
  }
  if (command.action === 'artifact') {
    const { artifact, bytes } = await deployments.artifact(target);
    if (
      bytes.length !== artifact.size ||
      createHash('sha256').update(bytes).digest('hex') !== artifact.sha256
    )
      throw new CliError(
        'package_incomplete',
        'The downloaded archive does not match the size and SHA-256 the platform announced; nothing was written. Try again.',
        7,
      );
    if (!file) {
      process.stdout.write(bytes);
      return;
    }
    await writeWhole(file, bytes, command.force);
    write(
      { ...artifact, path: file },
      `Wrote ${file}\n${artifact.deploymentId}  version=${artifact.version}  ${artifact.size} bytes  sha256 ${artifact.sha256}`,
    );
    return;
  }
  if (command.action === 'cancel') {
    const deployment = await deployments.cancel(target);
    write(deployment, deploymentText(deployment));
    return;
  }
  // logs: print every line after --after; --follow waits for new ones until
  // the deployment finishes.
  if (command.follow) {
    const deployment = await followDeployment(deployments, {
      ...target,
      afterSeq: command.after,
      deadline: Date.now() + command.timeoutMs,
    });
    write(deployment, deploymentText(deployment));
    return;
  }
  const lines = [];
  let state: DeploymentView | null = null;
  // Without --follow: every line up to the deployment's log as it stood at
  // the first response that carries it (several responses for a long log),
  // and none appended since, then stop without waiting for more. The
  // deployment printed is that snapshot, so it matches the lines.
  let snapshot: number | null = null;
  let seen = command.after;
  for await (const message of deployments.watch(
    { ...target, afterSeq: command.after },
    { timeoutMs: command.timeoutMs },
  )) {
    if (message.deployment && snapshot === null) {
      state = message.deployment;
      snapshot = state.logSeq;
    }
    const bound = snapshot ?? Number.POSITIVE_INFINITY;
    for (const line of message.lines) {
      seen = line.seq;
      if (line.seq <= bound) lines.push(line);
    }
    if (snapshot !== null && seen >= snapshot) break;
  }
  write(
    { deployment: state, lines },
    lines.map((line) => line.text).join('\n'),
  );
}
