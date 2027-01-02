import { beforeEach, describe, expect, it, vi } from 'vitest';
import { APP_NAME_MAX_LENGTH } from '~/app-identity';

const mocks = vi.hoisted(() => ({
  events: [] as string[],
  updates: [] as Array<Record<string, unknown>>,
  findApp: vi.fn<(query?: unknown) => Promise<unknown>>(),
  findDeployment: vi.fn<() => Promise<unknown>>(),
  findDeployments: vi.fn<() => Promise<unknown[]>>(),
  update: vi.fn<() => unknown>(),
  updateSet: vi.fn<(values: Record<string, unknown>) => unknown>(),
  updateWhere: vi.fn<() => Promise<unknown[]>>(),
  deleteRow: vi.fn<() => unknown>(),
  deleteWhere: vi.fn<() => unknown>(),
  deleteReturning: vi.fn<() => Promise<unknown[]>>(),
  transaction:
    vi.fn<(callback: (tx: unknown) => Promise<unknown>) => Promise<unknown>>(),
  acquireDeployLock: vi.fn<() => Promise<void>>(),
  currentDataSchema: vi.fn<() => Promise<unknown>>(),
  recoverCurrentDataSchema: vi.fn<() => Promise<unknown>>(),
  buildMatchesDeployment:
    vi.fn<
      (id: string, deploymentId: string, buildDir: string) => Promise<boolean>
    >(),
  waitForDataMigrationBarrier: vi.fn<() => Promise<void>>(),
  closeDataRealtime: vi.fn<() => Promise<void>>(),
  dropAppDataDatabase: vi.fn<() => Promise<void>>(),
  dropAppDatabase: vi.fn<() => Promise<void>>(),
  withAppDatabaseLifecycle:
    vi.fn<<T>(id: string, run: () => Promise<T>) => Promise<T>>(),
  stopApp: vi.fn<(id: string) => void>(),
  killApp: vi.fn<(id: string) => void>(),
  reloadScheduler: vi.fn<() => Promise<void>>(),
  moveMasterToDeploymentTag: vi.fn<() => Promise<string>>(),
  publishPlatformEvent: vi.fn<(event: unknown) => void>(),
  fsAccess: vi.fn<() => Promise<void>>(),
  fsRm: vi.fn<
    (
      target: string,
      options?: { recursive?: boolean; force?: boolean },
    ) => Promise<void>
  >(),
  fsMkdir: vi.fn<() => Promise<void>>(),
  fsCp: vi.fn<() => Promise<void>>(),
  fsWriteFile: vi.fn<() => Promise<void>>(),
  fsReaddir: vi.fn<() => Promise<unknown[]>>(),
}));

vi.mock('node:fs', () => ({
  promises: {
    access: mocks.fsAccess,
    rm: mocks.fsRm,
    mkdir: mocks.fsMkdir,
    cp: mocks.fsCp,
    writeFile: mocks.fsWriteFile,
    readdir: mocks.fsReaddir,
  },
}));
vi.mock('drizzle-orm', () => ({
  eq: vi.fn<(left: unknown, right: unknown) => Record<string, never>>(
    () => ({}),
  ),
  sql: vi.fn<(strings: TemplateStringsArray, ...values: unknown[]) => string>(
    (strings) => strings.join(''),
  ),
}));
// Native packages are signed after activation; not under test here.
vi.mock('./native/packages', () => ({
  appNativePackagesDir: (id: string) => `/workspace/native-packages/${id}`,
  signActivatedPackage: async () => {},
}));

