/** Timeline step rows shared by the persisted transcript and the live stream. */
import { Box, Collapse, Loader, UnstyledButton } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import {
  IconAlertTriangle,
  IconCheck,
  IconChevronRight,
  IconCircleMinus,
  IconSparkles,
} from '@tabler/icons-react';
import {
  type ReactNode,
  type Ref,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { isEditFileDetails } from '~agent/edit-file-details';
import {
  askCancellationMessage,
  USER_CANCELLED_ASK_MESSAGE,
} from '~agent/ask-cancellation';
import {
  filePathDisplayLabel,
  isFilePathDetails,
  isFilePathTool,
} from '~agent/file-path-details';
import { useI18n } from '~i18n';
import { EditDiff } from './edit-diff';
import type { StreamTool } from './use-agent-stream';
import {
  FILE_PATH_INPUT,
  listFilesPathArgument,
  type ToolDetail,
  type ToolInputDetail,
  toolArgumentsRecord,
  toolDetail,
  toolDisplayLabel,
  toolInputDetails,
  toolPicture,
  toolRequestJson,
} from './types';
import classes from './chat.module.css';

export type ToolStatus = 'running' | 'done' | 'error';

type Translate = ReturnType<typeof useI18n>['t'];

type ToolResult = { text: string; details?: unknown; isError?: boolean };

/** A picture the Agent looked at, under its step; a click shows it larger. */
function StepPicture({ id }: { id: string }) {
  const { t } = useI18n();
  const [open, handlers] = useDisclosure(false);
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    <UnstyledButton
      className={classes.stepPicture}
      aria-expanded={open}
      onClick={handlers.toggle}
    >
      <img
        className={open ? classes.stepPictureOpen : classes.stepPictureImage}
        src={`/api/agent/attachments/${encodeURIComponent(id)}`}
        alt={t('agent.tool.picture')}
        onError={() => setFailed(true)}
      />
    </UnstyledButton>
  );
}

function successfulEditDetails(name: string, result?: ToolResult) {
  return name === 'edit_file' &&
    result?.isError !== true &&
    isEditFileDetails(result?.details)
    ? result.details
    : undefined;
}

function detailsRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function legacyResultPath(name: string, details: unknown): string | undefined {
  const value = detailsRecord(details)?.path;
  if (typeof value !== 'string') return undefined;
  return value === '' && name === 'list_files' ? '.' : value || undefined;
}

function resolvedToolDetail(
  name: string,
  args: unknown,
  details: unknown,
  isError: boolean,
  fallback?: ToolDetail,
): ToolDetail | undefined {
  if (isFilePathTool(name) && isFilePathDetails(details)) {
    return { value: filePathDisplayLabel(details), ellipsis: 'start' };
  }
  if (!isError) {
    const legacyPath = legacyResultPath(name, details);
    if (legacyPath !== undefined) {
      return { value: legacyPath, ellipsis: 'start' };
    }
  }
  return fallback ?? toolDetail(name, args);
}

function resolvedToolInputs(
  t: Translate,
  name: string,
  args: unknown,
  result?: ToolResult,
): ToolInputDetail[] | undefined {
  const inputs = toolInputDetails(t, name, args) ?? [];
  if (!isFilePathTool(name)) {
    return inputs.length > 0 ? inputs : undefined;
  }
  const absolutePath = isFilePathDetails(result?.details)
    ? result.details.absolutePath
    : result?.isError === true
      ? undefined
      : legacyResultPath(name, result?.details);
  const argsRecord = toolArgumentsRecord(args);
  const attemptedPath =
    name === 'list_files'
      ? listFilesPathArgument(args)
      : typeof argsRecord?.path === 'string'
        ? argsRecord.path
        : undefined;
  const displayedPath = absolutePath ?? attemptedPath;
  if (displayedPath === undefined) {
    return inputs.length > 0 ? inputs : undefined;
  }

  const pathIndex = inputs.findIndex(
    (input) => input.label === FILE_PATH_INPUT.label,
  );
  if (pathIndex === -1) {
    return [{ ...FILE_PATH_INPUT, value: displayedPath }, ...inputs];
  }
  return inputs.map((input, index) =>
    index === pathIndex ? { ...input, value: displayedPath } : input,
  );
}

