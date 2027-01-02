# Data and storage

Read this reference when choosing among runtime assets, an App Postgres
database, managed Data Tables, Storage, or KV.

## Choosing a store

- Use `backend/assets/` for immutable files bundled with a deployment.
- Use managed Data Tables for typed CRUD, realtime queries, and automatic
  forward migrations without writing a backend.
- Use the App database for SQL, joins, aggregates, transactions, or ORM control.
- Use Storage for blobs and mutable files.
- Use KV for a small number of configuration values, tokens, or counters.

## Runtime assets

Deploy copies `backend/assets/` and injects its absolute path as
`HATCH_ASSETS_DIR`:

```ts
import path from 'node:path';

const assetsDir = Deno.env.get('HATCH_ASSETS_DIR')!;
const template = await Deno.readTextFile(
  path.join(assetsDir, 'email-template.html'),
);
```

Do not write there and do not locate assets through `import.meta.url`; bundled
modules share the emitted bundle URL.

## App Postgres database

Enable `database` and deploy successfully to provision the database. The backend
receives `DATABASE_URL` only while the capability is enabled; create required
tables idempotently on startup so a fresh deployment works.
`hatch app db query <id> --file <query.sql|-> --json` can inspect or initialize an already-provisioned database and can query it while
retained after capability disable, but never provisions or recreates one. Each
App database is isolated.

## Managed Data Tables

The main Skill contains the schema and typed-client contract. Additional query
and mutation behavior:

- Every table includes `id`, `createdAt`, and `updatedAt`.
- `.index(...)` creates a physical index; `.uniqueIndex(...)` also enforces
  uniqueness. Queries do not select an index by name.
- `data.patch(..., { unset: [...] })` clears optional fields to SQL `NULL`.
  Assigning `null` to a JSON field stores JSON null instead.
- `data.increment(...)` atomically updates a required integer/number field and
  returns `null` if the row no longer exists. Its raw mutation can participate
  in `data.transaction`.
- `data.watch(query, callback)` and `useDataQuery` from `@hatch/app/data/react`
  subscribe to realtime results. A watch recovers by itself after a network
  failure or time in the background: do not add timers, reload buttons or
  restarts of your own. The listener gets fresh results on each recovery, so
  clear any error shown there. `onError` (the third argument) hears once of an
  outage that lasts, not of short ones; keep showing the last results.
- A backend creates the same typed client with `HATCH_DATA_URL` and
  `HATCH_SIGNING_SECRET`.

After deployment, use `hatch app data-table` for live data operations. The
input file for `query` and `mutate` is JSON without an `action` field; the
subcommand selects it.

- `hatch app data-table inspect <id> [--table <name>] --json` reports the live
  schema, defaults, indexes, schema hash, and row estimates. Omit `--table` to
  inspect the whole schema, or list only the tables with `--names-only` when
  the answer says `truncated`. Inspect before querying when the live schema is
  unknown.
- `hatch app data-table query <id> --file <path|-> --json` supports up to 16
  AND-combined filters, ordering, and cursor pagination, returning at most 200
  rows per page (default 50):

  ```json
  {
    "table": "todos",
    "where": [{ "field": "done", "op": "eq", "value": false }],
    "orderBy": { "field": "createdAt", "direction": "desc" },
    "limit": 50
  }
  ```

  `op` is one of `eq`, `ne`, `gt`, `gte`, `lt`, `lte`, `in`. Omit `cursor` for
  the first page; continue with the exact returned nonempty cursor. A row
  longer than 60,000 characters is refused: add `--max-value-chars 200` to get
  long values as their start. `shortened` in the answer names each of them.

- `hatch app data-table get <id> --table <name> --id <row-id> [--field <name>]
  --json` prints one row, or one field of it, whole. Read a shortened value
  this way before you change it; never write the shortened text back. A row or
  field over 256 KiB is refused: read it in parts with
  `hatch app data-table sql` and `substr`.

- `hatch app data-table mutate <id> --file <path|-> --json` atomically applies
  up to 100 operations. One failed operation rolls back the batch:

  ```json
  {
    "operations": [
      { "type": "insert", "table": "todos", "value": { "title": "Buy milk" } },
      {
        "type": "patch",
        "table": "todos",
        "id": "<id>",
        "value": { "done": true },
        "unset": ["note"]
      },
      {
        "type": "increment",
        "table": "counters",
        "id": "<id>",
        "field": "count",
        "amount": 1
      },
      { "type": "delete", "table": "todos", "id": "<id>" }
    ]
  }
  ```

  The answer has the resulting rows. When they are longer than 60,000
  characters the batch is refused and nothing changes; `--max-value-chars`
  shortens them in the answer only.

