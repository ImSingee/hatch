/** Server-only: read-only app inventory + details for Agent tools. */
import { type AppAccessOverview, appAccessOverview } from './app-access';
import { appCompatibility, type AppCompatibility } from '~/app-compatibility';
import { db } from '~/db';
import type { AppCapabilities, AppStatus } from '~/db/schema';
import {
  type NetworkAccessView,
  effectiveNetworkAccessView,
} from '~/network-policy';
import {
  type ExtraPermissionsView,
  extraPermissionsView,
} from '~/extra-permissions';
import { listDeployments } from './manage';
import type { RollbackBlockedCode } from './rollback-policy';
import {
  effectiveNativeGrants,
  type EffectiveNativeGrant,
} from './native/grants';
import {
  type NormalizedManifest,
  type WebhookAuth,
  capabilitiesSchema,
  projectAppManifestUrls,
} from './manifest';
import { countKv } from './kv';
import { isAppRunning } from './runtime';
import { listCronJobs } from './scheduler';
import { type TestAppOf, testAppsOf } from './test-apps';

/** Every capability flag, in the order the management UI lists them. */
const CAPABILITY_KEYS = Object.keys({
  frontend: true,
  widgets: true,
  backend: true,
  tasks: true,
  database: true,
  cron: true,
  webhook: true,
  storage: true,
  kv: true,
  dataTable: true,
  notifications: true,
  ai: true,
} satisfies Record<keyof AppCapabilities, true>) as (keyof AppCapabilities)[];

function enabledCapabilities(
  caps: AppCapabilities | null | undefined,
): string[] {
  if (!caps) return [];
  return CAPABILITY_KEYS.filter((key) => caps[key]);
}

type AppSummary = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  status: AppStatus;
  /** Version of the live deployment, or null when never successfully deployed. */
  currentVersion: number | null;
  /** The live Data Table schema; null without Data Tables. */
  dataSchemaHash: string | null;
  compatibility: AppCompatibility | null;
  capabilities: string[];
  updatedAt: string;
  /** Set on a test App; see test-apps.ts. */
  test: TestAppOf | null;
};

/** The hash is kept when an App gives its Data Tables up. */
function liveDataSchemaHash(app: {
  capabilities: AppCapabilities | null;
  dataSchemaHash: string | null;
}): string | null {
  return app.capabilities?.dataTable ? app.dataSchemaHash : null;
}

/** All apps, newest-updated first, with a compact summary for discovery. */
export async function listAppsForAgent(): Promise<AppSummary[]> {
  const apps = await db.query.apps.findMany({
    orderBy: { updatedAt: 'desc' },
  });
  const deploymentIds = apps
    .map((app) => app.currentDeploymentId)
    .filter((id): id is string => Boolean(id));
  const deployments =
    deploymentIds.length === 0
      ? []
      : await db.query.deployments.findMany({
          where: { id: { in: deploymentIds } },
          columns: { id: true, version: true, compatibilityVersion: true },
        });
  const versionByDeploymentId = new Map(
    deployments.map((d) => [d.id, d.version]),
  );
  const compatibilityByDeploymentId = new Map(
    deployments.map((deployment) => [
      deployment.id,
      appCompatibility(deployment.compatibilityVersion),
    ]),
  );
  const tests = await testAppsOf(apps);
  return apps.map((app) => ({
    test: tests.get(app.id) ?? null,
    id: app.id,
    slug: app.slug,
    name: app.name,
    description: app.description,
    status: app.status,
    currentVersion: app.currentDeploymentId
      ? (versionByDeploymentId.get(app.currentDeploymentId) ?? null)
      : null,
    dataSchemaHash: liveDataSchemaHash(app),
    compatibility: app.currentDeploymentId
      ? (compatibilityByDeploymentId.get(app.currentDeploymentId) ?? null)
      : null,
    capabilities: enabledCapabilities(app.capabilities),
    updatedAt: app.updatedAt.toISOString(),
  }));
}

