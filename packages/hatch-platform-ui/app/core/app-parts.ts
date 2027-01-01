/**
 * What an App declares and keeps besides its data (`GetApp`'s inspection):
 * scheduled jobs, the webhook, keys and values, AI roles, device features and
 * the Apps it works with, each with what its page reads and changes.
 */
import { utf8Length } from './bytes';
import { UiError } from './errors';
import type { Instance } from './instance';
import { record } from './types';

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const records = (value: unknown) => list(value).filter(record);
const string = (value: unknown): string =>
  typeof value === 'string' ? value : '';
const text = (value: unknown): string | null => string(value) || null;
const strings = (value: unknown): string[] =>
  list(value).filter((one): one is string => typeof one === 'string');
/** Also a 64-bit number, which JSON carries as a string. */
const number = (value: unknown): number => {
  const parsed = typeof value === 'string' ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : 0;
};
const wrong = (what: string) =>
  new UiError('invalid_response', `The instance sent no ${what}.`);

export type ScheduledJob = {
  name: string;
  /** A cron expression. */
  schedule: string;
  /** What of the backend it calls. */
  target: string;
  nextRun: string | null;
};

export type Webhook = {
  /** On the instance. */
  path: string;
  /** The platform checks a secret; else the backend checks who calls. */
  checked: boolean;
};

/** What of an App another one may use; `there`: its live version has it. */
export type AccessItem = { name: string; there: boolean };
export const ACCESS_KINDS = [
  'rpc',
  'read',
  'write',
  'tasks',
  'webhook',
] as const;
export type AccessKind = (typeof ACCESS_KINDS)[number];

export type AppLink = {
  id: string;
  /** What the calling App's code names it. */
  alias: string | null;
  slug: string | null;
  name: string | null;
  /** Why nothing of it can be called. */
  problem: 'missing' | 'archived' | 'undeployed' | null;
  items: Record<AccessKind, AccessItem[]>;
};

export type NotificationKind = {
  kind: string;
  name: string;
  description: string | null;
};

/** `null`: the live version does without. */
export type AppParts = {
  jobs: ScheduledJob[] | null;
  webhook: Webhook | null;
  /** How many keys there are. */
  keys: number | null;
  /** The names of its AI roles. */
  aiRoles: string[] | null;
  /** `accepts`: notifications can be sent to it. */
  notifications: { kinds: NotificationKind[]; accepts: boolean } | null;
  /** How many tasks it has. */
  tasks: number | null;
  /** It offers an RPC API. */
  api: boolean;
  /** How many documents it publishes. */
  docs: number | null;
  /** It declares features of the user's devices. */
  native: boolean;
  access: { outgoing: AppLink[]; incoming: AppLink[] } | null;
};

const PROBLEMS = ['missing', 'archived', 'undeployed'] as const;

function readLink(value: Record<string, unknown>): AppLink {
  const items = (raw: unknown): AccessItem[] =>
    records(raw).map((item) => ({
      name: string(item.name),
      there: item.present !== false,
    }));
  const tables = record(value.dataTables) ? value.dataTables : {};
  return {
    id: string(value.appId),
    alias: text(value.alias),
    slug: text(value.slug),
    name: text(value.name),
    problem: PROBLEMS.find((one) => one === value.targetStatus) ?? null,
    items: {
      rpc: items(value.rpc),
      read: items(tables.read),
      write: items(tables.write),
      tasks: items(value.tasks),
      webhook: items(value.webhook),
    },
  };
}

