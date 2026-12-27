/** Where other services call an App, and a new secret for them. */
import { signal } from 'nsh';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Button,
  Card,
  EmptyState,
  IconCopy,
  IconLink,
  IconRefresh,
  If,
  Row,
  Section,
  Stack,
  Text,
  Toast,
} from '@hatch/ui';
import { manageRequests } from '../core/app-manage';
import { appPartRequests } from '../core/app-parts';
import { errorText, isCancelled } from './context';
import type { Ctx } from './context';
import { copier } from './copy';
import { createRead } from './read';
import { ReadPage } from './ReadPage';

export function AppWebhook(props: { ctx: Ctx; appId: string }) {
  const { ctx, appId } = props;
  const requests = appPartRequests(ctx.instance, appId);
  const app = createRead(ctx, (stop) =>
    manageRequests(ctx.instance).read(appId, stop),
  );
  const copy = copier(ctx.host);
  /** Made on this page: the instance shows it this once. */
  const secret = signal<string | null>(null);
  const working = signal(false);
  const address = (path: string, key: string | null = null) =>
    `${ctx.instance.origin}${path}${key === null ? '' : `?secret=${encodeURIComponent(key)}`}`;
  const renew = async () => {
    if (
      !(await AlertDialog.confirm({
        title: t('appWebhook.renewTitle'),
        description: t('appWebhook.renewDescription'),
        confirmLabel: t('appWebhook.renew'),
        destructive: true,
      }))
    )
      return;
    working.set(true);
    try {
      secret.set(await requests.newWebhookSecret());
      Toast.success(t('appWebhook.renewed'));
    } catch (error) {
      if (!isCancelled(error))
        Toast.error(t('appWebhook.renewFailed'), errorText(error));
    } finally {
      working.set(false);
    }
  };
  const shown = (text: () => string) => (
    <>
      <Card padding="md">
        <Text mono selectable>
          {text()}
        </Text>
      </Card>
      {copy ? (
        <Row>
          <Button
            label={t('appWebhook.copy')}
            icon={IconCopy}
            onPress={() => copy(text())}
          />
        </Row>
      ) : null}
    </>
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
            <>
              <Section
                title={t('appWebhook.address')}
                description={
                  webhook().checked
                    ? t('appWebhook.checked')
                    : t('appWebhook.unchecked')
                }
              >
                <Stack gap="md" align="stretch">
                  {shown(() => address(webhook().path))}
                </Stack>
              </Section>
              <If when={webhook().checked}>
                <Section
                  title={t('appWebhook.secret')}
                  description={t('appWebhook.secretDescription')}
                >
                  <Stack gap="md" align="stretch">
                    <If when={secret()}>
                      {(key) => (
                        <>
                          <Text weight="strong">{t('appWebhook.once')}</Text>
                          {shown(() => address(webhook().path, key()))}
                        </>
                      )}
                    </If>
                    <Row>
                      <Button
                        label={t('appWebhook.renew')}
                        icon={IconRefresh}
                        disabled={working()}
                        onPress={() => void renew()}
                      />
                    </Row>
                  </Stack>
                </Section>
              </If>
            </>
          )}
        </If>
      )}
    </ReadPage>
  );
}