vi.mock('~agent/paths', () => ({
  BUILD_WORK_DIR: '/workspace/build-work',
  appArtifactsDir: (id: string) => `/workspace/artifacts/${id}`,
  appBuildDir: (id: string) => `/workspace/build/${id}`,
  appRepoDir: (id: string) => `/workspace/repos/${id}`,
  appSrcDir: (id: string) => `/workspace/src/${id}`,
  appStorageDir: (id: string) => `/workspace/storage/${id}`,
  appIconDir: (id: string) => `/workspace/app-icons/${id}`,
  appVersionsDir: (id: string) => `/workspace/versions/${id}`,
  deploymentArtifactDir: (id: string, deploymentId: string) =>
    `/workspace/artifacts/${id}/${deploymentId}`,
  deploymentBuildDir: (id: string, deploymentId: string) =>
    `/workspace/versions/${id}/${deploymentId}`,
}));
vi.mock('~/db', () => ({
  db: {
    query: {
      apps: { findFirst: mocks.findApp, findMany: async () => [] },
      deployments: {
        findFirst: mocks.findDeployment,
        findMany: mocks.findDeployments,
      },
    },
    update: mocks.update,
    delete: mocks.deleteRow,
    transaction: mocks.transaction,
  },
  schema: {
    apps: {
      id: 'apps.id',
      status: 'apps.status',
      createdAt: 'apps.created_at',
    },
  },
}));
vi.mock('./deploy', () => ({
  appDeployLock: {
    withLock: async (_id: string, run: () => Promise<unknown>) => {
      mocks.events.push('app-lock');
      return run();
    },
    acquire: mocks.acquireDeployLock,
  },
}));
vi.mock('./build-identity', () => ({
  buildMatchesDeployment: mocks.buildMatchesDeployment,
}));
vi.mock('./git', () => ({
  moveMasterToDeploymentTag: mocks.moveMasterToDeploymentTag,
  appCommitOnMaster: async () => true,
}));
vi.mock('./manifest', async () => {
  const { isValidAppId, isValidAppSlug } =
    await import('../../../packages/hatch-manifest/src/app-schema.js');
  return { isValidAppId, isValidAppSlug };
});
vi.mock('./provision', () => ({
  dropAppDatabase: mocks.dropAppDatabase,
  withAppDatabaseLifecycle: mocks.withAppDatabaseLifecycle,
}));
vi.mock('./data-table/provision', () => ({
  dropAppDataDatabase: mocks.dropAppDataDatabase,
  withAppDataCutoverLock: async (_id: string, run: () => Promise<unknown>) => {
    mocks.events.push('cutover-lock');
    return run();
  },
}));
vi.mock('./data-table/migrate', () => ({
  currentDataSchema: mocks.currentDataSchema,
  recoverCurrentDataSchema: mocks.recoverCurrentDataSchema,
  waitForDataMigrationBarrier: mocks.waitForDataMigrationBarrier,
}));
vi.mock('./data-table/realtime', () => ({
  closeDataRealtime: mocks.closeDataRealtime,
}));
vi.mock('./runtime', () => ({
  ensureAppRunning: vi.fn<
    (id: string, expectedDeploymentId?: string) => Promise<number>
  >(async () => 1234),
  setKeepAlive: vi.fn<(id: string, on: boolean) => void>(),
  stopApp: mocks.stopApp,
  killApp: mocks.killApp,
}));
vi.mock('./scheduler', () => ({ reloadScheduler: mocks.reloadScheduler }));
vi.mock('~server/notifications/app-destinations', () => ({
  syncAppNotificationDestination: async () => {},
}));
vi.mock('~server/platform-events', () => ({
  publishPlatformEvent: mocks.publishPlatformEvent,
}));
import {
  deleteApp,
  listDeployments,
  rollbackApp,
  rollbackAppToVersion,
  setAppArchived,
} from './manage';

const APP_ID = 'example';
const CURRENT_DEPLOYMENT_ID = 'deployment-v2';
const TARGET_DEPLOYMENT_ID = 'deployment-v1';