function outputPresentation(
  t: Translate,
  name: string,
  isError: boolean,
  args: unknown,
  result?: ToolResult,
): { label: string; emptyText: string; cancelled?: boolean; text?: string } {
  const cancelledMessage =
    name === 'ask' && isError
      ? askCancellationMessage(result?.text ?? '')
      : undefined;
  if (cancelledMessage) {
    return {
      label: t('agent.tool.output.canceled'),
      emptyText: '',
      cancelled: true,
      text:
        cancelledMessage === USER_CANCELLED_ASK_MESSAGE
          ? t('agent.tool.output.askCanceledByUser')
          : t('agent.tool.output.askCanceled'),
    };
  }
  if (isError) {
    return {
      label: t('agent.tool.output.error'),
      emptyText: t('agent.tool.output.errorEmpty'),
    };
  }
  if (name === 'read_file') {
    const resultDetails = detailsRecord(result?.details);
    const offset = [
      resultDetails?.offset,
      toolArgumentsRecord(args)?.offset,
    ].find(
      (value): value is number =>
        typeof value === 'number' && Number.isSafeInteger(value) && value >= 0,
    );
    return {
      label: t('agent.tool.input.fileContents'),
      emptyText:
        offset && offset > 0
          ? t('agent.tool.output.noContentAtOffset', { offset })
          : t('agent.tool.input.fileContentsEmpty'),
    };
  }
  if (name === 'list_files') {
    return {
      label: t('agent.tool.output.directory'),
      emptyText: t('agent.tool.output.directoryEmpty'),
    };
  }
  return {
    label: t('agent.tool.output.output'),
    emptyText: t('agent.tool.output.outputEmpty'),
  };
}

function hasCompleteWriteInput(name: string, args: unknown): boolean {
  const argsRecord = toolArgumentsRecord(args);
  return (
    name === 'write_file' &&
    typeof argsRecord?.path === 'string' &&
    typeof argsRecord.content === 'string'
  );
}

function StepDetailText({ detail }: { detail?: ToolDetail }) {
  if (!detail) return null;
  if (detail.ellipsis === 'start') {
    return (
      <span className={classes.stepDetailStart}>
        <bdi dir="ltr">{detail.value}</bdi>
      </span>
    );
  }
  return <span className={classes.stepDetail}>{detail.value}</span>;
}

/**
 * One quiet line in the agent's activity timeline. Used for thinking and tool
 * calls/results alike so the whole "process" reads with a single visual
 * language instead of mixed chips and boxes. Expands in place when it has a
 * body (tool request and result, or thinking text).
 */
function StepRow({
  icon,
  label,
  detail,
  error,
  picture,
  children,
}: {
  icon: ReactNode;
  label: string;
  detail?: ToolDetail;
  error?: boolean;
  /** A stored picture, shown whether or not the step is open. */
  picture?: string;
  children?: ReactNode;
}) {
  const [open, handlers] = useDisclosure(false);
  const bodyId = useId();
  const expandable = Boolean(children);
  const inner = (
    <>
      <span className={error ? classes.stepIconError : classes.stepIcon}>
        {icon}
      </span>
      <span className={classes.stepLabel}>{label}</span>
      <StepDetailText detail={detail} />
      {expandable ? (
        <IconChevronRight
          size={14}
          className={open ? classes.stepChevronOpen : classes.stepChevron}
        />
      ) : null}
    </>
  );
  return (
    <Box>
      {expandable ? (
        <UnstyledButton
          className={classes.stepHeader}
          aria-controls={bodyId}
          aria-expanded={open}
          onClick={handlers.toggle}
        >
          {inner}
        </UnstyledButton>
      ) : (
        <Box className={classes.stepHeader}>{inner}</Box>
      )}
      {expandable ? (
        <Collapse id={bodyId} expanded={open}>
          {children}
        </Collapse>
      ) : null}
      {picture ? <StepPicture id={picture} /> : null}
    </Box>
  );
}

