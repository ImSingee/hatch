/**
 * An App's Data Tables as its management page reads and changes them
 * (`AppService.QueryAppDataTable`). A page of rows holds long values cut to
 * their start, so what is edited is always read whole first.
 */
import { UiError } from './errors';
import type { Instance } from './instance';
import { record } from './types';

export type DataTableName = {
  name: string;
  /** An estimate, as Postgres keeps it; 0 also before it first counts. */
  rows: number;
};

export type DataField = {
  name: string;
  kind: string;
  optional: boolean;
  /** A new row without it gets a value. */
  filled: boolean;
  /** An `enum`'s values. */
  choices: readonly string[] | null;
};

export type DataRow = Record<string, unknown>;

/** To look at: a long value is its start and "…". */
export type DataPage = { rows: DataRow[]; next: string | null };

/** One applied change of the schema. */
export type SchemaChange = {
  id: number;
  /** It removed or converted data. */
  destructive: boolean;
  sql: string;
  appliedAt: string;
};

export type SchemaChanges = { items: SchemaChange[]; next: string | null };

/** Kept by the platform, never written. */
const SYSTEM_FIELDS = new Set(['id', 'createdAt', 'updatedAt']);

const PAGE_SIZE = 50;
/** What a cell can show of a value; the row's own page has all of it. */
const CELL_CHARS = 200;
/** Answers to a change are not shown, so they carry next to nothing. */
const ANSWER_CHARS = 16;

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const string = (value: unknown): string =>
  typeof value === 'string' ? value : '';
const wrong = () =>
  new UiError('invalid_response', 'The instance sent no data tables.');

/** A value on one line. */
export function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = typeof value === 'object' ? JSON.stringify(value) : `${value}`;
  return text.replaceAll(/\s+/g, ' ');
}

/** What of a row the user writes, as JSON. */
export function rowText(row: DataRow | null): string {
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(row ?? {}).filter(([name]) => !SYSTEM_FIELDS.has(name)),
    ),
    null,
    2,
  );
}

const same = (left: unknown, right: unknown): boolean => {
  if (left === right) return true;
  if (Array.isArray(left) || Array.isArray(right))
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => same(value, right[index]))
    );
  if (!record(left) || !record(right)) return false;
  const names = Object.keys(left);
  return (
    names.length === Object.keys(right).length &&
    names.every(
      (name) => Object.hasOwn(right, name) && same(left[name], right[name]),
    )
  );
};

/** Why what the user wrote is no row of the table. */
export type RowProblem =
  | { kind: 'json' | 'object' }
  | { kind: 'unknown' | 'system' | 'missing'; field: string }
  | { kind: 'type'; field: string; type: string }
  | { kind: 'choice'; field: string; choices: readonly string[] };

const FITS: Record<string, (value: unknown) => boolean> = {
  integer: (value) => Number.isInteger(value),
  number: (value) => typeof value === 'number',
  boolean: (value) => typeof value === 'boolean',
  string: (value) => typeof value === 'string',
  reference: (value) => typeof value === 'string',
  datetime: (value) =>
    typeof value === 'string' && !Number.isNaN(Date.parse(value)),
};

/** JSON has no text for the others: `1e400` reads as `Infinity`, which would
 * be sent as `null`. */
const allFinite = (value: unknown): boolean =>
  typeof value === 'number'
    ? Number.allFinite(value)
    : typeof value !== 'object' ||
      value === null ||
      Object.values(value).every(allFinite);

/** The row the user wrote, or the first thing wrong with it, as the instance
 * would find it: its refusal does not name the field. */
export function parseRow(
  text: string,
  fields: readonly DataField[],
  isNew: boolean,
): { row: DataRow } | { problem: RowProblem } {
  let row: unknown;
  try {
    row = JSON.parse(text);
  } catch {
    return { problem: { kind: 'json' } };
  }
  if (!record(row)) return { problem: { kind: 'object' } };
  for (const field of Object.keys(row)) {
    if (SYSTEM_FIELDS.has(field)) return { problem: { kind: 'system', field } };
    if (!fields.some(({ name }) => name === field))
      return { problem: { kind: 'unknown', field } };
  }
  for (const { name: field, kind, ...rules } of fields) {
    if (!Object.hasOwn(row, field)) {
      if (rules.optional || (isNew && rules.filled)) continue;
      return { problem: { kind: 'missing', field } };
    }
    const value = row[field];
    if (!allFinite(value))
      return { problem: { kind: 'type', field, type: kind } };
    // `null` is a value of its own there.
    if (kind === 'json') continue;
    if (value === null) {
      if (rules.optional) continue;
      return { problem: { kind: 'missing', field } };
    }
    if (rules.choices && !rules.choices.some((choice) => choice === value))
      return { problem: { kind: 'choice', field, choices: rules.choices } };
    if (FITS[kind]?.(value) === false)
      return { problem: { kind: 'type', field, type: kind } };
  }
  return { row };
}

