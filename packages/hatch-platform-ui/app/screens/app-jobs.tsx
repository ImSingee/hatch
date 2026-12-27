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
import { appPartRequests } from '../core/app-parts';
import type { JobRun, ScheduledJob } from '../core/app-parts';
import { exactTime } from './context';
import type { Ctx } from './context';
import { MoreButton, createPages } from './pages';
import { numberText } from './provider-parts';
import { createRead } from './read';
import { ReadPage } from './ReadPage';
import { ReadPart } from './ReadPart';
import { createRowWork } from './work';

function runText({ manual, status, durationMs, createdAt, detail }: JobRun) {
  return [
    exactTime(createdAt),
    manual ? t('appJobs.manual') : t('appJobs.scheduled'),
    status === null ? null : t('appJobs.status', { status: String(status) }),
    durationMs === null
      ? null
      : t('appJobs.duration', { ms: numberText(durationMs) }),
    detail,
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

export function AppJobs(props: { ctx: Ctx; appId: string }) {
  const { ctx, appId } = props;
  const requests = appPartRequests(ctx.instance, appId);
  const app = createRead(ctx, (stop) =>
    manageRequests(ctx.instance).read(appId, stop),
  );
  const runs = createPages(ctx, requests.runs);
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
          <If
            when={current().parts.jobs?.length}
            else={<EmptyState icon={IconClock} title={t('appJobs.none')} />}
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
                        running.busy(job().name) ||
                        current().status === 'archived'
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