- `hatch app data-table migrations <id> --json` lists the applied schema
  changes with their SQL, newest first, up to 50 a page and fewer when the SQL
  is long. While `nextCursor` is not `null`, pass it as `--cursor` for the
  older ones.
- `hatch app data-table sql <id> --file <query.sql|-> --json` is only for joins, aggregates, or complex repair that structured
  operations cannot express. It may use data-oriented SELECT, INSERT, UPDATE,
  DELETE, MERGE, CTE, join, aggregate, and upsert statements against existing
  `data` tables. Do not use DDL, TRUNCATE, maintenance, transaction-control,
  permission, role, database, or `_hatch` operations. Inspect first because
  physical column names are returned exactly as stored.

The current deployment must keep `capabilities.dataTable` enabled for App,
Agent, and Realtime access. Disabling it retains the managed database and latest
schema but revokes all access. Operations can permanently delete that retained
data; the next Data Table-capable release provisions an empty database and
applies its schema.

Use `data/schema.ts` plus `hatch app deploy` for every schema change.

## Storage

Enable both `storage` and `backend`. The backend receives a writable
`STORAGE_DIR` pointing at one private, persistent directory for the App. Keep
all mutable files below that directory and never write to `HATCH_ASSETS_DIR`.

```ts
import path from 'node:path';

const storageDir = Deno.env.get('STORAGE_DIR')!;
await Deno.writeTextFile(path.join(storageDir, 'state.json'), '{}');
```

Storage is backend-only: there is no Storage HTTP API and browser code cannot
access the directory directly. Serve a file to a browser or an external player
from the webhook instead, including HTTP Range requests; see
[Backend integrations](backend-integrations.md). Files survive backend restarts,
deployments, and rollbacks. Disabling the capability revokes backend access
without deleting files; re-enabling it exposes the same contents. Deleting the
App permanently deletes its storage directory.

## KV

Enable both `kv` and `backend`. KV is kept in the platform database and is
suited to small text values, not blobs. Limits are 512 characters per key,
64 KB per value, and 1000 keys per App.

After the first KV-capable deploy, use `hatch app kv` to inspect or initialize
entries:

```bash
hatch app kv list <id> --limit 100 --json
hatch app kv get <id> <key> --json
printf '%s' 'value' | hatch app kv set <id> <key> --file - --json
hatch app kv delete <id> <key> --json
```

`kv set` stores the file bytes exactly as UTF-8 text, so use `printf '%s'`
rather than `echo` to avoid a trailing newline. `--secret` marks the value
secret, `--no-secret` clears the mark, and omitting both keeps the existing
flag (new keys default to nonsecret). Secret values are masked unless
`--reveal-secrets` is explicitly needed; revealed values enter model context.
Deletion is permanent.

For `kv list`, omit `--cursor` on the first call. If the response has a
non-null `nextCursor`, pass that exact value as `--cursor` on the next call.
Stop when `nextCursor` is null.

The backend uses `HATCH_KV_URL` and signs each request with
`HATCH_SIGNING_SECRET`. The signature is HMAC-SHA256 over
`<timestamp>.<rawBody>`; GET and DELETE use an empty body.

```ts
import { createHmac } from 'node:crypto';

const kvUrl = Deno.env.get('HATCH_KV_URL')!;
const secret = Deno.env.get('HATCH_SIGNING_SECRET')!;

function sign(body: string) {
  const timestamp = String(Date.now());
  const signature = createHmac('sha256', secret)
    .update(`${timestamp}.${body}`)
    .digest('hex');
  return {
    'x-hatch-timestamp': timestamp,
    'x-hatch-signature': `sha256=${signature}`,
  };
}

async function kvSet(key: string, value: string, secret?: boolean) {
  const payload = secret === undefined ? { value } : { value, secret };
  const body = JSON.stringify(payload);
  const response = await fetch(`${kvUrl}/${encodeURIComponent(key)}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', ...sign(body) },
    body,
  });
  if (!response.ok) throw new Error(`KV set returned ${response.status}.`);
}
```

`GET {HATCH_KV_URL}` lists `{ items }`; `GET .../<key>` reads; `PUT .../<key>`
upserts `{ value, secret? }`; `DELETE .../<key>` removes. Omitting `secret` while
updating preserves the current flag. A secret is hidden in management UI but
remains readable by the backend. Newly created or overwritten secrets are
encrypted at rest with the platform's stable `SECRET`; changing that platform
secret directly makes encrypted KV entries unreadable. This protects current
database storage, not plaintext returned to an authorized backend or explicit
Agent reveal, nor older backups.

## Re-enabling retained databases

Re-enabling Database or Data Tables after a capability disable reuses the retained
database, schema, and rows. Only explicit permanent deletion causes a later
enabled deployment to create an empty database. Before initializing data after
a deployment, inspect the existing schema and rows with `hatch app db query` or
`hatch app data-table`; never assume the database is empty.
