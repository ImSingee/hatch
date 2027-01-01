/**
 * What the UI reads from the instance, and the readers that check it.
 * Connect JSON leaves out fields at their default (an empty list, `0`,
 * `false`, an unset message), so every reader fills them back in.
 */
import type { MessageMode } from './account';
import { UiError } from './errors';

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

/** A chat's state for the list (`AgentSessionSummary.activity`). */
export type SessionActivity = 'working' | 'needs_input' | 'failed' | 'idle';

export type SessionSummary = {
  id: string;
  title: string;
  appIds: string[];
  providerId: string | null;
  modelId: string | null;
  messageCount: number;
  updatedAt: string;
  activity: SessionActivity;
};

export type SessionPage = {
  sessions: SessionSummary[];
  nextCursor: string | null;
};

export type AskQuestion = {
  id: string;
  prompt: string;
  allowMultiple: boolean;
  options: { id: string; label: string }[];
};
export type AskAnswer = {
  questionId: string;
  selectedOptionIds: string[];
  customText?: string;
};
export type PendingAsk = { askId: string; questions: AskQuestion[] };
export type PendingEnv = {
  requestId: string;
  reason: string;
  variables: { key: string; description: string; secret: boolean }[];
};

export type RunStatus =
  | 'running'
  | 'blocked'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted';

export type ActiveRun = {
  id: string;
  status: RunStatus;
  startedAt: string;
  userTurn: number | null;
  pendingAsk: PendingAsk | null;
  answeredAskId: string | null;
  pendingEnvRequest: PendingEnv | null;
};

export type RunTiming = {
  id: string;
  status: RunStatus;
  userTurn: number;
  startedAt: string;
  completedAt: string | null;
  error: string | null;
};

/** A message sent while a run worked that is not delivered yet. */
export type PendingMessage = {
  id: string;
  mode: MessageMode;
  /** `pending` can be edited, cancelled or sent now; `claimed` is being
   * handed to the running run; `sending` is starting its own run. */
  status: 'pending' | 'claimed' | 'sending';
  /** What it says, as stored: text and mentions (`readParts`). */
  content: JsonValue[];
  /** Display text; resource mentions read as `@name`. */
  text: string;
  images: number;
  files: string[];
  /** Its pictures, and the ids of its files as in `files`: what is left of
   * them goes back with a change. */
  pictures: { data: string; mimeType: string }[];
  fileIds: string[];
};

/** The chat's tray: undelivered messages in send order. */
export type PendingMessages = {
  /** Delivery stopped after the user stopped a run or a run failed for
   * good: the messages wait until the user resumes. */
  paused: boolean;
  messages: PendingMessage[];
};

/** The latest failed run whose turn a retry replays (`AgentRetryState`). */
export type RetryState = {
  runId: string;
  userTurn: number;
  /** Consecutive failed runs; the scheduled retry is this attempt. */
  attempt: number;
  maxAttempts: number;
  /** When the automatic retry starts; null once stopped or exhausted. */
  nextRetryAt: string | null;
  /** The automatic retry waits for the Agent Runner to settle the run. */
  waitingForRunner: boolean;
};

export type SessionDetail = {
  id: string;
  title: string;
  /** The Apps it built or changed. */
  appIds: string[];
  providerId: string | null;
  modelId: string | null;
  /** The level its last message ran with; `null` before one did, and from an
   * instance that does not say. */
  thinkingLevel: ThinkingLevel | null;
  /** The Agent Runner that holds its workspace; `null` before one did. */
  runnerId: string | null;
  updatedAt: string;
  messages: JsonValue[];
  activeRun: ActiveRun | null;
  runs: RunTiming[];
  /** An instance from before the tray reads as an empty one. */
  pending: PendingMessages;
  retry: RetryState | null;
  /** The instance's clock when it answered, for the retry countdown. */
  serverTime: string | null;
};

/** How long a model thinks before it answers, least first. */
export const THINKING_LEVELS = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

/** A model, and the thinking level chosen for it. Without a level the
 * instance keeps the chat's own on its model, else takes the model's
 * default. */
