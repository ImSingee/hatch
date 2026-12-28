/** What the pages about an App's tasks share: the App and its tasks, how a
 * run is written in a row, and the latest runs. */
import { cleanup } from 'nsh';
import { t } from 'nsh/i18n';
import { Button, EmptyState, If, List, ListItem } from '@hatch/ui';
import type { BadgeProps, ListItemProps } from '@hatch/ui';
import type { AppSummary } from '../core/apps';
import { tasksPlace } from '../core/links';
import type { TasksPage } from '../core/links';
import { isActiveRun, platformRunError, runDuration } from '../core/tasks';
import type { AppRun, AppTasks, RunStatus, TaskRun } from '../core/tasks';
import type { DetailsTarget } from './AppDetails';
import type { Ctx } from './context';
import { agoText } from './context';
import { createRead } from './read';
import type { Read } from './read';
import { ReadPart } from './ReadPart';

/** What a page about an App's tasks gets. */
export type TaskPageProps = {
  ctx: Ctx;
  /** The App: by its id, or by its slug from a link. */
  app: DetailsTarget;
  /** Shows another page about them. */
  open: (page: TasksPage) => void;
  /** Shows the App's details. */
  details: () => void;
  /** Starts a chat with the Agent about the App `appId`. */
  askAgent: (appId: string) => void;
};

/** Says where the page is, with the App's address of now (`slug`) once that
 * is known. */
export const showsTasksAt = (
  { ctx, app }: TaskPageProps,
  slug: () => string | undefined,
  page: () => TasksPage,
): void => ctx.showsAt(() => tasksPlace(app.appId, slug() ?? app.slug, page()));

/** Runs start by themselves, and no event says so: as often as the web's
 * pages read them. */
export const readAgainIn = (active: boolean): number =>
  active ? 1500 : 15_000;

/** The App and the tasks it runs now. */
export type TasksOf = { app: AppSummary; tasks: AppTasks };

export function readTasksOf(
  ctx: Ctx,
  target: DetailsTarget,
  poll: boolean,
): Read<TasksOf> {
  return createRead(
    ctx,
    async (stop) => {
      // By its id from here on: a link may name a slug it had before.
      const app = await ctx.instance.app(target.appId, stop);
      return { app, tasks: await ctx.instance.appTasks(app.id, stop) };
    },
    poll
      ? {
          every: (now) =>
            readAgainIn(
              now !== null && now.tasks.queued + now.tasks.running > 0,
            ),
        }
      : {},
  );
}

/** The App's id, asked for once. */
export function appIdOf(
  ctx: Ctx,
  target: DetailsTarget,
): (stop: AbortSignal) => Promise<string> {
  let id: string | null = null;
  return async (stop) => {
    id ??= (await ctx.instance.app(target.appId, stop)).id;
    return id;
  };
}

export function runBadge(status: RunStatus): BadgeProps {
  switch (status) {
    case 'queued':
      return { label: t('tasks.status.queued'), tone: 'neutral', dot: true };
    case 'running':
      return { label: t('tasks.status.running'), tone: 'accent', dot: true };
    case 'succeeded':
      return { label: t('tasks.status.succeeded'), tone: 'success', dot: true };
    case 'failed':
      return { label: t('tasks.status.failed'), tone: 'danger', dot: true };
    case 'canceled':
      return { label: t('tasks.status.canceled'), tone: 'neutral', dot: true };
    default:
      return { label: status, tone: 'neutral', dot: true };
  }
}

export function triggerText(trigger: string): string {
  switch (trigger) {
    case 'manual':
      return t('tasks.trigger.manual');
    case 'cron':
      return t('tasks.trigger.cron');
    case 'webhook':
      return t('tasks.trigger.webhook');
    case 'app':
      return t('tasks.trigger.app');
    default:
      return trigger;
  }
}

/** Why a run or a step failed: the platform's own words in the user's
 * language, the App's as they are. */
export function runErrorText(error: string): string {
  const known = platformRunError(error);
  switch (known?.kind) {
    case 'canceled':
      return t('tasks.error.canceled');
    case 'failed':
      return t('tasks.error.failed');
    case 'restarted':
      return t('tasks.error.restarted');
    case 'interrupted':
      return t('tasks.error.interrupted');
    case 'timedOut':
      return known.minutes === 1
        ? t('tasks.error.timedOut.one')
        : t('tasks.error.timedOut.other', { count: known.minutes });
    default:
      return error;
  }
}

/** When a run started, how, and how it went, after the `task` where the row
 * does not name it. */
