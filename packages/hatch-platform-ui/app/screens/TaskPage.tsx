/** One task of an App: its input and Run, its latest runs, and what else
 * starts it. */
import { cleanup, signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Button,
  Card,
  EmptyState,
  IconListCheck,
  IconSparkles,
  If,
  Section,
  Stack,
  Text,
  Toast,
  onScreen,
} from '@hatch/ui';
import { UiError, mayBeDone } from '../core/errors';
import { errorText } from './context';
import { ReadPage } from './ReadPage';
import { TaskInput } from './TaskInput';
import { TaskTriggers } from './TaskTriggers';
import {
  NoTasks,
  RecentRuns,
  readTasksOf,
  showsTasksAt,
  titleIn,
} from './task-parts';
import type { TaskPageProps } from './task-parts';

/** Why the instance did not start a run. */
function refusal(error: unknown): string {
  switch (error instanceof UiError ? error.code : null) {
    case 'too_many':
      return t('tasks.queueFull');
    case 'too_large':
      return t('tasks.inputTooLarge');
    default:
      return errorText(error);
  }
}

export function TaskPage(props: TaskPageProps & { task: string }) {
  const { ctx } = props;
  const name = props.task;
  const read = readTasksOf(ctx, props.app, true);
  const task = () =>
    read.value()?.tasks.tasks.find((one) => one.name === name) ?? null;
  showsTasksAt(
    props,
    () => read.value()?.app.slug,
    () => ({ name: 'task', task: name }),
  );

  const seen = onScreen();
  /** The page is gone; what `seen` says stays as it was then. */
  let gone = false;
  cleanup(() => {
    gone = true;
  });
  const started = new Set<() => void>();
  const starting = signal(false);
  const run = async (appId: string, input: Record<string, unknown>) => {
    if (untracked(starting)) return;
    starting.set(true);
    try {
      const { runId, rejected } = await ctx.instance.runTask(
        appId,
        name,
        input,
      );
      // The run says what is wrong with the input.
      if (rejected) Toast.error(t('tasks.inputRejected'));
      else Toast.success(t('tasks.runQueued'));
      // The user may have gone on meanwhile.
      if (!gone && untracked(seen)) props.open({ name: 'run', runId });
    } catch (error) {
      if (mayBeDone(error))
        Toast.show({
          title: t('tasks.runUnsure'),
          description: t('tasks.runUnsureDescription'),
          tone: 'warning',
        });
      else Toast.error(t('tasks.runFailed'), refusal(error));
    } finally {
      starting.set(false);
      void read.follow();
      for (const listener of started) listener();
    }
  };

  return (
    <ReadPage
      title={titleIn(read.value(), name)}
      description={task()?.description || undefined}
      read={read}
      failedTitle={t('tasks.loadFailed')}
    >
      {(now) => (
        <>
          <If
            when={task() !== null}
            else={
              now().tasks.available ? (
                <EmptyState
                  icon={IconListCheck}
                  title={t('tasks.notDeclared', { task: name })}
                  action={{
                    label: t('tasks.allTasks'),
                    onPress: () => props.open({ name: 'tasks' }),
                  }}
                />
              ) : (
                <NoTasks
                  app={now().app}
                  details={props.details}
                  askAgent={props.askAgent}
                />
              )
            }
          >
            {(_known) => (
              <Section
                title={t('tasks.input')}
                description={t('tasks.inputNote')}
              >
                <TaskInput
                  schema={() => task()?.inputSchema ?? null}
                  busy={starting}
                  onRun={(input) => void run(untracked(now).app.id, input)}
                />
              </Section>
            )}
          </If>
          <RecentRuns
            ctx={ctx}
            app={props.app}
            task={name}
            titleOf={(one) => titleIn(read.value(), one)}
            open={props.open}
            onStarted={(listener) => {
              started.add(listener);
              return () => started.delete(listener);
            }}
          />
          <If when={task() !== null}>
            {(_known) => (
              <TaskTriggers ctx={ctx} app={() => now().app} task={task} />
            )}
          </If>
          <Card>
            <Stack gap="sm">
              <Text weight="strong">{t('tasks.changeTitle')}</Text>
              <Text size="sm" tone="muted">
                {(() => {
                  const method = task()?.method;
                  return method
                    ? t('tasks.changeMethod', { method })
                    : t('tasks.changeDescription');
                })()}
              </Text>
              <Button
                size="sm"
                icon={IconSparkles}
                label={t('tasks.editWithAgent')}
                onPress={() => props.askAgent(now().app.id)}
              />
            </Stack>
          </Card>
        </>
      )}
    </ReadPage>
  );
}
