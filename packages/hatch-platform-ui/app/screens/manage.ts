/** An App's management page, which is one of the web's. */
import { t } from 'nsh/i18n';
import { Toast } from '@hatch/ui';
import type { Ctx } from './context';
import { errorText, isCancelled } from './context';

/** A page of the instance this UI has no screen for. */
export function openWebPage(ctx: Ctx, path: string) {
  ctx.openUrl(`${ctx.instance.origin}${path}`).catch((error: unknown) => {
    if (!isCancelled(error))
      Toast.error(t('appDetails.manageFailed'), errorText(error));
  });
}

export const openManage = (ctx: Ctx, slug: string) =>
  openWebPage(ctx, `/app/${encodeURIComponent(slug)}/manage`);