/** `view`: the inspection of the App. */
export function readAppParts(view: Record<string, unknown>): AppParts {
  const ops = record(view.ops) ? view.ops : {};
  const manifest = record(view.manifest) ? view.manifest : {};
  const part = (name: string): Record<string, unknown> | null => {
    const value = ops[name];
    return record(value) && value.enabled === true ? value : null;
  };
  const cron = part('cron');
  const webhook = part('webhook');
  const kv = part('kv');
  const access = record(ops.appAccess) ? ops.appAccess : {};
  const outgoing = records(access.outgoing).map(readLink);
  const incoming = records(access.incoming).map(readLink);
  const roles = records(record(manifest.ai) ? manifest.ai.roles : null);
  const notifications = record(manifest.notifications)
    ? manifest.notifications
    : null;
  const tasks = records(
    record(manifest.tasks) ? manifest.tasks.definitions : null,
  );
  const app = record(manifest.app) ? manifest.app : {};
  return {
    jobs:
      cron &&
      records(cron.jobs).map((job) => ({
        name: string(job.name),
        schedule: string(job.schedule),
        target: string(job.method) || string(job.path),
        nextRun: text(job.nextRun),
      })),
    webhook: webhook && {
      path: string(webhook.url),
      checked: webhook.auth !== 'none',
    },
    keys: kv && number(kv.entryCount),
    aiRoles: roles.length > 0 ? roles.map((role) => string(role.name)) : null,
    notifications: notifications && {
      kinds: records(notifications.kinds).map((kind) => ({
        kind: string(kind.kind),
        name: string(kind.name) || string(kind.kind),
        description: text(kind.description),
      })),
      accepts: record(notifications.destination),
    },
    tasks: tasks.length || null,
    api: record(manifest.rpc),
    docs: list(manifest.docs).length || null,
    native: list(app.native).length > 0,
    access:
      outgoing.length + incoming.length > 0 ? { outgoing, incoming } : null,
  };
}

/** One time a scheduled job ran. */
export type JobRun = {
  id: string;
  job: string;
  /** The user started it, not its schedule. */
  manual: boolean;
  ok: boolean;
  /** What the backend answered; `null`: nothing. */
  status: number | null;
  /** The start of the answer, or why there was none. */
  detail: string | null;
  durationMs: number | null;
  createdAt: string;
};

export type Page<T> = { items: T[]; next: string | null };

function readRun(value: unknown): JobRun {
  if (!record(value)) throw wrong('run');
  return {
    id: string(value.id),
    job: string(value.job),
    manual: value.trigger === 'manual',
    ok: value.ok === true,
    status: typeof value.status === 'number' ? value.status : null,
    detail: text(value.detail),
    durationMs:
      value.durationMs === undefined || value.durationMs === null
        ? null
        : number(value.durationMs),
    createdAt: string(value.createdAt),
  };
}

export type KeyValue = {
  key: string;
  /** `null`: a secret one, which the instance does not show. */
  value: string | null;
  secret: boolean;
  updatedAt: string;
};

const readKey = (value: Record<string, unknown>): KeyValue => ({
  key: string(value.key),
  value: typeof value.value === 'string' ? value.value : null,
  secret: value.secret === true,
  updatedAt: string(value.updatedAt),
});

export type AiModel = { id: string; name: string; provider: string };

export type AiRole = {
  name: string;
  kind: 'chat' | 'image';
  description: string;
  /** What its calls use now; `null`: no model of its kind is there. */
  model: AiModel | null;
  /** The user picked it for this role. */
  picked: boolean;
  /** Not picked: it is the default the user set for Apps, else the first. */
  fromSetting: boolean;
  /** It is turned off: calls fail. */
  unavailable: boolean;
  /** The role needs a model that reasons, and this one does not. */
  needsReasoning: boolean;
};

export type AppAi = {
  roles: AiRole[];
  models: Record<AiRole['kind'], AiModel[]>;
};

/** `images`: how many it made; 0 for a chat model. */
export type AiAmount = {
  inputTokens: number;
  outputTokens: number;
  images: number;
};
export type AiTotal = AiAmount & {
  role: string;
  model: string;
  provider: string;
  calls: number;
};
export type AiCall = AiAmount & {
  id: string;
  role: string;
  model: string;
  status: 'ok' | 'error' | 'aborted';
  errorCode: string | null;
  createdAt: string;
};
export type AiUsage = Page<AiCall> & { month: AiTotal[] };