function ToolBodySection({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <Box
      component="section"
      aria-label={label}
      className={classes.stepBodySection}
    >
      <Box className={classes.stepBodyLabel}>{label}</Box>
      {children}
    </Box>
  );
}

/**
 * The arguments the Agent supplied, independent of any tool-specific
 * summary above it. Reading them from the model call (never from resolved
 * results or stored environment values) keeps failed and malformed requests
 * diagnosable. Secret KV write values remain masked in both render paths.
 */
function ToolRequestSection({ name, args }: { name: string; args: unknown }) {
  const { t } = useI18n();
  const json = useMemo(() => toolRequestJson(name, args), [name, args]);
  return (
    <ToolBodySection label={t('agent.tool.request')}>
      <Box className={classes.stepInputCode}>
        {json ??
          (args === undefined
            ? t('agent.tool.requestUnavailable')
            : t('agent.tool.requestNotJson'))}
      </Box>
    </ToolBodySection>
  );
}

function ToolStepBody({
  name,
  args,
  inputs,
  output,
  outputRef,
  editDiff,
  outputLabel,
  outputEmptyText,
}: {
  name: string;
  args: unknown;
  inputs?: ToolInputDetail[];
  output?: string;
  outputRef?: Ref<HTMLDivElement>;
  editDiff?: string;
  outputLabel: string;
  outputEmptyText: string;
}) {
  const { t } = useI18n();
  return (
    <Box className={classes.stepBody}>
      {inputs?.map((input) => (
        <ToolBodySection key={input.label} label={t(input.label)}>
          <Box className={classes.stepInputCode}>
            {input.value === '' ? t(input.emptyText) : input.value}
          </Box>
        </ToolBodySection>
      ))}
      <ToolRequestSection name={name} args={args} />
      {editDiff ? (
        <Box className={classes.stepBodySection}>
          <EditDiff diff={editDiff} />
        </Box>
      ) : output === undefined ? null : (
        <ToolBodySection label={outputLabel}>
          <Box ref={outputRef} className={classes.stepBodyCode}>
            {output === '' ? outputEmptyText : output}
          </Box>
        </ToolBodySection>
      )}
    </Box>
  );
}

/**
 * Auto-compaction marker, shared by the live stream (start/done/failed as
 * events arrive) and the persisted `compactionSummary` transcript boundary.
 * A persisted boundary can expand into the generated summary text.
 */
export function CompactionStep({
  status,
  tokensBefore,
  tokensAfter,
  summary,
}: {
  status: ToolStatus;
  tokensBefore?: number;
  tokensAfter?: number;
  summary?: string;
}) {
  const { t, locale } = useI18n();
  const compactTokenCount = new Intl.NumberFormat(locale, {
    notation: 'compact',
  });
  const icon =
    status === 'running' ? (
      <Loader size={11} color="gray" />
    ) : status === 'error' ? (
      <IconAlertTriangle size={14} stroke={1.7} />
    ) : (
      <IconCheck size={14} stroke={2} />
    );
  const label =
    status === 'running'
      ? t('agent.compaction.running')
      : status === 'error'
        ? t('agent.compaction.failed')
        : t('agent.compaction.done');
  const detailValue =
    tokensBefore !== undefined && tokensAfter !== undefined
      ? t('agent.compaction.tokensRange', {
          before: compactTokenCount.format(tokensBefore),
          after: compactTokenCount.format(tokensAfter),
        })
      : tokensBefore !== undefined
        ? t('agent.compaction.tokens', {
            before: compactTokenCount.format(tokensBefore),
          })
        : undefined;
  return (
    <StepRow
      icon={icon}
      label={label}
      detail={
        detailValue === undefined
          ? undefined
          : { value: detailValue, ellipsis: 'end' }
      }
      error={status === 'error'}
    >
      {summary === undefined ? undefined : (
        <Box className={classes.stepBody}>
          <Box className={classes.stepBodyText}>{summary}</Box>
        </Box>
      )}
    </StepRow>
  );
}

