/** Agent-facing orchestration for managed Data Table operations. */
import type {
  ParsedQueryAppDataTableRequest,
  QueryAppDataTableResponse,
} from '~/platform-api/data-schemas';
import { AppError } from '~server/errors';
import {
  assertDataTableAccess,
  DATA_AGENT_RESULT_MAX_CHARS,
  executeDataTableRawSql,
  getDataTableRow,
  inspectDataTables,
  listDataTableMigrations,
  mutateDataTable,
  queryDataTable,
} from './data-table/service';

/** Why Postgres takes no such value, by its error code. */
function refusedValue(code: string): string | null {
  switch (code) {
    case '22003':
    case '22008':
      return 'A value is out of the range of its field.';
    case '22021':
    case '22P05':
      return 'Text cannot contain the character U+0000.';
    case '54000':
      return 'A value is too long for an index of its table.';
    default:
      return code.startsWith('22') && code.length === 5
        ? 'The table does not take one of the values.'
        : null;
  }
}

/** What Postgres says of a change that breaks a rule of the table, without
 * the values its own text quotes; other errors as they are. */
function brokenRule(error: unknown): unknown {
  const { code, constraint_name: name } = (error ?? {}) as {
    code?: unknown;
    constraint_name?: unknown;
  };
  if (typeof code !== 'string' || error instanceof AppError) return error;
  const by = typeof name === 'string' && name ? ` (${name})` : '';
  const nothing = ' Nothing of the batch was changed.';
  if (code === '23505')
    return new AppError(
      `Another row already has a value that must be unique${by}.${nothing}`,
      409,
    );
  if (code === '23503')
    return new AppError(
      'A reference names a row that does not exist, or a row to delete is ' +
        `still referred to${by}.${nothing}`,
      409,
    );
  const refused = refusedValue(code);
  return refused ? new AppError(`${refused}${nothing}`, 400) : error;
}

export async function queryAppDataTable(
  id: string,
  input: ParsedQueryAppDataTableRequest,
  signal?: AbortSignal,
): Promise<QueryAppDataTableResponse> {
  signal?.throwIfAborted();
  // Fail with the capability/deployment fence before trying to open a Data DB
  // that may not exist yet. Each service operation repeats this check while
  // holding the migration guard so a concurrent cutover cannot race it.
  await assertDataTableAccess(id, {});
  signal?.throwIfAborted();

  switch (input.action) {
    case 'inspect': {
      const inspected = await inspectDataTables(id);
      if (!inspected) return { action: 'inspect', data: null };

      const { schema, schemaHash, tables } = inspected;
      if (input.namesOnly) {
        return {
          action: 'inspect',
          data: { schema: { ...schema, tables: {} }, schemaHash, tables },
        };
      }
      if (!input.table) {
        const full = { schema, schemaHash, tables };
        if (
          JSON.stringify(full, null, 2).length <= DATA_AGENT_RESULT_MAX_CHARS
        ) {
          return { action: 'inspect', data: full };
        }
        return {
          action: 'inspect',
          data: {
            schema: { ...schema, tables: {} },
            schemaHash,
            tables: [],
            truncated: true,
          },
        };
      }

      const table = Object.hasOwn(schema.tables, input.table)
        ? schema.tables[input.table]
        : undefined;
      if (!table) {
        throw new AppError(`Unknown Data Table "${input.table}".`, 400);
      }
      const data = {
        schema: {
          ...schema,
          tables: { [input.table]: table },
        },
        schemaHash,
        tables: tables.filter((candidate) => candidate.name === input.table),
      };
      if (JSON.stringify(data, null, 2).length > DATA_AGENT_RESULT_MAX_CHARS) {
        throw new AppError(
          `Data Table schema for "${input.table}" exceeds the Agent output ` +
            'budget. Inspect data/schema.ts in the App source instead.',
          413,
        );
      }
      return {
        action: 'inspect',
        data,
      };
    }

    case 'query': {
      const { action: _action, maxValueChars, ...query } = input;
      const result = await queryDataTable(id, query, {
        resultMaxChars: DATA_AGENT_RESULT_MAX_CHARS,
        ...(maxValueChars === undefined ? {} : { maxValueChars }),
      });
      return {
        action: 'query',
        items: result.items,
        cursor: result.cursor,
        revision: result.revision,
        truncated: result.truncated ?? false,
        ...(result.shortened ? { shortened: result.shortened } : {}),
      };
    }

    case 'get': {
      const { action: _action, ...row } = input;
      return { action: 'get', record: await getDataTableRow(id, row) };
    }

    case 'migrations': {
      const { action: _action, ...page } = input;
      return {
        action: 'migrations',
        ...(await listDataTableMigrations(id, page, {
          resultMaxChars: DATA_AGENT_RESULT_MAX_CHARS,
        })),
      };
    }

    case 'mutate': {
      const { action: _action, maxValueChars, ...mutation } = input;
      return {
        action: 'mutate',
        ...(await mutateDataTable(id, mutation, {
          resultMaxChars: DATA_AGENT_RESULT_MAX_CHARS,
          ...(maxValueChars === undefined ? {} : { maxValueChars }),
        }).catch((error: unknown) => {
          throw brokenRule(error);
        })),
      };
    }

    case 'raw_sql':
      return {
        action: 'raw_sql',
        ...(await executeDataTableRawSql(
          id,
          input.sql,
          input.timeoutMs,
          signal,
        )),
      };
  }
}
