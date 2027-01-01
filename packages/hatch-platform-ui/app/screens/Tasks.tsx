/**
 * The pages about an App's tasks: what it can run, one task with its input,
 * the runs, and one run. A screen of its own, which a browser loads when the
 * first of them shows (`lazy-screens.tsx`).
 */
import { t } from 'nsh/i18n';
import {
  Button,
  IconListCheck,
  IconSettings,
  IconSparkles,
  If,
  List,
  ListItem,
  Row,
  Section,
} from '@hatch/ui';
import type { TasksPage } from '../core/links';
import type { AppTask } from '../core/tasks';
import { agoText } from './context';
import { TasksWindow } from './desk/TasksWindow';
import { OnDesk } from './OnDesk';
import { ReadPage } from './ReadPage';
import { TaskPage } from './TaskPage';
import { TaskRunPage } from './TaskRunPage';
import { TaskRuns } from './TaskRuns';
import {
  NoTasks,
  RecentRuns,
  readTasksOf,
  runBadge,
  showsTasksAt,
  titleIn,
  triggerText,
} from './task-parts';
import type { TaskPageProps } from './task-parts';

export function Tasks(props: TaskPageProps & { page: TasksPage }) {
  return (
    <OnDesk
      desk={() => <TasksWindow {...props} />}
      else={() => pageOf(props)}
    />
  );
}

function pageOf(props: TaskPageProps & { page: TasksPage }) {
  const { page, ...rest } = props;
  switch (page.name) {
    case 'tasks':
      return <TaskList {...rest} />;
    case 'task':
      return <TaskPage {...rest} task={page.task} />;
    case 'runs':
      return <TaskRuns {...rest} task={page.task} />;
    case 'run':
      return <TaskRunPage {...rest} runId={page.runId} />;
  }
}

/** What starts the task. */
const triggers = (task: AppTask): string =>
  [
    triggerText('manual'),
    task.schedules.length === 0
      ? null
      : task.schedules.length === 1
        ? task.schedules[0].schedule
        : t('tasks.schedules', { count: task.schedules.length }),
    task.webhookPath === null ? null : triggerText('webhook'),
  ]
    .filter((part) => part)
    .join(' · ');

/** What it does now, else when it last ran. */
const activity = (task: AppTask): string =>
  task.running + task.queued > 0
    ? t('tasks.activity', { running: task.running, queued: task.queued })
    : task.latestRun
      ? t('tasks.lastRun', { when: agoText(task.latestRun.createdAt) })
      : t('tasks.neverRun');

function TaskList(props: TaskPageProps) {
  const { ctx } = props;
  const read = readTasksOf(ctx, props.app, true);
  const app = () => read.value()?.app ?? null;
  showsTasksAt(
    props,
    () => app()?.slug,
    () => ({ name: 'tasks' }),
  );
  return (
    <ReadPage
      title={
        app() ? t('tasks.titleOf', { app: app()!.name }) : t('tasks.title')
      }
      description={app()?.description || undefined}
      read={read}
      failedTitle={t('tasks.loadFailed')}
    >
      {(now) => (
        <>
          <Row gap="sm" wrap>
            <Button
              icon={IconSparkles}
              label={t('tasks.editWithAgent')}
              onPress={() => props.askAgent(now().app.id)}
            />
            <Button
              icon={IconSettings}
              label={t('apps.details')}
              onPress={props.details}
            />
          </Row>
          <If
            when={now().tasks.available}
            else={
              <NoTasks
                app={now().app}
                details={props.details}
                askAgent={props.askAgent}
              />
            }
          >
            <Section
              title={t('tasks.title')}
              description={
                now().tasks.concurrency === 1
                  ? t('tasks.concurrency.one')
                  : t('tasks.concurrency.other', {
                      count: now().tasks.concurrency,
                    })
              }
            >
              <List
                items={now().tasks.tasks}
                getKey={(task) => task.name}
                renderItem={(task) => (
                  <ListItem
                    icon={IconListCheck}
                    title={task().title}
                    description={[
                      task().description,
                      triggers(task()),
                      activity(task()),
                    ]
                      .filter((line) => line)
                      .join('\n')}
                    wrap
                    badge={
                      task().latestRun
                        ? runBadge(task().latestRun!.status)
                        : undefined
                    }
                    onPress={() =>
                      props.open({ name: 'task', task: task().name })
                    }
                  />
                )}
              />
            </Section>
          </If>
          <RecentRuns
            ctx={ctx}
            app={props.app}
            titleOf={(task) => titleIn(read.value(), task)}
            open={props.open}
          />
        </>
      )}
    </ReadPage>
  );
}
