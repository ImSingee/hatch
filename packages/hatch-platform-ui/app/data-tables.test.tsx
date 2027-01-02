/**
 * An App's Data tables page on an instance stubbed here: rows whose long
 * values the list has only the start of, changing them, and the schema's
 * history.
 */
import { expect, open, test } from 'nsh/test';
import type { App, StubRequest, StubResponse } from 'nsh/test';

const ORIGIN = 'https://hatch.example.test';
const LONG = 'sun '.repeat(3000).trim();

type Json = Record<string, unknown>;

function instance(count = 3) {
  const inputs: Json[] = [];
  const state = {
    dataTable: true,
    kept: 'data' as string | null,
    fail: null as StubResponse | null,
    /** The answer to a change, or to what `refuses` names. */
    refuse: null as StubResponse | null,
    refuses: 'mutate',
    /** Does a change, and loses its answer. */
    lose: false,
    /** Holds the answer to a change back. */
    held: null as Promise<void> | null,
    /** The number of the newest schema change; a page has one. */
    changes: 2,
    /** Holds the answer about this table back. */
    slow: null as { table: string; until: Promise<void> } | null,
    rows: Array.from({ length: count }, (_, n): Json => ({
      id: `row${n + 1}`,
      title: `Bed ${n + 1}`,
      note: n === 0 ? LONG : null,
      createdAt: '2026-12-01T08:00:00.000Z',
      updatedAt: '2026-12-02T08:00:00.000Z',
    })),
  };
  const field = (kind: string, optional: boolean) => ({ kind, optional });
  const schema: Json = {
    beds: {
      fields: { title: field('string', false), note: field('string', true) },
      indexes: [],
    },
    tools: { fields: { label: field('string', false) }, indexes: [] },
  };
  const query = async (input: Json): Promise<Json> => {
    if (input.table === state.slow?.table) await state.slow?.until;
    if (input.table === 'tools')
      return { items: [{ id: 't1', label: 'Spade' }], cursor: null };
    const from = Number(input.cursor ?? 0);
    const page = state.rows.slice(from, from + 2);
    const items = page.map((row) => ({
      ...row,
      note: typeof row.note === 'string' ? row.note.slice(0, 20) : row.note,
    }));
    const shortened = page.flatMap((row) =>
      typeof row.note === 'string'
        ? { id: row.id, field: 'note', length: row.note.length }
        : [],
    );
    const next = from + 2 < state.rows.length ? String(from + 2) : null;
    return { items, cursor: next, shortened };
  };
  const mutate = ([one]: Json[]): Json => {
    const at = state.rows.findIndex((row) => row.id === one.id);
    if (one.type === 'insert')
      state.rows.push({ id: 'new', ...(one.value as Json) });
    if (one.type === 'patch' && at >= 0)
      state.rows[at] = { ...state.rows[at], ...(one.value as Json) };
    if (one.type === 'delete') state.rows.splice(at, 1);
    return {
      results: [
        one.type === 'insert'
          ? { id: 'new' }
          : (at >= 0 && { id: one.id }) || null,
      ],
    };
  };
  const answer = async (input: Json): Promise<Json> => {
    switch (input.action) {
      case 'inspect':
        return {
          data: {
            schema: {
              version: 1,
              tables: input.table
                ? { [String(input.table)]: schema[String(input.table)] }
                : {},
            },
            schemaHash: 'h',
            tables: Object.keys(schema).map((name) => ({ name, rowCount: 3 })),
          },
        };
      case 'query':
        return query(input);
      case 'get':
        return {
          record: state.rows.find((row) => row.id === input.id) ?? null,
        };
      case 'mutate':
        return mutate(input.operations as Json[]);
      default: {
        const newest = input.cursor ? Number(input.cursor) - 1 : state.changes;
        return {
          items: [
            {
              id: newest,
              deploymentId: 'd',
              schemaHash: 'h',
              destructive: newest === 2,
              sql:
                newest === 1
                  ? 'create table beds'
                  : newest === 2
                    ? 'alter table beds'
                    : `add index ${newest}`,
              appliedAt: '2026-12-02T08:00:00.000Z',
            },
          ],
          nextCursor: newest > 1 ? String(newest) : null,
        };
      }
    }
  };
  const network = {
    [`POST ${ORIGIN}/*`]: async (
      request: StubRequest,
    ): Promise<StubResponse> => {
      const method = /\.v1\.\w+\/(\w+)$/.exec(request.url)?.[1] ?? '';
      const body = JSON.parse(request.body ?? '{}') as Json;
      if (method === 'GetApp')
        return {
          body: {
            resource: {
              id: 'a1',
              slug: 'garden',
              name: 'Garden',
              status: 'deployed',
              createdAt: '2026-11-03T09:00:00.000Z',
              updatedAt: '2026-12-07T09:00:00.000Z',
              view: {
                currentVersion: 1,
                capabilities: state.dataTable
                  ? ['frontend', 'dataTable']
                  : ['frontend'],
                dataDbName: state.kept,
              },
            },
          } as StubResponse['body'],
        };
      if (method === 'DeleteAppDataTableDatabase') {
        inputs.push({ method });
        state.kept = null;
      }
      if (method !== 'QueryAppDataTable') return { body: {} };
      const input = body.input as Json;
      inputs.push(input);
      if (state.fail) return state.fail;
      if (state.refuse && input.action === state.refuses) return state.refuse;
      const result = await answer(input);
      if (input.action === 'mutate') await state.held;
      if (state.lose && input.action === 'mutate')
        return { status: 502, body: '' };
      return { body: { result } as StubResponse['body'] };
    },
  };
  const sent = (action: string) =>
    inputs.filter((input) => input.action === action);
  return { state, schema, network, inputs, sent };
}

