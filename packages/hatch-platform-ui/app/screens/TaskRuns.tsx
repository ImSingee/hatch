/** Every run of an App's tasks, newest first, or those of one task. */
import { View, cleanup, signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  EmptyState,
  IconAlertTriangle,
  IconHistory,
  If,
  List,
  Page,
  Select,
} from '@hatch/ui';
import { isActiveRun } from '../core/tasks';
import { errorText } from './context';
import { createPaged } from './paged';
import { whileShown } from './read';
import { RetryNote } from './RetryNote';
import {
  RunRow,
  appIdOf,
  readAgainIn,
  readTasksOf,
  showsTasksAt,
  titleIn,
} from './task-parts';
import type { TaskPageProps } from './task-parts';

/** Runs per page. */
const PAGE = 50;

export function TaskRuns(props: TaskPageProps & { task?: string }) {
  const { ctx } = props;
  const task = signal<string | null>(props.task ?? null);
  const appId = appIdOf(ctx, props.app);
  const runs = createPaged(
    async (page, stop) =>
      ctx.instance.taskRuns(
        await appId(stop),
        { task: untracked(task) ?? undefined, ...page },
        stop,
      ),
    PAGE,
  );
  cleanup(runs.dispose);
  whileShown(ctx, runs.reload, () =>
    readAgainIn(runs.items().some(isActiveRun)),
  );
  /** What the App is called, and its tasks for the filter. */
  const of = readTasksOf(ctx, props.app, false);
  const app = () => of.value()?.app ?? null;
  showsTasksAt(
    props,
    () => app()?.slug,
    () => {
      const chosen = task();
      return { name: 'runs', ...(chosen === null ? {} : { task: chosen }) };
    },
  );
  const options = () => {
    const known = of.value()?.tasks.tasks ?? [];
    const chosen = task();
    return [
      ...known.map(({ name, title }) => ({ value: name, label: title })),
      // One the App has no more keeps its runs.
      ...(chosen !== null && !known.some(({ name }) => name === chosen)
        ? [{ value: chosen, label: chosen }]
        : []),
    ];
  };
  const choose = (chosen: string | null) => {
    if (chosen === untracked(task)) return;
    task.set(chosen);
    runs.restart();
  };
  const nothing = () => !runs.loading() && runs.items().length === 0;
  return (
    <Page
      title={app() ? t('tasks.runsOf', { app: app()!.name }) : t('tasks.runs')}
      width="narrow"
      onRefresh={async () => {
        await Promise.all([runs.reload(), of.follow()]);
      }}
    >
      <View class="self-stretch">
        <Select
          label={t('tasks.filter')}
          placeholder={t('tasks.anyTask')}
          options={options()}
          value={task()}
          onChange={choose}
          clearable
        />
      </View>
      <If when={runs.items().length > 0 ? runs.failed() : null}>
        {(error) => (
          <RetryNote
            title={t('tasks.runsFailed')}
            description={errorText(error())}
            onRetry={() => void runs.reload()}
          />
        )}
      </If>
      <If
        when={!nothing()}
        else={
          runs.failed() ? (
            <EmptyState
              icon={IconAlertTriangle}
              title={t('tasks.runsFailed')}
              description={errorText(runs.failed())}
              action={{
                label: t('app.retry'),
                onPress: () => void runs.reload(),
              }}
            />
          ) : (
            <EmptyState
              icon={IconHistory}
              title={
                task() === null ? t('tasks.noRuns') : t('tasks.noRunsOfTask')
              }
              action={{
                label: t('tasks.allTasks'),
                onPress: () => props.open({ name: 'tasks' }),
              }}
            />
          )
        }
      >
        <List
          items={runs.items()}
          getKey={(run) => run.id}
          loading={runs.loading()}
          loadingMore={runs.loadingMore()}
          onEndReached={runs.reachedEnd}
          renderItem={(run) => (
            <RunRow
              run={run()}
              title={titleIn(of.value(), run().task)}
              onPress={() => props.open({ name: 'run', runId: run().id })}
            />
          )}
        />
        <If when={runs.moreFailed()}>
          {(error) => (
            <RetryNote
              title={t('app.loadMoreFailed')}
              description={errorText(error())}
              onRetry={() => void runs.loadMore()}
            />
          )}
        </If>
      </If>
    </Page>
  );
}
