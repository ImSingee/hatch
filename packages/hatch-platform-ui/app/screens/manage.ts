/** An App's management page, which is one of the web's. */
import { t } from 'nsh/i18n';
import { Toast } from '@hatch/ui';
import type { Ctx } from './context';
import { errorText, isCancelled } from './context';

export function openManage(ctx: Ctx, slug: string) {
  ctx
    .openUrl(`${ctx.instance.origin}/app/${encodeURIComponent(slug)}/manage`)
    .catch((error: unknown) => {
      if (!isCancelled(error))
        Toast.error(t('appDetails.manageFailed'), errorText(error));
    });
}