async function openDetails(
  server: ReturnType<typeof instance>,
  platform: 'android' | 'macos' | 'web' = 'macos',
): Promise<App> {
  const app = await open('./main.tsx', {
    platform,
    width: platform === 'android' ? 412 : 1200,
    height: platform === 'android' ? 844 : 2600,
    network: server.network,
    host: {
      handlers: {
        'hatch.host.hello': {
          contract: { min: 1, max: 1 },
          host: { name: 'Hatch', version: '2.4.0', platform },
          capabilities: ['url.open', 'links'],
        },
        'hatch.host.session.get': {
          origin: ORIGIN,
          token: 't0k3n',
          user: { id: 'u1', name: 'Avery', email: null },
        },
      },
    },
  });
  await app.waitFor(platform === 'web' ? 'text:All apps' : 'label:Apps');
  await app.host.send('hatch.host.link.open', { path: '/app/garden/manage' });
  await app.waitFor(
    platform === 'web' ? 'text:Bed 1' : 'text:/^At a glance$/i',
  );
  return app;
}

async function openTables(
  server: ReturnType<typeof instance>,
  platform?: 'android' | 'macos',
): Promise<App> {
  const app = await openDetails(server, platform);
  await app.press('text:Tables and rows');
  await app.waitFor('text:Bed 1');
  return app;
}
const write = async (app: App, row: Json) => {
  await app.clear('label:Row value');
  await app.type('label:Row value', JSON.stringify(row));
};

test('edits the whole row, and sends only what is different', async () => {
  const server = instance();
  const app = await openTables(server);
  // The list has only the start of the note, and says so.
  expect(app.shows('text:/^sun sun .*…$/')).toBe(true);
  await app.press('text:Bed 1');
  await app.waitFor('label:Row value');
  expect(app.value('label:Row value')).toContain(LONG);
  await write(app, { title: 'Bed 1b' });
  await app.press('label:Save');
  await app.waitFor('text:Bed 1b');
  expect(server.sent('mutate')).toEqual([
    {
      action: 'mutate',
      maxValueChars: 16,
      operations: [
        {
          type: 'patch',
          table: 'beds',
          id: 'row1',
          value: { title: 'Bed 1b' },
          unset: ['note'],
        },
      ],
    },
  ]);
  await app.waitUntil(() => !app.shows('role:dialog'));
});

