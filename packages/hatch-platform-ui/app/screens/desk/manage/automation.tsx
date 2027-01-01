/** When an App runs by itself and how others start it: its schedules, its
 * tasks and its webhook, as sections of its page. */
import { View, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Badge,
  IconButton,
  IconClock,
  IconCopy,
  IconHistory,
  IconListCheck,
  IconPlayerPlay,
  If,
  Skeleton,
  Toast,
} from '@hatch/ui';
import { IconWebhook } from '../icons';
import { appPartRequests } from '../../../core/app-parts';
import type { ScheduledJob } from '../../../core/app-parts';
import { mayBeDone } from '../../../core/errors';
import { runDuration } from '../../../core/tasks';
import type { AppTask } from '../../../core/tasks';
import { relativeTime } from '../../context';
import { MoreButton, createPages } from '../../pages';
import { createRead } from '../../read';
import { readAgainIn } from '../../task-parts';
import { createRowWork } from '../../work';
import { SmallButton } from '../kit';
import {
  Code,
  PartHeading,
  Rich,
  Table,
  TextLink,
  When,
  Words,
  copierOf,
} from '../parts';
import { RunStatusBadge } from '../run-status';
import { runs as runsHere } from './shared';
import type { SectionProps } from './shared';

/** No event says that a job ran. */
const FOLLOW_MS = 15_000;

export function SchedulesSection(
  props: SectionProps & { jobs: () => readonly ScheduledJob[] },
) {
  const { ctx, app } = props;
  const { id } = untracked(app);
  const requests = appPartRequests(ctx.instance, id);
  const history = createPages(ctx, requests.runs, { every: FOLLOW_MS });
  props.managed.also(() => void history.read.follow());
  const working = createRowWork();
  const run = (job: string) =>
    working.run(job, t('appJobs.runFailed', { job }), async () => {
      try {
        const { ok, status, detail } = await requests.runJob(job);
        if (ok)
          Toast.success(
            t('web.ops.cron.toast.ran', { name: job, status: status ?? '' }),
          );
        else if (status === null)
          Toast.error(t('appJobs.runFailed', { job }), detail ?? undefined);
        else
          Toast.error(t('web.ops.cron.toast.returned', { name: job, status }));
      } catch (error) {
        if (!mayBeDone(error)) throw error;
        Toast.show({
          title: t('appJobs.unsure', { job }),
          description: t('appJobs.unsureDescription'),
          tone: 'warning',
          duration: 12,
        });
      } finally {
        void history.read.follow();
      }
    });
  const rpc = (job: ScheduledJob) => !job.target.startsWith('/');
  return (
    <>
      <PartHeading icon={IconClock} title={t('web.ops.cron.title')} />
      <If
        when={props.jobs().length > 0}
        else={
          <Words size="xs" tone="muted">
            {t('web.ops.cron.empty')}
          </Words>
        }
      >
        <Table
          label={t('web.ops.cron.title')}
          rows={props.jobs()}
          rowKey={(job) => job.name}
          columns={[
            { key: 'name' },
            { key: 'schedule' },
            { key: 'target', grow: 2 },
            { key: 'run', width: 110, end: true },
          ]}
          minWidth={520}
          cell={(job, column) =>
            column === 'name' ? (
              <Words strong cut>
                {job().name}
              </Words>
            ) : column === 'schedule' ? (
              <Words size="xs" tone="muted" mono cut>
                {job().schedule}
              </Words>
            ) : column === 'target' ? (
              <View class="min-w-0 flex-row items-center gap-1.5">
                <Badge
                  tone={rpc(job()) ? 'info' : 'neutral'}
                  label={
                    rpc(job())
                      ? t('web.ops.cron.target.rpc')
                      : t('web.ops.cron.target.path')
                  }
                />
                <Words size="xs" tone="muted" mono cut>
                  {job().target +
                    (job().nextRun
                      ? ` · ${t('web.ops.cron.next', { when: relativeTime(job().nextRun ?? '') })}`
                      : '')}
                </Words>
              </View>
            ) : (
              <SmallButton
                icon={IconPlayerPlay}
                label={t('web.ops.cron.runNow')}
                name={`${t('web.ops.cron.runNow')} ${job().name}`}
                disabled={working.busy(job().name) || !runsHere(app())}
                onPress={() => void run(untracked(job).name)}
              />
            )
          }
        />
      </If>
      <PartHeading
        icon={IconHistory}
        title={t('web.ops.cron.history')}
        meta={
          <If when={history.read.value()?.items.length}>
            {(many) => (
              <Words size="xs" tone="muted">
                {`${many()}`}
              </Words>
            )}
          </If>
        }
      />
      <If when={history.read.value()} else={<Skeleton lines={2} />}>
        {(shown) => (
          <If
            when={shown().items.length > 0}
            else={
              <Words size="xs" tone="muted">
                {t('web.ops.cron.historyEmpty')}
              </Words>
            }
          >
            <Table
              label={t('web.ops.cron.history')}
              headed
              rows={shown().items}
              rowKey={(one) => one.id}
              columns={[
                { key: 'job', title: t('web.ops.cron.column.job') },
                {
                  key: 'trigger',
                  title: t('web.executions.column.trigger'),
                  width: 90,
                },
                {
                  key: 'status',
                  title: t('web.executions.column.status'),
                  width: 90,
                },
                {
                  key: 'duration',
                  title: t('web.executions.column.duration'),
                  width: 70,
                },
                {
                  key: 'when',
                  title: t('web.ops.cron.column.when'),
                  width: 110,
                },
              ]}
              minWidth={520}
              cell={(one, column) =>
                column === 'job' ? (
                  <Words strong cut>
                    {one().job}
                  </Words>
                ) : column === 'trigger' ? (
                  <Badge
                    label={
                      one().manual
                        ? t('web.ops.cron.trigger.manual')
                        : t('web.ops.cron.trigger.scheduled')
                    }
                  />
                ) : column === 'status' ? (
                  <Badge
                    tone={one().ok ? 'success' : 'danger'}
                    label={`${one().ok ? t('web.ops.cron.result.ok') : t('web.ops.cron.result.fail')}${one().status === null ? '' : ` ${one().status}`}`}
                  />
                ) : column === 'duration' ? (
                  <Words size="xs" tone="muted">
                    {one().durationMs === null
                      ? '—'
                      : runDuration(one().durationMs ?? 0)}
                  </Words>
                ) : (
                  <When at={one().createdAt} />
                )
              }
            />
            <MoreButton pages={history} label={t('appJobs.older')} />
          </If>
        )}
      </If>
    </>
  );
}

