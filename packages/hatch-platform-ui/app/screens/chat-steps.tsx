/**
 * The work of a reply: the line that says how long it took and folds it
 * away, and its steps (tool calls, thinking), one line each. A step
 * opens in place to what the call was given and what came of it; an edited
 * file shows the lines that changed.
 */
import { Image, View, cleanup, effect, locale, signal } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import { t } from 'nsh/i18n';
import { Each, If } from '@hatch/ui';
import { StepDiff, StepRow, StepText, WorkLine } from '@hatch/ui/surfaces';
import {
  requestJson,
  stepCanceled,
  stepInputs,
  stepOutput,
  stepTarget,
  toolPicture,
} from '../core/steps';
import type { InputField, StepOutput } from '../core/steps';
import type { Step } from '../core/transcript';
import { workDuration } from '../core/work';
import type { WorkItem, WorkPhase } from '../core/work';
import { createBounded } from './bounded-text';
import type { ChatState } from './chat-state';
import { createPicture } from './picture-state';

type ToolStep = Extract<Step, { kind: 'tool' }>;
type ThinkingStep = Extract<Step, { kind: 'thinking' }>;
type CompactionStep = Extract<Step, { kind: 'compaction' }>;

/** The name of a tool the platform Agent has, in the user's language. */
function knownTool(name: string): string | null {
  switch (name) {
    case 'list_files':
      return t('chat.tool.list_files');
    case 'read_file':
      return t('chat.tool.read_file');
    case 'edit_file':
      return t('chat.tool.edit_file');
    case 'write_file':
      return t('chat.tool.write_file');
    case 'run_command':
      return t('chat.tool.run_command');
    case 'download_attachment':
      return t('chat.tool.download_attachment');
    case 'list_apps':
      return t('chat.tool.list_apps');
    case 'get_app':
      return t('chat.tool.get_app');
    case 'checkout_app':
      return t('chat.tool.checkout_app');
    case 'create_app':
      return t('chat.tool.create_app');
    case 'deploy_app':
      return t('chat.tool.deploy_app');
    case 'rollback_app':
      return t('chat.tool.rollback_app');
    case 'query_app_db':
      return t('chat.tool.query_app_db');
    case 'query_app_data_table':
      return t('chat.tool.query_app_data_table');
    case 'query_app_kv':
      return t('chat.tool.query_app_kv');
    case 'report_deployed_apps':
      return t('chat.tool.report_deployed_apps');
    case 'web_search':
      return t('chat.tool.web_search');
    case 'web_fetch':
      return t('chat.tool.web_fetch');
    case 'ask':
      return t('chat.tool.ask');
    case 'request_env':
      return t('chat.tool.request_env');
    default:
      return null;
  }
}

/** A call's name, as the Web UI names it: what the call is for, else the
 * tool's own name, else the one the instance sent, else its id. */
function toolLabel(step: ToolStep): string {
  return step.purpose ?? knownTool(step.name) ?? step.label ?? step.name;
}

const INPUT: Record<InputField, { label: () => string; empty: () => string }> =
  {
    filePath: {
      label: () => t('chat.step.filePath'),
      empty: () => t('chat.step.filePathEmpty'),
    },
    fileContents: {
      label: () => t('chat.step.fileContents'),
      empty: () => t('chat.step.fileContentsEmpty'),
    },
    questions: {
      label: () => t('chat.step.questions'),
      empty: () => t('chat.step.valueEmpty'),
    },
    command: {
      label: () => t('chat.step.command'),
      empty: () => t('chat.step.commandEmpty'),
    },
    query: {
      label: () => t('chat.step.query'),
      empty: () => t('chat.step.valueEmpty'),
    },
    maxResults: {
      label: () => t('chat.step.maxResults'),
      empty: () => t('chat.step.valueEmpty'),
    },
    searchDepth: {
      label: () => t('chat.step.searchDepth'),
      empty: () => t('chat.step.valueEmpty'),
    },
    topic: {
      label: () => t('chat.step.topic'),
      empty: () => t('chat.step.valueEmpty'),
    },
    timeRange: {
      label: () => t('chat.step.timeRange'),
      empty: () => t('chat.step.valueEmpty'),
    },
    includeDomains: {
      label: () => t('chat.step.includeDomains'),
      empty: () => t('chat.step.valueEmpty'),
    },
    excludeDomains: {
      label: () => t('chat.step.excludeDomains'),
      empty: () => t('chat.step.valueEmpty'),
    },
    url: {
      label: () => t('chat.step.url'),
      empty: () => t('chat.step.valueEmpty'),
    },
    extractDepth: {
      label: () => t('chat.step.extractDepth'),
      empty: () => t('chat.step.valueEmpty'),
    },
  };

