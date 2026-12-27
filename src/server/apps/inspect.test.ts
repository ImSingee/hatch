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