export type ModelSelection = {
  providerId: string;
  modelId: string;
  thinkingLevel?: ThinkingLevel;
};

/** A model a message can use (`GetModelCatalog`). */
export type ModelChoice = {
  providerId: string;
  modelId: string;
  name: string;
  providerName: string;
  /** The levels it offers; none for a model that does not reason (and from
   * an instance that takes no level). */
  thinkingLevels: ThinkingLevel[];
  defaultThinkingLevel: ThinkingLevel | null;
};

/** The models the instance offers, by provider, and its default. */
export type ModelCatalog = {
  models: ModelChoice[];
  defaultModel: ModelSelection | null;
};

/** An uploaded file, as the instance keeps it with a message. */
export type StoredAttachment = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
};

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalid(what: string): UiError {
  return new UiError(
    'invalid_response',
    `The instance sent an invalid ${what}.`,
  );
}

const ACTIVITIES: readonly SessionActivity[] = [
  'working',
  'needs_input',
  'failed',
  'idle',
];
const RUN_STATUSES: readonly RunStatus[] = [
  'running',
  'blocked',
  'completed',
  'failed',
  'cancelled',
  'interrupted',
];

function id(value: unknown, what: string): string {
  if (typeof value !== 'string' || !value || value.length > 256)
    throw invalid(what);
  return value;
}

function optionalText(value: unknown, what: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw invalid(what);
  return value;
}

function time(value: unknown, what: string): string {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value)))
    throw invalid(what);
  return value;
}

function count(value: unknown, what: string): number {
  if (value === undefined) return 0;
  const number = typeof value === 'string' ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 0)
    throw invalid(what);
  return number;
}

function list(value: unknown, what: string): unknown[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw invalid(what);
  return value;
}

export function readSessionSummary(value: unknown): SessionSummary {
  if (!record(value)) throw invalid('chat');
  const activity = value.activity ?? 'idle';
  return {
    id: id(value.id, 'chat id'),
    title: typeof value.title === 'string' ? value.title : '',
    appIds: list(value.appIds, 'chat Apps').map((item) => id(item, 'App id')),
    providerId: optionalText(value.providerId, 'provider'),
    modelId: optionalText(value.modelId, 'model'),
    messageCount: count(value.messageCount, 'message count'),
    updatedAt: time(value.updatedAt, 'chat time'),
    // A newer instance may know more states; they read as idle.
    activity: ACTIVITIES.includes(activity as SessionActivity)
      ? (activity as SessionActivity)
      : 'idle',
  };
}

export function readSessionPage(value: unknown): SessionPage {
  if (!record(value)) throw invalid('chat list');
  return {
    sessions: list(value.sessions, 'chat list').map(readSessionSummary),
    nextCursor: optionalText(value.nextCursor, 'cursor'),
  };
}

/** A string the instance may leave out when it is empty: Connect JSON
 * omits a proto string's default `''`. */
function text(value: unknown, what: string): string {
  if (value === undefined) return '';
  if (typeof value !== 'string') throw invalid(what);
  return value;
}

export function readQuestions(value: unknown): AskQuestion[] {
  return list(value, 'question list').map((question) => {
    if (!record(question)) throw invalid('question');
    return {
      id: id(question.id, 'question id'),
      prompt: text(question.prompt, 'question'),
      allowMultiple: question.allowMultiple === true,
      options: list(question.options, 'question options').map((option) => {
        if (!record(option)) throw invalid('question option');
        return {
          id: id(option.id, 'option id'),
          label: text(option.label, 'question option'),
        };
      }),
    };
  });
}

function readPendingAsk(value: unknown): PendingAsk | null {
  if (value === undefined || value === null) return null;
  if (!record(value)) throw invalid('question');
  return {
    askId: id(value.askId, 'question id'),
    questions: readQuestions(value.questions),
  };
}

