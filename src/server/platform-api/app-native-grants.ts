/**
 * Public RPCs of an App's native capability grants. Every valid credential
 * may call them; a grant an Agent Run makes is recorded under the platform
 * Agent.
 */
import type { ConnectRouter, HandlerContext } from '@connectrpc/connect';
import { db } from '~/db';
import {
  grantNativeCapability,
  listNativeGrants,
  revokeNativeCapability,
  type NativeGrantActor,
  type NativeGrantsView,
} from '~server/apps/native/grants';
import { AppService } from '../../../packages/hatch-platform-api/gen/hatch/platform/v1/app_pb';
import { publicApiContext } from './context';
import { publicApiError, publicError } from './errors';

async function appId(idOrSlug: string): Promise<string> {
  const lookup = (where: { id: string } | { slug: string }) =>
    db.query.apps.findFirst({ where, columns: { id: true } });
  const row =
    (await lookup({ id: idOrSlug })) ?? (await lookup({ slug: idOrSlug }));
  if (!row) throw publicApiError('NOT_FOUND');
  return row.id;
}

/** Who is granting: the platform Agent for a Run, else the user. */
function actor(context: HandlerContext): NativeGrantActor {
  const { run, status } = context.values.get(publicApiContext);
  if (run) return { kind: 'agent' };
  const userId = (status as { user?: { id?: string } } | undefined)?.user?.id;
  if (!userId) throw publicApiError('UNAUTHORIZED');
  return { kind: 'user', userId };
}

const paramsMessage = (params: Record<string, string[]>) =>
  Object.entries(params).map(([name, values]) => ({ name, values }));

export function nativeGrantsMessage(view: NativeGrantsView) {
  return {
    appId: view.appId,
    catalogVersion: view.catalogVersion,
    native: view.native,
    capabilities: view.capabilities.map((entry) => ({
      capability: entry.capability,
      state: entry.state,
      declared: entry.declared,
      declaredParams: paramsMessage(entry.declaredParams),
      sensitive: entry.sensitive,
      grant: entry.grant
        ? {
            params: paramsMessage(entry.grant.params),
            effectiveParams: paramsMessage(entry.grant.effectiveParams),
            grantedAt: entry.grant.grantedAt,
            grantedBy: entry.grant.grantedBy,
            grantedByName: entry.grant.grantedByName ?? undefined,
          }
        : undefined,
    })),
  };
}

/** Request params as the domain takes them; a repeated name is refused. */
function requestParams(
  params: { name: string; values: string[] }[],
): Record<string, string[]> {
  // No prototype: a param named `__proto__` is a key like any other, which
  // the domain then refuses as undeclared.
  const out: Record<string, string[]> = Object.create(null);
  for (const { name, values } of params) {
    if (Object.hasOwn(out, name)) {
      throw publicApiError('BAD_REQUEST', `The param "${name}" is repeated.`);
    }
    out[name] = values;
  }
  return out;
}

export function registerAppNativeGrantApi(router: ConnectRouter): void {
  router.rpc(AppService.method.listNativeGrants, async (input) => {
    try {
      return {
        grants: nativeGrantsMessage(
          await listNativeGrants(await appId(input.id)),
        ),
      };
    } catch (error) {
      throw publicError(error);
    }
  });
  router.rpc(
    AppService.method.grantNativeCapability,
    async (input, context) => {
      try {
        const id = await appId(input.id);
        return {
          grants: nativeGrantsMessage(
            await grantNativeCapability(
              id,
              input.capability,
              input.params ? requestParams(input.params.params) : undefined,
              actor(context),
            ),
          ),
        };
      } catch (error) {
        throw publicError(error);
      }
    },
  );
  router.rpc(AppService.method.revokeNativeCapability, async (input) => {
    try {
      return {
        grants: nativeGrantsMessage(
          await revokeNativeCapability(await appId(input.id), input.capability),
        ),
      };
    } catch (error) {
      throw publicError(error);
    }
  });
}
