/**
 * `hatch app db delete` and `app data-table delete-database`: permanently
 * delete a database an App no longer uses, and keep the App.
 */
import { parseArgs } from 'node:util';
import { type AppDeletedDatabaseView, platformClient } from './client';
import { configPath, resolveCredential } from './config';
import { CliError, argumentsError, withDeadline } from './error';

const COMMANDS = {
  sql: {
    path: ['db', 'delete'],
    flag: 'delete-sql-data',
    what: "the App's SQL database with every table and row in it",
  },
  'data-table': {
    path: ['data-table', 'delete-database'],
    flag: 'delete-table-data',
    what: "the App's Data Table database with every table and row in it",
  },
} as const;
type Kind = keyof typeof COMMANDS;

export type DeleteDatabaseCommand = {
  kind: Kind;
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

function kindOf(surface: string, action: string): Kind | undefined {
  return (Object.keys(COMMANDS) as Kind[]).find(
    (kind) =>
      COMMANDS[kind].path[0] === surface && COMMANDS[kind].path[1] === action,
  );
}

/** Whether `app <surface> <action>` is one of these commands. */
export function isDeleteDatabase(surface: string, action: string): boolean {
  return kindOf(surface, action) !== undefined;
}

/** Validate arguments locally; nothing is sent until this succeeds. */
export function parseDeleteDatabaseCommand(
  args: readonly string[],
  offset: number,
): DeleteDatabaseCommand {
  const kind = kindOf(args[offset + 1], args[offset + 2]);
  if (!kind)
    throw invalid('Use app db delete or app data-table delete-database.');
  const { path, flag, what } = COMMANDS[kind];
  const name = `app ${path.join(' ')}`;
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
        [flag]: { type: 'boolean' },
        // Known only to name the right flag.
        yes: { type: 'boolean' },
      },
      allowPositionals: true,
    });
  } catch (error) {
    throw argumentsError(error, name);
  }
  const v = parsed.values as {
    json?: boolean;
    config?: string;
    profile?: string;
    timeout?: string;
    [key: string]: string | boolean | undefined;
  };
  const positionals = parsed.positionals;
  if (positionals.length !== 1 || !positionals[0])
    throw invalid(`Supply exactly one App ID or slug to ${name}.`);
  if (v[flag] !== true)
    throw invalid(
      `This permanently deletes ${what}, without a backup; pass --${flag} (--yes is not enough).`,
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
    kind,
    id: positionals[0],
    json: v.json === true,
    timeoutMs: Math.ceil(seconds * 1000),
    config: v.config,
    profile: v.profile,
  };
}

export function deletedDatabaseText(view: AppDeletedDatabaseView): string {
  const head = `Deleted database ${view.database} of ${view.id} (${view.slug})`;
  if (!view.contents)
    return `${head}. What it held is unknown: it was already gone or could not be read.`;
  const { sizeBytes, tables } = view.contents;
  return [
    `${head}: ${sizeBytes} bytes, ${tables.length} table(s).`,
    ...tables.map((table) => `  ${table.name}  ${table.sizeBytes} bytes`),
  ].join('\n');
}

export async function runDeleteDatabase(
  args: readonly string[],
  offset: number,
  signal: AbortSignal,
) {
  const command = parseDeleteDatabaseCommand(args, offset);
  const credential = await resolveCredential(
    process.env,
    configPath(process.env, command.config),
    command.profile,
  );
  const view = await withDeadline(
    signal,
    command.timeoutMs,
    async (deadline) => {
      const { apps } = platformClient(credential, command.timeoutMs, deadline);
      return command.kind === 'sql'
        ? apps.deleteSqlDatabase({ id: command.id })
        : apps.deleteDataTableDatabase({ id: command.id });
    },
  );
  process.stdout.write(
    `${command.json ? JSON.stringify(view) : deletedDatabaseText(view)}\n`,
  );
}
