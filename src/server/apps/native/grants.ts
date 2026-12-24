/**
 * Server-only: which native capabilities each App may use. An App declares
 * capabilities in its manifest (`app.native`); a user or the platform Agent
 * grants them here. The Web UI Server Functions and the public AppService
 * RPCs both call these, and the shells read the effective grants with the
 * App (`frontend.nativeGrants` of `GetApp`) whenever they start it.
 *
 * A grant applies while the live deployment declares its capability, and
 * only to the params that deployment declares too; a grant that names param
 * values of which the deployment declares none is not in effect at all
 * (`lapsed`), never a grant of the capability without them. Rows are never changed
 * by deploys: a deployment that stops declaring a capability leaves its
 * grant in place, out of effect, and a rollback that declares it again
 * brings it back.
 */
import { and, eq } from 'drizzle-orm';
import { db, schema } from '~/db';
import { AppError } from '~server/errors';
import {
  NATIVE_CAPABILITY_CATALOG_VERSION,
  NATIVE_CAPABILITY_IDS,
  intersectNativeParams,
  isNativeCapabilityId,
  isNativeCapabilitySensitive,
  nativeParamsWithin,
  normalizeNativeCapabilityParams,
  type NativeCapabilityEntry,
  type NativeCapabilityId,
  type NativeCapabilityParams,
} from '../../../../packages/hatch-manifest/src/native-capabilities';

/** Who granted a capability: a user, or the platform Agent (an Agent Run). */
export type NativeGrantActor =
  | { kind: 'user'; userId: string }
  | { kind: 'agent' };

/** `granted_by` of an Agent Run's grant. */
export const AGENT_GRANTOR = 'agent';

export type NativeCapabilityState =
  /** Declared and granted: the App may use it. */
  | 'granted'
  /** Declared, not granted. */
  | 'ungranted'
  /**
   * Declared and granted, but the deployment declares none of the param
   * values the grant names: not in effect.
   */
  | 'lapsed'
  /** Granted, but the live deployment no longer declares it: not in effect. */
  | 'undeclared';

export type NativeGrantView = {
  capability: NativeCapabilityId;
  state: NativeCapabilityState;
  /** Whether the live deployment declares it. */
  declared: boolean;
  /** Params the live deployment declares; empty when it declares none. */
  declaredParams: NativeCapabilityParams;
  /** Sensitive: each device also asks its user before the App uses it. */
  sensitive: boolean;
  /** The stored grant; null when none. */
  grant: {
    /** Params the grant names. */
    params: NativeCapabilityParams;
    /** Params in effect: granted and declared. */
    effectiveParams: NativeCapabilityParams;
    grantedAt: string;
    /** A user id, or `agent` for the platform Agent. */
    grantedBy: string;
    /** The user's name; null for the Agent or a deleted user. */
    grantedByName: string | null;
  } | null;
};

export type NativeGrantsView = {
  appId: string;
  catalogVersion: number;
  /** Whether the live deployment has a native frontend. */
  native: boolean;
  /** Declared capabilities in declaration order, then undeclared grants. */
  capabilities: NativeGrantView[];
};

/** A grant in effect, as shells receive it. */
export type EffectiveNativeGrant = {
  capability: NativeCapabilityId;
  params: NativeCapabilityParams;
};

/**
 * A refusal with a stable code; the Web UI translates `error.<code>` with
 * `params`, the CLI and RPCs show the English message.
 */
function grantError(
  code: string,
  message: string,
  status = 409,
  params?: Record<string, string>,
): AppError {
  return new AppError(message, status, { code, params });
}

/** What the live deployment declares, or why it declares nothing. */
async function liveDeclaration(appId: string): Promise<{
  deployed: boolean;
  native: boolean;
  declared: NativeCapabilityEntry[];
}> {
  const app = await db.query.apps.findFirst({
    where: { id: appId },
    columns: { id: true, currentDeploymentId: true },
  });
  if (!app) throw new AppError(`App "${appId}" not found.`, 404);
  if (!app.currentDeploymentId) {
    return { deployed: false, native: false, declared: [] };
  }
  const deployment = await db.query.deployments.findFirst({
    where: { id: app.currentDeploymentId, appId },
    columns: { manifestNormalized: true },
  });
  return {
    deployed: true,
    ...nativeDeclaration(deployment?.manifestNormalized),
  };
}

/**
 * The native capabilities a normalized manifest declares. Entries a
 * manifest stored by another platform version could hold (unknown ids,
 * params outside the catalog) are dropped, never trusted.
 */
