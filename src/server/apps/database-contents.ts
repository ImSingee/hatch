/** Server-only: what an App's database holds, read just before it is dropped. */
import postgres from 'postgres';

export type DatabaseContents = {
  /** Size of the whole database, indexes and catalogs included. */
  sizeBytes: number;
  /** The App's tables; ones outside `public` and `data` carry their schema. */
  tables: { name: string; sizeBytes: number }[];
};

/**
 * Best-effort: a database that is already gone (a delete being repeated) or
 * unreadable answers `null` and never blocks its deletion.
 */
export async function readDatabaseContents(
  dbName: string,
): Promise<DatabaseContents | null> {
  let sql: postgres.Sql | null = null;
  try {
    const url = new URL(process.env.APP_DATABASE_URL ?? '');
    url.pathname = `/${dbName}`;
    sql = postgres(url.toString(), {
      max: 1,
      connect_timeout: 10,
      onnotice: () => {},
      connection: { statement_timeout: 10_000 },
    });
    // `_hatch` is the platform's own bookkeeping inside a Data Table database.
    const [row] = await sql<
      { size: string; tables: { name: string; sizeBytes: number }[] }[]
    >`
      select
        pg_catalog.pg_database_size(pg_catalog.current_database())::text as size,
        coalesce((
          select pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
              'name', case when n.nspname in ('public', 'data') then c.relname
                else pg_catalog.format('%s.%s', n.nspname, c.relname) end,
              'sizeBytes', pg_catalog.pg_total_relation_size(c.oid)
            ) order by n.nspname, c.relname
          )
          from pg_catalog.pg_class c
          join pg_catalog.pg_namespace n on n.oid = c.relnamespace
          where c.relkind in ('r', 'p') and not c.relispartition
            and n.nspname not in ('pg_catalog', 'information_schema', '_hatch')
            and n.nspname !~ '^pg_(toast|temp)'
        ), '[]'::jsonb) as tables
    `;
    return { sizeBytes: Number(row.size), tables: row.tables };
  } catch {
    return null;
  } finally {
    await sql?.end({ timeout: 5 }).catch(() => {});
  }
}