function readPendingEnv(value: unknown): PendingEnv | null {
  if (value === undefined || value === null) return null;
  if (!record(value)) throw invalid('environment request');
  return {
    requestId: id(value.requestId, 'environment request id'),
    reason: typeof value.reason === 'string' ? value.reason : '',
    variables: list(value.variables, 'environment variables').map((item) => {
      if (!record(item) || typeof item.key !== 'string')
        throw invalid('environment variable');
      return {
        key: item.key,
        description:
          typeof item.description === 'string' ? item.description : '',
        secret: item.secret === true,
      };
    }),
  };
}

const MODES: readonly MessageMode[] = ['queue', 'steer'];
const PENDING_STATUSES: readonly PendingMessage['status'][] = [
  'pending',
  'claimed',
  'sending',
];

export function readPending(value: unknown): PendingMessages {
  if (value === undefined || value === null)
    return { paused: false, messages: [] };
  if (!record(value)) throw invalid('message tray');
  return {
    paused: value.paused === true,
    messages: list(value.messages, 'message tray').map((item) => {
      if (!record(item)) throw invalid('waiting message');
      const status = item.status ?? 'pending';
      return {
        id: id(item.id, 'waiting message id'),
        mode: MODES.includes(item.mode as MessageMode)
          ? (item.mode as MessageMode)
          : 'queue',
        // A newer instance's state the UI does not know: not editable.
        status: PENDING_STATUSES.includes(status as PendingMessage['status'])
          ? (status as PendingMessage['status'])
          : 'claimed',
        content: list(item.content, 'waiting message') as JsonValue[],
        text: text(item.text, 'waiting message'),
        images: list(item.images, 'waiting message images').length,
        files: list(item.attachments, 'waiting message files').map((file) =>
          record(file) && typeof file.name === 'string' ? file.name : '',
        ),
        pictures: list(item.images, 'waiting message images').flatMap((one) =>
          record(one) &&
          typeof one.data === 'string' &&
          typeof one.mimeType === 'string'
            ? [{ data: one.data, mimeType: one.mimeType }]
            : [],
        ),
        fileIds: list(item.attachments, 'waiting message files').map((file) =>
          record(file) && typeof file.id === 'string' ? file.id : '',
        ),
      };
    }),
  };
}

function readRetry(value: unknown): RetryState | null {
  if (value === undefined || value === null) return null;
  if (!record(value)) throw invalid('retry');
  const next = optionalText(value.nextRetryAt, 'retry time');
  return {
    runId: id(value.runId, 'run id'),
    userTurn: count(value.userTurn, 'user turn'),
    attempt: count(value.attempt, 'retry attempt'),
    maxAttempts: count(value.maxAttempts, 'retry attempts'),
    nextRetryAt:
      next !== null && Number.isFinite(Date.parse(next)) ? next : null,
    waitingForRunner: value.waitingForRunner === true,
  };
}

function runStatus(value: unknown): RunStatus {
  if (!RUN_STATUSES.includes(value as RunStatus)) throw invalid('run status');
  return value as RunStatus;
}

export function readSessionDetail(value: unknown): SessionDetail {
  const session = record(value) ? value.session : undefined;
  if (!record(session)) throw invalid('chat');
  const active = session.activeRun;
  if (active !== undefined && active !== null && !record(active))
    throw invalid('active run');
  return {
    id: id(session.id, 'chat id'),
    title: typeof session.title === 'string' ? session.title : '',
    appIds: list(session.appIds, 'chat Apps').map((item) => id(item, 'App id')),
    providerId: optionalText(session.providerId, 'provider'),
    modelId: optionalText(session.modelId, 'model'),
    thinkingLevel: readThinkingLevel(session.thinkingLevel),
    runnerId: optionalText(session.runnerId, 'runner'),
    updatedAt: time(session.updatedAt, 'chat time'),
    messages: list(session.messages, 'messages') as JsonValue[],
    activeRun: record(active)
      ? {
          id: id(active.id, 'run id'),
          status: runStatus(active.status),
          startedAt: time(active.startedAt, 'run time'),
          userTurn:
            active.userTurn === undefined || active.userTurn === null
              ? null
              : count(active.userTurn, 'user turn'),
          pendingAsk: readPendingAsk(active.pendingAsk),
          answeredAskId: optionalText(active.answeredAskId, 'answer id'),
          pendingEnvRequest: readPendingEnv(active.pendingEnvRequest),
        }
      : null,
    runs: list(session.runs, 'runs').map((run) => {
      if (!record(run)) throw invalid('run');
      return {
        id: id(run.id, 'run id'),
        status: runStatus(run.status),
        userTurn: count(run.userTurn, 'user turn'),
        startedAt: time(run.startedAt, 'run time'),
        completedAt: optionalText(run.completedAt, 'run time'),
        error: optionalText(run.error, 'run error'),
      };
    }),
    pending: readPending(session.pending),
    retry: readRetry(session.retry),
    serverTime:
      typeof session.serverTime === 'string' &&
      Number.isFinite(Date.parse(session.serverTime))
        ? session.serverTime
        : null,
  };
}

