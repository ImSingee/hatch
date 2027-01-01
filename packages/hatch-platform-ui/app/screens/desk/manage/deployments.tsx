/** An App's deployments, as groups of its page: the ones under way or
 * failed, and its versions. */
import { Text, View, cleanup, effect, signal, untracked } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Badge,
  Each,
  Icon,
  IconDownload,
  IconRefresh,
  IconRobot,
  IconTag,
  If,
  Skeleton,
  Toast,
  Tooltip,
} from '@hatch/ui';
import { IconFileZip, IconGitCommit, IconLoader, IconRestore } from '../icons';
import type { BadgeProps, IconData } from '@hatch/ui';
import { UnsettledError } from '../../../core/app-manage';
import { releaseFiles, releaseRequests } from '../../../core/app-releases';
import type { Deployment, Release } from '../../../core/app-releases';
import { mayBeDone } from '../../../core/errors';
import { canCancel } from '../../../core/status';
import { errorText, isCancelled } from '../../context';
import { createDeploymentLog } from '../../deployment-log';
import { LogText } from '../../log-text';
import { changeErrorText } from '../../managed-app';
import { createRead } from '../../read';
import { released } from '../../released';
import { Group, GroupCard, SmallButton } from '../kit';
import { Code, Unfold, When, Words, copierOf } from '../parts';
import { TimelineItem } from '../run-status';
import type { SectionProps } from './shared';

/** As often as the web's page reads them: more while something is under way. */
const READ_AGAIN_MS = 10_000;
const READ_BUSY_MS = 3000;

export function stateBadge(state: string): BadgeProps {
  switch (state) {
    case 'queued':
      return { label: t('web.deployments.request.status.queued') };
    case 'awaiting_artifact':
      return { label: t('web.deployments.request.status.awaitingArtifact') };
    case 'building':
      return {
        label: t('web.deployments.request.status.building'),
        tone: 'info',
        dot: true,
      };
    case 'verifying':
      return {
        label: t('web.deployments.request.status.verifying'),
        tone: 'info',
        dot: true,
      };
    case 'releasing':
      return {
        label: t('web.deployments.request.status.releasing'),
        tone: 'info',
        dot: true,
      };
    case 'ready':
      return {
        label: t('web.deployments.request.status.ready'),
        tone: 'accent',
      };
    case 'failed':
      return {
        label: t('web.deployments.request.status.failed'),
        tone: 'danger',
      };
    case 'canceled':
      return { label: t('web.deployments.request.status.canceled') };
    default:
      return { label: t('web.deployments.request.status.superseded') };
  }
}

/** A small fact of a version: an icon and a word, which may do something. */
function Fact(props: {
  icon: IconData;
  text: string;
  mono?: boolean;
  end?: IconData;
  hint?: string;
  onPress?: () => void;
}) {
  const inside = () => (
    <View class="flex-row items-center gap-1">
      <Icon icon={props.icon} size="sm" tone="muted" />
      <Text
        class={`text-caption text-muted-foreground ${props.mono ? 'font-mono' : ''}`}
      >
        {props.text}
      </Text>
      {props.end ? <Icon icon={props.end} size="sm" tone="muted" /> : null}
    </View>
  );
  const { onPress, hint } = untracked(() => ({ ...props }));
  return onPress && hint ? (
    <Tooltip label={hint}>
      <BaseButton
        class="rounded-(--radius-xs) focus-visible:outline-2 focus-visible:outline-ring"
        accessibilityLabel={`${hint} ${props.text}`}
        onPress={onPress}
      >
        {inside()}
      </BaseButton>
    </Tooltip>
  ) : (
    inside()
  );
}

