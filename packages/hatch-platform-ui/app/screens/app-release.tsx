/** One version of an App: what it is, what can be done with it, its files and
 * the log of its build. */
import { signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Button,
  EmptyState,
  IconCopy,
  IconDownload,
  IconHistory,
  IconRefresh,
  IconRocket,
  IconSparkles,
  If,
  List,
  ListItem,
  Row,
  Section,
  Stack,
  Text,
  Toast,
} from '@hatch/ui';
import { manageRequests } from '../core/app-manage';
import type { AppManage } from '../core/app-manage';
import { releaseFiles, releaseRequests } from '../core/app-releases';
import type { Release } from '../core/app-releases';
import { contractText, releaseBadge } from './app-deployments';
import type { PartPageProps } from './AppPart';
import { errorText, exactTime, isCancelled } from './context';
import { copier } from './copy';
import { LogText } from './log-text';
import { createRead } from './read';
import { ReadPage } from './ReadPage';
import { ReadBody } from './ReadPart';

function blockedText(blocked: NonNullable<Release['blocked']>): string {
  switch (blocked) {
    case 'database':
      return t('appDeployments.blocked.database');
    case 'dataTable':
      return t('appDeployments.blocked.dataTable');
    case 'databases':
      return t('appDeployments.blocked.databases');
  }
}

export function AppRelease(props: PartPageProps & { item: string }) {
  const { ctx, appId } = props;
  const releaseId = untracked(() => props.item);
  const app = createRead(ctx, (stop) =>
    manageRequests(ctx.instance).read(appId, stop),
  );
  const release = () =>
    app.value()?.releases.find(({ id }) => id === releaseId) ?? null;
  return (
    <ReadPage
      title={
        release()
          ? t('appDeployments.version', { version: release()!.version })
          : t('appDeployments.title')
      }
      description={release()?.message ?? undefined}
      read={app}
      failedTitle={t('appDeployments.loadFailed')}
    >
      {(current) => (
        <If
          when={release()}
          else={
            <EmptyState icon={IconRocket} title={t('appDeployments.gone')} />
          }
        >
          {(shown) => (
            <ReleaseBody
              {...props}
              app={current}
              release={shown}
              changed={app.follow}
            />
          )}
        </If>
      )}
    </ReadPage>
  );
}

