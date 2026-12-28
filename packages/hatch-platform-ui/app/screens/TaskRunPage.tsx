/** One run of a task: how it goes, what came of it, its steps, and what it
 * was given. It follows the run until that ends. */
import { signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Badge,
  Button,
  Each,
  IconCopy,
  IconHistory,
  IconPlayerStop,
  If,
  List,
  ListItem,
  Row,
  Section,
  Stack,
  Text,
  Toast,
} from '@hatch/ui';
import { StepRow, StepText } from '@hatch/ui/surfaces';
import { UiError } from '../core/errors';
import { MAX_STEP_TEXT, boundedText } from '../core/steps';
import { isActiveRun, runDuration } from '../core/tasks';
import type { TaskRunDetail, TaskRunStep } from '../core/tasks';
import type { JsonValue } from '../core/types';
import { errorText, exactTime } from './context';
import type { Ctx } from './context';
import { createRead } from './read';
import { ReadPage } from './ReadPage';
import {
  readTasksOf,
  runBadge,
  runErrorText,
  showsTasksAt,
  titleIn,
  triggerText,
} from './task-parts';
import type { TaskPageProps } from './task-parts';

/** How long after an answer the run is read again: one that goes on changes
 * without an event, one that ended does not, and one the instance does not
 * have is not asked for again. */
function readAgainAfter(run: TaskRunDetail | null, failed: unknown): number {
  if (failed instanceof UiError && failed.code === 'not_found') return Infinity;
  if (!run) return 15_000;
  return isActiveRun(run) ? 1200 : 60_000;
}

const written = (value: JsonValue): string => JSON.stringify(value, null, 2);

/** What a run or a step recorded. Long ones stand without their middle until
 * the user asks for all; the copy is always of the whole. */
function Recorded(props: {
  ctx: Ctx;
  label: string;
  text: string;
  follow?: boolean;
}) {
  const { copy } = props.ctx.host;
  const all = signal(false);
  const long = () => boundedText(props.text).hidden > 0;
  const shown = () => boundedText(props.text, all() ? Infinity : MAX_STEP_TEXT);
  return (
    <Stack gap="xs" align="stretch">
      <StepText
        label={props.label}
        text={shown().start}
        gap={
          shown().hidden > 0
            ? t('chat.step.hidden', { count: String(shown().hidden) })
            : undefined
        }
        end={shown().end}
        follow={props.follow}
      />
      <If when={long()}>
        <Row gap="sm">
          <If when={!all()}>
            <Button
              size="sm"
              label={t('tasks.showAll')}
              onPress={() => all.set(true)}
            />
          </If>
          {copy ? (
            <Button
              size="sm"
              icon={IconCopy}
              label={t('tasks.copyAll')}
              onPress={() =>
                void copy(untracked(() => props.text)).then(
                  () => Toast.success(t('tasks.copied')),
                  () => Toast.error(t('tasks.copyFailed')),
                )
              }
            />
          ) : null}
        </Row>
      </If>
    </Stack>
  );
}

