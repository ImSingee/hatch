/**
 * `hatch app archive`, `app unarchive` and `app delete`: take an App out of
 * use, bring it back, or remove it for good, through the same domain service
 * as the manage page of the Web UI.
 */
import { parseArgs } from 'node:util';
import { configPath, type Profile, resolveCredential } from './config';
import {
  type AppArchiveView,
  type AppDeleteView,
  platformClient,
} from './client';
import { CliError, argumentsError, withDeadline } from './error';

export const ARCHIVE_OPERATIONS = ['archive', 'unarchive', 'delete'] as const;
type Operation = (typeof ARCHIVE_OPERATIONS)[number];

export type ArchiveCommand = {
  operation: Operation;
  /** App id or current slug. */
  id: string;
  json: boolean;
  timeoutMs: number;
  config?: string;
  profile?: string;
};

/** A release in progress finishes first, and dropping data takes a while. */
const DEFAULT_TIMEOUT_SECONDS = 300;

function invalid(message: string): CliError {
  return new CliError('invalid_arguments', message);
}

export function isArchiveOperation(value: string): value is Operation {
  return (ARCHIVE_OPERATIONS as readonly string[]).includes(value);
}

/** Validate arguments locally; nothing is sent until this succeeds. */
export function parseArchiveCommand(
  args: readonly string[],
  offset: number,
): ArchiveCommand {
  const operation = args[offset + 1];
  if (!isArchiveOperation(operation))
    throw invalid('Use app archive, app unarchive or app delete.');
  let parsed;
  try {
    parsed = parseArgs({
      args: [...args.slice(0, offset), ...args.slice(offset + 2)],
      options: {
        json: { type: 'boolean' },
        config: { type: 'string' },
        profile: { type: 'string' },
        workdir: { type: 'string' },
        timeout: { type: 'string' },
        ...(operation === 'delete'
          ? {
              'delete-all-data': { type: 'boolean' } as const,
              // Known only to name the right flag.
              yes: { type: 'boolean' } as const,
            }
          : {}),
      },
      allowPositionals: true,
    });
  } catch (error) {
    throw argumentsError(error, `app ${operation}`);
  }
  const v: {
    json?: boolean;
    config?: string;
    profile?: string;
    timeout?: string;
    'delete-all-data'?: string | boolean;
  } = parsed.values;
  const positionals = parsed.positionals;
  if (positionals.length !== 1 || !positionals[0])
    throw invalid(`Supply exactly one App ID or slug to app ${operation}.`);
  if (operation === 'delete' && v['delete-all-data'] !== true)
    throw invalid(
      'Deleting an App removes its source, deployments, databases and stored files for good; pass --delete-all-data (--yes is not enough). To only take it out of use, run hatch app archive.',
    );

  const seconds =
    v.timeout === undefined ? DEFAULT_TIMEOUT_SECONDS : Number(v.timeout);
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
    operation,
    id: positionals[0],
    json: v.json === true,
    timeoutMs: Math.ceil(seconds * 1000),
    config: v.config,
    profile: v.profile,
  };
}

/** Every identifier a follow-up command needs. */
export function archiveText(
  operation: 'archive' | 'unarchive',
  view: AppArchiveView,
): string {
  const app = `${view.id} (${view.slug})`;
  if (!view.changed)
    return operation === 'archive'
      ? `${app} was already archived.`
      : `${app} was not archived; its status is ${view.status}.`;
  return operation === 'archive'
    ? `Archived ${app}. Bring it back with hatch app unarchive ${view.id}.`
    : `${app} is no longer archived; its status is ${view.status}.`;
}

export function deleteText(view: AppDeleteView): string {
  return `Deleted ${view.name}: ${view.id} (${view.slug}).`;
}

export async function runArchive(
  args: readonly string[],
  offset: number,
  signal: AbortSignal,
) {
  const command = parseArchiveCommand(args, offset);
  const credential = await resolveCredential(
    process.env,
    configPath(process.env, command.config),
    command.profile,
  );
  await withDeadline(signal, command.timeoutMs, (deadline) =>
    requestArchive(command, credential, deadline),
  );
}

async function requestArchive(
  command: ArchiveCommand,
  credential: Profile,
  deadline: AbortSignal,
) {
  const { apps } = platformClient(credential, command.timeoutMs, deadline);
  const print = (view: object, text: string) =>
    process.stdout.write(`${command.json ? JSON.stringify(view) : text}\n`);
  if (command.operation === 'delete') {
    const view = await apps.delete({ id: command.id });
    print(view, deleteText(view));
    return;
  }
  const view = await apps[command.operation]({ id: command.id });
  print(view, archiveText(command.operation, view));
}