function ReleaseBody(
  props: PartPageProps & {
    app: () => AppManage;
    release: () => Release;
    changed: () => Promise<void>;
  },
) {
  const { ctx, appId, app, release } = props;
  const requests = releaseRequests(ctx.instance, appId);
  const builder = createRead(ctx, (stop) => ctx.instance.builderOverview(stop));
  const { version, id } = untracked(release);
  const busy = signal<'restore' | 'rebuild' | null>(null);
  const work = async (
    what: 'restore' | 'rebuild',
    failedTitle: string,
    run: () => Promise<void>,
  ) => {
    if (untracked(busy)) return;
    busy.set(what);
    try {
      await run();
    } catch (error) {
      if (!isCancelled(error)) Toast.error(failedTitle, errorText(error));
      // What is offered here may have been out of date.
      void props.changed();
    } finally {
      busy.set(null);
    }
  };
  const restore = async () => {
    if (
      untracked(release).tablesDiffer &&
      !(await AlertDialog.confirm({
        title: t('appDeployments.tablesTitle'),
        description: t('appDeployments.tablesDescription'),
        confirmLabel: t('appDeployments.restoreAnyway'),
      }))
    )
      return;
    await work('restore', t('appDeployments.restoreFailed'), async () => {
      const { tablesDiffer } = await requests.restore(version);
      if (tablesDiffer)
        Toast.show({
          tone: 'warning',
          title: t('appDeployments.restored', { version }),
          description: t('appDeployments.restoredTables'),
        });
      else Toast.success(t('appDeployments.restored', { version }));
      await props.changed();
      ctx.appChanged(untracked(app));
    });
  };
  const rebuild = (commit: string) =>
    work('rebuild', t('appDeployments.rebuildFailed'), async () => {
      const deployment = await requests.rebuild(
        commit,
        t('appDeployments.rebuildMessage', { version }),
        untracked(app).createdAt,
      );
      props.open('deployment-activity', deployment.id);
    });
  /** Only the Agent restores a version the platform does not run. */
  const byAgent = () =>
    release().canRestore &&
    (release().contract.runs === 'tooOld' ||
      release().contract.runs === 'tooNew');
  const askAgent = () => {
    const words = { appId, version };
    const prompt =
      untracked(release).contract.runs === 'tooNew'
        ? t('appDeployments.agentPromptNewer', words)
        : t('appDeployments.agentPromptOlder', words);
    ctx.openHere(
      `/agent?appId=${encodeURIComponent(appId)}&prompt=${encodeURIComponent(prompt)}`,
    );
  };
  /** The commit to build again; `null`: nothing to build, or no Builder. */
  const commit = () =>
    builder.value()?.configured &&
    release().status === 'deployed' &&
    release().canRebuild !== false
      ? release().commit
      : null;
  const offline = () =>
    builder.value()?.builders.every(({ online }) => !online) === true;
  const copy = copier(ctx.host);
  const { download } = ctx.host;
  const save = () =>
    void download?.(`${ctx.instance.origin}${releaseFiles(appId, id)}`).catch(
      (error: unknown) => {
        if (!isCancelled(error))
          Toast.error(t('appDeployments.filesFailed'), errorText(error));
      },
    );
  return (
    <>
      <If when={byAgent()}>
        <Stack gap="sm" align="stretch">
          <Text size="sm" tone="muted">
            {release().contract.runs === 'tooNew'
              ? t('appDeployments.agentNewer')
              : t('appDeployments.agentOlder')}
          </Text>
          <Row>
            <Button
              icon={IconSparkles}
              label={t('appDeployments.useAgent')}
              onPress={askAgent}
            />
          </Row>
        </Stack>
      </If>
      <If
        when={
          !byAgent() &&
          (release().canRestore ||
            release().blocked !== null ||
            commit() !== null)
        }
      >
        <Stack gap="sm" align="stretch">
          <Row gap="sm" wrap>
            <If when={release().canRestore || release().blocked !== null}>
              <Button
                icon={IconHistory}
                label={
                  busy() === 'restore'
                    ? t('appDeployments.restoring')
                    : t('appDeployments.restore')
                }
                disabled={!release().canRestore || busy() !== null}
                onPress={() => void restore()}
              />
            </If>
            <If when={commit()}>
              {(sha) => (
                <Button
                  icon={IconRefresh}
                  label={t('appDeployments.rebuild')}
                  disabled={offline() || busy() !== null}
                  onPress={() => void rebuild(sha())}
                />
              )}
            </If>
          </Row>
          <If when={release().blocked}>
            {(blocked) => (
              <Text size="sm" tone="muted">
                {blockedText(blocked())}
              </Text>
            )}
          </If>
          <If when={commit() !== null}>
            <Text size="sm" tone="muted">
              {offline()
                ? t('appDeployments.builderOffline')
                : t('appDeployments.rebuildDescription')}
            </Text>
          </If>
        </Stack>
      </If>
      <Section title={t('appDeployments.about')}>
        <List>
          <ListItem
            title={t('appDeployments.madeAt')}
            description={exactTime(release().createdAt)}
            badge={releaseBadge(release())}
          />
          <If when={release().commit}>
            {(sha) => (
              <ListItem
                title={t('appDeployments.commit')}
                description={sha().slice(0, 7)}
                actions={
                  copy
                    ? [
                        {
                          label: t('appDeployments.copyCommit'),
                          icon: IconCopy,
                          onPress: () => copy(sha()),
                        },
                      ]
                    : []
                }
              />
            )}
          </If>
          <If when={release().tag}>
            {(tag) => (
              <ListItem title={t('appDeployments.tag')} description={tag()} />
            )}
          </If>
          <If when={contractText(release())}>
            {(contract) => (
              <ListItem
                title={contract()}
                description={t('appDeployments.contractDescription')}
                wrap
              />
            )}
          </If>
          <If when={release().status === 'deployed'}>
            <ListItem
              icon={release().hasFiles ? IconDownload : undefined}
              title={t('appDeployments.files')}
              description={
                release().hasFiles
                  ? t('appDeployments.filesDescription')
                  : t('appDeployments.filesGone')
              }
              onPress={release().hasFiles && download ? save : undefined}
            />
          </If>
        </List>
      </Section>
      <If when={release().error}>
        {(error) => (
          <LogText ctx={ctx} label={t('appDeployments.error')} text={error()} />
        )}
      </If>
      <If when={release().hasLog}>
        <StoredLog ctx={ctx} appId={appId} releaseId={id} />
      </If>
    </>
  );
}

function StoredLog(
  props: Pick<PartPageProps, 'ctx' | 'appId'> & { releaseId: string },
) {
  const { ctx, appId, releaseId } = props;
  const log = createRead(ctx, async (stop) => ({
    text: await releaseRequests(ctx.instance, appId).log(releaseId, stop),
  }));
  return (
    <ReadBody read={log} failedTitle={t('appDeployments.logFailed')}>
      {(shown) => (
        <LogText
          ctx={ctx}
          label={t('appDeployments.log')}
          text={shown().text ?? ''}
          empty={t('appDeployments.logEmpty')}
        />
      )}
    </ReadBody>
  );
}