export type AgentDeploymentSummary = {
  id: string;
  version: number;
  status: string;
  message: string | null;
  error: string | null;
  createdAt: string;
  isCurrent: boolean;
  canRollback: boolean;
  rollbackBlockedReason: string | null;
  rollbackBlockedCode: RollbackBlockedCode | null;
  sourceCommit: string | null;
  /** Whether it can be built again; `null` when the lookup failed. */
  sourceOnMaster: boolean | null;
  sourceTag: string | null;
  hasArtifact: boolean;
  hasBuildLog: boolean;
  dataSchemaMismatch: boolean;
  compatibility: AppCompatibility;
};

export type AppRuntimeOps = {
  backend: {
    capable: boolean;
    mode: 'serverless' | 'long-running' | null;
    running: boolean;
    /** Declaration from the active deployment; null before first deployment. */
    network: NetworkAccessView | null;
    extraPermissions: ExtraPermissionsView | null;
  };
  cron: {
    enabled: boolean;
    jobs: {
      name: string;
      schedule: string;
      method: string | null;
      path: string | null;
      nextRun: string | null;
    }[];
  };
  webhook: {
    enabled: boolean;
    url: string | null;
    hasSecret: boolean;
    /** Platform-side auth mode: 'platform' (secret + HMAC) or 'none'. */
    auth: WebhookAuth;
  };
  storage: { enabled: boolean };
  kv: { enabled: boolean; url: string | null; entryCount: number };
  dataTable: {
    enabled: boolean;
    url: string | null;
    dbName: string | null;
    schemaHash: string | null;
  };
  /** Apps this one reaches and Apps that reach it (live deployments). */
  appAccess: AppAccessOverview;
};

export type AppDetail = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  status: AppStatus;
  backendMode: 'serverless' | 'long-running' | null;
  dbName: string | null;
  dataDbName: string | null;
  currentVersion: number | null;
  /** The live Data Table schema; null without Data Tables. */
  dataSchemaHash: string | null;
  currentDeploymentId: string | null;
  compatibility: AppCompatibility | null;
  currentSourceCommit: string | null;
  /** Set on a test App; see test-apps.ts. */
  test: TestAppOf | null;
  capabilities: string[];
  createdAt: string;
  updatedAt: string;
  /** Normalized manifest of the live deployment (URLs, widgets, rpc, etc.). */
  manifest: NormalizedManifest | null;
  /**
   * How the live deployment's frontend runs; null without a live frontend.
   * `nshVersion` is the NSH release a `native` frontend was built with;
   * `packageBuild` the build number of its signed package (the App's
   * activation counter), null for `web` or before the first activation.
   */
  frontend: {
    runtime: 'web' | 'native';
    nshVersion: string | null;
    packageBuild: number | null;
    /**
     * Native capabilities granted to a `native` frontend and declared by the
     * live deployment, with the params in effect: what a shell grants NSH
     * when it starts the App. Empty for `web`.
     */
    nativeGrants: EffectiveNativeGrant[];
  } | null;
  ops: AppRuntimeOps;
  /** Deployment history, newest first (build logs omitted to stay compact). */
  deployments: AgentDeploymentSummary[];
};

/**
 * Full detail for one app, mirroring the management panel: overview,
 * capabilities, normalized manifest, runtime ops, and deployment history.
 * Returns null when the app does not exist.
 */