type TextOutput = Extract<StepOutput, { kind: 'text' }>;
const OUTPUT: Record<
  TextOutput['of'],
  { label: () => string; empty: (offset: number) => string }
> = {
  output: {
    label: () => t('chat.step.output'),
    empty: () => t('chat.step.outputEmpty'),
  },
  error: {
    label: () => t('chat.step.error'),
    empty: () => t('chat.step.errorEmpty'),
  },
  file: {
    label: () => t('chat.step.fileContents'),
    empty: (offset) =>
      offset > 0
        ? t('chat.step.noContentAtOffset', { offset })
        : t('chat.step.fileContentsEmpty'),
  },
  directory: {
    label: () => t('chat.step.directory'),
    empty: () => t('chat.step.directoryEmpty'),
  },
};

/** A text of an open step, cut in its middle when it is very long. */
function Value(props: {
  label: string;
  text: string;
  empty: string;
  kind?: 'code' | 'prose';
  follow?: boolean;
}) {
  const { shown, gap, onEnd } = createBounded(() => props.text);
  return (
    <StepText
      label={props.label}
      text={props.text === '' ? props.empty : shown().start}
      muted={props.text === ''}
      kind={props.kind}
      gap={gap()}
      end={shown().end}
      follow={props.follow}
      onEnd={onEnd}
    />
  );
}

function ToolBody(props: { step: ToolStep }) {
  const inputs = () =>
    stepInputs(
      props.step.name,
      props.step.args,
      props.step.result,
      t('chat.step.selectMultiple'),
    );
  const output = () =>
    stepOutput(
      props.step.name,
      props.step.args,
      props.step.result,
      props.step.state !== 'running',
    );
  const diff = () => {
    const shown = output();
    return shown?.kind === 'diff' ? shown.diff : null;
  };
  const text = () => {
    const shown = output();
    return shown?.kind === 'text' ? shown : null;
  };
  const canceled = () => {
    const shown = output();
    return shown?.kind === 'canceled' ? shown : null;
  };
  return (
    <>
      <Each of={inputs()} key={(input) => input.field}>
        {(input) => (
          <Value
            label={INPUT[input().field].label()}
            text={input().value}
            empty={INPUT[input().field].empty()}
          />
        )}
      </Each>
      <Value
        label={t('chat.step.request')}
        text={requestJson(props.step.name, props.step.args) ?? ''}
        empty={t('chat.step.requestUnavailable')}
      />
      <If when={diff()}>
        {(lines) => <StepDiff label={t('chat.step.changes')} diff={lines()} />}
      </If>
      <If when={text()}>
        {(shown) => (
          <Value
            label={OUTPUT[shown().of].label()}
            text={shown().text}
            empty={OUTPUT[shown().of].empty(shown().offset)}
            follow={props.step.state === 'running'}
          />
        )}
      </If>
      <If when={canceled()}>
        {(shown) => (
          <StepText
            label={t('chat.step.canceled')}
            text={
              shown().byUser
                ? t('chat.step.askCanceledByUser')
                : t('chat.step.askCanceled')
            }
            kind="prose"
            muted
          />
        )}
      </If>
    </>
  );
}

/** A picture the Agent looked at, under its step; a press shows it larger.
 * Its box is there before it loads, so that the chat does not move. */