/** The deployments that did not become a version. `changed`: one did. */
export function createDeployments(props: SectionProps) {
  const { ctx, app, managed } = props;
  const { id } = untracked(app);
  const read = createRead(ctx, releaseRequests(ctx.instance, id).deployments, {
    every: (now) =>
      now?.some(({ finished }) => !finished) ? READ_BUSY_MS : READ_AGAIN_MS,
  });
  /** Where each was when it was last read. */
  let seen: ReadonlyMap<string, string> | null = null;
  effect(() => {
    const now = read.value();
    if (!now) return;
    const before = seen;
    seen = new Map(now.map((one) => [one.id, one.state]));
    // It may have begun and ended between two reads.
    const done = now.filter(
      (one) => one.state === 'ready' && before?.get(one.id) !== 'ready',
    );
    if (done.length === 0) return;
    untracked(() => {
      if (!before) return;
      for (const deployment of done) released(ctx, id, deployment);
      void managed.changed();
    });
  });
  return read;
}

export function ActivityGroup(
  props: SectionProps & { read: ReturnType<typeof createDeployments> },
) {
  const { read } = props;
  const shown = () =>
    (read.value() ?? []).filter(({ state }) => state !== 'ready');
  return (
    <If when={shown().length > 0}>
      <Group title={t('web.deployments.request.title')}>
        <GroupCard padded>
          <Each of={shown()} key={(one) => one.id}>
            {(one) => (
              <>
                <If when={shown()[0]?.id !== one().id}>
                  <View class="h-px self-stretch bg-hairline" />
                </If>
                <Activity {...props} of={one} follow={read.follow} />
              </>
            )}
          </Each>
        </GroupCard>
      </Group>
    </If>
  );
}

function Activity(
  props: SectionProps & { of: () => Deployment; follow: () => Promise<void> },
) {
  const { ctx, app, of } = props;
  const { id } = untracked(app);
  const canceling = signal(false);
  const cancel = async () => {
    if (untracked(canceling)) return;
    canceling.set(true);
    try {
      await releaseRequests(ctx.instance, id).cancel(untracked(of).id);
      Toast.success(t('web.deployments.request.canceled'));
    } catch (error) {
      if (!isCancelled(error))
        Toast.error(
          t('web.deployments.request.cancelFailed'),
          errorText(error),
        );
    } finally {
      await props.follow();
      canceling.set(false);
    }
  };
  return (
    <View class="min-w-0 gap-1.5">
      <View class="flex-row items-start justify-between gap-3">
        <View class="min-w-0 flex-1 gap-1">
          <View class="flex-row items-center gap-2">
            <Badge {...stateBadge(of().state)} />
            <Words size="xs" tone="muted">
              {of().build === 'builder'
                ? t('web.deployments.request.build.builder')
                : t('web.deployments.request.build.local')}
            </Words>
          </View>
          <Text class="line-clamp-2 text-body text-foreground">
            {of().message}
          </Text>
          <View class="flex-row items-center gap-1.5">
            <Fact icon={IconGitCommit} text={of().commit.slice(0, 7)} mono />
            <Words size="xs" tone="muted">
              ·
            </Words>
            <When at={of().createdAt} />
          </View>
        </View>
        <If when={canCancel(of().state)}>
          <SmallButton
            label={t('web.deployments.request.cancel')}
            name={t('web.deployments.request.cancel')}
            disabled={canceling()}
            onPress={() => void cancel()}
          />
        </If>
      </View>
      <If when={of().state === 'failed' ? of().error : null}>
        {(error) => (
          <Words size="xs" tone="danger">
            {error()}
          </Words>
        )}
      </If>
      <Unfold
        label={t('web.deployments.request.log')}
        open={!untracked(of).finished}
      >
        {() => <ActivityLog {...props} deploymentId={untracked(of).id} />}
      </Unfold>
    </View>
  );
}

function ActivityLog(props: SectionProps & { deploymentId: string }) {
  const { ctx, app } = props;
  const { id } = untracked(app);
  const log = createDeploymentLog(
    ctx,
    id,
    untracked(() => props.deploymentId),
    (deployment) => released(ctx, id, deployment),
  );
  return (
    <If
      when={log.failed()}
      else={
        <LogText
          ctx={ctx}
          label={t('web.deployments.request.log')}
          text={log.text()}
          empty={t('web.deployments.request.logEmpty')}
          follow={log.followed()}
        />
      }
    >
      <Words size="xs" tone="danger">
        {t('web.deployments.buildLog.loadFailed')}
      </Words>
    </If>
  );
}

