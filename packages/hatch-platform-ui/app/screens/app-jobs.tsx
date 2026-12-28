/** An App's scheduled jobs: when each runs next, running one now, and how the
 * runs so far went. */
import { t } from 'nsh/i18n';
import {
  Button,
  EmptyState,
  IconClock,
  If,
  List,
  ListItem,
  Stack,
  Text,
  Toast,
} from '@hatch/ui';
import { manageRequests } from '../core/app-manage';
import type { AppManage } from '../core/app-manage';
import { appPartRequests } from '../core/app-parts';
import { mayBeDone } from '../core/errors';
import type { JobRun, ScheduledJob } from '../core/app-parts';
import { CompatibilityNote } from './CompatibilityNote';
import { exactTime } from './context';
import type { Ctx } from './context';
import { MoreButton, createPages } from './pages';
import { numberText } from './provider-parts';
import { createRead } from './read';
import { ReadPage } from './ReadPage';
import { ReadPart } from './ReadPart';
import { createRowWork } from './work';

/** No event says that a job ran. */
const FOLLOW_MS = 15_000;

function runText(run: JobRun) {
  const { manual, ok, status, durationMs, createdAt, detail } = run;
  return [
    exactTime(createdAt),
    manual ? t('appJobs.manual') : t('appJobs.scheduled'),
    status === null ? null : t('appJobs.status', { status: String(status) }),
    durationMs === null
      ? null
      : t('appJobs.duration', { ms: numberText(durationMs) }),
    // What a run that went well answered says nothing.
    ok ? null : detail,
  ]
    .filter((part) => part)
    .join(' · ');
}

const jobText = ({ schedule, target, nextRun }: ScheduledJob) =>
  [
    schedule,
    target,
    nextRun === null ? null : t('appJobs.next', { time: exactTime(nextRun) }),
  ]
    .filter((part) => part)
    .join(' · ');

/** The instance names no jobs of an App that is not deployed. */
function noJobs({ status, parts }: AppManage): string {
  if (parts.jobs === null || status === 'deployed') return t('appJobs.none');
  return status === 'archived'
    ? t('appJobs.archived')
    : t('appJobs.notDeployed');
}

const supported = ({ compatibility }: AppManage) =>
  compatibility?.supported !== false;

export function AppJobs(props: { ctx: Ctx; appId: string }) {
  const { ctx, appId } = props;
  const requests = appPartRequests(ctx.instance, appId);
  const app = createRead(
    ctx,
    (stop) => manageRequests(ctx.instance).read(appId, stop),
    { every: () => FOLLOW_MS },
  );
  const runs = createPages(ctx, requests.runs, { every: FOLLOW_MS });
  const running = createRowWork();
  const run = (job: string) =>
    running.run(job, t('appJobs.runFailed', { job }), async () => {
      try {
        const { ok, status, detail } = await requests.runJob(job);
        if (ok) Toast.success(t('appJobs.ran', { job }));
        else
          Toast.error(
            t('appJobs.runFailed', { job }),
            detail ??
              (status === null
                ? undefined
                : t('appJobs.status', { status: String(status) })),
          );
      } catch (error) {
        if (!mayBeDone(error)) throw error;
        Toast.show({
          title: t('appJobs.unsure', { job }),
          description: t('appJobs.unsureDescription'),
          tone: 'warning',
          duration: 12,
        });
      } finally {
        void runs.read.follow();
        void app.follow();
      }
    });
  return (
    <ReadPage
      title={t('appJobs.title')}
      description={t('appJobs.description')}
      read={{
        ...app,
        async refresh() {
          void runs.read.follow();
          await app.refresh();
        },
      }}
      failedTitle={t('appJobs.loadFailed')}
    >
      {(current) => (
        <>
          <If when={supported(current()) ? null : current().compatibility}>
            {(compatibility) => (
              <CompatibilityNote
                of={compatibility}
                onAgent={() =>
                  ctx.openHere(`/agent?appId=${encodeURIComponent(appId)}`)
                }
              />
            )}
          </If>
          <If
            when={current().parts.jobs?.length}
            else={<EmptyState icon={IconClock} title={noJobs(current())} />}
          >
            <List
              items={current().parts.jobs ?? []}
              getKey={(job) => job.name}
              renderItem={(job) => (
                <ListItem
                  title={job().name}
                  description={jobText(job())}
                  wrap
                  control={
                    <Button
                      size="sm"
                      label={
                        running.busy(job().name)
                          ? t('appJobs.running')
                          : t('appJobs.run')
                      }
                      disabled={
                        running.busy(job().name) || !supported(current())
                      }
                      onPress={() => void run(job().name)}
                    />
                  }
                />
              )}
            />
          </If>
          <ReadPart
            title={t('appJobs.history')}
            read={runs.read}
            failedTitle={t('appJobs.historyFailed')}
          >
            {(shown) => (
              <Stack gap="md" align="stretch">
                <If
                  when={shown().items.length > 0}
                  else={<Text tone="muted">{t('appJobs.noRuns')}</Text>}
                >
                  <List
                    items={shown().items}
                    getKey={(one) => one.id}
                    renderItem={(one) => (
                      <ListItem
                        title={one().job}
                        description={runText(one())}
                        wrap
                        badge={
                          one().ok
                            ? { label: t('appJobs.ok'), tone: 'success' }
                            : { label: t('appJobs.failed'), tone: 'danger' }
                        }
                      />
                    )}
                  />
                </If>
                <MoreButton pages={runs} label={t('appJobs.older')} />
              </Stack>
            )}
          </ReadPart>
        </>
      )}
    </ReadPage>
  );
}
