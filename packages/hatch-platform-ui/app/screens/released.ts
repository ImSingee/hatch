/** A deployment became a version while a page followed it. */
import { t } from 'nsh/i18n';
import { Toast } from '@hatch/ui';
import { manageRequests } from '../core/app-manage';
import type { Deployment } from '../core/app-releases';
import type { Ctx } from './ctx';

/** Two pages can follow the same one, over each other. */
const told = new Set<string>();

/** Says so, once, and has the other screens read what they show of the App. */
export function released(
  ctx: Ctx,
  appId: string,
  { id, release }: Deployment,
): void {
  if (told.has(id)) return;
  told.add(id);
  if (release)
    Toast.success(t('appDeployments.released', { version: release.version }));
  manageRequests(ctx.instance)
    .read(appId)
    .then(
      (app) => ctx.appChanged(app),
      () => undefined,
    );
}