test('opens a row on a phone, its buttons in view under a long text', async () => {
  const app = await openTables(instance(), 'android');
  await app.press('text:Bed 1');
  await app.waitFor('label:Row value');
  expect(app.value('label:Row value')).toContain(LONG);
  const save = app.layout('label:Save');
  expect(save && save.y + save.height <= 844).toBe(true);
});

test('takes no more text for a row that is being saved', async () => {
  const server = instance();
  const app = await openTables(server);
  await app.press('text:Bed 1');
  await app.waitFor('label:Row value');
  await write(app, { title: 'Bed 1b' });
  let answer = () => {};
  server.state.held = new Promise((done) => {
    answer = done;
  });
  await app.press('label:Save');
  await app.waitUntil(() => server.sent('mutate').length === 1);
  expect(app.enabled('label:Row value')).toBe(false);
  answer();
  await app.waitUntil(() => !app.shows('role:dialog'));
  // It can be written again after a failure.
  server.state.held = null;
  server.state.refuse = { status: 409, body: { code: 'aborted' } };
  await app.press('text:Bed 2');
  await app.waitFor('label:Row value');
  await write(app, { title: 'Bed 1b' });
  await app.press('label:Save');
  await app.waitUntil(
    () => app.enabled('label:Row value') && app.shows('role:alert'),
  );
});

test('sends nothing for what is no row or no change', async () => {
  const server = instance();
  const app = await openTables(server);
  await app.press('label:Add row');
  await app.waitFor('label:Row value');
  await app.clear('label:Row value');
  await app.type('label:Row value', '{"title": ');
  await app.press('label:Add');
  await app.waitFor('text:This is not valid JSON.');
  await app.clear('label:Row value');
  await app.type('label:Row value', '[1]');
  await app.press('label:Add');
  await app.waitFor('text:/^A row is a JSON object/');
  await app.press('label:Cancel');
  await app.waitUntil(() => !app.shows('role:dialog'));
  await app.press('text:Bed 2');
  await app.waitFor('label:Row value');
  await app.press('label:Save');
  await app.waitUntil(() => !app.shows('role:dialog'));
  expect(server.sent('mutate')).toEqual([]);
});

test('names the field that is wrong, before anything is sent', async () => {
  const server = instance();
  const app = await openTables(server);
  await app.press('label:Add row');
  await app.waitFor('label:Row value');
  const wrong: [Json, string][] = [
    [{ note: 'x' }, '“title” needs a value.'],
    [{ title: null }, '“title” needs a value.'],
    [{ title: 5 }, '“title” does not fit: it takes string.'],
    [{ title: 'x', size: 1 }, 'The table has no field “size”.'],
    [{ title: 'x', id: 'y' }, 'Hatch keeps “id” itself. Leave it out.'],
  ];
  for (const [row, text] of wrong) {
    await write(app, row);
    await app.press('label:Add');
    await app.waitFor(`text:${text}`);
  }
  expect(server.sent('mutate')).toEqual([]);
  server.state.refuse = { status: 409, body: { code: 'aborted', message: '' } };
  await write(app, { title: 'x' });
  await app.press('label:Add');
  await app.waitFor('text:/^Another row already has a value/');
  server.state.refuse = null;
  await app.press('label:Add');
  await app.waitUntil(() => !app.shows('role:dialog'));
  expect(server.state.rows.at(-1)).toMatchObject({ title: 'x' });
});

test('says what a row is that is too long to open', async () => {
  const server = instance();
  server.state.refuses = 'get';
  server.state.refuse = {
    status: 429,
    body: {
      code: 'resource_exhausted',
      message: '',
      details: [
        {
          type: 'hatch.platform.v1.PublicError',
          debug: { code: 'PAYLOAD_TOO_LARGE' },
        },
      ],
    },
  };
  const app = await openTables(server);
  await app.press('text:Bed 1');
  await app.waitFor('text:This row is too long to open here');
  expect(app.shows('role:dialog >> label:Try again')).toBe(false);
});

