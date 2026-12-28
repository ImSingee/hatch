import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { applyDataMigration, planDataMigration } from './migrate';
import type { DataSchemaDescriptor } from './schema';
import {
  getDataTableRow,
  listDataTableMigrations,
  mutateDataTable,
  queryDataTable,
} from './service';

const databaseUrl = process.env.DATA_TABLE_TEST_DATABASE_URL;
const target = vi.hoisted(() => ({ url: '' }));

vi.mock('~/db', () => ({
  db: {
    query: {
      apps: {
        findFirst: async () => ({
          status: 'deployed',
          currentDeploymentId: 'deployment',
          capabilities: { dataTable: true },
          dataActivationId: null,
        }),
      },
    },
  },
}));
vi.mock('./provision', () => ({
  ensureAppDataDatabase: async () => target.url,
  resolveAppDataDatabaseUrl: async () => target.url,
}));

const notes = (...extra: string[]): DataSchemaDescriptor => ({
  version: 1,
  tables: {
    notes: {
      fields: {
        title: { kind: 'string', optional: false },
        body: { kind: 'string', optional: true },
        meta: { kind: 'json', optional: true },
        ...Object.fromEntries(
          extra.map((name) => [
            name,
            { kind: 'string' as const, optional: true },
          ]),
        ),
      },
      indexes: [],
    },
  },
});

/** On tables made by the real migration: their physical names, the history's
 * own `bigserial`, and the casts of its cursor. */
describe.skipIf(!databaseUrl)('Data Table reads on PostgreSQL', () => {
  const database = `hatch_data_reads_${process.pid}_${Date.now()}`;
  const body = 'b'.repeat(70_000);
  const meta = { tags: Array.from({ length: 200 }, (_, n) => `tag ${n}`) };
  let admin: postgres.Sql;
  let row: string;

  beforeAll(async () => {
    admin = postgres(databaseUrl!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database "${database}"`);
    const url = new URL(databaseUrl!);
    url.pathname = `/${database}`;
    target.url = url.toString();
    const second = planDataMigration(notes('mood'), notes());
    for (const [index, schema] of [notes(), notes('mood'), notes()].entries())
      await applyDataMigration({
        id: 'app',
        deploymentId: `deployment-${index + 1}`,
        schema,
        allowDestructive: true,
        destructiveApprovalToken: second.approvalToken,
      });
    const made = await mutateDataTable('app', {
      operations: [
        { type: 'insert', table: 'notes', value: { title: 'a', body, meta } },
      ],
    });
    row = made.results[0]!.id as string;
  }, 30_000);

  afterAll(async () => {
    await admin?.unsafe(`drop database if exists "${database}" with (force)`);
    await admin?.end();
  }, 30_000);

  it('reads a row that no page can hold, whole or by the field', async () => {
    const budget = { resultMaxChars: 60_000 };
    await expect(
      queryDataTable('app', { table: 'notes' }, budget),
    ).rejects.toMatchObject({ status: 413 });

    const page = await queryDataTable(
      'app',
      { table: 'notes' },
      { ...budget, maxValueChars: 100 },
    );
    expect(page.items[0]).toMatchObject({
      id: row,
      title: 'a',
      body: 'b'.repeat(100),
      meta: JSON.stringify(meta).slice(0, 100),
    });
    expect(page.shortened).toEqual([
      { id: row, field: 'body', length: 70_000 },
      { id: row, field: 'meta', length: JSON.stringify(meta).length },
    ]);

    const read = (more: { id?: string; field?: string } = {}) =>
      getDataTableRow('app', { table: 'notes', id: row, ...more });
    expect(await read()).toMatchObject({ id: row, title: 'a', body, meta });
    expect(await read({ field: 'meta' })).toEqual({ id: row, meta });
    expect(await read({ field: 'id' })).toEqual({ id: row });
    expect(Object.keys((await read({ field: 'createdAt' }))!)).toEqual([
      'id',
      'createdAt',
    ]);
    expect(await read({ id: 'gone' })).toBeNull();
    await expect(read({ field: 'nope' })).rejects.toMatchObject({
      status: 400,
    });
  });

  it('changes such a row and stores it whole, with a short answer', async () => {
    const change = {
      operations: [
        { type: 'patch', table: 'notes', id: row, value: { title: 'b' } },
      ],
    };
    const budget = { resultMaxChars: 60_000 };
    await expect(mutateDataTable('app', change, budget)).rejects.toMatchObject({
      status: 413,
    });
    expect(
      (await getDataTableRow('app', { table: 'notes', id: row }))!.title,
    ).toBe('a');

    const changed = await mutateDataTable('app', change, {
      ...budget,
      maxValueChars: 16,
    });
    expect(changed.results[0]).toMatchObject({
      title: 'b',
      body: 'b'.repeat(16),
    });
    expect(changed.shortened).toContainEqual({
      id: row,
      field: 'body',
      length: 70_000,
    });
    expect(
      await getDataTableRow('app', { table: 'notes', id: row }),
    ).toMatchObject({ title: 'b', body, meta });
  });

  it('lists a row that raw SQL made larger than any it writes', async () => {
    const data = postgres(target.url, { max: 1, onnotice: () => {} });
    try {
      await data`update data.notes set body = repeat('c', 300000) where id = ${row}`;
      const query = { table: 'notes' };
      await expect(queryDataTable('app', query)).rejects.toMatchObject({
        status: 413,
      });
      const page = await queryDataTable('app', query, { maxValueChars: 20 });
      expect(page.items[0]).toMatchObject({ id: row, body: 'c'.repeat(20) });
      expect(page.shortened).toContainEqual({
        id: row,
        field: 'body',
        length: 300_000,
      });
      expect(
        await getDataTableRow('app', { ...query, id: row, field: 'title' }),
      ).toEqual({ id: row, title: 'b' });
    } finally {
      await data.end();
    }
  });

  it('pages through the schema changes, newest first', async () => {
    const page = (cursor: string | undefined, resultMaxChars = 60_000) =>
      listDataTableMigrations(
        'app',
        { limit: 2, ...(cursor ? { cursor } : {}) },
        { resultMaxChars },
      );
    const first = await page(undefined);
    expect(
      first.items.map((item) => [item.id, item.deploymentId, item.destructive]),
    ).toEqual([
      [3, 'deployment-3', true],
      [2, 'deployment-2', false],
    ]);
    expect(first.items[1]!.sql).toContain('mood');
    const last = await page(first.nextCursor!);
    expect(last.items.map((item) => item.id)).toEqual([1]);
    expect(last.nextCursor).toBeNull();

    // A change longer than the page comes alone, and the next one follows.
    const alone = await page(undefined, 10);
    expect(alone.items.map((item) => item.id)).toEqual([3]);
    expect((await page(alone.nextCursor!, 10)).items[0]!.id).toBe(2);
  });
});