/**
 * What to send for a row that was `before` and is now `row`: only what is
 * different, so that a field another writer changed meanwhile keeps its value.
 * A field left out is cleared, if it is one of `fields`: the user leaves out
 * one the table does not know because the page says so. `null`: nothing is
 * different.
 */
export function rowChange(
  before: DataRow,
  row: DataRow,
  fields: readonly DataField[],
): { value: DataRow; unset: string[] } | null {
  const value = Object.fromEntries(
    Object.entries(row).filter(
      ([name, now]) => !Object.hasOwn(before, name) || !same(before[name], now),
    ),
  );
  const unset = fields.flatMap(({ name }) =>
    Object.hasOwn(before, name) && !Object.hasOwn(row, name) ? name : [],
  );
  return Object.keys(value).length || unset.length ? { value, unset } : null;
}

export function dataTableRequests(instance: Pick<Instance, 'rpc'>, id: string) {
  const call = async (input: Record<string, unknown>, signal?: AbortSignal) => {
    const answer = await instance
      .rpc('AppService', 'QueryAppDataTable', { id, input }, signal)
      .catch((error: unknown) => {
        // A proxy's 503 does not say whether the change was made.
        if (error instanceof UiError && error.own && error.status === 503)
          throw new UiError('tables_busy', error.message, 503);
        throw error;
      });
    if (!record(answer) || !record(answer.result)) throw wrong();
    return answer.result;
  };
  const mutate = async (operation: Record<string, unknown>) => {
    const { results } = await call({
      action: 'mutate',
      operations: [operation],
      maxValueChars: ANSWER_CHARS,
    });
    return record(list(results)[0]);
  };
  return {
    /** None, too, while no version with tables was deployed. */
    async tables(signal?: AbortSignal): Promise<DataTableName[]> {
      const { data } = await call(
        { action: 'inspect', namesOnly: true },
        signal,
      );
      return list(record(data) ? data.tables : null).flatMap((table) =>
        record(table) && typeof table.name === 'string'
          ? { name: table.name, rows: Number(table.rowCount) || 0 }
          : [],
      );
    },
    async fields(table: string, signal?: AbortSignal): Promise<DataField[]> {
      const { data } = await call({ action: 'inspect', table }, signal);
      const schema = record(data) && record(data.schema) ? data.schema : null;
      const tables = schema && record(schema.tables) ? schema.tables : {};
      const found = Object.hasOwn(tables, table) ? tables[table] : null;
      if (!record(found) || !record(found.fields)) throw wrong();
      return Object.entries(found.fields).map(([name, field]) => ({
        name,
        kind: record(field) ? string(field.kind) : '',
        optional: record(field) && field.optional === true,
        filled: record(field) && field.default !== undefined,
        choices:
          record(field) && Array.isArray(field.enumValues)
            ? field.enumValues.map(String)
            : null,
      }));
    },
    async page(
      table: string,
      cursor: string | null,
      signal?: AbortSignal,
    ): Promise<DataPage> {
      const answer = await call(
        {
          action: 'query',
          table,
          limit: PAGE_SIZE,
          maxValueChars: CELL_CHARS,
          ...(cursor ? { cursor } : {}),
        },
        signal,
      );
      const cut = new Set(
        list(answer.shortened).flatMap((one) =>
          record(one) ? `${one.id} ${one.field}` : [],
        ),
      );
      return {
        rows: list(answer.items)
          .filter(record)
          .map((row) =>
            Object.fromEntries(
              Object.entries(row).map(([name, value]) => [
                name,
                cut.has(`${row.id} ${name}`) ? `${cellText(value)}…` : value,
              ]),
            ),
          ),
        next: string(answer.cursor) || null,
      };
    },
    /** With every value whole; `null`: it is not there. */
    async row(
      table: string,
      row: string,
      signal?: AbortSignal,
    ): Promise<DataRow | null> {
      const answer = await call({ action: 'get', table, id: row }, signal);
      return record(answer.record) ? answer.record : null;
    },
    async insert(table: string, value: DataRow): Promise<void> {
      await mutate({ type: 'insert', table, value });
    },
    /** Whether the row was still there. */
    patch: (
      table: string,
      row: string,
      change: { value: DataRow; unset: string[] },
    ): Promise<boolean> => mutate({ type: 'patch', table, id: row, ...change }),
    async removeRow(table: string, row: string): Promise<void> {
      await mutate({ type: 'delete', table, id: row });
    },
    /** Newest first. */
    async changes(
      cursor: string | null,
      signal?: AbortSignal,
    ): Promise<SchemaChanges> {
      const answer = await call(
        { action: 'migrations', limit: 20, ...(cursor ? { cursor } : {}) },
        signal,
      );
      return {
        items: list(answer.items).flatMap((item) =>
          record(item) && typeof item.id === 'number'
            ? {
                id: item.id,
                destructive: item.destructive === true,
                sql: string(item.sql),
                appliedAt: string(item.appliedAt),
              }
            : [],
        ),
        next: string(answer.nextCursor) || null,
      };
    },
  };
}