export function ThinkingStep({ text }: { text: string }) {
  const { t } = useI18n();
  if (!text.trim()) return null;
  return (
    <StepRow
      icon={<IconSparkles size={13} stroke={1.6} />}
      label={t('agent.thinking.done')}
    >
      <Box className={classes.stepBody}>
        <Box className={classes.stepBodyText}>{text}</Box>
      </Box>
    </StepRow>
  );
}

export function ToolStep({
  name,
  args,
  detail,
  status,
  result,
}: {
  name: string;
  args?: unknown;
  detail?: ToolDetail;
  status: ToolStatus;
  result?: ToolResult;
}) {
  const { t } = useI18n();
  const isError = status === 'error' || result?.isError === true;
  const editDetails = successfulEditDetails(name, result);
  const inputs = resolvedToolInputs(t, name, args, result);
  const output = outputPresentation(t, name, isError, args, result);
  const hideSuccessfulWriteOutput =
    status === 'done' &&
    result !== undefined &&
    !isError &&
    hasCompleteWriteInput(name, args);
  const icon =
    status === 'running' ? (
      <Loader size={11} color="gray" />
    ) : output.cancelled ? (
      <IconCircleMinus size={14} stroke={1.7} />
    ) : isError ? (
      <IconAlertTriangle size={14} stroke={1.7} />
    ) : (
      <IconCheck size={14} stroke={2} />
    );
  return (
    <StepRow
      icon={icon}
      label={toolDisplayLabel(t, name, args)}
      detail={resolvedToolDetail(name, args, result?.details, isError, detail)}
      error={isError && !output.cancelled}
      picture={toolPicture(name, result?.details)}
    >
      <ToolStepBody
        name={name}
        args={args}
        inputs={inputs}
        output={
          hideSuccessfulWriteOutput ? undefined : (output.text ?? result?.text)
        }
        editDiff={editDetails?.diff}
        outputLabel={output.label}
        outputEmptyText={output.emptyText}
      />
    </StepRow>
  );
}

/**
 * Thinking in the live stream. While the model is reasoning it shows the
 * thinking text in real time (auto-scrolled); once it moves on to answering or
 * tools, it collapses to a quiet, re-expandable "Thinking" row.
 */
export function StreamingThinkingStep({
  text,
  active,
}: {
  text: string;
  active: boolean;
}) {
  const { t } = useI18n();
  const [open, handlers] = useDisclosure(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const bodyId = useId();

  useEffect(() => {
    if (active && bodyRef.current) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
    }
  }, [text, active]);

  if (!text.trim()) return null;
  const showBody = active || open;
  const expandable = !active;
  const header = (
    <>
      <span className={classes.stepIcon}>
        {active ? (
          <Loader size={11} color="gray" />
        ) : (
          <IconSparkles size={13} stroke={1.6} />
        )}
      </span>
      <span className={classes.stepLabel}>
        {active ? t('agent.thinking.active') : t('agent.thinking.done')}
      </span>
      {expandable ? (
        <IconChevronRight
          size={14}
          className={open ? classes.stepChevronOpen : classes.stepChevron}
        />
      ) : null}
    </>
  );

  return (
    <Box>
      {expandable ? (
        <UnstyledButton
          className={classes.stepHeader}
          aria-controls={bodyId}
          aria-expanded={open}
          onClick={handlers.toggle}
        >
          {header}
        </UnstyledButton>
      ) : (
        <Box className={classes.stepHeader}>{header}</Box>
      )}
      <Collapse id={bodyId} expanded={showBody}>
        <Box className={classes.stepBody}>
          <Box ref={bodyRef} className={classes.stepBodyText}>
            {text.trimStart()}
          </Box>
        </Box>
      </Collapse>
    </Box>
  );
}

