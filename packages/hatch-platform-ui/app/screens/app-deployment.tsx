/** One deployment someone asked for: how far it is, with its log as it
 * grows. */
import { signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Button,
  IconCopy,
  If,
  List,
  ListItem,
  Page,
  Row,
  Skeleton,
  Stack,
  Toast,
} from '@hatch/ui';
import { releaseRequests } from '../core/app-releases';
import { canCancel } from '../core/status';
import type { PartPageProps } from './AppPart';
import { errorText, exactTime, isCancelled } from './context';
import { copier } from './copy';
import { createDeploymentLog } from './deployment-log';
import { deploymentBadge } from './deployment-words';
import { LogText } from './log-text';
import { released } from './released';
import { RetryNote } from './RetryNote';

export function AppDeployment(props: PartPageProps & { item: string }) {
  const { ctx, appId } = props;
  const deploymentId = untracked(() => props.item);
  const log = createDeploymentLog(ctx, appId, deploymentId, (deployment) =>
    released(ctx, appId, deployment),
  );
  const canceling = signal(false);
  const cancel = async () => {
    if (untracked(canceling)) return;
    canceling.set(true);
    try {
      log.put(await releaseRequests(ctx.instance, appId).cancel(deploymentId));
      Toast.success(t('builder.canceled'));
    } catch (error) {
      if (!isCancelled(error))
        Toast.error(t('builder.cancelFailed'), errorText(error));
    } finally {
      canceling.set(false);
    }
  };
  const copy = copier(ctx.host);
  return (
    <Page
      title={t('appDeployments.deployment')}
      description={log.deployment()?.message || undefined}
      width="narrow"
    >
      <Stack gap="xl" align="stretch">
        <If when={log.failed()}>
          {(error) => (
            <RetryNote
              title={t('appDeployments.followFailed')}
              description={errorText(error())}
              onRetry={log.again}
            />
          )}
        </If>
        <If
          when={log.deployment()}
          else={
            <If when={log.failed() === null}>
              <Skeleton lines={3} />
            </If>
          }
        >
          {(deployment) => (
            <>
              <If when={canCancel(deployment().state)}>
                <Row>
                  <Button
                    label={t('appDeployments.cancel')}
                    disabled={canceling()}
                    onPress={() => void cancel()}
                  />
                </Row>
              </If>
              <List>
                <If when={deployment().release}>
                  {(release) => (
                    <ListItem
                      title={t('appDeployments.version', {
                        version: release().version,
                      })}
                      onPress={() => props.open('deployments', release().id)}
                    />
                  )}
                </If>
                <ListItem
                  title={
                    deployment().build === 'local'
                      ? t('appDeployments.builtLocally')
                      : t('appDeployments.builtByBuilder')
                  }
                  description={exactTime(deployment().createdAt)}
                  badge={deploymentBadge(deployment().state)}
                />
                <ListItem
                  title={t('appDeployments.commit')}
                  description={deployment().commit.slice(0, 7)}
                  actions={
                    copy
                      ? [
                          {
                            label: t('appDeployments.copyCommit'),
                            icon: IconCopy,
                            onPress: () => copy(deployment().commit),
                          },
                        ]
                      : []
                  }
                />
              </List>
              <If when={deployment().error}>
                {(error) => (
                  <LogText
                    ctx={ctx}
                    label={t('appDeployments.error')}
                    text={error()}
                  />
                )}
              </If>
              <LogText
                ctx={ctx}
                label={t('appDeployments.log')}
                text={log.text()}
                empty={
                  deployment().finished
                    ? t('appDeployments.logEmpty')
                    : t('appDeployments.logWaiting')
                }
                follow={!deployment().finished}
              />
            </>
          )}
        </If>
      </Stack>
    </Page>
  );
}