function StepPicture(props: { chat: ChatState; id: string; step: string }) {
  const picture = createPicture(
    () => props.id,
    (id, stop) => props.chat.stepPicture(id, stop),
  );
  const key = () => `${props.step}:picture`;
  const open = () => props.chat.openSteps().has(key());
  return (
    <BaseButton
      onPress={() => props.chat.toggleStep(key())}
      expanded={open()}
      accessibilityLabel={t('chat.step.picture')}
      class={`mb-2 ml-7.5 rounded-(--radius-md) bg-muted ${
        open() ? 'h-120 self-stretch' : 'h-40 w-50 self-start'
      }`}
    >
      <Image
        src={picture() ?? undefined}
        class="size-full rounded-(--radius-md) object-contain"
      />
    </BaseButton>
  );
}

function ToolRow(props: { chat: ChatState; step: ToolStep }) {
  const target = () =>
    stepTarget(props.step.name, props.step.args, props.step.result);
  const canceled = () => stepCanceled(props.step.name, props.step.result);
  return (
    <>
      <StepRow
        label={toolLabel(props.step)}
        detail={target()?.value}
        detailCut={target()?.cut}
        mark={canceled() ? 'canceled' : props.step.state}
        state={
          canceled()
            ? t('chat.step.canceled')
            : props.step.state === 'running'
              ? t('chat.stepRunning')
              : props.step.state === 'failed'
                ? t('chat.stepFailed')
                : undefined
        }
        open={props.chat.openSteps().has(props.step.key)}
        onToggle={() => props.chat.toggleStep(props.step.key)}
      >
        <ToolBody step={props.step} />
      </StepRow>
      <If when={toolPicture(props.step.name, props.step.result?.details)}>
        {(id) => (
          <StepPicture chat={props.chat} id={id()} step={props.step.key} />
        )}
      </If>
    </>
  );
}

function ThinkingRow(props: { chat: ChatState; step: ThinkingStep }) {
  const text = () => props.step.text.trim();
  return (
    <StepRow
      label={t('chat.thinking')}
      mark={props.step.state === 'running' ? 'running' : 'thinking'}
      state={props.step.state === 'running' ? t('chat.stepRunning') : undefined}
      open={props.chat.openSteps().has(props.step.key)}
      onToggle={
        text() ? () => props.chat.toggleStep(props.step.key) : undefined
      }
    >
      <Value
        label={t('chat.thinking')}
        text={text()}
        empty=""
        kind="prose"
        follow={props.step.state === 'running'}
      />
    </StepRow>
  );
}

function compactionLabel(step: CompactionStep): string {
  switch (step.state) {
    case 'running':
      return t('chat.compacting');
    case 'done':
      return t('chat.compacted');
    case 'failed':
      return t('chat.compactFailed');
  }
}

/** About how much the context took before, and after when that is known. */
function compactionSize({ before, after }: CompactionStep): string | undefined {
  if (before === null) return undefined;
  const format = new Intl.NumberFormat(locale(), { notation: 'compact' });
  return after === null
    ? t('chat.compactTokens', { before: format.format(before) })
    : t('chat.compactTokensRange', {
        before: format.format(before),
        after: format.format(after),
      });
}

function CompactionRow(props: { chat: ChatState; step: CompactionStep }) {
  return (
    <StepRow
      label={compactionLabel(props.step)}
      detail={compactionSize(props.step)}
      mark={props.step.state}
      state={props.step.state === 'running' ? t('chat.stepRunning') : undefined}
      open={props.chat.openSteps().has(props.step.key)}
      onToggle={
        props.step.summary
          ? () => props.chat.toggleStep(props.step.key)
          : undefined
      }
    >
      <Value
        label={t('chat.step.summary')}
        text={props.step.summary}
        empty=""
        kind="prose"
      />
    </StepRow>
  );
}

/** What happened, and how long it took where that is known. */
function workLead(phase: WorkPhase, ms: number | null): string {
  if (ms === null)
    switch (phase) {
      case 'running':
        return t('chat.work.running');
      case 'completed':
        return t('chat.work.completed');
      case 'failed':
        return t('chat.work.failed');
      case 'cancelled':
        return t('chat.work.cancelled');
      case 'incomplete':
        return t('chat.work.incomplete');
    }
  const duration = workDuration(ms);
  switch (phase) {
    case 'running':
      return t('chat.work.runningFor', { duration });
    case 'completed':
      return t('chat.work.completedFor', { duration });
    case 'failed':
      return t('chat.work.failedAfter', { duration });
    case 'cancelled':
      return t('chat.work.cancelledAfter', { duration });
    case 'incomplete':
      return t('chat.work.incompleteAfter', { duration });
  }
}

