/** Settings, Agent Runner: whether Agent runs can be carried, by which
 * Runners, and the runs they carry now. */
import { t } from 'nsh/i18n';
import {
  Badge,
  Grid,
  List,
  ListItem,
  Row,
  Section,
  Stat,
  Text,
} from '@hatch/ui';
import type { BadgeProps } from '@hatch/ui';
import type { ActiveRun, RunnerStatus } from '../core/status';
import type { Ctx } from './context';
import { RunnerCard } from './desk/StatusPages';
import { agoText } from './context';
import { OnDesk } from './OnDesk';
import { createRead } from './read';
import { ReadPage } from './ReadPage';

/** Runners come and go without an event: as often as the web's page. */
const READ_AGAIN_MS = 5000;

const stateBadge = (state: RunnerStatus['state']): BadgeProps => {
  switch (state) {
    case 'connected':
      return { label: t('runner.connected'), tone: 'success', dot: true };
    case 'offline':
      return { label: t('runner.offline'), tone: 'danger', dot: true };
    case 'attention':
      return { label: t('runner.attention'), tone: 'warning', dot: true };
  }
};

/** Who carries a run, how long, and what is wrong with it, if anything. */
const runLine = (run: ActiveRun): string =>
  [
    run.runnerId === null
      ? t('runner.dispatching')
      : run.runnerConnected
        ? run.runnerId
        : t('runner.runnerOffline', { id: run.runnerId }),
    t('runner.startedAgo', { when: agoText(run.startedAt) }),
    run.lease === 'expired'
      ? t('runner.leaseExpired')
      : run.lease === 'missing'
        ? t('runner.leaseMissing')
        : null,
  ]
    .filter((part) => part !== null)
    .join(' · ');

const runBadge = (run: ActiveRun): BadgeProps =>
  run.lease !== 'live'
    ? { label: t('runner.attention'), tone: 'danger', dot: true }
    : run.status === 'blocked'
      ? { label: t('runner.blocked'), tone: 'warning', dot: true }
      : { label: t('runner.running'), tone: 'success', dot: true };

export function AgentRunner(props: {
  ctx: Ctx;
  openChat: (chatId: string) => void;
}) {
  const { ctx } = props;
  const read = createRead(ctx, (stop) => ctx.instance.runnerStatus(stop), {
    every: () => READ_AGAIN_MS,
  });
  const seconds = (ms: number) => String(Math.round(ms / 1000));
  return (
    <ReadPage
      title={t('runner.title')}
      description={t('runner.description')}
      read={read}
      failedTitle={t('runner.loadFailed')}
    >
      {(status) => (
        <OnDesk
          desk={() => (
            <RunnerCard
              status={status}
              stale={read.failed() !== null}
              refresh={read.refresh}
              openChat={props.openChat}
            />
          )}
          else={() => (
            <>
              <Row gap="sm" align="center">
                <Badge {...stateBadge(status().state)} />
                <Text size="sm" tone="muted">
                  {t('runner.updated', { when: agoText(status().readAt) })}
                </Text>
              </Row>
              <Grid columns={4} compactColumns={2} gap="md">
                <Stat
                  label={t('runner.runners')}
                  value={String(status().runners.length)}
                />
                <Stat
                  label={t('runner.activeRuns')}
                  value={String(status().runs.length)}
                />
                <Stat
                  label={t('runner.blockedRuns')}
                  value={String(status().blockedRuns)}
                />
                <Stat
                  label={t('runner.staleLeases')}
                  value={String(status().staleLeases)}
                />
              </Grid>
              <Section
                title={t('runner.runners')}
                description={
                  status().runners.length > 0
                    ? t('runner.timing', {
                        heartbeat: seconds(status().heartbeatMs),
                        lease: seconds(status().leaseMs),
                      })
                    : undefined
                }
              >
                <List
                  items={status().runners}
                  getKey={(runner) => runner.id}
                  empty={t('runner.runnersEmpty')}
                  renderItem={(runner) => (
                    <ListItem
                      title={runner().id}
                      description={[
                        t('runner.seen', {
                          when: agoText(runner().lastSeenAt),
                        }),
                        t('runner.connectedAgo', {
                          when: agoText(runner().connectedAt),
                        }),
                        t('runner.protocol', { version: runner().protocol }),
                      ].join(' · ')}
                      wrap
                      value={
                        runner().activeRuns === 1
                          ? t('runner.runs.one')
                          : t('runner.runs.other', {
                              count: runner().activeRuns,
                            })
                      }
                    />
                  )}
                />
              </Section>
              <Section title={t('runner.activeRuns')}>
                <List
                  items={status().runs}
                  getKey={(run) => run.id}
                  empty={t('runner.runsEmpty')}
                  renderItem={(run) => (
                    <ListItem
                      title={run().chatTitle || t('runner.untitledChat')}
                      description={runLine(run())}
                      wrap
                      badge={runBadge(run())}
                      onPress={() => props.openChat(run().chatId)}
                    />
                  )}
                />
              </Section>
            </>
          )}
        />
      )}
    </ReadPage>
  );
}