test('keeps what was written when the row went meanwhile', async () => {
  const server = instance();
  const app = await openTables(server);
  await app.press('text:Bed 2');
  await app.waitFor('label:Row value');
  server.state.rows.splice(1, 1);
  await write(app, { title: 'Mine', note: null });
  await app.press('label:Save');
  await app.waitFor('text:This row is not there any more');
  expect(app.value('label:Row value')).toContain('Mine');
});

test('deletes a row only once confirmed', async () => {
  const server = instance();
  const app = await openTables(server);
  await app.press('text:Bed 1');
  await app.waitFor('label:Row value');
  await app.press('label:Delete');
  await app.waitFor('text:Delete row?');
  expect(server.sent('mutate')).toEqual([]);
  await app.press('label:Delete >> nth=0');
  await app.waitUntil(() => !app.shows('text:Bed 1'));
  expect(server.state.rows.map((row) => row.id)).toEqual(['row2', 'row3']);
});

test('shows no answer about another table or page', async () => {
  const server = instance();
  const app = await openTables(server);
  await app.press('label:Next page');
  await app.waitFor('text:Bed 3');
  expect(app.shows('text:Bed 1')).toBe(false);
  expect(app.enabled('label:Next page')).toBe(false);
  await app.press('label:Previous page');
  await app.waitFor('text:Bed 1');

  let answer = () => {};
  server.state.slow = {
    table: 'beds',
    until: new Promise<void>((resolve) => {
      answer = resolve;
    }),
  };
  await app.press('label:Next page');
  await app.waitUntil(() => !app.shows('text:/^Bed/'));
  await app.press('label:Table');
  await app.press('text:tools');
  // Without the answer about the page the user left.
  await app.waitFor('text:Spade');
  answer();
  await app.press('label:Table');
  await app.press('text:beds');
  await app.waitUntil(() => !app.shows('text:Spade'));
  await app.waitFor('text:Bed 1');
});

test('Refresh reads the rows again, and the history once it is open', async () => {
  const server = instance();
  const app = await openTables(server);
  server.state.rows[0].title = 'Bed 1, dug over';
  await app.press('label:Refresh');
  await app.waitFor('text:Bed 1, dug over');
  expect(server.sent('migrations')).toEqual([]);
  await app.press('label:Show the changes');
  await app.waitFor('text:alter table beds');
  await app.press('label:Refresh');
  await app.waitUntil(() => server.sent('migrations').length === 2);
});

test('says that a row may be there already when the answer was lost', async () => {
  const server = instance();
  const app = await openTables(server);
  await app.press('label:Add row');
  await app.waitFor('label:Row value');
  await write(app, { title: 'Bed 9' });
  server.state.lose = true;
  await app.press('label:Add');
  await app.waitFor('text:/may be there already/');
  expect(app.value('label:Row value')).toContain('Bed 9');
  expect(server.sent('mutate')).toHaveLength(1);
  // Nor is a proxy's 503 the instance's word that its tables are busy.
  server.state.lose = false;
  server.state.refuse = { status: 503, body: 'Service Unavailable' };
  await write(app, { title: 'Bed 10' });
  await app.press('label:Add');
  await app.waitUntil(() => server.sent('mutate').length === 2);
  await app.waitUntil(() => app.enabled('label:Row value'));
  expect(app.shows('text:/may be there already/')).toBe(true);
});

test('takes the fields of a table as they are when a row opens', async () => {
  const server = instance();
  const app = await openTables(server);
  // A new version adds a field while the page shows.
  (server.schema.beds as { fields: Json }).fields.size = {
    kind: 'integer',
    optional: true,
  };
  server.state.rows[1].size = 4;
  await app.press('text:Bed 2');
  await app.waitFor('label:Row value');
  await write(app, { title: 'Bed 2', note: null, size: 5 });
  await app.press('label:Save');
  await app.waitUntil(() => !app.shows('role:dialog'));
  expect(server.sent('mutate').at(-1)).toMatchObject({
    operations: [{ value: { size: 5 }, unset: [] }],
  });
});

