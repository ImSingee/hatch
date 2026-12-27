/** The pages of an App only the web has. */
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