const blockedText = (blocked: NonNullable<Release['blocked']>) =>
  blocked === 'database'
    ? t('web.deployments.rollbackBlocked.database')
    : blocked === 'dataTable'
      ? t('web.deployments.rollbackBlocked.dataTable')
      : t('web.deployments.rollbackBlocked.databases');

export function VersionsGroup(
  props: SectionProps & {
    /** What is under way is read again. */
    follow: () => Promise<void>;
    /** The version a link names: its log shows. */
    item?: string;
  },
) {
  const { ctx, app, managed } = props;
  const { id } = untracked(app);
  const builder = createRead(ctx, (stop) => ctx.instance.builderOverview(stop));
  const many = () => app().releases.length;
  const busy = signal<{ id: string; what: 'restore' | 'rebuild' } | null>(null);
  let left = false;
  cleanup(() => {
    left = true;
  });
  const work = async (
    what: 'restore' | 'rebuild',
    release: Release,
    failedTitle: string,
    run: () => Promise<void>,
  ) => {
    if (untracked(busy)) return;
    busy.set({ id: release.id, what });
    try {
      await run();
    } catch (error) {
      if (error instanceof UnsettledError)
        Toast.show({
          title: t('appDetails.unsettledTitle'),
          description: changeErrorText(error),
          tone: 'warning',
        });
      else if (!isCancelled(error)) Toast.error(failedTitle, errorText(error));
      // What is offered here may have been out of date.
      void managed.changed();
    } finally {
      busy.set(null);
    }
  };
  const restore = (release: Release) =>
    work('restore', release, t('appDeployments.restoreFailed'), async () => {
      // A release since may have changed the tables, or made it live.
      const now = await managed.requests.read(id);
      const found = now.releases.find((one) => one.id === release.id);
      if (!found?.canRestore || left) {
        void managed.changed();
        return;
      }
      const { version } = found;
      if (
        found.tablesDiffer &&
        !(await AlertDialog.confirm({
          title: t('web.deployments.schemaConfirm.title'),
          description: t('web.deployments.schemaConfirm.body'),
          confirmLabel: t('web.deployments.schemaConfirm.confirm'),
        }))
      )
        return;
      const { tablesDiffer } = await managed.requests.restore(id, found);
      if (tablesDiffer)
        Toast.show({
          tone: 'warning',
          title: t('web.deployments.restoredSchemaMismatch', { version }),
        });
      else Toast.success(t('web.deployments.restored', { version }));
      await managed.changed();
    });
  const rebuild = (release: Release, commit: string) =>
    work('rebuild', release, t('appDeployments.rebuildFailed'), async () => {
      const { version } = release;
      await releaseRequests(ctx.instance, id)
        .rebuild(
          commit,
          t('web.deployments.redeployMessage', { version }),
          untracked(app).createdAt,
        )
        .catch((error: unknown) => {
          throw mayBeDone(error) ? new UnsettledError(error) : error;
        });
      Toast.success(t('web.deployments.redeployQueued', { version }));
      await props.follow();
    });
  const offline = () =>
    builder.value()?.builders.every(({ online }) => !online) === true;
  const canRebuild = (release: Release) =>
    builder.value()?.configured && release.status === 'deployed'
      ? release.canRebuild === false
        ? null
        : release.commit
      : null;
  return (
    <Group
      title={t('web.deployments.title')}
      meta={
        many() === 0
          ? undefined
          : many() === 1
            ? t('web.deployments.versions.one', { count: 1 })
            : t('web.deployments.versions.other', { count: many() })
      }
    >
      <GroupCard padded>
        <If
          when={many() > 0}
          else={<Words tone="muted">{t('web.deployments.empty')}</Words>}
        >
          <View>
            <Each of={app().releases} key={(release) => release.id}>
              {(release, at) => (
                <TimelineItem
                  tone={release().status === 'failed' ? 'danger' : 'accent'}
                  tint={!release().isCurrent}
                  icon={
                    release().status === 'building' ? IconLoader : undefined
                  }
                  last={at() === many() - 1}
                >
                  <Version
                    {...props}
                    release={release}
                    busy={() =>
                      busy()?.id === release().id
                        ? (busy()?.what ?? null)
                        : null
                    }
                    rebuildable={canRebuild(release())}
                    offline={offline()}
                    onRestore={() => void restore(untracked(release))}
                    onRebuild={(commit) =>
                      void rebuild(untracked(release), commit)
                    }
                  />
                </TimelineItem>
              )}
            </Each>
          </View>
        </If>
      </GroupCard>
    </Group>
  );
}

