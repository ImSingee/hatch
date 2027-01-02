import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

const mocks = vi.hoisted(() => ({
  findApp: vi.fn<(options?: unknown) => Promise<unknown>>(),
  findDeployment: vi.fn<(options?: unknown) => Promise<unknown>>(),
  getSession: vi.fn<(options: unknown) => Promise<unknown>>(),
  queryDataTable:
    vi.fn<
      (id: string, input: unknown, options?: unknown) => Promise<unknown>
    >(),
  mutateDataTable:
    vi.fn<
      (id: string, input: unknown, options?: unknown) => Promise<unknown>
    >(),
  subscribeDataChanges: vi.fn<(options: unknown) => Promise<() => void>>(),
}));

vi.mock('~/db', () => ({
  db: {
    query: {
      apps: { findFirst: mocks.findApp },
      deployments: { findFirst: mocks.findDeployment },
    },
  },
}));
vi.mock('~auth/server', () => ({
  auth: { api: { getSession: mocks.getSession } },
}));
vi.mock('~server/apps/data-table/service', () => ({
  DATA_REQUEST_MAX_BYTES: 1_000_000,
  queryDataTable: mocks.queryDataTable,
  mutateDataTable: mocks.mutateDataTable,
}));
vi.mock('~server/apps/data-table/realtime', () => ({
  subscribeDataChanges: mocks.subscribeDataChanges,
}));

import { handle } from '~/routes/api/app/$appId/data/$.ts';
import { hatchSignature } from '~server/secrets';
import { isStaleAnswer } from '../../../../sdk-internal/app/src/data-stale';