export function TaskRunPage(props: TaskPageProps & { runId: string }) {
  const { ctx, runId } = props;
  /** What the App and its tasks are called. */
  const of = readTasksOf(ctx, props.app, false);
  const read = createRead(
    ctx,
    async (stop) => {
      const app =
        untracked(of.value)?.app ??
        (await ctx.instance.app(props.app.appId, stop));
      return { app, run: await ctx.instance.taskRun(app.id, runId, stop) };
    },
    {
      every: (now, failed) => readAgainAfter(now?.run ?? null, failed),
    },
  );
  const app = () => read.value()?.app ?? of.value()?.app ?? null;
  showsTasksAt(
    props,
    () => app()?.slug,
    () => ({ name: 'run', runId }),
  );

  const canceling = signal(false);
  const cancel = async (appId: string) => {
    if (untracked(canceling)) return;
    canceling.set(true);
    try {
      if (await ctx.instance.cancelTaskRun(appId, runId))
        Toast.success(t('tasks.canceled'));
      else Toast.show({ title: t('tasks.alreadyEnded') });
      await read.follow();
    } catch (error) {
      Toast.error(t('tasks.cancelFailed'), errorText(error));
    } finally {
      canceling.set(false);
    }
  };

  /** What the user opened and closed; a step that failed starts open. */
  const toggled = signal<Readonly<Record<string, boolean>>>({});
  const isOpen = (step: TaskRunStep) =>
    toggled()[step.key] ?? step.status === 'failed';
  const hasMore = (step: TaskRunStep) =>
    step.error !== null || (step.output !== null && step.output !== '');

  return (
    <ReadPage
      title={app() ? t('tasks.runOf', { app: app()!.name }) : t('tasks.run')}
      read={read}
      failedTitle={t('tasks.runLoadFailed')}
    >
      {(now) => {
        const run = () => now().run;
        const active = () => isActiveRun(run());
        return (
          <>
            <Row gap="sm" justify="between" wrap>
              <Stack gap="xs">
                <Text size="lg" weight="strong">
                  {titleIn(of.value(), run().task)}
                </Text>
                <Row gap="sm" align="center">
                  <Badge {...runBadge(run().status)} />
                  <If when={run().queuePosition}>
                    {(place) => (
                      <Text size="sm" tone="muted">
                        {place() === 1
                          ? t('tasks.queue.next')
                          : place() === 2
                            ? t('tasks.queue.one')
                            : t('tasks.queue.other', { count: place() - 1 })}
                      </Text>
                    )}
                  </If>
                </Row>
              </Stack>
              <If when={active()}>
                <Button
                  kind="danger-tint"
                  icon={IconPlayerStop}
                  label={t('tasks.cancel')}
                  loading={canceling()}
                  onPress={() => void cancel(untracked(now).app.id)}
                />
              </If>
            </Row>
            <If when={run().error}>
              {(error) => (
                <Recorded
                  ctx={ctx}
                  label={t('tasks.errorTitle')}
                  text={runErrorText(error())}
                />
              )}
            </If>
            <If when={run().output !== null}>
              <Recorded
                ctx={ctx}
                label={t('tasks.output')}
                text={written(run().output)}
              />
            </If>
            <Section title={t('tasks.stepsTitle')}>
              <If
                when={run().attempts.length > 0}
                else={
                  <Text size="sm" tone="muted">
                    {active() ? t('tasks.stepsWaiting') : t('tasks.stepsNone')}
                  </Text>
                }
              >
                <Stack gap="xs" align="stretch">
                  <Each of={run().attempts} key={(step) => step.key}>
                    {(step) => (
                      <StepRow
                        label={step().name}
                        detail={[
                          step().attempt > 1
                            ? t('tasks.attempt', { count: step().attempt })
                            : null,
                          step().durationMs === null
                            ? null
                            : runDuration(step().durationMs!),
                        ]
                          .filter((part) => part)
                          .join(' · ')}
                        mark={
                          step().status === 'succeeded'
                            ? 'done'
                            : (step().status as 'running' | 'failed')
                        }
                        state={runBadge(step().status).label}
                        open={isOpen(step())}
                        onToggle={
                          hasMore(step())
                            ? () => {
                                const one = untracked(step);
                                toggled.set({
                                  ...untracked(toggled),
                                  [one.key]: !untracked(() => isOpen(one)),
                                });
                              }
                            : undefined
                        }
                      >
                        <If when={step().error}>
                          {(error) => (
                            <Recorded
                              ctx={ctx}
                              label={t('tasks.errorTitle')}
                              text={runErrorText(error())}
                            />
                          )}
                        </If>
                        <If
                          when={step().output !== null && step().output !== ''}
                        >
                          <Recorded
                            ctx={ctx}
                            label={t('tasks.output')}
                            text={written(step().output)}
                          />
                        </If>
                      </StepRow>
                    )}
                  </Each>
                </Stack>
              </If>
            </Section>
            <Section title={t('tasks.summary')}>
              <List>
                <ListItem
                  title={t('tasks.task')}
                  value={titleIn(of.value(), run().task)}
                  onPress={() =>
                    props.open({ name: 'task', task: untracked(run).task })
                  }
                />
                <ListItem
                  title={t('tasks.triggerTitle')}
                  value={triggerText(run().trigger)}
                />
                <If when={run().schedule}>
                  {(schedule) => (
                    <ListItem title={t('tasks.schedule')} value={schedule()} />
                  )}
                </If>
                <If when={run().version !== null}>
                  <ListItem
                    title={t('tasks.version')}
                    value={`v${run().version}`}
                  />
                </If>
                <ListItem
                  title={
                    run().startedAt === null
                      ? t('tasks.queuedAt')
                      : t('tasks.startedAt')
                  }
                  value={exactTime(run().startedAt ?? run().createdAt)}
                />
                <If when={run().durationMs !== null}>
                  <ListItem
                    title={t('tasks.duration')}
                    value={runDuration(run().durationMs ?? 0)}
                  />
                </If>
              </List>
            </Section>
            <Recorded
              ctx={ctx}
              label={t('tasks.input')}
              text={written(run().input ?? {})}
            />
            <If when={run().log}>
              {(log) => (
                <Recorded
                  ctx={ctx}
                  label={t('tasks.log')}
                  text={log()}
                  follow={active()}
                />
              )}
            </If>
            <Row>
              <Button
                icon={IconHistory}
                label={t('tasks.allRuns')}
                onPress={() => props.open({ name: 'runs' })}
              />
            </Row>
          </>
        );
      }}
    </ReadPage>
  );
}