function Version(
  props: SectionProps & {
    release: () => Release;
    busy: () => 'restore' | 'rebuild' | null;
    /** The commit that can be built again. */
    rebuildable: string | null;
    /** No Builder is there to do it. */
    offline: boolean;
    item?: string;
    onRestore: () => void;
    onRebuild: (commit: string) => void;
  },
) {
  const { ctx, app, release, busy } = props;
  const { id } = untracked(app);
  const copy = copierOf(ctx, () => t('web.deployments.commitCopied'));
  const { download } = ctx.host;
  const save = () =>
    void download?.(
      ctx.instance.origin + releaseFiles(id, untracked(release).id),
    ).catch((error: unknown) => {
      if (!isCancelled(error))
        Toast.error(t('appDeployments.filesFailed'), errorText(error));
    });
  /** Only the Agent restores a version the platform does not run. */
  const byAgent = () =>
    release().canRestore &&
    (release().contract.runs === 'tooOld' ||
      release().contract.runs === 'tooNew');
  const newer = () => release().contract.runs === 'tooNew';
  const askAgent = () => {
    const words = { appId: id, version: untracked(release).version };
    const prompt = untracked(newer)
      ? t('web.deployments.agentRestore.promptNewerPlatform', words)
      : t('web.deployments.agentRestore.promptUpdate', words);
    ctx.openHere(
      `/agent?appId=${encodeURIComponent(id)}&prompt=${encodeURIComponent(prompt)}`,
    );
  };
  const actions = () => (
    <If
      when={byAgent()}
      else={
        <View class="shrink-0 flex-row gap-1.5">
          <If when={release().canRestore || release().blocked}>
            <SmallButton
              icon={IconRestore}
              label={t('web.deployments.restore')}
              name={`${t('web.deployments.restore')} v${release().version}`}
              disabled={!release().canRestore || busy() !== null}
              onPress={props.onRestore}
            />
          </If>
          <If when={props.rebuildable}>
            {(commit) => (
              <Tooltip
                label={
                  props.offline
                    ? t('web.deployments.redeployBuilderOffline')
                    : t('web.deployments.redeployTooltip')
                }
              >
                <SmallButton
                  icon={IconRefresh}
                  label={t('web.deployments.redeploy')}
                  name={`${t('web.deployments.redeploy')} v${release().version}`}
                  disabled={props.offline || busy() !== null}
                  onPress={() => props.onRebuild(untracked(commit))}
                />
              </Tooltip>
            )}
          </If>
        </View>
      }
    >
      <Tooltip
        label={
          newer()
            ? t('web.deployments.agentRestore.newerPlatform')
            : t('web.deployments.agentRestore.belowMinimum')
        }
      >
        <SmallButton
          icon={IconRobot}
          label={t('web.deployments.useAgent')}
          name={`${t('web.deployments.useAgent')} v${release().version}`}
          onPress={askAgent}
        />
      </Tooltip>
    </If>
  );
  const dot = () => (
    <Words size="xs" tone="muted">
      ·
    </Words>
  );
  return (
    <View
      class={`gap-1.5 ${release().isCurrent ? '-mx-2.5 -mt-2 rounded-(--radius-md) bg-primary-tint px-2.5 py-2' : ''}`}
    >
      <View class="flex-row items-start justify-between gap-3">
        <View class="min-h-6 min-w-0 shrink flex-row flex-wrap items-center gap-x-2 gap-y-1">
          <Words strong>{`v${release().version}`}</Words>
          <If when={release().isCurrent}>
            <Badge tone="accent" label={t('web.deployments.live')} />
          </If>
          <If when={release().contract.runs !== 'latest'}>
            <Badge
              tone="warning"
              label={t('web.deployments.compatibilityBadge', {
                version: release().contract.version,
              })}
            />
          </If>
          <If when={release().status !== 'deployed'}>
            <Words size="xs" tone="muted">
              {release().status === 'failed'
                ? t('web.deployments.status.failed')
                : t('web.deployments.status.building')}
            </Words>
          </If>
          {dot()}
          <When at={release().createdAt} />
        </View>
        {actions()}
      </View>
      <If when={release().blocked}>
        {(blocked) => (
          <Words size="xs" tone="muted">
            {blockedText(blocked())}
          </Words>
        )}
      </If>
      <View class="flex-row flex-wrap items-center gap-x-2.5 gap-y-1">
        <If when={release().tag}>
          {(tag) => <Fact icon={IconTag} text={tag()} mono />}
        </If>
        <If when={release().tag && release().commit}>{dot()}</If>
        <If when={release().commit}>
          {(commit) => (
            <Fact
              icon={IconGitCommit}
              text={commit().slice(0, 7)}
              mono
              hint={t('web.deployments.copyCommit')}
              onPress={copy ? () => copy(untracked(commit)) : undefined}
            />
          )}
        </If>
        <If when={release().status === 'deployed'}>
          <If when={release().tag ?? release().commit}>{dot()}</If>
          <If
            when={release().hasFiles}
            else={
              <Fact
                icon={IconFileZip}
                text={t('web.deployments.artifactPruned')}
              />
            }
          >
            <Fact
              icon={IconFileZip}
              text={t('web.deployments.artifact')}
              end={IconDownload}
              hint={t('web.deployments.downloadArtifact')}
              onPress={download ? save : undefined}
            />
          </If>
        </If>
      </View>
      <If when={release().message}>{(text) => <Words>{text()}</Words>}</If>
      <If when={release().error !== null || release().hasLog}>
        <Unfold
          label={
            release().status === 'failed'
              ? t('web.deployments.errorLog')
              : t('web.deployments.buildLog.title')
          }
          open={untracked(() => props.item) === untracked(release).id}
        >
          {() => (
            <View class="gap-1.5">
              <If when={release().error}>
                {(error) => <Code text={error()} />}
              </If>
              <If when={release().hasLog}>
                <StoredLog {...props} releaseId={untracked(release).id} />
              </If>
            </View>
          )}
        </Unfold>
      </If>
    </View>
  );
}

function StoredLog(props: SectionProps & { releaseId: string }) {
  const { ctx } = props;
  const { id } = untracked(props.app);
  const log = createRead(ctx, async (stop) => ({
    text: await releaseRequests(ctx.instance, id).log(
      untracked(() => props.releaseId),
      stop,
    ),
  }));
  return (
    <If
      when={log.value()}
      else={
        <If when={log.failed()} else={<Skeleton lines={2} />}>
          <Words size="xs" tone="danger">
            {t('web.deployments.buildLog.loadFailed')}
          </Words>
        </If>
      }
    >
      {(shown) => (
        <LogText
          ctx={ctx}
          label={t('web.deployments.buildLog.title')}
          text={shown().text ?? ''}
          empty={t('web.deployments.buildLog.empty')}
        />
      )}
    </If>
  );
}
