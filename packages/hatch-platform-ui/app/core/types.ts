/**
 * What the UI reads from the instance, and the readers that check it.
 * Connect JSON leaves out fields at their default (an empty list, `0`,
 * `false`, an unset message), so every reader fills them back in.
 */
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

export type SessionDetail = {
  id: string;
  title: string;
  providerId: string | null;
  modelId: string | null;
  updatedAt: string;
  messages: JsonValue[];
  activeRun: ActiveRun | null;
  runs: RunTiming[];
};

export type ModelSelection = { providerId: string; modelId: string };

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
    providerId: optionalText(session.providerId, 'provider'),
    modelId: optionalText(session.modelId, 'model'),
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
  };
}

/** The model a new message uses (`GetModelCatalog`): the instance's
 * default, else the first configured model, else none. */
export function readDefaultModel(value: unknown): ModelSelection | null {
  if (!record(value)) throw invalid('model catalog');
  const selection = value.defaultModel;
  if (
    record(selection) &&
    typeof selection.providerId === 'string' &&
    typeof selection.modelId === 'string' &&
    selection.providerId &&
    selection.modelId
  )
    return { providerId: selection.providerId, modelId: selection.modelId };
  for (const provider of list(value.providers, 'providers')) {
    if (!record(provider) || typeof provider.id !== 'string') continue;
    for (const model of list(provider.models, 'models'))
      if (record(model) && typeof model.modelId === 'string' && model.modelId)
        return { providerId: provider.id, modelId: model.modelId };
  }
  return null;
}
