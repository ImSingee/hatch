/** Strict data commands; arbitrary record values are never normalized. */
import { parseArgs } from 'node:util';
import { configPath, resolveCredential } from './config';
import { platformClient } from './client';
import { argumentsError, CliError } from './error';
import { readInput, readTextInput } from './input';
import {
  DATA_CALL_BODY_LIMIT,
  type QueryAppKvRequest,
  type QueryAppDataTableRequest,
} from '../../../src/platform-api/data-schemas';

function wholeNumber(
  value: string | boolean | undefined,
  flag: string,
  min: number,
  max: number,
): number | undefined {
  if (value === undefined) return undefined;
  const number = /^\d+$/.test(String(value)) ? Number(value) : Number.NaN;
  if (!(number >= min && number <= max))
    throw new CliError(
      'invalid_arguments',
      `${flag} must be a whole number from ${min} to ${max}.`,
    );
  return number;
}

export async function runData(
  args: readonly string[],
  offset: number,
  signal: AbortSignal,
) {
  const surface = args[offset + 1];
  const action = args[offset + 2];
  const allowed =
    surface === 'kv'
      ? ['list', 'get', 'set', 'delete']
      : surface === 'data-table'
        ? ['inspect', 'query', 'get', 'mutate', 'migrations', 'sql']
        : ['query'];
  if (!allowed.includes(action))
    throw new CliError(
      'invalid_arguments',
      'Unknown data command. Use hatch help.',
    );
  const options: Record<string, { type: 'string' | 'boolean' }> = {
    json: { type: 'boolean' },
    config: { type: 'string' },
    profile: { type: 'string' },
    workdir: { type: 'string' },
    timeout: { type: 'string' },
  };
  if (['query', 'mutate', 'sql', 'set'].includes(action))
    options.file = { type: 'string' };
  if (surface === 'kv' && ['list', 'get'].includes(action))
    options['reveal-secrets'] = { type: 'boolean' };
  if (surface === 'kv' && action === 'list')
    Object.assign(options, {
      cursor: { type: 'string' },
      limit: { type: 'string' },
    });
  if (surface === 'kv' && action === 'set')
    Object.assign(options, {
      secret: { type: 'boolean' },
      'no-secret': { type: 'boolean' },
    });
  if (action === 'inspect')
    Object.assign(options, {
      table: { type: 'string' },
      'names-only': { type: 'boolean' },
    });
  if (surface === 'data-table') {
    if (action === 'query' || action === 'mutate')
      options['max-value-chars'] = { type: 'string' };
    if (action === 'get')
      Object.assign(options, {
        table: { type: 'string' },
        id: { type: 'string' },
        field: { type: 'string' },
      });
    if (action === 'migrations')
      Object.assign(options, {
        cursor: { type: 'string' },
        limit: { type: 'string' },
      });
  }
  if (action === 'sql') options['statement-timeout-ms'] = { type: 'string' };
  let parsed;
  try {
    parsed = parseArgs({
      args: [...args.slice(0, offset), ...args.slice(offset + 3)],
      options,
      allowPositionals: true,
    });
  } catch (error) {
    throw argumentsError(error, 'app');
  }
  const v = parsed.values;
  const [id, key] = parsed.positionals;
  if (
    !id ||
    parsed.positionals.length !==
      (surface === 'kv' && action !== 'list' ? 2 : 1)
  )
    throw new CliError(
      'invalid_arguments',
      'Supply the App ID and, for KV get/set/delete, exactly one key.',
    );
  if (v.secret && v['no-secret'])
    throw new CliError(
      'invalid_arguments',
      'Use only one of --secret and --no-secret.',
    );
  if (v.table && v['names-only'])
    throw new CliError(
      'invalid_arguments',
      'Use only one of --table and --names-only.',
    );
  if (surface === 'data-table' && action === 'get') {
    if (!v.table || !v.id || v.field === '')
      throw new CliError(
        'invalid_arguments',
        'Name the table with --table and the row with --id; --field, when used, names one of its fields.',
      );
  }
  const maxValueChars = wholeNumber(
    v['max-value-chars'],
    '--max-value-chars',
    16,
    10_000,
  );
  const migrationLimit =
    action === 'migrations'
      ? wholeNumber(v.limit, '--limit', 1, 200)
      : undefined;
  const statementTimeout =
    v['statement-timeout-ms'] === undefined
      ? 30000
      : Number(v['statement-timeout-ms']);
  const seconds =
    v.timeout === undefined
      ? action === 'sql'
        ? statementTimeout / 1000 + 30
        : surface === 'db'
          ? 60
          : 30
      : Number(v.timeout);
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 3600)
    throw new CliError(
      'invalid_timeout',
      '--timeout must be between 0 and 3600 seconds.',
    );
  if (
    v.profile !== undefined &&
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(String(v.profile))
  )
    throw new CliError('invalid_arguments', 'Invalid profile name.');
  if ([v.config, v.workdir, v.file].includes(''))
    throw new CliError('invalid_arguments', 'Paths must not be empty.');
  const credential = await resolveCredential(
    process.env,
    configPath(process.env, v.config as string | undefined),
    v.profile as string | undefined,
  );
  const client = platformClient(credential, Math.ceil(seconds * 1000), signal);
  const params = { id };
  const inputPath = String(v.file ?? '');
  const workdir = String(v.workdir ?? '.');
  let result;
  if (surface === 'kv') {
    let body: QueryAppKvRequest;
    if (action === 'list')
      body = {
        action: 'list',
        ...(v.cursor === undefined ? {} : { cursor: String(v.cursor) }),
        ...(v.limit === undefined ? {} : { limit: Number(v.limit) }),
        revealSecrets: v['reveal-secrets'] === true,
      };
    else if (action === 'get')
      body = {
        action: 'get',
        key,
        revealSecrets: v['reveal-secrets'] === true,
      };
    else if (action === 'delete') body = { action: 'delete', key };
    else
      body = {
        action: 'set',
        key,
        value: await readTextInput(inputPath, workdir, signal, 65536),
        ...(v.secret
          ? { secret: true }
          : v['no-secret']
            ? { secret: false }
            : {}),
      };
    result = await client.apps.kv({ params, body });
  } else if (surface === 'db') {
    result = await client.apps.dbQuery({
      params,
      body: {
        sql: await readTextInput(
          inputPath,
          workdir,
          signal,
          DATA_CALL_BODY_LIMIT,
        ),
      },
    });
  } else {
    let body: QueryAppDataTableRequest;
    if (action === 'inspect')
      body = {
        action: 'inspect',
        ...(v.table === undefined ? {} : { table: String(v.table) }),
        ...(v['names-only'] ? { namesOnly: true } : {}),
      };
    else if (action === 'get')
      body = {
        action: 'get',
        table: String(v.table),
        id: String(v.id),
        ...(v.field === undefined ? {} : { field: String(v.field) }),
      };
    else if (action === 'migrations') {
      if (v.cursor !== undefined && !/^\d{1,18}$/.test(String(v.cursor)))
        throw new CliError(
          'invalid_arguments',
          '--cursor must be the nextCursor of the previous page.',
        );
      body = {
        action: 'migrations',
        ...(v.cursor === undefined ? {} : { cursor: String(v.cursor) }),
        ...(migrationLimit === undefined ? {} : { limit: migrationLimit }),
      };
    } else if (action === 'sql')
      body = {
        action: 'raw_sql',
        sql: await readTextInput(
          inputPath,
          workdir,
          signal,
          DATA_CALL_BODY_LIMIT,
        ),
        timeoutMs: statementTimeout,
      };
    else {
      const input = await readInput(
        inputPath,
        workdir,
        signal,
        DATA_CALL_BODY_LIMIT,
      );
      if (Object.hasOwn(input, 'action'))
        throw new CliError(
          'invalid_input',
          'The command selects action; omit action from the input file.',
        );
      if (maxValueChars !== undefined && Object.hasOwn(input, 'maxValueChars'))
        throw new CliError(
          'invalid_input',
          'Set maxValueChars in the input file or with --max-value-chars, not both.',
        );
      body = {
        action,
        ...input,
        ...(maxValueChars === undefined ? {} : { maxValueChars }),
      } as QueryAppDataTableRequest;
    }
    result = await client.apps.dataTable({ params, body });
  }
  process.stdout.write(
    `${JSON.stringify(result, null, v.json ? undefined : 2)}\n`,
  );
}