describe('managed Data Table runtime fence', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findDeployment.mockResolvedValue({ compatibilityVersion: null });
    mocks.subscribeDataChanges.mockResolvedValue(() => {});
  });

  it('fails closed while a schema activation is pending', async () => {
    mocks.findApp.mockResolvedValue({
      status: 'deployed',
      currentDeploymentId: 'deployment-v1',
      capabilities: { dataTable: true },
      dataActivationId: 'deployment-v2',
    });

    const response = await handle({
      request: new Request(
        'https://hatch.test/api/app/example/data/events?since=0',
      ),
    });

    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('1');
    await expect(response.text()).resolves.toContain('being finalized');
    expect(mocks.getSession).not.toHaveBeenCalled();
    expect(mocks.subscribeDataChanges).not.toHaveBeenCalled();
  });

  /** A query of an App's page, opened while `deploymentId` was live. */
  function pageQuery(deploymentId: string): Request {
    return new Request('https://hatch.test/api/app/example/data/query', {
      method: 'POST',
      headers: { 'x-hatch-data-deployment': deploymentId },
      body: JSON.stringify({ table: 'todos' }),
    });
  }

  it.each([
    ['migrated the schema', true],
    ['gave the Data Tables up', false],
  ])(
    'tells an open page to reload after a deploy that %s',
    async (_what, dataTable) => {
      mocks.findApp.mockResolvedValue({
        status: 'deployed',
        currentDeploymentId: 'deployment-v2',
        capabilities: { dataTable },
        dataActivationId: null,
        dataSchemaHash: 'schema-b',
      });
      mocks.findDeployment.mockResolvedValue({ dataSchemaHash: 'schema-a' });

      // Nothing is said of the deployments to who may not read the App.
      mocks.getSession.mockResolvedValue(null);
      const stranger = await handle({ request: pageQuery('deployment-v1') });
      expect(stranger.status).toBe(401);

      mocks.getSession.mockResolvedValue({ user: { id: 'user-1' } });
      const response = await handle({ request: pageQuery('deployment-v1') });
      expect(response.status).toBe(409);
      // The SDK inside deployed Apps recognises the answer by its code.
      expect(isStaleAnswer(response)).toBe(true);
      expect(mocks.queryDataTable).not.toHaveBeenCalled();
    },
  );

  /** A query signed the way an App backend signs its Data requests. */
  function backendQuery(deploymentId: string): Request {
    const body = JSON.stringify({ table: 'todos' });
    const timestamp = String(Date.now());
    return new Request('https://hatch.test/api/app/example/data/query', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-hatch-data-deployment': deploymentId,
        'x-hatch-timestamp': timestamp,
        'x-hatch-signature': hatchSignature('signing-secret', timestamp, body),
      },
      body,
    });
  }

  it('lets a superseded deployment keep querying only while it shares the live schema', async () => {
    mocks.findApp.mockResolvedValue({
      status: 'deployed',
      currentDeploymentId: 'deployment-v2',
      capabilities: { dataTable: true },
      dataActivationId: null,
      dataSchemaHash: 'schema-a',
      signingSecret: 'signing-secret',
    });
    mocks.getSession.mockResolvedValue(null);
    mocks.queryDataTable.mockResolvedValue({
      items: [],
      cursor: null,
      revision: 0,
    });

    // deployment-v1 was superseded by a deploy that left the schema alone.
    mocks.findDeployment.mockResolvedValue({ dataSchemaHash: 'schema-a' });
    const drained = await handle({ request: backendQuery('deployment-v1') });
    expect(drained.status).toBe(200);
    expect(mocks.queryDataTable).toHaveBeenCalledWith(
      'example',
      { table: 'todos' },
      {
        expectedDeploymentId: 'deployment-v1',
        acceptSupersededDeployment: true,
      },
    );

    // The deploy migrated the schema: old code must not touch it.
    mocks.queryDataTable.mockClear();
    mocks.findDeployment.mockResolvedValue({ dataSchemaHash: 'schema-old' });
    const migrated = await handle({ request: backendQuery('deployment-v1') });
    expect(migrated.status).toBe(409);
    expect(mocks.queryDataTable).not.toHaveBeenCalled();

    // A page that was open during the deploy is served the same way.
    mocks.findDeployment.mockResolvedValue({ dataSchemaHash: 'schema-a' });
    mocks.getSession.mockResolvedValue({ user: { id: 'user-1' } });
    const page = await handle({ request: pageQuery('deployment-v1') });
    expect(page.status).toBe(200);
    expect(mocks.queryDataTable).toHaveBeenCalledOnce();
  });

  it('holds a query through a short activation fence instead of failing it', async () => {
    const app = {
      status: 'deployed',
      currentDeploymentId: 'deployment-v2',
      capabilities: { dataTable: true },
      dataSchemaHash: 'schema-a',
    };
    mocks.findApp
      .mockResolvedValueOnce({ ...app, dataActivationId: 'deployment-v2' })
      .mockResolvedValueOnce({ ...app, dataActivationId: 'deployment-v2' })
      .mockResolvedValue({ ...app, dataActivationId: null });
    mocks.getSession.mockResolvedValue({ user: { id: 'user-1' } });
    mocks.queryDataTable.mockResolvedValue({
      items: [],
      cursor: null,
      revision: 0,
    });

    const response = await handle({
      request: new Request('https://hatch.test/api/app/example/data/query', {
        method: 'POST',
        headers: { 'x-hatch-data-deployment': 'deployment-v2' },
        body: JSON.stringify({ table: 'todos' }),
      }),
    });

    expect(response.status).toBe(200);
    expect(mocks.queryDataTable).toHaveBeenCalledOnce();
  });

  it('rejects the active deployment below the compatibility minimum', async () => {
    mocks.findApp.mockResolvedValue({
      status: 'deployed',
      currentDeploymentId: 'deployment-v2',
      capabilities: { dataTable: true },
      dataActivationId: null,
    });
    mocks.findDeployment.mockResolvedValue({ compatibilityVersion: 0 });

    const response = await handle({
      request: new Request(
        'https://hatch.test/api/app/example/data/events?since=0',
        { headers: { 'x-hatch-data-deployment': 'deployment-v2' } },
      ),
    });

    expect(response.status).toBe(503);
    await expect(response.text()).resolves.toContain('cannot run');
    expect(mocks.getSession).not.toHaveBeenCalled();
    expect(mocks.subscribeDataChanges).not.toHaveBeenCalled();
  });

  it('passes the deployment identity into the post-lock service guard', async () => {
    mocks.findApp.mockResolvedValue({
      status: 'deployed',
      currentDeploymentId: 'deployment-v2',
      capabilities: { dataTable: true },
      dataActivationId: null,
    });
    mocks.getSession.mockResolvedValue({ user: { id: 'user-1' } });
    mocks.queryDataTable.mockResolvedValue({
      items: [],
      cursor: null,
      revision: 0,
    });

    const response = await handle({
      request: new Request('https://hatch.test/api/app/example/data/query', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-hatch-data-deployment': 'deployment-v2',
        },
        body: JSON.stringify({ table: 'todos' }),
      }),
    });

    expect(response.status).toBe(200);
    expect(mocks.queryDataTable).toHaveBeenCalledWith(
      'example',
      { table: 'todos' },
      {
        expectedDeploymentId: 'deployment-v2',
        acceptSupersededDeployment: true,
      },
    );
  });

  it('binds realtime replay to the deployment that opened the stream', async () => {
    mocks.findApp.mockResolvedValue({
      status: 'deployed',
      currentDeploymentId: 'deployment-v2',
      capabilities: { dataTable: true },
      dataActivationId: null,
    });
    mocks.getSession.mockResolvedValue({ user: { id: 'user-1' } });

    const response = await handle({
      request: new Request(
        'https://hatch.test/api/app/example/data/events?since=12&table=todos',
        { headers: { 'x-hatch-data-deployment': 'deployment-v2' } },
      ),
    });

    expect(response.status).toBe(200);
    expect(mocks.subscribeDataChanges).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'example',
        since: 12,
        table: 'todos',
        expectedDeploymentId: 'deployment-v2',
        close: expect.any(Function),
      }),
    );
    await response.body?.cancel();
  });

  it.each(['', '-1', '1.5', 'Infinity', '9007199254740992'])(
    'rejects an invalid realtime cursor before subscribing: %s',
    async (since) => {
      mocks.findApp.mockResolvedValue({
        status: 'deployed',
        currentDeploymentId: 'deployment-v2',
        capabilities: { dataTable: true },
        dataActivationId: null,
      });
      mocks.getSession.mockResolvedValue({ user: { id: 'user-1' } });

      const response = await handle({
        request: new Request(
          `https://hatch.test/api/app/example/data/events?since=${since}`,
          { headers: { 'x-hatch-data-deployment': 'deployment-v2' } },
        ),
      });

      expect(response.status).toBe(400);
      await expect(response.text()).resolves.toContain('realtime cursor');
      expect(mocks.subscribeDataChanges).not.toHaveBeenCalled();
    },
  );

  it('keeps unknown infrastructure failures retryable', async () => {
    mocks.findApp.mockResolvedValue({
      status: 'deployed',
      currentDeploymentId: 'deployment-v2',
      capabilities: { dataTable: true },
      dataActivationId: null,
    });
    mocks.getSession.mockResolvedValue({ user: { id: 'user-1' } });
    mocks.queryDataTable.mockRejectedValue(new Error('connection lost'));

    const response = await handle({
      request: new Request('https://hatch.test/api/app/example/data/query', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-hatch-data-deployment': 'deployment-v2',
        },
        body: JSON.stringify({ table: 'todos' }),
      }),
    });

    expect(response.status).toBe(500);
  });

  it('maps schema validation failures to a client error', async () => {
    mocks.findApp.mockResolvedValue({
      status: 'deployed',
      currentDeploymentId: 'deployment-v2',
      capabilities: { dataTable: true },
      dataActivationId: null,
    });
    mocks.getSession.mockResolvedValue({ user: { id: 'user-1' } });
    const validation = z.object({ table: z.string() }).safeParse({});
    if (validation.success) throw new Error('Expected validation to fail');
    mocks.queryDataTable.mockRejectedValue(validation.error);

    const response = await handle({
      request: new Request('https://hatch.test/api/app/example/data/query', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-hatch-data-deployment': 'deployment-v2',
        },
        body: '{}',
      }),
    });

    expect(response.status).toBe(400);
  });

  it.each([
    ['23505', 409],
    ['23514', 400],
  ])('maps PostgreSQL data error %s to %i', async (code, status) => {
    mocks.findApp.mockResolvedValue({
      status: 'deployed',
      currentDeploymentId: 'deployment-v2',
      capabilities: { dataTable: true },
      dataActivationId: null,
    });
    mocks.getSession.mockResolvedValue({ user: { id: 'user-1' } });
    mocks.mutateDataTable.mockRejectedValue(
      Object.assign(new Error('constraint failed'), {
        name: 'PostgresError',
        code,
      }),
    );

    const response = await handle({
      request: new Request('https://hatch.test/api/app/example/data/mutate', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-hatch-data-deployment': 'deployment-v2',
        },
        body: JSON.stringify({ operations: [] }),
      }),
    });

    expect(response.status).toBe(status);
  });
});
