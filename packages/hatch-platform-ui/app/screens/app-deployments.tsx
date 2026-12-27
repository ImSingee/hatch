/** An App's deployments: the ones under way or failed, its versions, and a
 * page for each (`app-release.tsx`, `app-deployment.tsx`). */
import { effect, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import { EmptyState, IconRocket, If, List, ListItem, Section } from '@hatch/ui';
import type { BadgeProps } from '@hatch/ui';
import { manageRequests } from '../core/app-manage';
import { releaseRequests } from '../core/app-releases';
import type { Deployment, Release } from '../core/app-releases';
import { agoText, errorText, isCancelled } from './context';
import type { Ctx } from './context';
import { deploymentBadge } from './deployment-words';
import type { PartPageProps } from './AppPart';
import { createRead } from './read';
import { ReadPage } from './ReadPage';
import { RetryNote } from './RetryNote';
import { released } from './released';

/** As often as the web's page reads them: more while something is under way. */
const READ_AGAIN_MS = 10_000;
const READ_BUSY_MS = 3000;

const firstLine = (words: string | null) => words?.split('\n')[0] ?? '';

export function releaseBadge(release: Release): BadgeProps | undefined {
  if (release.isCurrent)
    return { label: t('appDeployments.live'), tone: 'success', dot: true };
  switch (release.status) {
    case 'failed':
      return { label: t('appDeployments.failed'), tone: 'danger' };
    case 'building':
      return deploymentBadge('building');
    default:
      return undefined;
  }
}

export const contractText = ({ contract }: Release): string | null =>
  contract.runs === 'latest'
    ? null
    : t('appDeployments.contract', { version: contract.version });

const joined = (parts: (string | null)[]) => parts.filter(Boolean).join(' · ');

const releaseText = (release: Release) =>
  joined([
    agoText(release.createdAt),
    release.tag,
    contractText(release),
    firstLine(release.message),
  ]);

/** The message last: it can be long, and is cut first. */
const deploymentText = (deployment: Deployment) =>
  joined([
    agoText(deployment.createdAt),
    deployment.build === 'local' ? t('builder.local') : null,
    deployment.commit.slice(0, 7),
    firstLine(deployment.error),
  ]);

export function AppDeployments(props: PartPageProps) {
  const { ctx, appId, open } = props;
  const app = createRead(ctx, (stop) =>
    manageRequests(ctx.instance).read(appId, stop),
  );
  const recent = createRead(
    ctx,
    releaseRequests(ctx.instance, appId).deployments,
    {
      every: (now) =>
        now?.some(({ finished }) => !finished) ? READ_BUSY_MS : READ_AGAIN_MS,
    },
  );
  /** Where each deployment was when it was last read. */
  let seen: ReadonlyMap<string, string> | null = null;
  effect(() => {
    const now = recent.value();
    if (!now) return;
    const before = seen;
    seen = new Map(now.map(({ id, state }) => [id, state]));
    // It may have begun and ended between two reads.
    const done = now.filter(
      ({ id, state }) => state === 'ready' && before?.get(id) !== 'ready',
    );
    if (done.length === 0) return;
    untracked(() => {
      if (before)
        for (const deployment of done) released(ctx, appId, deployment);
      void app.follow();
    });
  });
  /** What did not become a version. */
  const others = () =>
    (recent.value() ?? []).filter(({ state }) => state !== 'ready');
  return (
    <ReadPage
      title={t('appDeployments.title')}
      read={{
        ...app,
        async refresh() {
          void recent.refresh();
          await app.refresh();
        },
      }}
      failedTitle={t('appDeployments.loadFailed')}
    >
      {(current) => (
        <>
          <If when={recent.failed() !== null && !recent.asked()}>
            <RetryNote
              title={t('appDeployments.activityFailed')}
              description={errorText(recent.failed())}
              onRetry={() => void recent.refresh()}
            />
          </If>
          <If when={others().length > 0}>
            <Section title={t('appDeployments.activity')}>
              <List
                items={others()}
                getKey={(one) => one.id}
                renderItem={(one) => (
                  <ListItem
                    title={firstLine(one().message) || one().commit.slice(0, 7)}
                    description={deploymentText(one())}
                    badge={deploymentBadge(one().state)}
                    onPress={() => open('deployment-activity', one().id)}
                  />
                )}
              />
            </Section>
          </If>
          <If
            when={current().releases.length > 0}
            else={
              <EmptyState
                icon={IconRocket}
                title={t('appDeployments.none')}
                description={t('appDeployments.noneDescription')}
              />
            }
          >
            <Section title={t('appDeployments.versions')}>
              <List
                items={current().releases}
                getKey={(release) => release.id}
                renderItem={(release) => (
                  <ListItem
                    title={t('appDeployments.version', {
                      version: release().version,
                    })}
                    description={releaseText(release())}
                    badge={releaseBadge(release())}
                    onPress={() => open('deployments', release().id)}
                  />
                )}
              />
            </Section>
          </If>
        </>
      )}
    </ReadPage>
  );
}
