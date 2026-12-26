/**
 * The steps of a reply: its tool calls and thinking, one line each. A step
 * opens in place to what the call was given and what came of it; an edited
 * file shows the lines that changed.
 */
import { View, locale } from 'nsh';
import { t } from 'nsh/i18n';
import { Each, If } from '@hatch/ui';
import { StepDiff, StepRow, StepText } from '@hatch/ui/surfaces';
import {
  boundedText,
  requestJson,
  stepCanceled,
  stepInputs,
  stepOutput,
  stepTarget,
} from '../core/steps';
import type { InputField, StepOutput } from '../core/steps';
import type { Step } from '../core/transcript';
import type { ChatState } from './chat-state';

type ToolStep = Extract<Step, { kind: 'tool' }>;
type ThinkingStep = Extract<Step, { kind: 'thinking' }>;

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
  const shown = () => boundedText(props.text);
  return (
    <StepText
      label={props.label}
      text={props.text === '' ? props.empty : shown().start}
      muted={props.text === ''}
      kind={props.kind}
      gap={
        shown().hidden > 0
          ? t('chat.step.hidden', {
              count: new Intl.NumberFormat(locale()).format(shown().hidden),
            })
          : undefined
      }
      end={shown().end}
      follow={props.follow}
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
      <Value
        label={t('chat.step.request')}
        text={requestJson(props.step.name, props.step.args) ?? ''}
        empty={t('chat.step.requestUnavailable')}
      />
    </>
  );
}

function ToolRow(props: { chat: ChatState; step: ToolStep }) {
  const target = () =>
    stepTarget(props.step.name, props.step.args, props.step.result);
  const canceled = () => stepCanceled(props.step.name, props.step.result);
  return (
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

/** A step's line, as `ChatSteps` shows it closed. */
export function stepLine(step: Step): string {
  if (step.kind === 'thinking') return t('chat.thinking');
  const target = stepTarget(step.name, step.args, step.result);
  return [toolLabel(step), target?.value].filter(Boolean).join(' ');
}

/** The steps of one row. What is open is kept in the chat, not here: the
 * thread remakes a row that scrolled far away. */
export function ChatSteps(props: { chat: ChatState; steps: () => Step[] }) {
  return (
    <View class="self-stretch">
      <Each of={props.steps()} key={(step) => step.key}>
        {(step) => (
          <If
            when={step().kind === 'tool'}
            else={
              <ThinkingRow chat={props.chat} step={step() as ThinkingStep} />
            }
          >
            <ToolRow chat={props.chat} step={step() as ToolStep} />
          </If>
        )}
      </Each>
    </View>
  );
}