const runLine = (run: TaskRun, task?: string): string =>
  [
    task,
    agoText(run.startedAt ?? run.createdAt),
    run.schedule
      ? `${triggerText(run.trigger)}: ${run.schedule}`
      : triggerText(run.trigger),
    run.steps === 0
      ? null
      : run.steps === 1
        ? t('tasks.steps.one')
        : t('tasks.steps.other', { count: run.steps }),
    run.durationMs === null ? null : runDuration(run.durationMs),
  ]
    .filter((part) => part)
    .join(' · ');

/** An App at the start of a row about one of its runs. */
export const appAvatar = (app: AppRun['app']): ListItemProps['avatar'] => ({
  name: app.name,
  shape: 'tile',
  colorKey: app.id,
});

export function RunRow(
  props: { run: TaskRun; onPress: () => void } & (
    | {
        /** What to call it: its task, as people read it. */
        title: string;
      }
    | {
        /** Among the runs of other Apps: the row is called by the App. */
        app: AppRun['app'];
      }
  ),
) {
  const app = () => ('app' in props ? props.app : null);
  return (
    <ListItem
      avatar={app() ? appAvatar(app()!) : undefined}
      title={'title' in props ? props.title : props.app.name}
      description={runLine(props.run, app() ? props.run.task : undefined)}
      wrap
      badge={runBadge(props.run.status)}
      onPress={props.onPress}
    />
  );
}

/** Runs shown on a page about something else. */
const RECENT = 5;

/** The latest runs of the App, or of one `task` of it. */
export function RecentRuns(props: {
  ctx: Ctx;
  app: DetailsTarget;
  task?: string;
  /** A task's name as people read it. */
  titleOf: (task: string) => string;
  open: (page: TasksPage) => void;
  /** Calls the listener when the page started a run; answers how to stop. */
  onStarted?: (listener: () => void) => () => void;
}) {
  const { ctx, task } = props;
  const appId = appIdOf(ctx, props.app);
  const read = createRead(
    ctx,
    async (stop) =>
      (
        await ctx.instance.taskRuns(
          await appId(stop),
          { task, limit: RECENT },
          stop,
        )
      ).items,
    { every: (runs) => readAgainIn(runs?.some(isActiveRun) ?? false) },
  );
  if (props.onStarted) cleanup(props.onStarted(() => void read.follow()));
  const none = () => read.value()?.length === 0;
  return (
    <ReadPart
      title={t('tasks.recent')}
      read={read}
      failedTitle={t('tasks.runsFailed')}
      actions={
        <If when={(read.value()?.length ?? 0) > 0}>
          <Button
            kind="subtle"
            size="sm"
            label={t('tasks.allRuns')}
            onPress={() =>
              props.open({ name: 'runs', ...(task ? { task } : {}) })
            }
          />
        </If>
      }
    >
      {(runs) => (
        <If
          when={!none()}
          else={
            <EmptyState
              compact
              title={task ? t('tasks.noRunsOfTask') : t('tasks.noRuns')}
            />
          }
        >
          <List
            items={runs()}
            getKey={(run) => run.id}
            renderItem={(run) => (
              <RunRow
                run={run()}
                title={props.titleOf(run().task)}
                onPress={() => props.open({ name: 'run', runId: run().id })}
              />
            )}
          />
        </If>
      )}
    </ReadPart>
  );
}

/** What to call the task `name`, once the App's tasks are known. */
export const titleIn = (of: TasksOf | null, name: string): string =>
  of?.tasks.tasks.find((task) => task.name === name)?.title ?? name;

/** Why the App runs no tasks now, and what helps. */
export function NoTasks(props: {
  app: AppSummary;
  details: () => void;
  askAgent: (appId: string) => void;
}) {
  const ask = {
    label: t('tasks.editWithAgent'),
    onPress: () => props.askAgent(props.app.id),
  };
  const words = () => {
    const { app } = props;
    if (app.status === 'archived')
      return {
        title: t('tasks.none.archivedTitle'),
        description: t('tasks.none.archived'),
        action: { label: t('apps.details'), onPress: props.details },
      };
    if (app.unsupported === 'newer')
      return {
        title: t('tasks.none.newerTitle'),
        description: t('tasks.none.newer'),
      };
    if (app.unsupported === 'older')
      return {
        title: t('tasks.none.olderTitle'),
        description: t('tasks.none.older'),
        action: ask,
      };
    if (!app.live)
      return {
        title: t('tasks.none.notDeployedTitle'),
        description: t('tasks.none.notDeployed'),
        action: ask,
      };
    return {
      title: t('tasks.none.noTasksTitle'),
      description: t('tasks.none.noTasks'),
      action: ask,
    };
  };
  return <EmptyState {...words()} />;
}