export function nativeDeclaration(manifest: unknown): {
  native: boolean;
  declared: NativeCapabilityEntry[];
} {
  const app = (manifest as { app?: { runtime?: string; native?: unknown } })
    ?.app;
  if (app?.runtime !== 'native') return { native: false, declared: [] };
  const declared: NativeCapabilityEntry[] = [];
  for (const entry of Array.isArray(app.native) ? app.native : []) {
    const { id, params } = (entry ?? {}) as { id?: unknown; params?: unknown };
    if (typeof id !== 'string' || !isNativeCapabilityId(id)) continue;
    const normalized = normalizeNativeCapabilityParams(
      id,
      params as Record<string, string[]> | undefined,
    );
    if (normalized.ok) declared.push({ id, params: normalized.params });
  }
  return { native: true, declared };
}

/**
 * The params of a grant in effect under a declaration: those both name.
 * Null when the grant names param values and none of them are declared:
 * it is then not in effect, so a shell never gets the capability with
 * fewer params than the grant meant (health with no data types).
 */
export function grantParamsInEffect(
  granted: NativeCapabilityParams,
  declared: NativeCapabilityParams,
): NativeCapabilityParams | null {
  const params = intersectNativeParams(granted, declared);
  const named = Object.values(granted).some((values) => values.length > 0);
  return named && Object.keys(params).length === 0 ? null : params;
}

/** The grants in effect for a manifest's declaration. */
export function effectiveGrants(
  declared: NativeCapabilityEntry[],
  rows: { capability: string; params: NativeCapabilityParams }[],
): EffectiveNativeGrant[] {
  const granted = new Map(rows.map((row) => [row.capability, row.params]));
  return declared.flatMap((entry) => {
    const stored = granted.get(entry.id);
    const params = stored && grantParamsInEffect(stored, entry.params);
    return params ? [{ capability: entry.id, params }] : [];
  });
}

async function grantRows(appId: string) {
  return db.query.appNativeGrants.findMany({
    where: { appId },
    orderBy: { capability: 'asc' },
  });
}

/** The grants in effect for the App's live deployment (what shells get). */
export async function effectiveNativeGrants(
  appId: string,
  manifest: unknown,
): Promise<EffectiveNativeGrant[]> {
  const { native, declared } = nativeDeclaration(manifest);
  if (!native || declared.length === 0) return [];
  return effectiveGrants(declared, await grantRows(appId));
}

/**
 * The capabilities of `effectiveNativeGrants` for many Apps at once, by App
 * id; an App that has none is left out.
 */
export async function effectiveNativeCapabilities(
  apps: { id: string; currentDeploymentId: string | null }[],
): Promise<Map<string, NativeCapabilityId[]>> {
  const rows = new Map<string, Awaited<ReturnType<typeof grantRows>>>();
  for (const row of await db.query.appNativeGrants.findMany()) {
    rows.set(row.appId, [...(rows.get(row.appId) ?? []), row]);
  }
  const live = apps.flatMap((app) =>
    app.currentDeploymentId && rows.has(app.id)
      ? [app.currentDeploymentId]
      : [],
  );
  if (live.length === 0) return new Map();
  const deployments = await db.query.deployments.findMany({
    where: { id: { in: live } },
    columns: { appId: true, manifestNormalized: true },
  });
  return new Map(
    deployments.flatMap(({ appId, manifestNormalized }) => {
      const { declared } = nativeDeclaration(manifestNormalized);
      const grants = effectiveGrants(declared, rows.get(appId) ?? []);
      return grants.length > 0
        ? [[appId, grants.map((grant) => grant.capability)] as const]
        : [];
    }),
  );
}

