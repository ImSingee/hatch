import { expect, it, vi } from 'vitest';
import { capabilitiesSchema } from './manifest';

vi.mock('~/db', async () => {
  const { createTestDb } = await import('~/db/test-db');
  return createTestDb();
});

const { db, schema } = await import('~/db');
const { listAppsForAgent } = await import('./inspect');

// Clients tell an App used through its tasks from one with a page by these.
it('names every capability an App has', async () => {
  const all = Object.keys(capabilitiesSchema.parse({}));
  await db.insert(schema.apps).values({
    id: 'digest',
    slug: 'digest',
    name: 'Digest',
    status: 'deployed',
    capabilities: capabilitiesSchema.parse(
      Object.fromEntries(all.map((name) => [name, true])),
    ),
  });
  const [app] = await listAppsForAgent();
  expect([...app.capabilities].sort()).toEqual(all.sort());
});

// Clients load a running App again when this is no longer what it was.
it('names the Data Table schema only of an App that has Data Tables', async () => {
  const app = (id: string, dataTable: boolean) => ({
    id,
    slug: id,
    name: id,
    status: 'deployed' as const,
    capabilities: capabilitiesSchema.parse({ dataTable }),
    // Kept when the App gives its Data Tables up.
    dataSchemaHash: 'schema-a',
  });
  await db
    .insert(schema.apps)
    .values([app('with-data', true), app('gave-data-up', false)]);
  const listed = new Map(
    (await listAppsForAgent()).map((one) => [one.id, one.dataSchemaHash]),
  );
  expect(listed.get('with-data')).toBe('schema-a');
  expect(listed.get('gave-data-up')).toBeNull();
});