const readModel = (value: Record<string, unknown>): AiModel => ({
  id: string(value.id),
  name: string(value.name) || string(value.modelId),
  provider: string(value.providerName),
});

const readAmount = (value: Record<string, unknown>): AiAmount => ({
  inputTokens: number(value.inputTokens),
  outputTokens: number(value.outputTokens),
  images: number(value.images),
});

function readAi(answer: unknown): AppAi {
  const ai = record(answer) ? answer.ai : null;
  if (!record(ai)) throw wrong('AI roles');
  return {
    roles: records(ai.roles).map((role) => ({
      name: string(role.name),
      kind: role.kind === 'image' ? 'image' : 'chat',
      description: string(role.description),
      model: record(role.model) ? readModel(role.model) : null,
      picked: role.bound === true,
      fromSetting: role.defaultSource === 'setting',
      unavailable: role.unavailable === true,
      needsReasoning: strings(role.missingNeeds).length > 0,
    })),
    models: {
      chat: records(ai.chatModels).map(readModel),
      image: records(ai.imageModels).map(readModel),
    },
  };
}

/** What a capability is limited to: `read: sleep, steps`. */
export type Limits = { name: string; values: string[] }[];

const LIMIT = { key: 512, bytes: 64 * 1024 };
export type KeyProblem = 'key' | 'keyLong' | 'keyLetters' | 'valueLong';
/** Why the instance would not take a new key and its value, or with
 * `key: null` a value for one that is there; `null`: it does. */
export function keyProblem(
  key: string | null,
  value: string,
): KeyProblem | null {
  if (key !== null) {
    const name = key.trim();
    if (!name) return 'key';
    if (name.length > LIMIT.key) return 'keyLong';
    if ([...name].some((letter) => letter < ' ' || letter === '\u007f'))
      return 'keyLetters';
  }
  return utf8Length(value) > LIMIT.bytes ? 'valueLong' : null;
}

export type Capability = {
  id: string;
  state: 'granted' | 'ungranted' | 'lapsed' | 'undeclared';
  /** The live version declares it. */
  declared: boolean;
  /** Each person is asked on their device too. */
  sensitive: boolean;
  /** What it declares. */
  limits: Limits;
  grant: {
    limits: Limits;
    /** What of it holds: granted, and still declared. */
    effective: Limits;
    at: string;
    /** `null`: a user who is gone. */
    by: { agent: true } | { name: string } | null;
  } | null;
  /** The App declares more than is granted. */
  partial: boolean;
};

const STATES = ['granted', 'ungranted', 'lapsed', 'undeclared'] as const;

const readLimits = (value: unknown): Limits =>
  records(value).map((one) => ({
    name: string(one.name),
    values: strings(one.values),
  }));

export function readCapabilities(answer: unknown): Capability[] {
  const grants = record(answer) ? answer.grants : null;
  if (!record(grants)) throw wrong('grants');
  return records(grants.capabilities).map((one) => {
    const limits = readLimits(one.declaredParams);
    const grant = record(one.grant) ? one.grant : null;
    const effective = readLimits(grant?.effectiveParams);
    const by = text(grant?.grantedByName);
    return {
      id: string(one.capability),
      state: STATES.find((state) => state === one.state) ?? 'ungranted',
      declared: one.declared === true,
      sensitive: one.sensitive === true,
      limits,
      grant: grant && {
        limits: readLimits(grant.params),
        effective,
        at: string(grant.grantedAt),
        by:
          grant.grantedBy === 'agent'
            ? { agent: true }
            : by === null
              ? null
              : { name: by },
      },
      partial:
        grant !== null &&
        one.declared === true &&
        limits.some(({ name, values }) => {
          const held = effective.find((other) => other.name === name)?.values;
          return values.some((value) => !held?.includes(value));
        }),
    };
  });
}