/**
 * A tool step in the live stream. While running it follows the tool's output
 * in real time (auto-scrolled); once finished it collapses to a quiet,
 * re-expandable row, matching the persisted timeline.
 */
export function StreamingToolStep({ tool }: { tool: StreamTool }) {
  const { t } = useI18n();
  const [open, handlers] = useDisclosure(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const bodyId = useId();
  const running = !tool.done;
  const awaitingAnswer = running && tool.name === 'ask';
  const isError = tool.isError === true;
  const result = {
    text: tool.output ?? '',
    details: tool.details,
    isError: tool.isError,
  };
  const editDetails = successfulEditDetails(tool.name, result);
  const picture = toolPicture(tool.name, tool.details);
  const inputs = resolvedToolInputs(t, tool.name, tool.args, result);
  const outputPresentationDetails = outputPresentation(
    t,
    tool.name,
    isError,
    tool.args,
    result,
  );
  const hideSuccessfulWriteOutput =
    tool.done && !isError && hasCompleteWriteInput(tool.name, tool.args);
  const output = hideSuccessfulWriteOutput
    ? undefined
    : (outputPresentationDetails.text ??
      (tool.output !== undefined
        ? tool.output
        : tool.done && tool.name === 'run_command' && inputs !== undefined
          ? ''
          : undefined));
  // Running calls show their details, except asks whose answer form owns the
  // questions. Finished calls collapse to a re-expandable row.
  const showBody = running || open;
  const expandable = !running;

  useEffect(() => {
    if (running && bodyRef.current) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
    }
  }, [tool.output, running]);

  const icon = running ? (
    <Loader size={11} color="gray" />
  ) : outputPresentationDetails.cancelled ? (
    <IconCircleMinus size={14} stroke={1.7} />
  ) : isError ? (
    <IconAlertTriangle size={14} stroke={1.7} />
  ) : (
    <IconCheck size={14} stroke={2} />
  );
  const detail = resolvedToolDetail(
    tool.name,
    tool.args,
    tool.details,
    isError,
  );
  const label = toolDisplayLabel(t, tool.name, tool.args, tool.label);
  const header = (
    <>
      <span
        className={
          isError && !outputPresentationDetails.cancelled
            ? classes.stepIconError
            : classes.stepIcon
        }
      >
        {icon}
      </span>
      <span className={classes.stepLabel}>{label}</span>
      <StepDetailText detail={detail} />
      {expandable ? (
        <IconChevronRight
          size={14}
          className={open ? classes.stepChevronOpen : classes.stepChevron}
        />
      ) : null}
    </>
  );

  return (
    <Box>
      {expandable ? (
        <UnstyledButton
          className={classes.stepHeader}
          aria-controls={bodyId}
          aria-expanded={open}
          onClick={handlers.toggle}
        >
          {header}
        </UnstyledButton>
      ) : (
        <Box className={classes.stepHeader}>{header}</Box>
      )}
      {awaitingAnswer ? null : (
        <Collapse id={bodyId} expanded={showBody}>
          <ToolStepBody
            name={tool.name}
            args={tool.args}
            inputs={inputs}
            output={output}
            outputRef={bodyRef}
            editDiff={editDetails?.diff}
            outputLabel={outputPresentationDetails.label}
            outputEmptyText={outputPresentationDetails.emptyText}
          />
        </Collapse>
      )}
      {picture ? <StepPicture id={picture} /> : null}
    </Box>
  );
}
