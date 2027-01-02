/** Server-only: authorize runtime serving of a deployed app's built assets. */
import { appCompatibility, type AppCompatibility } from '~/app-compatibility';
import { eq, sql } from 'drizzle-orm';
import { db, schema, type DB } from '~/db';
import type { AppCapabilities } from '~/db/schema';
import {
  isValidAppSlug,
  type NormalizedManifest,
  projectAppManifestUrls,
} from './manifest';

/**
 * Resolve the slug of an `/app/<slug>` address to the App's immutable id: the
 * App that holds the slug now, else the App that held it before a rename, so
 * an open tab, a running frame or a stored link still reaches it. Every check
 * that a slug is free, and every CLI and API mutation, matches only the
 * current slug.
 */
export async function appIdForSlug(slug: string): Promise<string | null> {
  if (!isValidAppSlug(slug)) return null;
  // One statement, so one snapshot: a reader racing a rename (back to an old
  // slug, say) sees the slug either before or after it moved, never neither.
  const { apps, appSlugHistory } = schema;
  const [match] = await db
    .select({ id: apps.id, rank: sql<number>`0`.as('rank') })
    .from(apps)
    .where(eq(apps.slug, slug))
    .unionAll(
      db
        .select({ id: appSlugHistory.appId, rank: sql<number>`1`.as('rank') })
        .from(appSlugHistory)
        .where(eq(appSlugHistory.slug, slug)),
    )
    // The App that holds the slug now beats the one that left it.
    .orderBy(sql`rank`)
    .limit(1);
  return match?.id ?? null;
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * An App takes `slug` (it is created with it or renamed to it): an old
 * address another App left there now reaches the new owner only, even after
 * the new owner moves on.
 */
export async function claimAppSlug(tx: Tx, slug: string): Promise<void> {
  await tx
    .delete(schema.appSlugHistory)
    .where(eq(schema.appSlugHistory.slug, slug));
}

/** Look up an app's current (mutable) slug by its immutable id. */
export async function appSlug(id: string): Promise<string | null> {
  const app = await db.query.apps.findFirst({
    where: { id },
    columns: { slug: true },
  });
  return app?.slug ?? null;
}

/** The App whose source a test App runs; null for any other App. */
export async function testSourceAppId(appId: string): Promise<string | null> {
  const app = await db.query.apps.findFirst({
    where: { id: appId },
    columns: { testSourceAppId: true },
  });
  return app?.testSourceAppId ?? null;
}

export async function appSlugExists(
  candidate: string,
  selfId?: string,
): Promise<boolean> {
  const conflict = await db.query.apps.findFirst({
    where: selfId
      ? { AND: [{ slug: candidate }, { id: { ne: selfId } }] }
      : { slug: candidate },
    columns: { id: true },
  });
  return Boolean(conflict);
}

/**
 * The current deployment's normalized manifest regardless of app status —
 * unlike {@link liveAppManifest} this does NOT gate on archived/capability, so
 * the manage UI can still inspect an archived app. Null when the app doesn't
 * exist or has never deployed.
 */
export async function normalizedManifestFor(
  id: string,
): Promise<NormalizedManifest | null> {
  const app = await db.query.apps.findFirst({
    where: { id },
    columns: { slug: true, currentDeploymentId: true },
  });
  if (!app?.currentDeploymentId) return null;
  const deployment = await db.query.deployments.findFirst({
    where: { id: app.currentDeploymentId as string },
    columns: { manifestNormalized: true },
  });
  const manifest = (deployment?.manifestNormalized ??
    null) as NormalizedManifest | null;
  return manifest ? projectAppManifestUrls(manifest, id, app.slug) : null;
}

/**
 * Resolve an app that is currently allowed to serve runtime assets for the
 * given capability and return its live normalized manifest, or null when it
 * isn't servable.
 *
 * Returns null when the app doesn't exist, is archived, has never been deployed
 * (no `currentDeploymentId`), lacks the requested capability, or is outside the
 * supported runtime compatibility range — so retired or unusable apps cannot be
 * reached through stale URLs and leftover files. `building` (a redeploy of an
 * already-live app) is allowed because the previous build keeps serving until
 * the swap.
 */
export async function liveAppManifest(
  id: string,
  capability: keyof AppCapabilities,
): Promise<NormalizedManifest | null> {
  const result = await liveAppManifests([id], capability);
  return result.get(id) ?? null;
}

/**
 * Single-app serving context including the deployment identity of its bytes.
 * The explicit unsupported state lets direct routes return an actionable 503
 * while batch/list callers simply omit the App.
 */
export async function liveAppDeployment(
  id: string,
  capability: keyof AppCapabilities,
): Promise<
  | {
      state: 'live';
      deploymentId: string;
      /** The App's activation counter, read with `deploymentId`. */
      activationSeq: number;
      manifest: NormalizedManifest;
    }
  | { state: 'unsupported'; compatibility: AppCompatibility }
  | null
> {
  const app = await db.query.apps.findFirst({
    where: { id },
    columns: {
      slug: true,
      status: true,
      currentDeploymentId: true,
      activationSeq: true,
      capabilities: true,
    },
  });
  if (
    !app ||
    app.status === 'archived' ||
    !app.currentDeploymentId ||
    !app.capabilities?.[capability]
  ) {
    return null;
  }
  const deployment = await db.query.deployments.findFirst({
    where: { id: app.currentDeploymentId as string },
    columns: { manifestNormalized: true, compatibilityVersion: true },
  });
  if (!deployment) return null;
  const compatibility = appCompatibility(deployment.compatibilityVersion);
  if (!compatibility.isSupported) {
    return { state: 'unsupported', compatibility };
  }
  const manifest = deployment?.manifestNormalized as NormalizedManifest | null;
  return manifest
    ? {
        state: 'live',
        deploymentId: app.currentDeploymentId,
        activationSeq: app.activationSeq,
        manifest: projectAppManifestUrls(manifest, id, app.slug),
      }
    : null;
}

/**
 * Batch form of {@link liveAppManifest}: resolves many apps with two queries
 * instead of 2-per-app, for list endpoints (dashboard, sidebar). Apps that are
 * missing/archived/undeployed, unsupported, or lack the capability are simply
 * absent from the returned map.
 */
export async function liveAppManifests(
  ids: string[],
  capability: keyof AppCapabilities,
  database: Pick<DB, 'query'> = db,
): Promise<Map<string, NormalizedManifest>> {
  const result = new Map<string, NormalizedManifest>();
  const unique = [...new Set(ids)];
  if (unique.length === 0) return result;

  const apps = await database.query.apps.findMany({
    where: { id: { in: unique } },
  });
  const servable = apps.filter(
    (app) =>
      app.status !== 'archived' &&
      app.currentDeploymentId &&
      app.capabilities?.[capability],
  );
  if (servable.length === 0) return result;

  const deployments = await database.query.deployments.findMany({
    where: {
      id: {
        in: servable.map((app) => app.currentDeploymentId as string),
      },
    },
  });
  const byDeploymentId = new Map(deployments.map((d) => [d.id, d]));
  for (const app of servable) {
    const deployment = byDeploymentId.get(app.currentDeploymentId as string);
    if (!appCompatibility(deployment?.compatibilityVersion).isSupported) {
      continue;
    }
    const manifest =
      deployment?.manifestNormalized as NormalizedManifest | null;
    if (manifest) {
      result.set(app.id, projectAppManifestUrls(manifest, app.id, app.slug));
    }
  }
  return result;
}