export async function getAppDetailForAgent(
  id: string,
): Promise<AppDetail | null> {
  const app = await db.query.apps.findFirst({
    where: { id },
  });
  if (!app) return null;

  const currentDeployment = app.currentDeploymentId
    ? await db.query.deployments.findFirst({
        where: { id: app.currentDeploymentId as string },
      })
    : null;
  const storedManifest = (currentDeployment?.manifestNormalized ??
    null) as NormalizedManifest | null;
  const manifest = storedManifest
    ? projectAppManifestUrls(
        {
          ...storedManifest,
          // Historical artifacts omit capabilities introduced after deployment.
          // Apply read defaults without modifying the immutable stored manifest.
          capabilities: capabilitiesSchema.parse(storedManifest.capabilities),
        },
        app.id,
        app.slug,
      )
    : null;

  const caps = app.capabilities;
  const cronJobs = caps?.cron ? await listCronJobs(id) : [];
  const kvCount = caps?.kv ? await countKv(id) : 0;
  const deployments = await listDeployments(id);

  return {
    id: app.id,
    slug: app.slug,
    name: app.name,
    description: app.description,
    status: app.status,
    backendMode: app.backendMode ?? null,
    dbName: app.dbName ?? null,
    dataDbName: app.dataDbName ?? null,
    currentVersion: currentDeployment?.version ?? null,
    dataSchemaHash: liveDataSchemaHash(app),
    currentDeploymentId: app.currentDeploymentId ?? null,
    compatibility: currentDeployment
      ? appCompatibility(currentDeployment.compatibilityVersion)
      : null,
    currentSourceCommit: app.currentSourceCommit ?? null,
    test: (await testAppsOf([app])).get(app.id) ?? null,
    capabilities: enabledCapabilities(caps),
    createdAt: app.createdAt.toISOString(),
    updatedAt: app.updatedAt.toISOString(),
    manifest,
    frontend: manifest?.app
      ? {
          runtime: manifest.app.runtime ?? 'web',
          nshVersion: manifest.app.nshVersion ?? null,
          packageBuild:
            manifest.app.runtime === 'native' && app.activationSeq > 0
              ? app.activationSeq
              : null,
          nativeGrants: await effectiveNativeGrants(app.id, storedManifest),
        }
      : null,
    ops: {
      backend: {
        capable: Boolean(caps?.backend),
        mode: app.backendMode ?? null,
        running: isAppRunning(id),
        extraPermissions: manifest?.backend
          ? extraPermissionsView(manifest.backend.extraPermissions)
          : null,
        network: manifest?.backend
          ? effectiveNetworkAccessView(
              manifest.backend.network,
              manifest.backend.extraPermissions,
            )
          : null,
      },
      cron: { enabled: Boolean(caps?.cron), jobs: cronJobs },
      webhook: {
        enabled: Boolean(caps?.webhook),
        url: manifest?.webhook?.url ?? null,
        // A secret may persist on the row for rollback safety while the live
        // mode is 'none'; only report it when the live mode actually uses it.
        hasSecret:
          (manifest?.webhook?.auth ?? 'platform') === 'platform' &&
          Boolean(app.webhookSecret),
        auth: manifest?.webhook?.auth ?? 'platform',
      },
      storage: { enabled: Boolean(caps?.storage) },
      kv: {
        enabled: Boolean(caps?.kv),
        url: manifest?.kv?.url ?? null,
        entryCount: kvCount,
      },
      dataTable: {
        enabled: Boolean(caps?.dataTable),
        url: manifest?.dataTable?.url ?? null,
        dbName: app.dataDbName ?? null,
        schemaHash: app.dataSchemaHash ?? null,
      },
      appAccess: await appAccessOverview(id),
    },
    deployments: deployments.map((d) => ({
      id: d.id,
      version: d.version,
      status: d.status,
      message: d.message,
      error: d.error,
      createdAt: d.createdAt,
      isCurrent: d.isCurrent,
      canRollback: d.canRollback,
      rollbackBlockedReason: d.rollbackBlockedReason,
      rollbackBlockedCode: d.rollbackBlockedCode,
      sourceCommit: d.sourceCommit,
      sourceOnMaster: d.sourceOnMaster,
      sourceTag: d.sourceTag,
      hasArtifact: d.hasArtifact,
      hasBuildLog: d.hasBuildLog,
      dataSchemaMismatch: d.dataSchemaMismatch,
      compatibility: d.compatibility,
    })),
  };
}