/** Declared, granted and ungranted capabilities of an App. */
export async function listNativeGrants(
  appId: string,
): Promise<NativeGrantsView> {
  const { native, declared } = await liveDeclaration(appId);
  const rows = await grantRows(appId);
  const userIds = [
    ...new Set(
      rows.map((row) => row.grantedBy).filter((by) => by !== AGENT_GRANTOR),
    ),
  ];
  const users =
    userIds.length > 0
      ? await db.query.user.findMany({
          where: { id: { in: userIds } },
          columns: { id: true, name: true },
        })
      : [];
  const names = new Map(users.map((user) => [user.id, user.name]));
  const byId = new Map(rows.map((row) => [row.capability, row]));

  const view = (
    capability: NativeCapabilityId,
    declaredEntry: NativeCapabilityEntry | undefined,
  ): NativeGrantView => {
    const row = byId.get(capability);
    const declaredParams = declaredEntry?.params ?? {};
    const inEffect =
      row && declaredEntry
        ? grantParamsInEffect(row.params, declaredParams)
        : null;
    return {
      capability,
      state: !declaredEntry
        ? 'undeclared'
        : !row
          ? 'ungranted'
          : inEffect
            ? 'granted'
            : 'lapsed',
      declared: Boolean(declaredEntry),
      declaredParams,
      sensitive: isNativeCapabilitySensitive(
        capability,
        declaredEntry ? declaredParams : (row?.params ?? {}),
      ),
      grant: row
        ? {
            params: row.params,
            effectiveParams: inEffect ?? {},
            grantedAt: row.grantedAt.toISOString(),
            grantedBy: row.grantedBy,
            grantedByName:
              row.grantedBy === AGENT_GRANTOR
                ? null
                : (names.get(row.grantedBy) ?? null),
          }
        : null,
    };
  };

  const declaredIds = new Set(declared.map((entry) => entry.id));
  return {
    appId,
    catalogVersion: NATIVE_CAPABILITY_CATALOG_VERSION,
    native,
    capabilities: [
      ...declared.map((entry) => view(entry.id, entry)),
      ...rows
        .filter(
          (row) =>
            isNativeCapabilityId(row.capability) &&
            !declaredIds.has(row.capability),
        )
        .map((row) => view(row.capability as NativeCapabilityId, undefined)),
    ],
  };
}

function parseCapability(capability: string): NativeCapabilityId {
  if (!isNativeCapabilityId(capability)) {
    throw grantError(
      'nativeGrants.unknownCapability',
      `"${capability}" is not a native capability; use one of: ${NATIVE_CAPABILITY_IDS.join(', ')}.`,
      400,
      { capability },
    );
  }
  return capability;
}

/**
 * Grant a capability the live deployment declares, with `params` (all the
 * declared params when omitted). Granting again replaces the params and
 * records the new grantor and time.
 */
export async function grantNativeCapability(
  appId: string,
  capability: string,
  params: Record<string, string[]> | undefined,
  actor: NativeGrantActor,
): Promise<NativeGrantsView> {
  const id = parseCapability(capability);
  const live = await liveDeclaration(appId);
  if (!live.deployed) {
    throw grantError(
      'nativePackages.appNotDeployed',
      `App "${appId}" has no live deployment.`,
    );
  }
  if (!live.native) {
    throw grantError(
      'nativePackages.appNotNative',
      `The live deployment of App "${appId}" has no native frontend.`,
    );
  }
  const declared = live.declared.find((entry) => entry.id === id);
  if (!declared) {
    throw grantError(
      'nativeGrants.notDeclared',
      `The live deployment of App "${appId}" does not declare "${id}" in app.native.`,
      409,
      { capability: id },
    );
  }
  let granted = declared.params;
  if (params !== undefined) {
    const normalized = normalizeNativeCapabilityParams(id, params);
    if (!normalized.ok) {
      throw grantError(
        'nativeGrants.paramsNotDeclared',
        `${normalized.errors.join('; ')}.`,
        400,
        { capability: id },
      );
    }
    if (!nativeParamsWithin(normalized.params, declared.params)) {
      throw grantError(
        'nativeGrants.paramsNotDeclared',
        `The params ${JSON.stringify(normalized.params)} go beyond what the live deployment declares for "${id}": ${JSON.stringify(declared.params)}.`,
        400,
        { capability: id },
      );
    }
    granted = normalized.params;
  }
  const grantedBy = actor.kind === 'agent' ? AGENT_GRANTOR : actor.userId;
  const grantedAt = new Date();
  await db
    .insert(schema.appNativeGrants)
    .values({ appId, capability: id, params: granted, grantedAt, grantedBy })
    .onConflictDoUpdate({
      target: [schema.appNativeGrants.appId, schema.appNativeGrants.capability],
      set: { params: granted, grantedAt, grantedBy },
    });
  return listNativeGrants(appId);
}

/** Revoke a grant. Revoking a capability without one changes nothing. */
export async function revokeNativeCapability(
  appId: string,
  capability: string,
): Promise<NativeGrantsView> {
  const id = parseCapability(capability);
  const app = await db.query.apps.findFirst({
    where: { id: appId },
    columns: { id: true },
  });
  if (!app) throw new AppError(`App "${appId}" not found.`, 404);
  await db
    .delete(schema.appNativeGrants)
    .where(
      and(
        eq(schema.appNativeGrants.appId, appId),
        eq(schema.appNativeGrants.capability, id),
      ),
    );
  return listNativeGrants(appId);
}
