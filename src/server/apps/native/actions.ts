/**
 * Server-only: the actions Apps offer in Siri, Shortcuts and behind the
 * client's icon (`docs/app-actions.md`). They are part of the live
 * deployment, so a rollback brings back the ones it had; nothing is stored
 * besides.
 */
import { and, asc, eq, gt, ne } from 'drizzle-orm';
import { db, schema } from '~/db';
import type { AppAction } from '../../../../packages/hatch-manifest/src/app-actions';
import { appIconPath } from '../icon';
import type { NormalizedManifest } from '../manifest';
import { effectiveGrants, nativeDeclaration } from './grants';

export const APP_ACTIONS_PAGE_MAX = 100;

export type AppActionsView = {
  appId: string;
  slug: string;
  name: string;
  iconPath: string | null;
  actions: AppAction[];
};

/**
 * The actions of every App (or `appId` alone) that offers some now: not
 * archived, declared by its live deployment, and granted. In App id order;
 * `cursor` is the last App id of the previous page.
 */
export async function listAppActions(
  options: { appId?: string; limit?: number; cursor?: string } = {},
): Promise<{ apps: AppActionsView[]; nextCursor: string | null }> {
  const limit = Math.min(
    Math.max(options.limit ?? 50, 1),
    APP_ACTIONS_PAGE_MAX,
  );
  const { apps, appNativeGrants, deployments } = schema;
  const rows = await db
    .select({
      appId: apps.id,
      slug: apps.slug,
      name: apps.name,
      icon: apps.icon,
      manifest: deployments.manifestNormalized,
      capability: appNativeGrants.capability,
      params: appNativeGrants.params,
    })
    .from(apps)
    .innerJoin(deployments, eq(deployments.id, apps.currentDeploymentId))
    .innerJoin(
      appNativeGrants,
      and(
        eq(appNativeGrants.appId, apps.id),
        eq(appNativeGrants.capability, 'actions'),
      ),
    )
    .where(
      and(
        ne(apps.status, 'archived'),
        options.appId ? eq(apps.id, options.appId) : undefined,
        options.cursor ? gt(apps.id, options.cursor) : undefined,
      ),
    )
    .orderBy(asc(apps.id));
  // Whether a grant is in effect is not a question for SQL, so the page is
  // cut from the Apps that hold one, which are few.
  const offered = rows.flatMap((row): AppActionsView[] => {
    const { declared } = nativeDeclaration(row.manifest);
    const actions = (row.manifest as NormalizedManifest | null)?.app?.actions;
    return actions?.length && effectiveGrants(declared, [row]).length > 0
      ? [
          {
            appId: row.appId,
            slug: row.slug,
            name: row.name,
            iconPath: row.icon ? appIconPath(row.appId, row.icon) : null,
            actions,
          },
        ]
      : [];
  });
  const page = offered.slice(0, limit);
  return {
    apps: page,
    nextCursor: offered.length > limit ? page[page.length - 1].appId : null,
  };
}
