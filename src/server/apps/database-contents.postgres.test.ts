import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readDatabaseContents } from './database-contents';

const adminUrl = process.env.HATCH_POSTGRES_TEST_DATABASE_URL;

/** Reads PostgreSQL catalogs of another database, which PGlite cannot do. */
describe.skipIf(!adminUrl)('readDatabaseContents on PostgreSQL', () => {
  const database = `hatch_contents_${process.pid}_${Date.now()}`;
  let admin: postgres.Sql;

  beforeAll(async () => {
    vi.stubEnv('APP_DATABASE_URL', adminUrl!);
    admin = postgres(adminUrl!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database "${database}"`);
    const url = new URL(adminUrl!);
    url.pathname = `/${database}`;
    const app = postgres(url.toString(), { max: 1, onnotice: () => {} });
    await app.unsafe(`
      create table notes (id int primary key, body text);
      insert into notes select n, repeat('x', 500) from generate_series(1, 200) n;
      create schema audit; create table audit."Log" (id int);
      create schema data; create table data.records (id int);
      create schema _hatch; create table _hatch.migrations (id int);
      create view note_ids as select id from notes;
    `);
    await app.end();
  }, 30_000);

  afterAll(async () => {
    await admin?.unsafe(`drop database if exists "${database}" with (force)`);
    await admin?.end();
    vi.unstubAllEnvs();
  }, 30_000);

  it("lists the App's own tables with their sizes", async () => {
    const contents = await readDatabaseContents(database);
    expect(contents?.tables.map((table) => table.name)).toEqual([
      'audit.Log',
      'records',
      'notes',
    ]);
    const notes = contents!.tables.at(-1)!.sizeBytes;
    expect(notes).toBeGreaterThan(100_000);
    expect(contents!.sizeBytes).toBeGreaterThan(notes);
  });

  it('answers null for a database that is gone', async () => {
    await expect(readDatabaseContents(`${database}_gone`)).resolves.toBeNull();
  });
});
