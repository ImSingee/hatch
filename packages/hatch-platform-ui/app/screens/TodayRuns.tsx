/** What ran today, beside the widgets where the Desk has the room: the runs
 * of the tasks of all Apps. */
import { t } from 'nsh/i18n';
import { Button, EmptyState, IconHistory, If, List, ListItem } from '@hatch/ui';
import { dayOf } from '../core/days';
import type { TasksPage } from '../core/links';
import { isActiveRun } from '../core/tasks';
import { clockTime } from './context';
import type { Ctx } from './context';
import { createRead } from './read';
import { ReadPart } from './ReadPart';
import { appAvatar, runBadge } from './task-parts';

/** Runs asked for, which today's are among, and shown at most. */
const READ = 100;
const SHOWN = 8;

export function TodayRuns(props: {
  ctx: Ctx;
  /** Shows a page about the tasks of the App `slug`. */
  openTasks: (slug: string, page: TasksPage) => void;
  /** Shows the runs of all Apps. */
  openExecutions: () => void;
}) {
  const { ctx } = props;
  const read = createRead(
    ctx,
    async (stop) => {
      const page = await ctx.instance.allTaskRuns({ limit: READ }, stop);
      const now = new Date();
      const runs = page.items.filter(
        (run) => dayOf(new Date(run.createdAt), now).kind === 'today',
      );
      return {
        runs,
        // Older ones of today may be on the next page.
        more:
          page.nextCursor !== null &&
          runs.length > 0 &&
          runs.length === page.items.length,
      };
    },
    // Slower than a page about the runs: the Desk is on screen for long.
    { every: (today) => (today?.runs.some(isActiveRun) ? 5000 : 60_000) },
  );
  const howMany = () => {
    const today = read.value();
    if (!today || today.runs.length === 0) return undefined;
    const count = today.runs.length;
    return today.more
      ? t('desk.today.runsAtLeast', { count })
      : count === 1
        ? t('desk.today.runs.one')
        : t('desk.today.runs.other', { count });
  };
  return (
    <ReadPart
      title={t('desk.today.title')}
      description={howMany()}
      read={read}
      failedTitle={t('tasks.runsFailed')}
      actions={
        <Button
          kind="subtle"
          size="sm"
          label={t('executions.title')}
          onPress={props.openExecutions}
        />
      }
    >
      {(today) => (
        <If
          when={today().runs.length > 0}
          else={
            <EmptyState
              compact
              icon={IconHistory}
              title={t('desk.today.empty')}
            />
          }
        >
          <List
            items={today().runs.slice(0, SHOWN)}
            getKey={(run) => run.id}
            renderItem={(run) => (
              <ListItem
                avatar={appAvatar(run().app)}
                title={run().app.name}
                description={`${run().task} · ${clockTime(run().createdAt)}`}
                badge={runBadge(run().status)}
                onPress={() =>
                  props.openTasks(run().app.slug, {
                    name: 'run',
                    runId: run().id,
                  })
                }
              />
            )}
          />
        </If>
      )}
    </ReadPart>
  );
}
