/** Every run of an App's tasks, newest first, or those of one task. */
import { View, signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import { Page, Select } from '@hatch/ui';
import { RunPages, createRunPages } from './run-pages';
import {
  RunRow,
  appIdOf,
  readTasksOf,
  showsTasksAt,
  titleIn,
} from './task-parts';
import type { TaskPageProps } from './task-parts';

export function TaskRuns(props: TaskPageProps & { task?: string }) {
  const { ctx } = props;
  const task = signal<string | null>(props.task ?? null);
  const appId = appIdOf(ctx, props.app);
  const runs = createRunPages(ctx, async (page, stop) =>
    ctx.instance.taskRuns(
      await appId(stop),
      { task: untracked(task) ?? undefined, ...page },
      stop,
    ),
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
      <RunPages
        runs={runs}
        empty={{
          title: task() === null ? t('tasks.noRuns') : t('tasks.noRunsOfTask'),
          action: {
            label: t('tasks.allTasks'),
            onPress: () => props.open({ name: 'tasks' }),
          },
        }}
      >
        {(run) => (
          <RunRow
            run={run()}
            title={titleIn(of.value(), run().task)}
            onPress={() => props.open({ name: 'run', runId: run().id })}
          />
        )}
      </RunPages>
    </Page>
  );
}