const startedBy = (task: AppTask) =>
  [
    t('web.ops.tasks.trigger.manual'),
    ...task.schedules.map(({ schedule }) => schedule),
    ...(task.webhookPath === null ? [] : [t('web.ops.tasks.trigger.webhook')]),
  ].join(' · ');

export function TasksSection(
  props: SectionProps & { onTasks: () => void; onTask: (task: string) => void },
) {
  const { ctx } = props;
  const { id } = untracked(props.app);
  const read = createRead(ctx, (stop) => ctx.instance.appTasks(id, stop), {
    every: (now) => readAgainIn(now !== null && now.queued + now.running > 0),
  });
  return (
    <>
      <PartHeading
        icon={IconListCheck}
        title={t('web.tasks.section.tasks')}
        meta={
          <If when={read.value()}>
            {(tasks) => (
              <Words size="xs" tone="muted">
                {t('web.ops.tasks.meta', {
                  running: tasks().running,
                  queued: tasks().queued,
                  concurrency: tasks().concurrency,
                })}
              </Words>
            )}
          </If>
        }
        action={
          <SmallButton
            icon={IconPlayerPlay}
            label={t('web.ops.tasks.open')}
            name={t('web.ops.tasks.open')}
            onPress={() => props.onTasks()}
          />
        }
      />
      <If when={read.value()} else={<Skeleton lines={2} />}>
        {(tasks) => (
          <Table
            label={t('web.tasks.section.tasks')}
            rows={tasks().tasks}
            rowKey={(task) => task.name}
            columns={[{ key: 'name' }, { key: 'by' }, { key: 'latest' }]}
            cell={(task, column) =>
              column === 'name' ? (
                <TextLink
                  label={task().title}
                  onPress={() => props.onTask(untracked(task).name)}
                />
              ) : column === 'by' ? (
                <Words size="xs" tone="muted">
                  {startedBy(task())}
                </Words>
              ) : (
                <If
                  when={task().latestRun}
                  else={
                    <Words size="xs" tone="muted">
                      {t('web.tasks.neverRun')}
                    </Words>
                  }
                >
                  {(latest) => (
                    <View class="flex-row items-center gap-1.5">
                      <RunStatusBadge status={latest().status} />
                      <When at={latest().createdAt} />
                    </View>
                  )}
                </If>
              )
            }
          />
        )}
      </If>
    </>
  );
}

/** How often the secret is read: no event says that it was replaced. */
const SECRET_MS = 15_000;

/** Where a webhook of the App is called, with its secret where the platform
 * checks one; `null` while that is not read. */
export function createWebhookPath(
  ctx: SectionProps['ctx'],
  id: string,
  webhook: () => { path: string; checked: boolean } | null,
) {
  const checked = () => webhook()?.checked === true;
  const read = createRead(
    ctx,
    async (stop) => ({
      secret: untracked(checked)
        ? await ctx.instance.webhookSecret(id, stop)
        : null,
    }),
    { every: () => (checked() ? SECRET_MS : Infinity) },
  );
  return {
    path: () => {
      const { path } = webhook() ?? { path: '' };
      return checked()
        ? `${path}?secret=${encodeURIComponent(read.value()?.secret ?? '')}`
        : path;
    },
    ready: () => !checked() || Boolean(read.value()?.secret),
  };
}

export function WebhookSection(
  props: SectionProps & { webhook: () => { path: string; checked: boolean } },
) {
  const { ctx, webhook } = props;
  const { id } = untracked(props.app);
  const { path, ready } = createWebhookPath(ctx, id, webhook);
  const copy = copierOf(ctx, () => t('web.ops.webhook.copied'));
  return (
    <>
      <PartHeading
        icon={IconWebhook}
        title={t('web.ops.webhook.title')}
        meta={
          <Badge
            tone={webhook().checked ? 'success' : 'neutral'}
            label={
              webhook().checked
                ? t('web.ops.webhook.platformAuth')
                : t('web.ops.webhook.noPlatformAuth')
            }
          />
        }
      />
      <View class="flex-row items-center gap-2">
        <View class="min-w-0 flex-1">
          <Code text={path()} />
        </View>
        {copy ? (
          <IconButton
            size="sm"
            icon={IconCopy}
            label={t('web.ops.webhook.copyLabel')}
            disabled={!ready()}
            onPress={() => copy(ctx.instance.origin + untracked(path))}
          />
        ) : null}
      </View>
      <Rich
        size="xs"
        tone="muted"
        text={
          webhook().checked
            ? t('web.ops.webhook.platformNote')
            : t('web.ops.webhook.passthroughNote')
        }
      />
    </>
  );
}