test('shows the columns a new version gave the table on a desk', async () => {
  const server = instance();
  const app = await openDetails(server, 'web');
  (server.schema.beds as { fields: Json }).fields.size = {
    kind: 'integer',
    optional: true,
  };
  server.state.rows[1].size = 47;
  // A change reads the table again.
  await app.press('label:Delete row1');
  await app.press('role:alertdialog >> label:Delete');
  await app.waitFor('text:size');
  await app.waitFor('text:47');
});

test('goes a page back when the last row of a later page is deleted', async () => {
  const server = instance();
  const app = await openTables(server);
  await app.press('label:Next page');
  await app.press('text:Bed 3');
  await app.waitFor('label:Row value');
  await app.press('label:Delete');
  await app.waitFor('text:Delete row?');
  await app.press('label:Delete >> nth=0');
  await app.waitFor('text:Bed 1');
  expect(app.enabled('label:Previous page')).toBe(false);
});

test('says why the tables take no change now', async () => {
  const server = instance();
  const app = await openTables(server);
  await app.press('label:Add row');
  await app.waitFor('label:Row value');
  await write(app, { title: 'x' });
  const add = async (status: number, code: string, text: string) => {
    server.state.refuse = { status, body: { code, message: '' } };
    await app.press('label:Add');
    await app.waitFor(`text:${text}`);
  };
  await add(503, 'unavailable', '/^The tables are being changed/');
  await add(404, 'not_found', '/^This App has no data tables now/');
  await add(409, 'aborted', '/names a row that does not exist/');
  await app.press('label:Cancel');
  await app.press('text:Bed 1');
  await app.waitFor('label:Delete');
  await app.press('label:Delete');
  await app.waitFor('text:Delete row?');
  await app.press('label:Delete >> nth=0');
  await app.waitFor('text:Other rows still refer to this one.');
});

test('says when the rows of a page cannot be read, and tries again', async () => {
  const server = instance();
  const app = await openTables(server);
  server.state.fail = { status: 500, body: { code: 'internal', message: '' } };
  await app.press('label:Next page');
  await app.waitFor('text:Could not load the rows');
  server.state.fail = null;
  await app.press('label:Try again');
  await app.waitFor('text:Bed 3');
});

test('reads the history when asked, one page after another', async () => {
  const server = instance();
  const app = await openTables(server);
  expect(server.sent('migrations')).toEqual([]);
  await app.press('label:Show the changes');
  await app.waitFor('text:alter table beds');
  expect(app.shows('text:Removed or converted data')).toBe(true);
  await app.press('label:Show older changes');
  await app.waitFor('text:create table beds');
  expect(app.shows('text:alter table beds')).toBe(true);
  expect(app.shows('label:Show older changes')).toBe(false);
});

test('Refresh leaves no gap when more changes came than one page has', async () => {
  const server = instance();
  const app = await openTables(server);
  await app.press('label:Show the changes');
  await app.waitFor('text:alter table beds');
  server.state.changes = 5;
  await app.press('label:Refresh');
  await app.waitFor('text:add index 5');
  await app.waitFor('text:add index 3');
  expect(app.shows('text:add index 4')).toBe(true);
  // The older ones are still asked for from where they were.
  await app.press('label:Show older changes');
  await app.waitFor('text:create table beds');
  await app.press('label:Refresh');
  await app.waitUntil(() => server.sent('migrations').length === 7);
});

test('asks nothing of tables kept from an earlier version but their deletion', async () => {
  const server = instance();
  server.state.dataTable = false;
  const app = await openDetails(server);
  await app.waitFor('text:Kept data tables');
  expect(app.shows('text:Tables and rows')).toBe(false);
  await app.press('label:Delete the data tables');
  await app.type('label:Type “Garden” to confirm', 'Garden');
  await app.press('label:Delete the data tables >> nth=0');
  await app.waitFor('text:Data tables deleted');
  await app.waitUntil(() => !app.shows('text:Kept data tables'));
  expect(server.inputs).toEqual([{ method: 'DeleteAppDataTableDatabase' }]);
});