/** The largest page the instance sends of keys. */
const KEYS_PAGE = 100;
/** The instance gives a backend five minutes to answer, after it started. */
const RUN_DEADLINE_MS = 330_000;

/** The requests of the pages of `appId`'s parts. */
export function appPartRequests(
  instance: Pick<Instance, 'rpc'>,
  appId: string,
) {
  const call = (
    method: string,
    body: Record<string, unknown> = {},
    signal?: AbortSignal,
    deadlineMs?: number,
  ) =>
    instance.rpc(
      'AppService',
      method,
      { id: appId, ...body },
      signal,
      deadlineMs,
    );
  const keys = async (
    input: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> => {
    const answer = await call('QueryAppKv', { input }, signal);
    const result = record(answer) ? answer.result : null;
    if (!record(result)) throw wrong('keys');
    return result;
  };
  return {
    async runs(
      cursor: string | null,
      signal?: AbortSignal,
    ): Promise<Page<JobRun>> {
      const answer = await call(
        'ListAppCronRuns',
        cursor ? { cursor } : {},
        signal,
      );
      if (!record(answer)) throw wrong('runs');
      return {
        items: list(answer.runs).map(readRun),
        next: text(answer.nextCursor),
      };
    },
    /** Calls the backend now, as the schedule would. */
    async runJob(job: string): Promise<JobRun> {
      const answer = await call(
        'RunAppCronJob',
        { job },
        undefined,
        RUN_DEADLINE_MS,
      );
      return readRun(record(answer) ? answer.run : null);
    },
    async keys(
      cursor: string | null,
      signal?: AbortSignal,
    ): Promise<Page<KeyValue>> {
      const result = await keys(
        { action: 'list', limit: KEYS_PAGE, ...(cursor ? { cursor } : {}) },
        signal,
      );
      return {
        items: records(result.items).map(readKey),
        next: text(result.nextCursor),
      };
    },
    /** `null`: there is none of that name. */
    async key(key: string, signal?: AbortSignal): Promise<KeyValue | null> {
      const found = (await keys({ action: 'get', key }, signal)).record;
      return record(found) ? readKey(found) : null;
    },
    async setKey(key: string, value: string, secret: boolean): Promise<void> {
      await keys({ action: 'set', key, value, secret });
    },
    async removeKey(key: string): Promise<void> {
      await keys({ action: 'delete', key });
    },
    async ai(signal?: AbortSignal): Promise<AppAi> {
      return readAi(await call('GetAppAi', {}, signal));
    },
    /** `null`: the default again. */
    async setModel(role: string, model: string | null): Promise<void> {
      await call('SetAppAiRoleModel', {
        role,
        ...(model === null ? {} : { model }),
      });
    },
    async usage(cursor: string | null, signal?: AbortSignal): Promise<AiUsage> {
      const answer = await call(
        'ListAppAiUsage',
        cursor ? { cursor } : {},
        signal,
      );
      if (!record(answer)) throw wrong('usage');
      return {
        month: records(answer.monthTotals).map((total) => ({
          role: string(total.role),
          model: string(total.modelId),
          provider: string(total.providerName),
          calls: number(total.calls),
          ...readAmount(total),
        })),
        items: records(answer.calls).map((one) => ({
          id: string(one.id),
          role: string(one.role),
          model: string(one.modelId),
          status:
            one.status === 'ok' || one.status === 'aborted'
              ? one.status
              : 'error',
          errorCode: text(one.errorCode),
          createdAt: string(one.createdAt),
          ...readAmount(one),
        })),
        next: text(answer.nextCursor),
      };
    },
    async capabilities(signal?: AbortSignal): Promise<Capability[]> {
      return readCapabilities(await call('ListNativeGrants', {}, signal));
    },
    /** With everything the live version declares for it. */
    async grant(capability: string): Promise<void> {
      await call('GrantNativeCapability', { capability });
    },
    async revoke(capability: string): Promise<void> {
      await call('RevokeNativeCapability', { capability });
    },
  };
}