/** The models of `GetModelCatalog`, in the instance's order, and its
 * default (else the first model). */
export function readModelCatalog(value: unknown): ModelCatalog {
  if (!record(value)) throw invalid('model catalog');
  const models: ModelChoice[] = [];
  for (const provider of list(value.providers, 'providers')) {
    if (!record(provider) || typeof provider.id !== 'string' || !provider.id)
      continue;
    const providerName =
      typeof provider.name === 'string' && provider.name
        ? provider.name
        : provider.id;
    for (const model of list(provider.models, 'models'))
      if (record(model) && typeof model.modelId === 'string' && model.modelId)
        models.push({
          providerId: provider.id,
          modelId: model.modelId,
          name:
            typeof model.name === 'string' && model.name
              ? model.name
              : model.modelId,
          providerName,
          ...readLevels(model),
        });
  }
  return { models, defaultModel: readDefaultModel(value, models) };
}

/** A level this UI can name; anything else reads as none. */
export function readThinkingLevel(value: unknown): ThinkingLevel | null {
  return THINKING_LEVELS.find((level) => level === value) ?? null;
}

/** The model picked, once the instance refused a level of `refused`: that
 * level is dropped, one picked since (or another model) stays. */
export function withoutRefusedLevel(
  picked: ModelSelection | null,
  refused: ModelSelection,
): ModelSelection | null {
  return picked?.providerId === refused.providerId &&
    picked.modelId === refused.modelId &&
    picked.thinkingLevel === refused.thinkingLevel
    ? { providerId: refused.providerId, modelId: refused.modelId }
    : picked;
}

/** `selection` with its level only while its model offers it. */
export function offered(
  { providerId, modelId, thinkingLevel }: ModelSelection,
  models: readonly ModelChoice[],
): ModelSelection {
  const model = models.find(
    (choice) => choice.providerId === providerId && choice.modelId === modelId,
  );
  return thinkingLevel && model?.thinkingLevels.includes(thinkingLevel)
    ? { providerId, modelId, thinkingLevel }
    : { providerId, modelId };
}

function readLevels(
  model: Record<string, unknown>,
): Pick<ModelChoice, 'thinkingLevels' | 'defaultThinkingLevel'> {
  const thinkingLevels = Array.isArray(model.thinkingLevels)
    ? model.thinkingLevels.flatMap((value) => readThinkingLevel(value) ?? [])
    : [];
  const byDefault = readThinkingLevel(model.defaultThinkingLevel);
  return {
    thinkingLevels,
    defaultThinkingLevel:
      byDefault && thinkingLevels.includes(byDefault) ? byDefault : null,
  };
}

/** The model a new message uses (`GetModelCatalog`): the instance's
 * default, else the first configured model, else none. */
function readDefaultModel(
  value: Record<string, unknown>,
  models: readonly ModelChoice[],
): ModelSelection | null {
  const selection = value.defaultModel;
  if (
    record(selection) &&
    typeof selection.providerId === 'string' &&
    typeof selection.modelId === 'string' &&
    selection.providerId &&
    selection.modelId
  ) {
    const { providerId, modelId } = selection;
    // The level it names is the model's own default, not one the user
    // picked: a message leaves it to the instance.
    return { providerId, modelId };
  }
  return models[0]
    ? { providerId: models[0].providerId, modelId: models[0].modelId }
    : null;
}
