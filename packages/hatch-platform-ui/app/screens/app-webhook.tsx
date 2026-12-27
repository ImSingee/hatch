/** Where other services call an App, and a new secret for them. */
import { t } from 'nsh/i18n';
import { EmptyState, IconLink, If } from '@hatch/ui';
import { manageRequests } from '../core/app-manage';
import type { Ctx } from './context';
import { createRead } from './read';
import { ReadPage } from './ReadPage';
import { WebhookAddress } from './webhook-address';

export function AppWebhook(props: { ctx: Ctx; appId: string }) {
  const { ctx, appId } = props;
  const app = createRead(ctx, (stop) =>
    manageRequests(ctx.instance).read(appId, stop),
  );
  return (
    <ReadPage
      title={t('appWebhook.title')}
      read={app}
      failedTitle={t('appWebhook.loadFailed')}
    >
      {(current) => (
        <If
          when={current().parts.webhook}
          else={<EmptyState icon={IconLink} title={t('appWebhook.none')} />}
        >
          {(webhook) => (
            <WebhookAddress
              ctx={ctx}
              app={() => ({ id: appId, name: current().name })}
              title={current().name}
              path={webhook().path}
              note={
                webhook().checked
                  ? t('appWebhook.checked')
                  : t('appWebhook.unchecked')
              }
              open={!webhook().checked}
            />
          )}
        </If>
      )}
    </ReadPage>
  );
}