describe('App Data lifecycle recovery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.events.length = 0;
    mocks.updates.length = 0;
    mocks.update.mockImplementation(() => ({ set: mocks.updateSet }));
    mocks.updateSet.mockImplementation((values) => {
      mocks.updates.push(values);
      return { where: mocks.updateWhere };
    });
    mocks.updateWhere.mockResolvedValue([]);
    mocks.findDeployments.mockResolvedValue([]);
    mocks.currentDataSchema.mockResolvedValue(null);
    mocks.deleteRow.mockImplementation(() => ({ where: mocks.deleteWhere }));
    mocks.deleteWhere.mockImplementation(() => ({
      returning: mocks.deleteReturning,
    }));
    mocks.deleteReturning.mockResolvedValue([]);
    mocks.transaction.mockImplementation(async (callback) =>
      callback({
        query: { apps: { findFirst: mocks.findApp } },
        update: mocks.update,
      }),
    );
    mocks.acquireDeployLock.mockResolvedValue();
    mocks.waitForDataMigrationBarrier.mockImplementation(async () => {
      mocks.events.push('migration-barrier');
    });
    mocks.closeDataRealtime.mockImplementation(async () => {
      mocks.events.push('close-realtime');
    });
    mocks.dropAppDataDatabase.mockImplementation(async () => {
      mocks.events.push('drop-data-db');
    });
    mocks.dropAppDatabase.mockResolvedValue();
    mocks.withAppDatabaseLifecycle.mockImplementation(async (_id, run) => {
      mocks.events.push('database-lock');
      return run();
    });
    mocks.reloadScheduler.mockResolvedValue();
    mocks.moveMasterToDeploymentTag.mockResolvedValue('source-commit-v1');
    mocks.buildMatchesDeployment.mockResolvedValue(true);
    mocks.fsAccess.mockResolvedValue();
    mocks.fsRm.mockResolvedValue();
    mocks.fsMkdir.mockResolvedValue();
    mocks.fsCp.mockResolvedValue();
    mocks.fsWriteFile.mockResolvedValue();
    mocks.fsReaddir.mockResolvedValue([]);
  });

  it('requires rollback confirmation while Data activation is pending', async () => {
    mocks.findApp.mockResolvedValue({
      id: APP_ID,
      currentDeploymentId: CURRENT_DEPLOYMENT_ID,
      dataDbName: 'data-example',
      dataDbPasswordCiphertext: 'encrypted-password',
      dataSchemaHash: 'last-known-hash',
      dataActivationId: 'pending-deployment',
    });
    mocks.findDeployments.mockResolvedValue([
      {
        id: CURRENT_DEPLOYMENT_ID,
        version: 2,
        status: 'deployed',
        message: 'Current',
        error: null,
        createdAt: new Date('2026-07-24T00:00:00Z'),
        sourceCommit: 'source-v2',
        sourceTag: 'deploy/v2',
        artifactPath: '/workspace/artifacts/example/deployment-v2',
        buildLog: null,
        dataSchemaHash: 'pending-hash',
      },
      {
        id: TARGET_DEPLOYMENT_ID,
        version: 1,
        status: 'deployed',
        message: 'Previous',
        error: null,
        createdAt: new Date('2026-07-23T00:00:00Z'),
        sourceCommit: 'source-v1',
        sourceTag: 'deploy/v1',
        artifactPath: '/workspace/artifacts/example/deployment-v1',
        buildLog: null,
        // A racing plain SELECT would also return this stale hash and suppress
        // confirmation without the conservative activation-pending rule.
        dataSchemaHash: 'last-known-hash',
      },
    ]);

    const deployments = await listDeployments(APP_ID);

    expect(
      deployments.find((row) => row.id === TARGET_DEPLOYMENT_ID),
    ).toMatchObject({
      canRollback: true,
      dataSchemaMismatch: true,
      compatibility: {
        version: 1,
        isSupported: true,
        isLatest: false,
      },
    });
    expect(mocks.currentDataSchema).not.toHaveBeenCalled();
  });

  it('marks a database-dependent rollback unavailable after permanent deletion', async () => {
    mocks.findApp.mockResolvedValue({
      id: APP_ID,
      currentDeploymentId: CURRENT_DEPLOYMENT_ID,
      dbName: null,
      dataDbName: null,
      dataSchemaHash: null,
      dataActivationId: null,
      capabilities: { database: false, dataTable: false },
    });
    mocks.findDeployments.mockResolvedValue([
      {
        id: CURRENT_DEPLOYMENT_ID,
        version: 2,
        status: 'deployed',
        message: 'Current',
        error: null,
        createdAt: new Date('2026-07-24T00:00:00Z'),
        sourceCommit: 'source-v2',
        sourceTag: 'deploy/v2',
        artifactPath: '/workspace/artifacts/example/deployment-v2',
        buildLog: null,
        dataSchemaHash: null,
        manifestNormalized: {
          capabilities: { database: false, dataTable: false },
        },
      },
      {
        id: TARGET_DEPLOYMENT_ID,
        version: 1,
        status: 'deployed',
        message: 'Previous',
        error: null,
        createdAt: new Date('2026-07-23T00:00:00Z'),
        sourceCommit: 'source-v1',
        sourceTag: 'deploy/v1',
        artifactPath: '/workspace/artifacts/example/deployment-v1',
        buildLog: null,
        dataSchemaHash: null,
        manifestNormalized: {
          capabilities: { database: true, dataTable: false },
        },
      },
    ]);

    const deployments = await listDeployments(APP_ID);

    expect(
      deployments.find((row) => row.id === TARGET_DEPLOYMENT_ID),
    ).toMatchObject({
      canRollback: false,
      rollbackBlockedReason: expect.stringContaining(
        'database was permanently deleted',
      ),
    });
  });

  it('blocks only Data Table-dependent deployments after Data deletion', async () => {
    mocks.findApp.mockResolvedValue({
      id: APP_ID,
      currentDeploymentId: CURRENT_DEPLOYMENT_ID,
      dbName: null,
      dataDbName: null,
      dataSchemaHash: null,
      dataActivationId: null,
      capabilities: { database: false, dataTable: false },
    });
    mocks.findDeployments.mockResolvedValue([
      {
        id: CURRENT_DEPLOYMENT_ID,
        version: 3,
        status: 'deployed',
        message: 'Current',
        error: null,
        createdAt: new Date('2026-07-24T00:00:00Z'),
        sourceCommit: 'source-v3',
        sourceTag: 'deploy/v3',
        artifactPath: '/workspace/artifacts/example/deployment-v3',
        buildLog: null,
        dataSchemaHash: null,
        manifestNormalized: {
          capabilities: { database: false, dataTable: false },
        },
      },
      {
        id: TARGET_DEPLOYMENT_ID,
        version: 2,
        status: 'deployed',
        message: 'Data Tables',
        error: null,
        createdAt: new Date('2026-07-23T00:00:00Z'),
        sourceCommit: 'source-v2',
        sourceTag: 'deploy/v2',
        artifactPath: '/workspace/artifacts/example/deployment-v2',
        buildLog: null,
        dataSchemaHash: 'schema-v2',
        manifestNormalized: {
          capabilities: { database: false, dataTable: true },
        },
      },
      {
        id: 'deployment-v1-no-data',
        version: 1,
        status: 'deployed',
        message: 'No Data Tables',
        error: null,
        createdAt: new Date('2026-07-22T00:00:00Z'),
        sourceCommit: 'source-v1',
        sourceTag: 'deploy/v1',
        artifactPath: '/workspace/artifacts/example/deployment-v1-no-data',
        buildLog: null,
        dataSchemaHash: null,
        manifestNormalized: {
          capabilities: { database: false, dataTable: false },
        },
      },
    ]);

    const deployments = await listDeployments(APP_ID);

    expect(
      deployments.find((row) => row.id === TARGET_DEPLOYMENT_ID),
    ).toMatchObject({
      canRollback: false,
      rollbackBlockedReason: expect.stringContaining(
        'Data Table database was permanently deleted',
      ),
    });
    expect(
      deployments.find((row) => row.id === 'deployment-v1-no-data'),
    ).toMatchObject({ canRollback: true, rollbackBlockedReason: null });
  });

  it('rejects a database-dependent rollback after permanent deletion', async () => {
    mocks.findApp.mockResolvedValue({
      id: APP_ID,
      name: 'Example',
      status: 'deployed',
      currentDeploymentId: CURRENT_DEPLOYMENT_ID,
      capabilities: { database: false, dataTable: false },
      backendMode: 'serverless',
      manifest: {},
      dbName: null,
      dataDbName: null,
      dataSchemaHash: null,
      dataActivationId: null,
    });
    mocks.findDeployment.mockResolvedValue({
      id: TARGET_DEPLOYMENT_ID,
      appId: APP_ID,
      version: 1,
      status: 'deployed',
      sourceTag: 'deploy/v1',
      manifestNormalized: {
        name: 'Example',
        capabilities: { database: true, dataTable: false },
        backendMode: 'serverless',
      },
      dataSchemaHash: null,
    });

    await expect(rollbackApp(APP_ID, TARGET_DEPLOYMENT_ID)).rejects.toThrow(
      'database was permanently deleted',
    );

    expect(mocks.withAppDatabaseLifecycle).not.toHaveBeenCalled();
    expect(mocks.fsRm).not.toHaveBeenCalled();
    expect(mocks.moveMasterToDeploymentTag).not.toHaveBeenCalled();
  });

  it('rejects a Data Table-dependent rollback after permanent deletion', async () => {
    mocks.findApp.mockResolvedValue({
      id: APP_ID,
      name: 'Example',
      status: 'deployed',
      currentDeploymentId: CURRENT_DEPLOYMENT_ID,
      capabilities: { database: false, dataTable: false },
      backendMode: 'serverless',
      manifest: {},
      dbName: null,
      dataDbName: null,
      dataSchemaHash: null,
      dataActivationId: null,
    });
    mocks.findDeployment.mockResolvedValue({
      id: TARGET_DEPLOYMENT_ID,
      appId: APP_ID,
      version: 1,
      status: 'deployed',
      sourceTag: 'deploy/v1',
      manifestNormalized: {
        name: 'Example',
        capabilities: { database: false, dataTable: true },
        backendMode: 'serverless',
      },
      dataSchemaHash: 'schema-v1',
    });

    await expect(rollbackApp(APP_ID, TARGET_DEPLOYMENT_ID)).rejects.toThrow(
      'Data Table database was permanently deleted',
    );

    expect(mocks.recoverCurrentDataSchema).not.toHaveBeenCalled();
    expect(mocks.fsRm).not.toHaveBeenCalled();
    expect(mocks.moveMasterToDeploymentTag).not.toHaveBeenCalled();
  });

  it('rechecks registration after waiting for the database lifecycle lock', async () => {
    const initialApp = {
      id: APP_ID,
      name: 'Example',
      status: 'deployed',
      currentDeploymentId: CURRENT_DEPLOYMENT_ID,
      capabilities: { database: true, dataTable: false },
      backendMode: 'serverless',
      manifest: {},
      dbName: 'app_example',
      dataDbName: null,
      dataSchemaHash: null,
      dataActivationId: null,
    };
    mocks.findApp
      .mockResolvedValueOnce(initialApp)
      .mockResolvedValueOnce({ ...initialApp, dbName: null });
    mocks.findDeployment.mockResolvedValue({
      id: TARGET_DEPLOYMENT_ID,
      appId: APP_ID,
      version: 1,
      status: 'deployed',
      sourceTag: 'deploy/v1',
      manifestNormalized: {
        name: 'Example',
        capabilities: { database: true, dataTable: false },
        backendMode: 'serverless',
      },
      dataSchemaHash: null,
    });

    await expect(
      rollbackApp(APP_ID, TARGET_DEPLOYMENT_ID),
    ).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('database was permanently deleted'),
    });

    expect(mocks.withAppDatabaseLifecycle).toHaveBeenCalledOnce();
    expect(mocks.moveMasterToDeploymentTag).not.toHaveBeenCalled();
    expect(mocks.fsRm).not.toHaveBeenCalled();
  });

  it('rechecks Data Table registration inside the rollback transaction', async () => {
    const initialApp = {
      id: APP_ID,
      name: 'Example',
      status: 'deployed',
      currentDeploymentId: CURRENT_DEPLOYMENT_ID,
      capabilities: { database: false, dataTable: false },
      backendMode: 'serverless',
      manifest: {},
      dbName: null,
      dataDbName: 'hatch_data_example',
      dataDbPasswordCiphertext: 'encrypted-password',
      dataSchemaHash: 'schema-v2',
      dataActivationId: null,
    };
    mocks.findApp.mockResolvedValueOnce(initialApp).mockResolvedValueOnce({
      currentDeploymentId: CURRENT_DEPLOYMENT_ID,
      dbName: null,
      dataDbName: null,
      dataDbPasswordCiphertext: null,
    });
    mocks.findDeployment.mockResolvedValue({
      id: TARGET_DEPLOYMENT_ID,
      appId: APP_ID,
      version: 1,
      status: 'deployed',
      sourceTag: 'deploy/v1',
      manifestNormalized: {
        name: 'Example',
        capabilities: { database: false, dataTable: true },
        backendMode: 'serverless',
      },
      dataSchemaHash: 'schema-v1',
    });
    mocks.recoverCurrentDataSchema.mockResolvedValue({ hash: 'schema-v2' });

    await expect(
      rollbackApp(APP_ID, TARGET_DEPLOYMENT_ID),
    ).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining(
        'Data Table database was permanently deleted',
      ),
    });

    expect(mocks.moveMasterToDeploymentTag).not.toHaveBeenCalled();
    expect(mocks.fsRm).not.toHaveBeenCalled();
  });

  it('retains an unresolved activation fence when rollback recovery fails', async () => {
    const historicalName = '😀'.repeat(APP_NAME_MAX_LENGTH);
    mocks.findApp.mockResolvedValue({
      id: APP_ID,
      name: 'Example',
      status: 'deployed',
      currentDeploymentId: CURRENT_DEPLOYMENT_ID,
      currentSourceCommit: 'source-commit-v2',
      capabilities: { dataTable: true, backend: false },
      backendMode: 'serverless',
      manifest: {},
      dataDbName: 'data-example',
      dataDbPasswordCiphertext: 'encrypted-password',
      dataSchemaHash: 'last-known-hash',
      dataActivationId: 'pending-deployment',
    });
    mocks.findDeployment.mockResolvedValue({
      id: TARGET_DEPLOYMENT_ID,
      appId: APP_ID,
      version: 1,
      status: 'deployed',
      sourceTag: 'deploy/v1',
      manifestNormalized: {
        name: historicalName,
        description: '',
        capabilities: { dataTable: true, backend: false },
        backendMode: 'serverless',
      },
      dataSchemaHash: 'last-known-hash',
    });
    mocks.recoverCurrentDataSchema.mockRejectedValue(
      new Error('Data database is unavailable'),
    );

    await expect(rollbackApp(APP_ID, TARGET_DEPLOYMENT_ID)).resolves.toEqual({
      version: 1,
      dataSchemaMismatch: true,
      compatibility: {
        version: 1,
        latestVersion: 2,
        minimumSupportedVersion: 1,
        isSupported: true,
        isLatest: false,
      },
    });

    const activationUpdate = mocks.updates.find(
      (update) => update.currentDeploymentId === TARGET_DEPLOYMENT_ID,
    );
    expect(activationUpdate).toMatchObject({
      name: historicalName,
      dataSchemaHash: 'last-known-hash',
      dataActivationId: 'pending-deployment',
    });
    expect(mocks.fsRm).not.toHaveBeenCalledWith(
      `/workspace/build/${APP_ID}.bak-pending-deployment`,
      expect.anything(),
    );
    expect(mocks.publishPlatformEvent).toHaveBeenCalledOnce();
    expect(mocks.publishPlatformEvent).toHaveBeenCalledWith({
      type: 'app.deployment.activated',
      appId: APP_ID,
      deploymentRevision: TARGET_DEPLOYMENT_ID,
    });
  });

  it('removes a pending backup before clearing a resolved activation fence', async () => {
    const targetManifest = {
      name: 'Example',
      description: 'Previous deployment',
      capabilities: { dataTable: true, backend: false, cron: true },
      backendMode: 'serverless',
    };
    mocks.findApp.mockResolvedValue({
      id: APP_ID,
      name: 'Example',
      status: 'deployed',
      currentDeploymentId: CURRENT_DEPLOYMENT_ID,
      currentSourceCommit: 'source-commit-v2',
      capabilities: { dataTable: true, backend: true, cron: false },
      backendMode: 'long-running',
      manifest: { name: 'Current deployment' },
      dataDbName: 'data-example',
      dataDbPasswordCiphertext: 'encrypted-password',
      dataSchemaHash: 'last-known-hash',
      dataActivationId: 'pending-deployment',
    });
    mocks.findDeployment.mockResolvedValue({
      id: TARGET_DEPLOYMENT_ID,
      appId: APP_ID,
      version: 1,
      status: 'deployed',
      sourceTag: 'deploy/v1',
      manifestNormalized: targetManifest,
      dataSchemaHash: 'committed-hash',
    });
    mocks.recoverCurrentDataSchema.mockResolvedValue({
      hash: 'committed-hash',
    });

    await expect(rollbackApp(APP_ID, TARGET_DEPLOYMENT_ID)).resolves.toEqual({
      version: 1,
      dataSchemaMismatch: false,
      compatibility: {
        version: 1,
        latestVersion: 2,
        minimumSupportedVersion: 1,
        isSupported: true,
        isLatest: false,
      },
    });

    const backup = `/workspace/build/${APP_ID}.bak-pending-deployment`;
    const backupCallIndex = mocks.fsRm.mock.calls.findIndex(
      ([target]) => target === backup,
    );
    expect(backupCallIndex).toBeGreaterThanOrEqual(0);
    expect(mocks.fsRm).toHaveBeenCalledWith(backup, {
      recursive: true,
      force: true,
    });
    expect(
      mocks.fsRm.mock.invocationCallOrder[backupCallIndex] as number,
    ).toBeLessThan(mocks.updateSet.mock.invocationCallOrder.at(-1) as number);
    expect(mocks.updates).toContainEqual(
      expect.objectContaining({
        currentDeploymentId: TARGET_DEPLOYMENT_ID,
        description: 'Previous deployment',
        capabilities: targetManifest.capabilities,
        backendMode: targetManifest.backendMode,
        manifest: targetManifest,
        dataSchemaHash: 'committed-hash',
        dataActivationId: null,
      }),
    );
  });

  it('does not clear a resolved fence when pending backup cleanup fails', async () => {
    mocks.findApp.mockResolvedValue({
      id: APP_ID,
      name: 'Example',
      status: 'deployed',
      currentDeploymentId: CURRENT_DEPLOYMENT_ID,
      currentSourceCommit: 'source-commit-v2',
      capabilities: { dataTable: true, backend: false },
      backendMode: 'serverless',
      manifest: {},
      dataDbName: 'data-example',
      dataDbPasswordCiphertext: 'encrypted-password',
      dataSchemaHash: 'last-known-hash',
      dataActivationId: 'pending-deployment',
    });
    mocks.findDeployment.mockResolvedValue({
      id: TARGET_DEPLOYMENT_ID,
      appId: APP_ID,
      version: 1,
      status: 'deployed',
      sourceTag: 'deploy/v1',
      manifestNormalized: {
        name: 'Example',
        description: '',
        capabilities: { dataTable: true, backend: false },
        backendMode: 'serverless',
      },
      dataSchemaHash: 'committed-hash',
    });
    mocks.recoverCurrentDataSchema.mockResolvedValue({
      hash: 'committed-hash',
    });
    const cleanupFailure = new Error('backup cleanup failed');
    mocks.fsRm.mockResolvedValueOnce().mockRejectedValueOnce(cleanupFailure);

    await expect(rollbackApp(APP_ID, TARGET_DEPLOYMENT_ID)).rejects.toBe(
      cleanupFailure,
    );

    expect(mocks.updates).not.toContainEqual(
      expect.objectContaining({ dataActivationId: null }),
    );
  });

  it('rejects a rollback artifact whose deployment identity is invalid', async () => {
    mocks.findApp.mockResolvedValue({
      id: APP_ID,
      name: 'Example',
      status: 'deployed',
      currentDeploymentId: CURRENT_DEPLOYMENT_ID,
      capabilities: { dataTable: false, backend: false },
      backendMode: 'serverless',
      manifest: {},
      dataSchemaHash: null,
      dataActivationId: null,
    });
    mocks.findDeployment.mockResolvedValue({
      id: TARGET_DEPLOYMENT_ID,
      appId: APP_ID,
      version: 1,
      status: 'deployed',
      sourceTag: 'deploy/v1',
      manifestNormalized: {
        name: 'Example',
        capabilities: { dataTable: false, backend: false },
        backendMode: 'serverless',
      },
      dataSchemaHash: null,
    });
    mocks.buildMatchesDeployment.mockResolvedValue(false);

    await expect(rollbackApp(APP_ID, TARGET_DEPLOYMENT_ID)).rejects.toThrow(
      'does not match its deployment',
    );

    expect(mocks.buildMatchesDeployment).toHaveBeenCalledWith(
      APP_ID,
      TARGET_DEPLOYMENT_ID,
      `/workspace/artifacts/${APP_ID}/${TARGET_DEPLOYMENT_ID}`,
    );
    expect(mocks.fsRm).not.toHaveBeenCalled();
    expect(mocks.moveMasterToDeploymentTag).not.toHaveBeenCalled();
    expect(mocks.publishPlatformEvent).not.toHaveBeenCalled();
  });

  it('rejects an oversized historical App name before rollback side effects', async () => {
    mocks.findApp.mockResolvedValue({
      id: APP_ID,
      name: 'Example',
      status: 'deployed',
      currentDeploymentId: CURRENT_DEPLOYMENT_ID,
      capabilities: { dataTable: false, backend: false },
      backendMode: 'serverless',
      manifest: {},
      dataSchemaHash: null,
      dataActivationId: null,
    });
    mocks.findDeployment.mockResolvedValue({
      id: TARGET_DEPLOYMENT_ID,
      appId: APP_ID,
      version: 1,
      status: 'deployed',
      sourceTag: 'deploy/v1',
      manifestNormalized: {
        name: '😀'.repeat(APP_NAME_MAX_LENGTH + 1),
        capabilities: { dataTable: false, backend: false },
        backendMode: 'serverless',
      },
      dataSchemaHash: null,
    });

    await expect(rollbackApp(APP_ID, TARGET_DEPLOYMENT_ID)).rejects.toThrow(
      `name exceeds ${APP_NAME_MAX_LENGTH} characters`,
    );

    expect(mocks.fsRm).not.toHaveBeenCalled();
    expect(mocks.moveMasterToDeploymentTag).not.toHaveBeenCalled();
    expect(mocks.updates).toEqual([]);
    expect(mocks.publishPlatformEvent).not.toHaveBeenCalled();
  });

  it('says that the Apps changed when a rollback restores an archived App', async () => {
    const app = {
      id: APP_ID,
      name: 'Example',
      status: 'deployed',
      currentDeploymentId: TARGET_DEPLOYMENT_ID,
      capabilities: { dataTable: false, backend: false },
      backendMode: 'serverless',
      manifest: {},
      dataDbName: null,
      dataSchemaHash: null,
      dataActivationId: null,
    };
    // Archived after the rollback began and before its transaction.
    mocks.findApp
      .mockResolvedValue({ ...app, status: 'archived' })
      .mockResolvedValueOnce(app);
    mocks.findDeployment.mockResolvedValue({
      id: TARGET_DEPLOYMENT_ID,
      appId: APP_ID,
      version: 1,
      status: 'deployed',
      sourceTag: 'deploy/v1',
      manifestNormalized: {
        name: 'Example',
        capabilities: { dataTable: false, backend: false },
        backendMode: 'serverless',
      },
      dataSchemaHash: null,
    });

    await rollbackApp(APP_ID, TARGET_DEPLOYMENT_ID);

    expect(mocks.updates).toContainEqual(
      expect.objectContaining({ status: 'deployed' }),
    );
    // The same deployment, so nothing else tells an open desk.
    expect(mocks.publishPlatformEvent.mock.calls).toEqual([
      [{ type: 'apps.updated' }],
    ]);
  });

  it('does not publish when rollback keeps the same deployment revision', async () => {
    mocks.findApp.mockResolvedValue({
      id: APP_ID,
      name: 'Example',
      status: 'deployed',
      currentDeploymentId: TARGET_DEPLOYMENT_ID,
      capabilities: { dataTable: false, backend: false },
      backendMode: 'serverless',
      manifest: {},
      dbName: 'app_example',
      dataDbName: null,
      dataSchemaHash: null,
      dataActivationId: null,
    });
    mocks.findDeployment.mockResolvedValue({
      id: TARGET_DEPLOYMENT_ID,
      appId: APP_ID,
      version: 1,
      status: 'deployed',
      sourceTag: 'deploy/v1',
      manifestNormalized: {
        name: 'Example',
        capabilities: {
          database: true,
          dataTable: false,
          backend: false,
        },
        backendMode: 'serverless',
      },
      dataSchemaHash: null,
    });

    await expect(rollbackApp(APP_ID, TARGET_DEPLOYMENT_ID)).resolves.toEqual({
      version: 1,
      dataSchemaMismatch: false,
      compatibility: {
        version: 1,
        latestVersion: 2,
        minimumSupportedVersion: 1,
        isSupported: true,
        isLatest: false,
      },
    });

    expect(mocks.publishPlatformEvent).not.toHaveBeenCalled();
    expect(mocks.events).toEqual(['app-lock', 'cutover-lock', 'database-lock']);
  });

  it('blocks unsupported public rollback before mutation but lets Agent restore it', async () => {
    mocks.findApp.mockResolvedValue({
      id: APP_ID,
      name: 'Example',
      status: 'deployed',
      currentDeploymentId: CURRENT_DEPLOYMENT_ID,
      capabilities: { dataTable: false, backend: false },
      backendMode: 'serverless',
      manifest: {},
      dataDbName: null,
      dataSchemaHash: null,
      dataActivationId: null,
    });
    mocks.findDeployment.mockResolvedValue({
      id: TARGET_DEPLOYMENT_ID,
      appId: APP_ID,
      version: 1,
      compatibilityVersion: 0,
      status: 'deployed',
      sourceTag: 'deploy/v1',
      manifestNormalized: {
        name: 'Example',
        capabilities: { dataTable: false, backend: false },
        backendMode: 'serverless',
      },
      dataSchemaHash: null,
    });

    await expect(
      rollbackApp(APP_ID, TARGET_DEPLOYMENT_ID),
    ).rejects.toMatchObject({ status: 409 });
    expect(mocks.fsAccess).not.toHaveBeenCalled();
    expect(mocks.moveMasterToDeploymentTag).not.toHaveBeenCalled();

    await expect(rollbackAppToVersion(APP_ID, 1)).resolves.toMatchObject({
      version: 1,
      compatibility: { version: 0, isSupported: false },
    });
    expect(mocks.moveMasterToDeploymentTag).toHaveBeenCalledOnce();
    expect(mocks.closeDataRealtime).toHaveBeenCalledWith(APP_ID);
  });

  it('serializes archive behind deploy and Data cutover locks', async () => {
    mocks.findApp.mockResolvedValue({
      id: APP_ID,
      status: 'deployed',
      currentDeploymentId: CURRENT_DEPLOYMENT_ID,
      capabilities: { dataTable: true },
      dataDbName: 'data-example',
      dataDbPasswordCiphertext: 'encrypted-password',
    });

    await expect(setAppArchived(APP_ID, true)).resolves.toEqual({
      status: 'archived',
      changed: true,
    });

    expect(mocks.events).toEqual([
      'app-lock',
      'cutover-lock',
      'close-realtime',
      'migration-barrier',
    ]);
    expect(mocks.updates).toContainEqual({ status: 'archived' });
    expect(mocks.killApp).toHaveBeenCalledWith(APP_ID);
    // Open desks and hosts re-read their Apps.
    expect(mocks.publishPlatformEvent.mock.calls).toEqual([
      [{ type: 'apps.updated' }],
    ]);
  });

  it('serializes deletion and preserves the row when Data DB drop fails', async () => {
    mocks.findApp.mockResolvedValue({
      capabilities: { dataTable: false },
      dataDbName: 'data-example',
      dataDbPasswordCiphertext: 'encrypted-password',
      dataSchemaHash: null,
      dataActivationId: null,
    });
    const failure = new Error('drop failed');
    mocks.dropAppDataDatabase.mockImplementation(async () => {
      mocks.events.push('drop-data-db');
      throw failure;
    });

    await expect(deleteApp(APP_ID)).rejects.toBe(failure);

    expect(mocks.events).toEqual([
      'app-lock',
      'cutover-lock',
      'close-realtime',
      'migration-barrier',
      'drop-data-db',
    ]);
    expect(mocks.deleteRow).not.toHaveBeenCalled();
    expect(mocks.updates).toContainEqual({ status: 'archived' });
    // Out of use though not deleted: said once.
    expect(mocks.publishPlatformEvent.mock.calls).toEqual([
      [{ type: 'apps.updated' }],
    ]);
  });

  it('drops a reserved Data DB before deleting its App row', async () => {
    mocks.findApp.mockResolvedValue({
      capabilities: { dataTable: false },
      dataDbName: 'data-example',
      dataSchemaHash: null,
      dataActivationId: null,
    });

    await expect(deleteApp(APP_ID)).resolves.toEqual({ ok: true });

    expect(mocks.events).toEqual([
      'app-lock',
      'cutover-lock',
      'close-realtime',
      'drop-data-db',
    ]);
    expect(mocks.dropAppDataDatabase).toHaveBeenCalledOnce();
    expect(mocks.deleteRow).toHaveBeenCalledOnce();
    // Archived first, then gone.
    expect(mocks.publishPlatformEvent.mock.calls).toEqual([
      [{ type: 'apps.updated' }],
      [{ type: 'apps.updated' }],
    ]);
  });

  it.each([
    ['a released database', { dbName: 'app_example' }],
    ['one no release recorded', { dbPasswordCiphertext: 'encrypted' }],
  ])('keeps the App when dropping %s fails', async (_name, database) => {
    mocks.findApp.mockResolvedValue({ capabilities: {}, ...database });
    const failure = new Error('drop failed');
    mocks.dropAppDatabase.mockRejectedValueOnce(failure);

    await expect(deleteApp(APP_ID)).rejects.toBe(failure);
    expect(mocks.deleteRow).not.toHaveBeenCalled();
    expect(mocks.fsRm).not.toHaveBeenCalled();

    await expect(deleteApp(APP_ID)).resolves.toEqual({ ok: true });
    expect(mocks.deleteRow).toHaveBeenCalledOnce();
  });

  it('deletes an App without a database when the server is away', async () => {
    mocks.findApp.mockResolvedValue({ capabilities: {} });
    mocks.dropAppDatabase.mockRejectedValue(new Error('no server'));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(deleteApp(APP_ID)).resolves.toEqual({ ok: true });

    expect(mocks.deleteRow).toHaveBeenCalledOnce();
    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();
  });

  it('keeps the App until all its files are gone', async () => {
    mocks.findApp.mockResolvedValue({ capabilities: {} });
    mocks.fsReaddir.mockResolvedValue([
      `${APP_ID}.bak-deployment-v1`,
      `${APP_ID}-two`,
      `${APP_ID}-two.bak-deployment-v1`,
    ]);
    const failure = new Error('busy');
    mocks.fsRm.mockImplementation(async (target) => {
      if (target === `/workspace/src/${APP_ID}`) throw failure;
    });

    await expect(deleteApp(APP_ID)).rejects.toBe(failure);
    expect(mocks.deleteRow).not.toHaveBeenCalled();
    // The others are removed all the same, and no other App's.
    const removed = mocks.fsRm.mock.calls.map(([target]) => target);
    expect(removed).toContain(`/workspace/storage/${APP_ID}`);
    expect(removed).toContain(`/workspace/build/${APP_ID}.bak-deployment-v1`);
    expect(removed.some((target) => target.includes(`${APP_ID}-two`))).toBe(
      false,
    );

    mocks.fsRm.mockResolvedValue();
    await expect(deleteApp(APP_ID)).resolves.toEqual({ ok: true });
    expect(mocks.deleteRow).toHaveBeenCalledOnce();
  });

  it('deletes Platform state without touching conversation workspaces', async () => {
    mocks.findApp.mockResolvedValue({
      capabilities: { dataTable: false },
      dataDbName: null,
      dataSchemaHash: null,
      dataActivationId: null,
    });

    await expect(deleteApp(APP_ID)).resolves.toEqual({ ok: true });

    expect(mocks.events).toEqual(['app-lock', 'cutover-lock']);
    expect(mocks.closeDataRealtime).not.toHaveBeenCalled();
    expect(mocks.waitForDataMigrationBarrier).not.toHaveBeenCalled();
    expect(mocks.dropAppDataDatabase).not.toHaveBeenCalled();
    expect(mocks.deleteRow).toHaveBeenCalled();
    expect(mocks.fsRm).toHaveBeenCalledWith(`/workspace/storage/${APP_ID}`, {
      recursive: true,
      force: true,
    });
    expect(
      mocks.fsRm.mock.calls.some(([target]) =>
        String(target).startsWith('/workspace/agents/'),
      ),
    ).toBe(false);
  });
});