/** What the line says after that: what a running reply does, how many steps
 * an ended one took. */
function workDetail(item: WorkItem): string | undefined {
  switch (item.now) {
    case null:
      if (item.steps === 0) return undefined;
      return item.steps === 1
        ? t('chat.work.steps.one')
        : t('chat.work.steps.other', { count: String(item.steps) });
    case 'thinking':
      return t('chat.thinking');
    case 'writing':
      return t('chat.work.writing');
    case 'waiting':
      return t('chat.work.waiting');
    default:
      switch (item.now.kind) {
        case 'thinking':
          return t('chat.thinking');
        case 'compaction':
          return compactionLabel(item.now);
        case 'tool':
          return toolLabel(item.now);
      }
  }
}

/** How long an ended reply's work took. */
const took = ({ timing }: WorkItem) =>
  timing && timing.endedAt !== null ? timing.endedAt - timing.startedAt : null;

/** The line of an ended reply's work, in words. */
export function workText(item: WorkItem): string {
  return [workLead(item.phase, took(item)), workDetail(item)]
    .filter(Boolean)
    .join(' · ');
}

const WORK_MARK = {
  running: 'running',
  completed: 'done',
  failed: 'failed',
  cancelled: 'canceled',
  incomplete: 'incomplete',
} as const;

/** The line over a reply's work. While the reply goes on it counts the
 * seconds, on the instance's clock. */
export function ChatWork(props: { chat: ChatState; item: () => WorkItem }) {
  // oxlint-disable-next-line react/purity -- a component runs once in NSH: this is its signal's first value.
  const now = signal(Date.now());
  effect(() => {
    const { phase, timing } = props.item();
    if (phase !== 'running' || !timing) return;
    const offset = props.chat.clockOffset();
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const current = Date.now() + offset;
      now.set(current);
      const past = (((current - timing.startedAt) % 1000) + 1000) % 1000;
      timer = setTimeout(tick, 1000 - past);
    };
    tick();
    cleanup(() => clearTimeout(timer));
  });
  const lead = () => {
    const item = props.item();
    return workLead(
      item.phase,
      item.phase === 'running' && item.timing
        ? now() - item.timing.startedAt
        : took(item),
    );
  };
  return (
    <WorkLine
      text={lead()}
      // A name that changed each second would be read out again and again.
      name={
        props.item().phase === 'running' ? workLead('running', null) : lead()
      }
      detail={workDetail(props.item())}
      mark={WORK_MARK[props.item().phase]}
      open={props.item().open}
      onToggle={() => {
        const { choice, open } = props.item();
        props.chat.openWork(choice, !open);
      }}
    />
  );
}

/** A step's line, as `ChatSteps` shows it closed. */
export function stepLine(step: Step): string {
  if (step.kind === 'thinking') return t('chat.thinking');
  if (step.kind === 'compaction')
    return [compactionLabel(step), compactionSize(step)]
      .filter(Boolean)
      .join(' ');
  const target = stepTarget(step.name, step.args, step.result);
  return [toolLabel(step), target?.value].filter(Boolean).join(' ');
}

/** The steps of one row. What is open is kept in the chat, not here: the
 * thread remakes a row that scrolled far away. */
export function ChatSteps(props: { chat: ChatState; steps: () => Step[] }) {
  return (
    <View class="self-stretch">
      <Each of={props.steps()} key={(step) => step.key}>
        {(step) => {
          // A step keeps its kind: its key names it.
          switch (step().kind) {
            case 'thinking':
              return (
                <ThinkingRow chat={props.chat} step={step() as ThinkingStep} />
              );
            case 'compaction':
              return (
                <CompactionRow
                  chat={props.chat}
                  step={step() as CompactionStep}
                />
              );
            case 'tool':
              return <ToolRow chat={props.chat} step={step() as ToolStep} />;
          }
        }}
      </Each>
    </View>
  );
}
