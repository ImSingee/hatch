/** `hatch notification ...`: notification center history and configuration. */
import { parseArgs } from 'node:util';
import { toJson, type JsonValue } from '@bufbuild/protobuf';
import { createClient, type Transport } from '@connectrpc/connect';
import { NotificationService } from '../../hatch-platform-api/gen/hatch/platform/v1/notification_pb';
import { parseRfc3339 } from '../../hatch-platform-api/rfc3339';
import {
  answerOf,
  type ReplyAnswers,
} from '../../hatch-platform-api/notification-reply';
import {
  answersToMessages,
  replyToMessage,
} from '../../hatch-platform-api/notification-reply-proto';
import {
  describeIssue,
  notificationReplySchema,
} from '../../hatch-platform-api/notification-reply-schema';
import { configPath, resolveCredential } from './config';
import { platformTransport } from './client';
import { CliError } from './error';
import { readTextInput } from './input';
import {
  cardCatalog,
  cardCatalogText,
  cardCheckText,
  checkCard,
  CONTENT_INPUT_MAX_BYTES,
  contentLines,
  contentPlan,
  formatOf,
  headlineOf,
  replyFormLines,
} from './notification-content';

type Method = keyof typeof NotificationService.method;
type Values = Record<string, string | boolean | string[] | undefined>;

/** One resolved RPC call plus its human-readable rendering. */
export type NotificationCall = {
  method: Method;
  request: Record<string, unknown>;
  /**
   * Read `--*-file` inputs and validate them before any RPC; returns the
   * request fields they supply.
   */
  prepare?: (signal: AbortSignal) => Promise<Record<string, unknown>>;
  /** Fails when the response shows that the platform did not do it. */
  verify?: (response: Record<string, unknown>) => void;
  text: (response: Record<string, unknown>) => string;
};

type Spec = {
  positionals: readonly string[];
  options?: Record<string, { type: 'string' | 'boolean'; multiple?: boolean }>;
  build: (positionals: string[], values: Values) => NotificationCall;
};

const KIND_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

function invalid(message: string): never {
  throw new CliError('invalid_arguments', message);
}

/** `kind[:Display name]`; the display name defaults to the kind. */
export function parseKindSpec(value: string) {
  const separator = value.indexOf(':');
  const kind = separator === -1 ? value : value.slice(0, separator);
  const name = (separator === -1 ? value : value.slice(separator + 1)).trim();
  if (!KIND_RE.test(kind))
    invalid(
      `Invalid kind "${kind}": use 1-64 lowercase letters, digits, ".", "_" or "-".`,
    );
  if (!name || name.length > 80)
    invalid(`Kind "${kind}" needs a display name of 1-80 characters.`);
  return { kind, name };
}

/** Pushover-style priorities; emergency (2) is not supported. */
const PRIORITIES = [
  { value: -2, name: 'lowest', effect: 'history only, not pushed to phones' },
  { value: -1, name: 'low', effect: 'quiet on phones' },
  { value: 0, name: 'normal', effect: '' },
  { value: 1, name: 'high', effect: 'time-sensitive on phones' },
] as const;

/**
 * `--priority` as a name or its number. Names avoid the `--priority=-1`
 * spelling that negative numbers need.
 */
export function parsePriority(value: string): number {
  const text = value.trim().toLowerCase();
  const match = PRIORITIES.find(
    (entry) => entry.name === text || String(entry.value) === text,
  );
  if (!match)
    invalid(
      `Invalid --priority "${value}": use lowest (-2), low (-1), normal (0) or high (1). Emergency priority 2 is not supported.`,
    );
  return match.value;
}

/** Proto3 JSON omits a zero priority. */
function priorityOf(row: Row | undefined): number {
  return Number(row?.priority ?? 0);
}

function priorityText(priority: number): string {
  const entry = PRIORITIES.find((candidate) => candidate.value === priority);
  if (!entry) return String(priority);
  return `${entry.name} (${priority})${entry.effect ? ` · ${entry.effect}` : ''}`;
}

/** Delivery status, a non-normal priority and whether it was edited/recalled. */
function revisionLabel(row: Row | undefined): string {
  const parts = [field(row, 'status')];
  const priority = priorityOf(row);
  if (priority !== 0)
    parts.push(
      PRIORITIES.find((entry) => entry.value === priority)?.name ??
        `priority ${priority}`,
    );
  if (field(row, 'recalledAt')) parts.push('recalled');
  else if (field(row, 'editedAt')) parts.push('edited');
  return parts.join(', ');
}

const KIND_DESCRIPTION_MAX = 500;

/**
 * Resolve `--kind` specs plus `--kind-description <kind>=<text>` into the full
 * kind list. Every described kind must be declared in the same command,
 * because the list always replaces the channel's kinds as a whole.
 */
export function parseKindList(
  specs: readonly string[],
  descriptions: readonly string[],
) {
  const kinds = specs.map(parseKindSpec);
  const declared = new Set(kinds.map((entry) => entry.kind));
  const described = new Map<string, string>();
  for (const value of descriptions) {
    const separator = value.indexOf('=');
    if (separator === -1)
      invalid(`--kind-description "${value}" must be <kind>=<text>.`);
    const kind = value.slice(0, separator);
    const text = value.slice(separator + 1).trim();
    if (!declared.has(kind))
      invalid(
        `--kind-description names "${kind}", which is not in the --kind list.`,
      );
    if (described.has(kind))
      invalid(`Kind "${kind}" has more than one --kind-description.`);
    if (!text || text.length > KIND_DESCRIPTION_MAX)
      invalid(
        `Kind "${kind}" needs a description of 1-${KIND_DESCRIPTION_MAX} characters.`,
      );
    described.set(kind, text);
  }
  return kinds.map((entry) => {
    const description = described.get(entry.kind);
    return description === undefined ? entry : { ...entry, description };
  });
}

function exclusive(values: Values, ...flags: string[]) {
  const present = flags.filter((flag) => values[flag] !== undefined);
  if (present.length > 1)
    invalid(`Use only one of ${flags.map((flag) => `--${flag}`).join(', ')}.`);
}

function enabledFlag(values: Values): boolean | undefined {
  exclusive(values, 'enable', 'disable');
  return values.enable ? true : values.disable ? false : undefined;
}

function lifecycleFlag(values: Values): boolean | undefined {
  exclusive(values, 'lifecycle-events', 'no-lifecycle-events');
  return values['lifecycle-events']
    ? true
    : values['no-lifecycle-events']
      ? false
      : undefined;
}

/** A flag holding a JSON object, passed on as its original text. */
function jsonObjectFlag(values: Values, flag: string): string | undefined {
  const text = str(values, flag);
  if (text === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    invalid(`--${flag} must be a JSON object.`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
    invalid(`--${flag} must be a JSON object.`);
  return text;
}

const JSON_INPUT_MAX_BYTES = 64 * 1024;

/**
 * JSON from `--<flag> <json>` or `--<flag>-file <path|->`. Returns a loader,
 * or undefined when neither flag is given.
 */
function jsonInput(
  values: Values,
  flag: string,
): ((signal: AbortSignal) => Promise<unknown>) | undefined {
  exclusive(values, flag, `${flag}-file`);
  const parse = (text: string, source: string) => {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      invalid(`${source} must be valid JSON.`);
    }
  };
  const inline = str(values, flag);
  if (inline !== undefined) {
    const value = parse(inline, `--${flag}`);
    return async () => value;
  }
  const path = str(values, `${flag}-file`);
  const workdir = str(values, 'workdir') ?? '.';
  if (path === undefined) return undefined;
  if (!path) invalid(`--${flag}-file needs a path or -.`);
  return async (signal) =>
    parse(
      await readTextInput(path, workdir, signal, JSON_INPUT_MAX_BYTES),
      `--${flag}-file`,
    );
}

/** Validate a reply form exactly as the platform does. */
export function parseReplyForm(value: unknown, flag = 'reply') {
  const parsed = notificationReplySchema.safeParse(value);
  if (!parsed.success) invalid(`--${flag}: ${describeIssue(parsed.error)}`);
  return parsed.data;
}

/**
 * The `prepare` step of send and update: read and check `--reply-file` (or
 * `--reply`) and a content file before any request.
 */
function preparation(
  values: Values,
  reply: ((signal: AbortSignal) => Promise<unknown>) | undefined,
  content:
    | ((signal: AbortSignal) => Promise<Record<string, unknown>>)
    | undefined,
): Pick<NotificationCall, 'prepare'> {
  if (!reply && !content) return {};
  return {
    prepare: async (signal) => ({
      ...(reply
        ? {
            reply: replyToMessage(
              parseReplyForm(
                await reply(signal),
                values.reply === undefined ? 'reply-file' : 'reply',
              ),
            ),
          }
        : {}),
      ...(content ? await content(signal) : {}),
    }),
  };
}

/**
 * Answers from `--answers <json>`/`--answers-file`, or from repeated
 * `--answer <field>=<value>`; repeating a field makes a list (a multiple
 * field). The platform checks them against the notification's form.
 */
export function parseAnswerFlags(values: readonly string[]): ReplyAnswers {
  const answers: ReplyAnswers = {};
  for (const entry of values) {
    const separator = entry.indexOf('=');
    if (separator <= 0)
      invalid(`--answer "${entry}" must be <field-id>=<value>.`);
    const fieldId = entry.slice(0, separator);
    const value = entry.slice(separator + 1);
    const current = answerOf(answers, fieldId);
    answers[fieldId] =
      current === undefined
        ? value
        : Array.isArray(current)
          ? [...current, value]
          : [current, value];
  }
  return answers;
}

export function checkAnswersObject(value: unknown, flag: string): ReplyAnswers {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    invalid(`--${flag} must be a JSON object keyed by field id.`);
  for (const [fieldId, answer] of Object.entries(value)) {
    const ok =
      typeof answer === 'string' ||
      (Array.isArray(answer) &&
        answer.every((entry) => typeof entry === 'string'));
    if (!ok)
      invalid(
        `--${flag}: answer "${fieldId}" must be a string or a list of option ids.`,
      );
  }
  return value as ReplyAnswers;
}

type ReplyRow = {
  fields?: {
    id?: string;
    type?: string;
    label?: string;
    required?: boolean;
    options?: { id?: string; label?: string }[];
  }[];
};

/** Answers in proto JSON (`{value}` / `{optionIds: {ids}}`) as labels. */
function answerLines(reply: ReplyRow | undefined, answers: unknown): string[] {
  const map =
    answers && typeof answers === 'object'
      ? (answers as Record<
          string,
          { value?: string; optionIds?: { ids?: string[] } }
        >)
      : {};
  return (reply?.fields ?? []).flatMap((replyField) => {
    const answer = answerOf(map, replyField.id ?? '');
    if (!answer) return [];
    const labels = new Map(
      (replyField.options ?? []).map((option) => [option.id, option.label]),
    );
    const ids =
      answer.optionIds?.ids ??
      (answer.value !== undefined ? [answer.value] : []);
    const value =
      replyField.type === 'text'
        ? (answer.value ?? '')
        : ids
            .map(
              (optionId) => `${labels.get(optionId) ?? optionId} [${optionId}]`,
            )
            .join(', ');
    return [`  ${replyField.label} [${replyField.id}]: ${value}`];
  });
}

/** Reply state shown next to the delivery status. */
function replyLabel(row: Row | undefined): string {
  if (!row?.reply) return '';
  if (field(row, 'respondedAt')) return 'answered';
  return field(row, 'recalledAt') ? '' : 'awaiting answer';
}

function responseRouteLine(row: Row) {
  const source =
    field(row, 'sourceType') === 'any'
      ? 'any source'
      : `${field(row, 'sourceType')}:${field(row, 'sourceId') || '*'}`;
  return [
    field(row, 'id'),
    row.enabled === false ? 'disabled' : 'enabled',
    `${source} / ${field(row, 'kind') || '*'}`,
    field(row, 'targetType') === 'agent'
      ? `→ agent:${field(row, 'agentSessionId') || 'chat per notification'}`
      : `→ destination:${field(row, 'destinationId')}`,
    field(row, 'name'),
  ];
}

/** A value, its `--clear-` flag (sent as ""), or undefined to keep it. */
function clearable(values: Values, flag: string): string | undefined {
  exclusive(values, flag, `clear-${flag}`);
  return values[`clear-${flag}`] ? '' : str(values, flag);
}

function str(values: Values, flag: string): string | undefined {
  const value = values[flag];
  return typeof value === 'string' ? value : undefined;
}

function list(values: Values, flag: string): string[] | undefined {
  const value = values[flag];
  return Array.isArray(value) ? value : undefined;
}

/** The ids of a repeatable flag, at most `max`; a blank one is an error, as in
 * `oneOf`. */
function idList(
  values: Values,
  flag: string,
  max: number,
): string[] | undefined {
  const ids = list(values, flag);
  if (ids?.some((id) => !id.trim())) invalid(`--${flag} needs an id.`);
  if (ids?.some((id) => id.length > 64))
    invalid(`--${flag} takes ids of at most 64 characters.`);
  if (ids && ids.length > max)
    invalid(`Supply --${flag} at most ${max} times.`);
  return ids;
}

/**
 * The one id flag of `flags` that is present. A present but blank id is an
 * error, never an omitted flag, so `--destination "$UNSET"` fails loudly.
 */
function oneOf<const Flag extends string>(
  values: Values,
  flags: readonly Flag[],
): { flag: Flag; id: string } | undefined {
  exclusive(values, ...flags);
  for (const flag of flags) {
    const id = str(values, flag);
    if (id === undefined) continue;
    if (!id.trim()) invalid(`--${flag} needs a non-empty id.`);
    return { flag, id };
  }
  return undefined;
}

/** A route's `--group` or `--destination`. */
function target(values: Values) {
  const to = oneOf(values, ['group', 'destination']);
  return to && { targetType: to.flag, targetId: to.id };
}

function sourceType(value: string | undefined, allowed: readonly string[]) {
  if (value !== undefined && !allowed.includes(value))
    invalid(`--source-type must be one of ${allowed.join(', ')}.`);
  return value;
}

type Row = Record<string, unknown>;
const rows = (value: unknown) => (Array.isArray(value) ? (value as Row[]) : []);
const field = (row: Row | undefined, key: string) =>
  row?.[key] === undefined || row[key] === null ? '' : String(row[key]);
const table = (lines: string[][]) => {
  if (lines.length === 0) return '(none)';
  const widths = lines[0].map((_, index) =>
    Math.max(...lines.map((line) => line[index]?.length ?? 0)),
  );
  return lines
    .map((line) =>
      line
        .map((cell, index) =>
          index === line.length - 1 ? cell : cell.padEnd(widths[index]),
        )
        .join('  ')
        .trimEnd(),
    )
    .join('\n');
};

/** The one App a device hears from, when its iOS app is made for one. */
function onlyAppText(device: Row | undefined): string {
  const app = device?.onlyApp as Row | undefined;
  return app ? `only App ${field(app, 'slug')}` : '';
}

/** Why a device cannot be pushed to, when it lacks an APNs key. */
function pushProblem(device: Row | undefined): string {
  switch (field(device, 'pushCredential')) {
    case 'no_credential':
      return 'no APNs key for this app';
    case 'no_environment_key':
      return `no APNs ${field(device, 'environment')} key for this app`;
    case 'misconfigured':
      return 'default APNs settings are invalid';
    default:
      return '';
  }
}

const BUNDLE_ID_RE = /^[A-Za-z0-9.-]{1,155}$/;
/** An APNs .p8 file is under 300 bytes. */
const APNS_KEY_MAX_BYTES = 4096;

const apnsKeyOptions = {
  team: { type: 'string' },
  'key-id': { type: 'string' },
  'key-file': { type: 'string' },
  environment: { type: 'string' },
} as const;

/** Apple's 10-character team and key ids. */
function appleId(values: Values, flag: 'team' | 'key-id'): string | undefined {
  const value = str(values, flag);
  if (value !== undefined && !/^[A-Z0-9]{10}$/.test(value))
    invalid(
      `Invalid --${flag} "${value}": use Apple's 10 capital letters and digits.`,
    );
  return value;
}

function apnsEnvironments(values: Values) {
  const value = str(values, 'environment');
  if (value === undefined) return undefined;
  if (value !== 'production' && value !== 'sandbox' && value !== 'both')
    invalid(
      `Invalid --environment "${value}": use production, sandbox or both.`,
    );
  return { production: value !== 'sandbox', sandbox: value !== 'production' };
}

/** Read the .p8 file; its content never reaches a message. */
async function readApnsKey(path: string, values: Values, signal: AbortSignal) {
  if (path === '-' && process.stdin.isTTY)
    throw new CliError(
      'stdin_required',
      'Pipe the .p8 key file for --key-file -.',
    );
  let privateKey: string;
  try {
    privateKey = await readTextInput(
      path,
      str(values, 'workdir') ?? '.',
      signal,
      APNS_KEY_MAX_BYTES,
    );
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    const reasons: Record<string, string> = {
      input_unreadable: 'Cannot read --key-file.',
      input_too_large: `--key-file is not a .p8 key file (more than ${APNS_KEY_MAX_BYTES} bytes).`,
      invalid_input: '--key-file is not a .p8 key file (not UTF-8 text).',
    };
    throw new CliError(
      error.code,
      reasons[error.code] ?? error.message,
      error.exitCode,
    );
  }
  if (!/^\s*-----BEGIN PRIVATE KEY-----/.test(privateKey))
    throw new CliError(
      'invalid_input',
      '--key-file is not a .p8 key file (-----BEGIN PRIVATE KEY-----).',
    );
  return { privateKey };
}

function apnsEnvironmentText(row: Row): string {
  return (
    [
      row.production === true ? 'production' : '',
      row.sandbox === true ? 'sandbox' : '',
    ]
      .filter(Boolean)
      .join('+') || 'no key'
  );
}

function deviceCountText(row: Row): string {
  const count = Number(row.deviceCount ?? 0);
  return `${count} ${count === 1 ? 'device' : 'devices'}`;
}

function apnsCredentialCells(row: Row): string[] {
  const lost = Number(row.devicesWithoutKey ?? 0);
  return [
    field(row, 'id'),
    field(row, 'topic'),
    `team ${field(row, 'teamId')}`,
    `key ${field(row, 'keyId')}`,
    apnsEnvironmentText(row),
    deviceCountText(row),
    ...(Number(row.deviceCount ?? 0) > 0
      ? [`${lost} without a key if deleted`]
      : []),
  ];
}

const apnsCredentialLine = (row: Row) => table([apnsCredentialCells(row)]);

/** A stored key for the default's own app comes first. */
function apnsOverrideCells(fallback: Row): string[] {
  const production = fallback.overriddenProduction === true;
  const sandbox = fallback.overriddenSandbox === true;
  return production || sandbox
    ? [
        `not used for ${apnsEnvironmentText({ production, sandbox })}: the stored key comes first`,
      ]
    : [];
}

function apnsCredentialsText(response: Record<string, unknown>): string {
  const fallback = (response.defaultCredential ?? {}) as Row;
  const source =
    field(fallback, 'source') === 'builtin' ? 'built in' : 'HATCH_APNS_*';
  return table([
    field(fallback, 'error')
      ? [
          'default',
          `invalid HATCH_APNS_* settings: ${field(fallback, 'error')}`,
        ]
      : [
          'default',
          field(fallback, 'topic'),
          `team ${field(fallback, 'teamId') || '-'}`,
          source,
          apnsEnvironmentText(fallback),
          deviceCountText(fallback),
          ...apnsOverrideCells(fallback),
        ],
    ...rows(response.credentials).map(apnsCredentialCells),
  ]);
}

function destinationLines(response: Record<string, unknown>, key: string) {
  return table(
    rows(response[key]).map((row) => {
      const detail =
        field(row.webhook as Row, 'url') ||
        field(row.app as Row, 'slug') ||
        [
          field(row.device as Row, 'userName'),
          field(row.device as Row, 'environment'),
          field(row.device as Row, 'topic'),
          onlyAppText(row.device as Row | undefined),
          pushProblem(row.device as Row | undefined),
        ]
          .filter(Boolean)
          .join(' · ');
      // Devices always take edits and recalls; say so only where it varies.
      const changes = [
        row.type !== 'device' && row.lifecycleEvents === true
          ? 'edits+recalls'
          : '',
        row.type === 'app' && row.acceptsResponses === true ? 'responses' : '',
      ]
        .filter(Boolean)
        .join(' · ');
      return [
        field(row, 'id'),
        field(row, 'type'),
        row.enabled === false ? 'disabled' : 'enabled',
        field(row, 'name'),
        [detail, changes].filter(Boolean).join(' · '),
      ];
    }),
  );
}

function routeLine(row: Row) {
  const source =
    field(row, 'sourceType') === 'any'
      ? 'any source'
      : `${field(row, 'sourceType')}:${field(row, 'sourceId') || '*'}`;
  return [
    field(row, 'id'),
    row.enabled === false ? 'disabled' : 'enabled',
    `${source} / ${field(row, 'kind') || '*'}`,
    `→ ${field(row, 'targetType')}:${field(row, 'targetId')}`,
    field(row, 'name'),
  ];
}

function channelSecret(response: Record<string, unknown>, label: string) {
  const channel = response.channel as Row | undefined;
  return [
    ...(channel
      ? [`Channel ${field(channel, 'id')} (${field(channel, 'name')})`]
      : []),
    ...(channel ? [`Push URL: ${field(channel, 'pushUrl')}`] : []),
    `${label}: ${field(response, 'token')}`,
    'Store it now; it is not shown again. Send it as x-hatch-secret.',
    ...(channel
      ? []
      : ['The push URL is unchanged; see hatch notification channel list.']),
  ].join('\n');
}

const done = (message: string) => () => message;
const id = { positionals: ['id'] } as const;

/** `--limit` as a page size (1–100), or 0 for the server default. */
function pageLimit(values: Values): number {
  const limit = str(values, 'limit');
  if (limit === undefined) return 0;
  const parsed = Number(limit);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100)
    invalid('--limit must be an integer between 1 and 100.');
  return parsed;
}

const page = (lines: string, response: Row) => {
  const next = field(response, 'nextCursor');
  return next ? `${lines}\nMore: --cursor ${next}` : lines;
};

/** The caller's read position: what is unread and where reading stopped;
 * `from` names the position the count starts at when it is not the
 * caller's own. */
function readStateText(response: Row, from?: string): string {
  const state = response.state as Row | undefined;
  const count = Number(state?.unreadCount ?? 0);
  const through = field(state, 'readThroughId');
  const first = field(state, 'firstUnreadId');
  const after = from ? ` after ${from}` : '';
  return [
    count === 0
      ? `No unread notifications${after}.`
      : `${count} unread${after}; the oldest is ${first}.`,
    through
      ? `Read through ${through} (${field(state, 'readThroughAt')}).`
      : `Read through ${field(state, 'readThroughAt')}.`,
  ].join('\n');
}

/** An RFC 3339 time a flag gave (a real calendar date, with an offset),
 * in UTC. */
function rfc3339Time(value: string, flag: string, what: string): string {
  const at = parseRfc3339(value);
  if (!at)
    invalid(
      `${flag} must be an RFC 3339 time with an offset (2026-12-08T09:30:00Z), ${what}.`,
    );
  return at.toISOString();
}

const specs: Record<string, Spec> = {
  list: {
    positionals: [],
    options: {
      'source-type': { type: 'string' },
      source: { type: 'string' },
      kind: { type: 'string' },
      status: { type: 'string' },
      'reply-state': { type: 'string' },
      order: { type: 'string' },
      limit: { type: 'string' },
      cursor: { type: 'string' },
    },
    build: (_positionals, values) => {
      const order = str(values, 'order');
      if (order !== undefined && !['created', 'activity'].includes(order))
        invalid('--order must be created or activity.');
      const byActivity = order === 'activity';
      const replyState = str(values, 'reply-state');
      if (
        replyState !== undefined &&
        !['awaiting', 'answered'].includes(replyState)
      )
        invalid('--reply-state must be awaiting or answered.');
      const status = str(values, 'status');
      if (
        status !== undefined &&
        !['unrouted', 'pending', 'delivered', 'partial', 'failed'].includes(
          status,
        )
      )
        invalid(
          '--status must be unrouted, pending, delivered, partial or failed.',
        );
      return {
        method: 'listNotifications',
        request: {
          sourceType: sourceType(str(values, 'source-type'), [
            'app',
            'channel',
            'platform',
            'user',
          ]),
          sourceId: str(values, 'source'),
          kind: str(values, 'kind'),
          status,
          replyState,
          order,
          cursor: str(values, 'cursor'),
          limit: pageLimit(values),
        },
        text: (response) =>
          page(
            table(
              rows(response.notifications).map((row) => [
                field(row, 'id'),
                field(row, byActivity ? 'activityAt' : 'createdAt'),
                [revisionLabel(row), replyLabel(row)]
                  .filter(Boolean)
                  .join(', '),
                `${field(row, 'sourceName')} / ${field(row, 'kind')}`,
                formatOf(row),
                headlineOf(row),
              ]),
            ),
            response,
          ),
      };
    },
  },
  get: {
    ...id,
    build: ([notificationId]) => ({
      method: 'getNotification',
      request: { id: notificationId },
      text: (response) => {
        const detail = response.notification as Row | undefined;
        const summary = detail?.summary as Row | undefined;
        const revision = Number(summary?.revision ?? 1);
        const answerDeliveries = rows(detail?.responseDeliveries).map((row) => [
          field(row, 'id'),
          field(row, 'status'),
          `${field(row, 'destinationType')}:${field(row, 'destinationName')}`,
          `attempts ${field(row, 'attempts')}`,
          [
            field(row, 'result') && `result: ${field(row, 'result')}`,
            field(row, 'lastError') && `error: ${field(row, 'lastError')}`,
          ]
            .filter(Boolean)
            .join(' · '),
        ]);
        const reply = summary?.reply as ReplyRow | undefined;
        const answered = detail?.response as Row | undefined;
        const replySection = reply
          ? [
              '',
              `Reply form (round ${field(summary, 'replyRound') || 1}):`,
              ...replyFormLines(reply),
              ...(answered
                ? [
                    `Answered by ${field(answered, 'respondedByName')} via ${field(answered, 'via')} at ${field(answered, 'respondedAt')}:`,
                    ...answerLines(reply, answered.answers),
                    '',
                    'Answer deliveries:',
                    table(answerDeliveries),
                  ]
                : field(summary, 'recalledAt')
                  ? ['Not answered; recalled.']
                  : [
                      `Not answered yet. Answer with: hatch notification respond ${field(summary, 'id')} --round ${field(summary, 'replyRound') || 1} --answer <field-id>=<value>`,
                    ]),
            ]
          : [];
        const deliveries = rows(detail?.deliveries).map((row) => {
          const received = Number(row.deliveredRevision ?? 0);
          // Destinations that take edits and recalls are re-queued for each
          // change, so one that finished behind the latest revision takes none.
          const changes =
            revision <= 1 || !received
              ? ''
              : received >= revision
                ? `revision ${received} (latest)`
                : row.status === 'succeeded'
                  ? `revision ${received} of ${revision}; takes no edits or recalls`
                  : `revision ${received} of ${revision}`;
          const extra = [
            changes,
            field(row, 'result') && `result: ${field(row, 'result')}`,
            field(row, 'lastError') && `error: ${field(row, 'lastError')}`,
          ]
            .filter(Boolean)
            .join(' · ');
          return [
            field(row, 'id'),
            field(row, 'status'),
            `${field(row, 'destinationType')}:${field(row, 'destinationName')}`,
            `attempts ${field(row, 'attempts')}`,
            extra,
          ];
        });
        return [
          `${headlineOf(summary)} (${revisionLabel(summary)})`,
          `Source: ${field(summary, 'sourceName')} (${field(summary, 'sourceType')}) · Kind: ${field(summary, 'kindName')} [${field(summary, 'kind')}]`,
          `Priority: ${priorityText(priorityOf(summary))}`,
          `Occurred: ${field(summary, 'occurredAt')}`,
          ...(field(summary, 'editedAt')
            ? [`Edited: ${field(summary, 'editedAt')}`]
            : []),
          ...(Number(summary?.earlierVersions ?? 0) > 0
            ? [
                `Earlier versions: ${field(summary, 'earlierVersions')} (hatch notification revisions ${field(summary, 'id')})`,
              ]
            : []),
          ...(field(summary, 'recalledAt')
            ? [`Recalled: ${field(summary, 'recalledAt')}`]
            : []),
          ...contentLines(summary),
          ...(field(summary, 'url')
            ? [
                `URL: ${field(summary, 'url')}${
                  summary?.autoOpenUrl === true ? ' (opens on phone tap)' : ''
                }`,
              ]
            : []),
          ...replySection,
          '',
          'Deliveries:',
          table(deliveries),
        ].join('\n');
      },
    }),
  },
  test: {
    positionals: ['destination-id'],
    build: ([destinationId]) => ({
      method: 'sendTestNotification',
      request: { destinationId },
      text: (response) =>
        `Sent test notification ${field(response, 'notificationId')}.`,
    }),
  },
  send: {
    positionals: [],
    options: {
      channel: { type: 'string' },
      group: { type: 'string' },
      destination: { type: 'string' },
      kind: { type: 'string' },
      title: { type: 'string' },
      body: { type: 'string' },
      summary: { type: 'string' },
      markdown: { type: 'string' },
      'markdown-file': { type: 'string' },
      card: { type: 'string' },
      'card-file': { type: 'string' },
      url: { type: 'string' },
      'no-auto-open-url': { type: 'boolean' },
      priority: { type: 'string' },
      data: { type: 'string' },
      'dedupe-key': { type: 'string' },
      'occurred-at': { type: 'string' },
      reply: { type: 'string' },
      'reply-file': { type: 'string' },
    },
    build: (_positionals, values) => {
      const to = oneOf(values, ['channel', 'group', 'destination']);
      if (!to) invalid('Supply one of --channel, --group or --destination.');
      const reply = jsonInput(values, 'reply');
      const content = contentPlan(values, 'send', reply !== undefined);
      const kind = str(values, 'kind');
      // A Channel only accepts its declared kinds; elsewhere kind is a label.
      if (to.flag === 'channel' && !kind)
        invalid('Supply --kind when sending to a channel.');
      if (kind !== undefined && !KIND_RE.test(kind))
        invalid(
          `Invalid kind "${kind}": use 1-64 lowercase letters, digits, ".", "_" or "-".`,
        );
      const data = jsonObjectFlag(values, 'data');
      const priority = str(values, 'priority');
      return {
        method: 'sendNotification',
        request: {
          [`${to.flag}Id`]: to.id,
          kind,
          title: str(values, 'title'),
          body: str(values, 'body'),
          ...content.request,
          url: str(values, 'url'),
          // Unset lets the platform open --url on phone tap by default.
          autoOpenUrl: values['no-auto-open-url'] ? false : undefined,
          priority:
            priority === undefined ? undefined : parsePriority(priority),
          dataJson: data,
          dedupeKey: str(values, 'dedupe-key'),
          occurredAt: str(values, 'occurred-at'),
        },
        ...preparation(values, reply, content.load),
        text: (response) => {
          const notificationId = field(response, 'notificationId');
          if (response.deduplicated === true)
            return `Notification ${notificationId} already exists for this dedupe key; nothing new was sent.`;
          const count = Number(response.deliveryCount ?? 0);
          if (count === 0 && to.flag === 'group')
            return [
              `Sent notification ${notificationId}, but nothing was delivered: the group has no enabled destinations.`,
              'Check hatch notification group list and hatch notification destination list.',
            ].join('\n');
          if (count === 0)
            return [
              `Sent notification ${notificationId}, but nothing was delivered: no route matched it, or every matched destination is disabled.`,
              'Check hatch notification route list and hatch notification destination list.',
            ].join('\n');
          return `Sent notification ${notificationId} to ${count} destination${count === 1 ? '' : 's'}.`;
        },
      };
    },
  },
  update: {
    positionals: ['notification-id'],
    options: {
      silent: { type: 'boolean' },
      title: { type: 'string' },
      body: { type: 'string' },
      'clear-body': { type: 'boolean' },
      summary: { type: 'string' },
      'clear-summary': { type: 'boolean' },
      markdown: { type: 'string' },
      'markdown-file': { type: 'string' },
      card: { type: 'string' },
      'card-file': { type: 'string' },
      url: { type: 'string' },
      'clear-url': { type: 'boolean' },
      'auto-open-url': { type: 'boolean' },
      'no-auto-open-url': { type: 'boolean' },
      data: { type: 'string' },
      'clear-data': { type: 'boolean' },
      reply: { type: 'string' },
      'reply-file': { type: 'string' },
      'clear-reply': { type: 'boolean' },
    },
    build: ([id], values) => {
      exclusive(values, 'auto-open-url', 'no-auto-open-url');
      const reply = jsonInput(values, 'reply');
      const clearReply = values['clear-reply'] === true;
      if (reply && clearReply)
        invalid('Use either --reply/--reply-file or --clear-reply, not both.');
      const content = contentPlan(values, 'update', reply !== undefined);
      exclusive(values, 'data', 'clear-data');
      const request = {
        id,
        silent: values.silent === true,
        title: str(values, 'title'),
        body: clearable(values, 'body'),
        ...content.request,
        url: clearable(values, 'url'),
        autoOpenUrl: values['auto-open-url']
          ? true
          : values['no-auto-open-url']
            ? false
            : undefined,
        dataJson: values['clear-data'] ? '' : jsonObjectFlag(values, 'data'),
        clearReply: clearReply || undefined,
      };
      const { id: _, silent, ...changes } = request;
      if (
        silent &&
        !reply &&
        !content.changes &&
        Object.values(changes).every((value) => value === undefined)
      )
        invalid(
          'Supply at least one change: --title, --[clear-]body, --[clear-]summary, --markdown[-file], --card[-file], --[clear-]url, --[no-]auto-open-url, --[clear-]data or --reply/--clear-reply.',
        );
      return {
        method: 'updateNotification',
        request,
        ...preparation(values, reply, content.load),
        text: (response) =>
          response.changed === true
            ? `Updated notification ${id} (revision ${field(response, 'revision')}). ${silent ? 'Content changes without another phone alert.' : 'Phones alert again with the latest content.'} Destinations that take edits receive the update.`
            : `Notification ${id} already has this content; nothing was sent.`,
      };
    },
  },
  recall: {
    positionals: ['notification-id'],
    build: ([id]) => ({
      method: 'recallNotification',
      request: { id },
      text: (response) =>
        response.changed === true
          ? `Recalled notification ${id} (revision ${field(response, 'revision')}). Phones remove it, destinations that have not received it never will, and those that take recalls are told.`
          : `Notification ${id} was already recalled; nothing was sent.`,
    }),
  },
  respond: {
    positionals: ['notification-id'],
    options: {
      answer: { type: 'string', multiple: true },
      answers: { type: 'string' },
      'answers-file': { type: 'string' },
      round: { type: 'string' },
    },
    build: ([notificationId], values) => {
      // Required: an answer without the round read could land on a newer
      // question that reuses the same field and option ids.
      const roundFlag = str(values, 'round');
      const round = Number(roundFlag);
      if (
        roundFlag !== undefined &&
        (!Number.isInteger(round) || round < 1 || round > 2 ** 31 - 1)
      )
        invalid(
          '--round must be a positive integer (the reply round from get).',
        );
      const shorthand = list(values, 'answer');
      const loader = jsonInput(values, 'answers');
      if (shorthand && loader)
        invalid('Use either --answer or --answers/--answers-file, not both.');
      if (!shorthand && !loader)
        invalid(
          'Supply --answer <field-id>=<value>... or --answers <json> / --answers-file <path|->.',
        );
      if (roundFlag === undefined)
        invalid(
          'Supply --round <n>, the reply round get printed for the form you answer.',
        );
      const flag = values.answers !== undefined ? 'answers' : 'answers-file';
      const pairs = shorthand ? parseAnswerFlags(shorthand) : undefined;
      return {
        method: 'respondToNotification',
        request: { id: notificationId, via: 'cli', round },
        prepare: async (signal) => ({
          answers: answersToMessages(
            pairs ?? checkAnswersObject(await loader!(signal), flag),
          ),
        }),
        text: (response) => {
          const answered = response.response as Row | undefined;
          return `Answered notification ${notificationId} as ${field(answered, 'respondedByName')}. Response routes deliver the answer; see hatch notification get ${notificationId}.`;
        },
      };
    },
  },
  revisions: {
    ...id,
    options: { limit: { type: 'string' }, cursor: { type: 'string' } },
    build: ([notificationId], values) => ({
      method: 'listNotificationRevisions',
      request: {
        id: notificationId,
        cursor: str(values, 'cursor'),
        limit: pageLimit(values),
      },
      text: (response) => {
        const revisions = rows(response.revisions);
        const answers = rows(response.responses);
        const lines = revisions.map(
          (row) =>
            `revision ${field(row, 'revision')} (${field(row, 'activityAt')} → ${field(row, 'replacedAt')}, round ${field(row, 'replyRound')}): ${
              formatOf(row) === 'text' ? '' : `[${formatOf(row)}] `
            }${headlineOf(row)}`,
        );
        const answered = answers.map(
          (row) =>
            `round ${field(row, 'round')}: answered by ${field(row, 'respondedByName')} via ${field(row, 'via')} at ${field(row, 'respondedAt')}`,
        );
        return page(
          [
            revisions.length
              ? 'Earlier versions, newest first:'
              : 'No earlier versions: it was never edited.',
            ...lines,
            ...(answered.length ? ['', 'Answers:', ...answered] : []),
          ].join('\n'),
          response,
        );
      },
    }),
  },
  unread: {
    positionals: [],
    options: {
      'after-id': { type: 'string' },
      'after-at': { type: 'string' },
      'after-time': { type: 'string' },
    },
    build: (_positionals, values) => {
      const id = str(values, 'after-id');
      const at = str(values, 'after-at');
      const time = str(values, 'after-time');
      if (time !== undefined && (id !== undefined || at !== undefined))
        invalid(
          'Use either --after-id with --after-at, or --after-time, not both.',
        );
      if (id !== undefined && at === undefined)
        invalid('--after-id needs --after-at <activity-time>.');
      if (at !== undefined && id === undefined)
        invalid(
          '--after-at needs --after-id <notification-id>; for a position with no notification read, use --after-time <time>.',
        );
      if (id !== undefined && (id.length < 1 || id.length > 64))
        invalid('--after-id must be a notification id of 1 to 64 characters.');
      if (id !== undefined && at !== undefined) {
        const activityAt = rfc3339Time(
          at,
          '--after-at',
          'the read-through time unread printed',
        );
        return {
          method: 'getNotificationReadState',
          request: {
            from: { case: 'after', value: { notificationId: id, activityAt } },
          },
          text: (response: Row) =>
            readStateText(response, `${id} (${activityAt})`),
        };
      }
      if (time !== undefined) {
        const afterTime = rfc3339Time(
          time,
          '--after-time',
          'the read-through time unread printed without an id',
        );
        return {
          method: 'getNotificationReadState',
          request: { from: { case: 'afterTime', value: afterTime } },
          text: (response: Row) => readStateText(response, afterTime),
        };
      }
      return {
        method: 'getNotificationReadState',
        request: {},
        text: (response: Row) => readStateText(response),
      };
    },
  },
  'mark-read': {
    positionals: [],
    options: {
      through: { type: 'string' },
      at: { type: 'string' },
      latest: { type: 'boolean' },
    },
    build: (_positionals, values) => {
      const through = str(values, 'through');
      const at = str(values, 'at');
      const latest = values.latest === true;
      if (at !== undefined && through === undefined)
        invalid('--at needs --through <notification-id>.');
      if (at !== undefined && Number.isNaN(new Date(at).getTime()))
        invalid(
          '--at must be an ISO 8601 time, the activity time list --order activity printed.',
        );
      if (through !== undefined && latest)
        invalid(
          'Use either --through <notification-id> or --latest, not both.',
        );
      if (through === undefined && !latest)
        invalid('Supply --through <notification-id> or --latest.');
      return {
        method: 'markNotificationsRead',
        request: {
          through:
            through !== undefined
              ? { case: 'notificationId', value: through }
              : { case: 'latest', value: true },
          activityAt: at === undefined ? '' : new Date(at).toISOString(),
        },
        text: readStateText,
      };
    },
  },
  delete: {
    positionals: ['notification-id'],
    options: { yes: { type: 'boolean' } },
    build: ([id], values) => {
      // Deleting is permanent and workspace-wide; never infer consent.
      if (values.yes !== true)
        invalid(
          'Deleting a notification is permanent. Pass --yes to delete it and its delivery history.',
        );
      return {
        method: 'deleteNotification',
        request: { id },
        text: done(
          `Deleted notification ${id} and its delivery history. Copies destinations already received were not touched.`,
        ),
      };
    },
  },
  retry: {
    positionals: ['delivery-id'],
    build: ([deliveryId]) => ({
      method: 'retryDelivery',
      request: { deliveryId },
      text: done('Delivery queued for retry.'),
    }),
  },
  sources: {
    positionals: [],
    build: () => ({
      method: 'listNotificationSources',
      request: {},
      text: (response) => {
        const kindText = (row: Row) =>
          rows(row.kinds)
            .map((kind) => field(kind, 'kind'))
            .join(', ');
        return table([
          ...rows(response.apps).map((row) => [
            'app',
            field(row, 'id'),
            field(row, 'name'),
            kindText(row),
          ]),
          ...rows(response.channels).map((row) => [
            'channel',
            field(row, 'id'),
            field(row, 'name'),
            kindText(row),
          ]),
          // Direct sends have no source id; their kinds come from history.
          ...(rows(response.userKinds).length > 0
            ? [
                [
                  'user',
                  '-',
                  'Sent by people',
                  kindText({ kinds: response.userKinds }),
                ],
              ]
            : []),
        ]);
      },
    }),
  },
  'apns-status': {
    positionals: [],
    build: () => ({
      method: 'getApnsStatus',
      request: {},
      text: (response) => {
        if (field(response, 'error'))
          return `iOS push is misconfigured: ${field(response, 'error')}`;
        const environments = [
          response.production === true ? 'production' : '',
          response.sandbox === true ? 'sandbox' : '',
        ].filter(Boolean);
        if (environments.length === 0)
          return 'iOS push: no APNs key is configured yet, so device deliveries will fail.';
        return [
          `iOS push: ${
            field(response, 'source') === 'builtin'
              ? 'built-in shared key'
              : 'this instance’s own key'
          } (${environments.join(', ')}).`,
          ...(field(response, 'topic')
            ? [`Topic: ${field(response, 'topic')}`]
            : []),
        ].join('\n');
      },
    }),
  },
  'apns-credential list': {
    positionals: [],
    options: { limit: { type: 'string' }, cursor: { type: 'string' } },
    build: (_positionals, values) => ({
      method: 'listApnsCredentials',
      request: { cursor: str(values, 'cursor'), limit: pageLimit(values) },
      text: (response) => page(apnsCredentialsText(response), response),
    }),
  },
  'apns-credential add': {
    positionals: [],
    options: { topic: { type: 'string' }, ...apnsKeyOptions },
    build: (_positionals, values) => {
      const topic = str(values, 'topic');
      const teamId = appleId(values, 'team');
      const keyId = appleId(values, 'key-id');
      const keyFile = str(values, 'key-file');
      if (!topic || !teamId || !keyId || !keyFile)
        invalid('Supply --topic, --team, --key-id and --key-file.');
      if (!BUNDLE_ID_RE.test(topic) || topic.includes('.push-type.'))
        invalid(
          `Invalid --topic "${topic}": use the app's bundle id, such as com.example.todo, without a push-type suffix.`,
        );
      const environments = apnsEnvironments(values);
      if (!environments)
        invalid(
          'Supply --environment production, sandbox or both: what the Apple developer account shows for the key.',
        );
      return {
        method: 'createApnsCredential',
        request: { topic, teamId, keyId, ...environments },
        prepare: (signal) => readApnsKey(keyFile, values, signal),
        text: (response) =>
          `APNs key added.\n${apnsCredentialLine(response.credential as Row)}`,
      };
    },
  },
  'apns-credential replace': {
    ...id,
    options: apnsKeyOptions,
    build: ([credentialId], values) => {
      const keyId = appleId(values, 'key-id');
      const keyFile = str(values, 'key-file');
      if (!keyId || !keyFile) invalid('Supply --key-id and --key-file.');
      return {
        method: 'replaceApnsCredential',
        request: {
          id: credentialId,
          keyId,
          teamId: appleId(values, 'team'),
          ...apnsEnvironments(values),
        },
        prepare: (signal) => readApnsKey(keyFile, values, signal),
        text: (response) =>
          `APNs key replaced.\n${apnsCredentialLine(response.credential as Row)}`,
      };
    },
  },
  'apns-credential delete': {
    ...id,
    options: { yes: { type: 'boolean' } },
    build: ([credentialId], values) => {
      if (values.yes !== true)
        invalid(
          'Deleting an APNs key cannot be undone, and devices the default key does not serve stop receiving pushes; apns-credential list says how many. Repeat with --yes.',
        );
      return {
        method: 'deleteApnsCredential',
        request: { id: credentialId },
        text: (response) => {
          const left = Number(response.devicesWithoutKey ?? 0);
          return left === 0
            ? 'APNs key deleted.'
            : `APNs key deleted. ${left} ${left === 1 ? 'device has' : 'devices have'} no key now and cannot receive pushes until one is added.`;
        },
      };
    },
  },
  'destination list': {
    positionals: [],
    build: () => ({
      method: 'listDestinations',
      request: {},
      text: (response) => destinationLines(response, 'destinations'),
    }),
  },
  'destination enable': {
    ...id,
    build: ([destinationId]) => ({
      method: 'updateDestination',
      request: { id: destinationId, enabled: true },
      text: done('Destination enabled.'),
    }),
  },
  'destination disable': {
    ...id,
    build: ([destinationId]) => ({
      method: 'updateDestination',
      request: { id: destinationId, enabled: false },
      text: done('Destination disabled.'),
    }),
  },
  'destination rename': {
    positionals: ['id', 'name'],
    build: ([destinationId, name]) => ({
      method: 'updateDestination',
      request: { id: destinationId, name },
      text: done('Destination renamed.'),
    }),
  },
  'destination delete': {
    ...id,
    build: ([destinationId]) => ({
      method: 'deleteDestination',
      request: { id: destinationId },
      text: done('Destination deleted.'),
    }),
  },
  'webhook create': {
    positionals: [],
    options: {
      name: { type: 'string' },
      url: { type: 'string' },
      'lifecycle-events': { type: 'boolean' },
    },
    build: (_positionals, values) => {
      const name = str(values, 'name');
      const url = str(values, 'url');
      if (!name || !url) invalid('Supply --name and --url.');
      return {
        method: 'createWebhook',
        request: {
          name,
          url,
          lifecycleEvents: values['lifecycle-events'] === true,
        },
        text: (response) =>
          [
            `Webhook ${field(response.destination as Row, 'id')} created.`,
            `Signing secret: ${field(response, 'secret')}`,
            'Store it now; it is not shown again. Verify x-hatch-signature with it.',
          ].join('\n'),
      };
    },
  },
  'webhook update': {
    ...id,
    options: {
      name: { type: 'string' },
      url: { type: 'string' },
      'lifecycle-events': { type: 'boolean' },
      'no-lifecycle-events': { type: 'boolean' },
    },
    build: ([destinationId], values) => {
      const request = {
        id: destinationId,
        name: str(values, 'name'),
        url: str(values, 'url'),
        lifecycleEvents: lifecycleFlag(values),
      };
      if (
        request.name === undefined &&
        request.url === undefined &&
        request.lifecycleEvents === undefined
      )
        invalid('Supply --name, --url or --[no-]lifecycle-events.');
      return {
        method: 'updateDestination',
        request,
        text: done('Webhook updated.'),
      };
    },
  },
  'webhook rotate-secret': {
    ...id,
    build: ([destinationId]) => ({
      method: 'rotateWebhookSecret',
      request: { id: destinationId },
      text: (response) =>
        `New signing secret: ${field(response, 'secret')}\nStore it now; it is not shown again.`,
    }),
  },
  'webhook delete': {
    ...id,
    build: ([destinationId]) => ({
      method: 'deleteDestination',
      request: { id: destinationId },
      text: done('Webhook deleted.'),
    }),
  },
  'group list': {
    positionals: [],
    build: () => ({
      method: 'listGroups',
      request: {},
      text: (response) =>
        table(
          rows(response.groups).map((row) => [
            field(row, 'id'),
            field(row, 'name'),
            `${Array.isArray(row.destinationIds) ? row.destinationIds.length : 0} destination(s)`,
            row.autoAddDevices === true ? 'auto-adds new devices' : '',
          ]),
        ),
    }),
  },
  'group create': {
    positionals: [],
    options: {
      name: { type: 'string' },
      description: { type: 'string' },
      destination: { type: 'string', multiple: true },
      'auto-add-devices': { type: 'boolean' },
    },
    build: (_positionals, values) => {
      const name = str(values, 'name');
      if (!name) invalid('Supply --name.');
      return {
        method: 'createGroup',
        request: {
          name,
          description: str(values, 'description'),
          autoAddDevices: values['auto-add-devices'] ? true : undefined,
          destinationIds: { ids: list(values, 'destination') ?? [] },
        },
        text: (response) =>
          `Group ${field(response.group as Row, 'id')} created.`,
      };
    },
  },
  'group update': {
    ...id,
    options: {
      name: { type: 'string' },
      description: { type: 'string' },
      destination: { type: 'string', multiple: true },
      'clear-destinations': { type: 'boolean' },
      'add-destination': { type: 'string', multiple: true },
      'remove-destination': { type: 'string', multiple: true },
      'auto-add-devices': { type: 'boolean' },
      'no-auto-add-devices': { type: 'boolean' },
    },
    build: ([groupId], values) => {
      exclusive(values, 'destination', 'clear-destinations');
      exclusive(values, 'auto-add-devices', 'no-auto-add-devices');
      const destinations = values['clear-destinations']
        ? []
        : list(values, 'destination');
      const add = idList(values, 'add-destination', 200);
      const remove = idList(values, 'remove-destination', 1000);
      if (destinations && (add || remove))
        invalid(
          'Use --add-destination and --remove-destination, or replace the whole list with --destination or --clear-destinations, not both.',
        );
      const both = add?.find((one) => remove?.includes(one));
      if (both)
        invalid(
          `--add-destination and --remove-destination both name "${both}".`,
        );
      const request = {
        id: groupId,
        name: str(values, 'name'),
        description: str(values, 'description'),
        autoAddDevices: values['auto-add-devices']
          ? true
          : values['no-auto-add-devices']
            ? false
            : undefined,
        destinationIds:
          destinations === undefined ? undefined : { ids: destinations },
        addDestinationIds: add,
        removeDestinationIds: remove,
      };
      if (
        request.name === undefined &&
        request.description === undefined &&
        request.autoAddDevices === undefined &&
        request.destinationIds === undefined &&
        !add &&
        !remove
      )
        invalid(
          'Supply --name, --description, --add-destination, --remove-destination, --destination, --clear-destinations or --[no-]auto-add-devices.',
        );
      return {
        method: 'updateGroup',
        request,
        // An older platform ignores the two lists and answers with the group
        // as it was.
        verify: (response) => {
          const { destinationIds } = (response.group ?? {}) as Row;
          const members = new Set(
            Array.isArray(destinationIds) ? destinationIds : [],
          );
          if (
            add?.some((one) => !members.has(one)) ||
            remove?.some((one) => members.has(one))
          )
            throw new CliError(
              'platform_unsupported',
              'This platform cannot add or remove single destinations of a group; its destinations are unchanged. Upgrade the platform, or replace the whole list with --destination.',
              6,
            );
        },
        text: done('Group updated.'),
      };
    },
  },
  'group delete': {
    ...id,
    build: ([groupId]) => ({
      method: 'deleteGroup',
      request: { id: groupId },
      text: done('Group deleted.'),
    }),
  },
  'route list': {
    positionals: [],
    build: () => ({
      method: 'listRoutes',
      request: {},
      text: (response) => table(rows(response.routes).map(routeLine)),
    }),
  },
  'route create': {
    positionals: [],
    options: {
      'source-type': { type: 'string' },
      source: { type: 'string' },
      kind: { type: 'string' },
      group: { type: 'string' },
      destination: { type: 'string' },
      name: { type: 'string' },
      disabled: { type: 'boolean' },
    },
    build: (_positionals, values) => {
      const type = sourceType(str(values, 'source-type'), [
        'app',
        'channel',
        'any',
      ]);
      if (!type) invalid('Supply --source-type app, channel or any.');
      if (type === 'any' && values.source !== undefined)
        invalid('--source cannot be combined with --source-type any.');
      const to = target(values);
      if (!to) invalid('Supply exactly one of --group or --destination.');
      return {
        method: 'createRoute',
        request: {
          name: str(values, 'name'),
          sourceType: type,
          sourceId: str(values, 'source'),
          kind: str(values, 'kind'),
          ...to,
          enabled: values.disabled ? false : undefined,
        },
        text: (response) =>
          table([routeLine((response.route as Row | undefined) ?? {})]),
      };
    },
  },
  'route update': {
    ...id,
    options: {
      'source-type': { type: 'string' },
      source: { type: 'string' },
      'any-source': { type: 'boolean' },
      kind: { type: 'string' },
      'any-kind': { type: 'boolean' },
      group: { type: 'string' },
      destination: { type: 'string' },
      name: { type: 'string' },
      enable: { type: 'boolean' },
      disable: { type: 'boolean' },
    },
    build: ([routeId], values) => {
      exclusive(values, 'source', 'any-source');
      exclusive(values, 'kind', 'any-kind');
      const request = {
        id: routeId,
        name: str(values, 'name'),
        sourceType: sourceType(str(values, 'source-type'), [
          'app',
          'channel',
          'any',
        ]),
        // Empty strings clear the filter server-side ("any").
        sourceId: values['any-source'] ? '' : str(values, 'source'),
        kind: values['any-kind'] ? '' : str(values, 'kind'),
        ...target(values),
        enabled: enabledFlag(values),
      };
      if (
        Object.values(request).filter((value) => value !== undefined).length < 2
      )
        invalid('Supply at least one route change.');
      return {
        method: 'updateRoute',
        request,
        text: (response) =>
          table([routeLine((response.route as Row | undefined) ?? {})]),
      };
    },
  },
  'route delete': {
    ...id,
    build: ([routeId]) => ({
      method: 'deleteRoute',
      request: { id: routeId },
      text: done('Route deleted.'),
    }),
  },
  'response-route list': {
    positionals: [],
    options: { limit: { type: 'string' }, cursor: { type: 'string' } },
    build: (_positionals, values) => ({
      method: 'listResponseRoutes',
      request: { cursor: str(values, 'cursor'), limit: pageLimit(values) },
      text: (response) =>
        page(table(rows(response.routes).map(responseRouteLine)), response),
    }),
  },
  'response-route create': {
    positionals: [],
    options: {
      'source-type': { type: 'string' },
      source: { type: 'string' },
      kind: { type: 'string' },
      destination: { type: 'string' },
      agent: { type: 'boolean' },
      'agent-session': { type: 'string' },
      'agent-instructions': { type: 'string' },
      name: { type: 'string' },
      disabled: { type: 'boolean' },
    },
    build: (_positionals, values) => {
      const agent = values.agent === true;
      const type = sourceType(str(values, 'source-type'), [
        'app',
        'channel',
        'any',
      ]);
      if (!type) invalid('Supply --source-type app, channel or any.');
      if (type === 'any' && values.source !== undefined)
        invalid('--source cannot be combined with --source-type any.');
      const destinationId = str(values, 'destination');
      if (destinationId && agent)
        invalid('Use either --destination <id> or --agent, not both.');
      if (!destinationId && !agent)
        invalid('Supply --destination <id> or --agent.');
      const agentSessionId = str(values, 'agent-session');
      const agentInstructions = str(values, 'agent-instructions');
      if (
        !agent &&
        (agentSessionId !== undefined || agentInstructions !== undefined)
      )
        invalid('--agent-session and --agent-instructions need --agent.');
      return {
        method: 'createResponseRoute',
        request: {
          name: str(values, 'name'),
          sourceType: type,
          sourceId: str(values, 'source'),
          kind: str(values, 'kind'),
          destinationId,
          agent,
          agentSessionId,
          agentInstructions,
          enabled: values.disabled ? false : undefined,
        },
        text: (response) =>
          table([responseRouteLine((response.route as Row | undefined) ?? {})]),
      };
    },
  },
  'response-route update': {
    ...id,
    options: {
      'source-type': { type: 'string' },
      source: { type: 'string' },
      'any-source': { type: 'boolean' },
      kind: { type: 'string' },
      'any-kind': { type: 'boolean' },
      destination: { type: 'string' },
      agent: { type: 'boolean' },
      'agent-session': { type: 'string' },
      'chat-per-notification': { type: 'boolean' },
      'agent-instructions': { type: 'string' },
      'clear-agent-instructions': { type: 'boolean' },
      name: { type: 'string' },
      enable: { type: 'boolean' },
      disable: { type: 'boolean' },
    },
    build: ([routeId], values) => {
      exclusive(values, 'source', 'any-source');
      exclusive(values, 'kind', 'any-kind');
      exclusive(values, 'agent-session', 'chat-per-notification');
      exclusive(values, 'agent-instructions', 'clear-agent-instructions');
      const agent = values.agent === true;
      if (agent && values.destination !== undefined)
        invalid('Use either --destination <id> or --agent, not both.');
      const agentSessionId = values['chat-per-notification']
        ? ''
        : str(values, 'agent-session');
      const agentInstructions = values['clear-agent-instructions']
        ? ''
        : str(values, 'agent-instructions');
      if (
        values.destination !== undefined &&
        (agentSessionId !== undefined || agentInstructions !== undefined)
      )
        invalid(
          'Agent options cannot be combined with --destination; the route would go to the destination.',
        );
      const request = {
        id: routeId,
        name: str(values, 'name'),
        sourceType: sourceType(str(values, 'source-type'), [
          'app',
          'channel',
          'any',
        ]),
        // Empty strings clear the filter server-side ("any").
        sourceId: values['any-source'] ? '' : str(values, 'source'),
        kind: values['any-kind'] ? '' : str(values, 'kind'),
        destinationId: str(values, 'destination'),
        agent: agent || undefined,
        agentSessionId,
        agentInstructions,
        enabled: enabledFlag(values),
      };
      if (
        Object.values(request).filter((value) => value !== undefined).length < 2
      )
        invalid('Supply at least one response route change.');
      return {
        method: 'updateResponseRoute',
        request,
        text: (response) =>
          table([responseRouteLine((response.route as Row | undefined) ?? {})]),
      };
    },
  },
  'response-route delete': {
    ...id,
    build: ([routeId]) => ({
      method: 'deleteResponseRoute',
      request: { id: routeId },
      text: done('Response route deleted.'),
    }),
  },
  'channel list': {
    positionals: [],
    build: () => ({
      method: 'listChannels',
      request: {},
      text: (response) =>
        table(
          rows(response.channels).map((row) => [
            field(row, 'id'),
            row.enabled === false ? 'disabled' : 'enabled',
            field(row, 'name'),
            rows(row.kinds)
              .map((kind) => field(kind, 'kind'))
              .join(', '),
            field(row, 'pushUrl'),
          ]),
        ),
    }),
  },
  'channel create': {
    positionals: [],
    options: {
      name: { type: 'string' },
      description: { type: 'string' },
      kind: { type: 'string', multiple: true },
      'kind-description': { type: 'string', multiple: true },
    },
    build: (_positionals, values) => {
      const name = str(values, 'name');
      const kinds = list(values, 'kind') ?? [];
      if (!name || kinds.length === 0)
        invalid('Supply --name and at least one --kind <kind>[:<name>].');
      return {
        method: 'createChannel',
        request: {
          name,
          description: str(values, 'description'),
          kinds: {
            kinds: parseKindList(kinds, list(values, 'kind-description') ?? []),
          },
        },
        text: (response) => channelSecret(response, 'Token'),
      };
    },
  },
  'channel update': {
    ...id,
    options: {
      name: { type: 'string' },
      description: { type: 'string' },
      kind: { type: 'string', multiple: true },
      'kind-description': { type: 'string', multiple: true },
      enable: { type: 'boolean' },
      disable: { type: 'boolean' },
    },
    build: ([channelId], values) => {
      const kinds = list(values, 'kind');
      const descriptions = list(values, 'kind-description');
      if (descriptions && !kinds)
        invalid(
          '--kind-description needs the full --kind list; --kind replaces every kind.',
        );
      const request = {
        id: channelId,
        name: str(values, 'name'),
        description: str(values, 'description'),
        kinds: kinds
          ? { kinds: parseKindList(kinds, descriptions ?? []) }
          : undefined,
        enabled: enabledFlag(values),
      };
      if (
        Object.values(request).filter((value) => value !== undefined).length < 2
      )
        invalid('Supply at least one channel change.');
      return {
        method: 'updateChannel',
        request,
        text: done('Channel updated.'),
      };
    },
  },
  'channel rotate-token': {
    ...id,
    build: ([channelId]) => ({
      method: 'rotateChannelToken',
      request: { id: channelId },
      text: (response) => channelSecret(response, 'New token'),
    }),
  },
  'channel delete': {
    ...id,
    build: ([channelId]) => ({
      method: 'deleteChannel',
      request: { id: channelId },
      text: done('Channel deleted.'),
    }),
  },
};

/** Subcommand groups with their own verbs (`notification route create`). */
const GROUPS = [
  'apns-credential',
  'destination',
  'webhook',
  'group',
  'route',
  'response-route',
  'channel',
];

const globalFlags = {
  json: { type: 'boolean' },
  profile: { type: 'string' },
  config: { type: 'string' },
  timeout: { type: 'string' },
  workdir: { type: 'string' },
} as const;

export function notificationCommandKeys(): string[] {
  return Object.keys(specs);
}

/**
 * Resolve `args` (the full argv, `offset` at "notification") into one RPC
 * call. Throws `CliError('invalid_arguments')` for any malformed input.
 */
export function parseNotificationCommand(
  args: readonly string[],
  offset: number,
): { call: NotificationCall; values: Values } {
  const first = args[offset + 1];
  const grouped = first !== undefined && GROUPS.includes(first);
  const key = grouped ? `${first} ${args[offset + 2] ?? ''}` : (first ?? '');
  const spec = specs[key];
  if (!spec)
    throw new CliError('unknown_command', 'Unknown command. Use hatch help.');
  const consumed = grouped ? 3 : 2;
  let parsed;
  try {
    parsed = parseArgs({
      args: [...args.slice(0, offset), ...args.slice(offset + consumed)],
      options: { ...globalFlags, ...spec.options },
      allowPositionals: true,
      strict: true,
    });
  } catch (error) {
    // Node names the offending flag, e.g. "--priority=-1" for a value that
    // starts with a dash.
    const detail =
      error instanceof Error ? ` ${error.message.replaceAll('\n', ' ')}` : '';
    invalid(
      `Invalid notification arguments.${detail} Use hatch help notification.`,
    );
  }
  const positionals = parsed.positionals;
  if (
    positionals.length !== spec.positionals.length ||
    positionals.some((value) => !value || value.startsWith('-'))
  )
    invalid(
      spec.positionals.length === 0
        ? 'This command takes no positional arguments.'
        : `Supply ${spec.positionals.map((name) => `<${name}>`).join(' ')}.`,
    );
  const values = parsed.values as Values;
  if (values.workdir === '') invalid('--workdir must not be empty.');
  return { call: spec.build(positionals, values), values };
}

/** An offline `notification card ...` command, resolved. */
export type NotificationCardCommand = {
  values: Values;
  run: (signal: AbortSignal) => Promise<{ json: unknown; text: string }>;
};

/**
 * `notification card check [--file <path|->] [<markup>]` and
 * `notification card catalog`: offline, no credential, no request.
 */
export function parseNotificationCardCommand(
  args: readonly string[],
  offset: number,
): NotificationCardCommand {
  const verb = args[offset + 2];
  if (verb !== 'check' && verb !== 'catalog')
    throw new CliError('unknown_command', 'Unknown command. Use hatch help.');
  let parsed;
  try {
    parsed = parseArgs({
      args: [...args.slice(0, offset), ...args.slice(offset + 3)],
      options: {
        ...globalFlags,
        ...(verb === 'check' ? { file: { type: 'string' } } : {}),
      },
      allowPositionals: true,
      strict: true,
    });
  } catch (error) {
    const detail =
      error instanceof Error ? ` ${error.message.replaceAll('\n', ' ')}` : '';
    invalid(
      `Invalid notification arguments.${detail} Use hatch help notification card.`,
    );
  }
  const values = parsed.values as Values;
  const positionals = parsed.positionals;
  if (verb === 'catalog') {
    if (positionals.length > 0)
      invalid('This command takes no positional arguments.');
    return {
      values,
      run: async () => ({ json: cardCatalog(), text: cardCatalogText() }),
    };
  }
  const path = str(values, 'file');
  if (positionals.length > 1)
    invalid(
      'Supply the card as one argument (quote the markup) or with --file <path|->.',
    );
  if (path !== undefined && positionals.length > 0)
    invalid('Use either <markup> or --file <path|->, not both.');
  if (path === '') invalid('--file needs a path or -.');
  if (values.workdir === '') invalid('--workdir must not be empty.');
  if (path === undefined && positionals.length === 0)
    invalid('Supply the card: <markup> or --file <path|->.');
  return {
    values,
    run: async (signal) => {
      const check = checkCard(
        path === undefined
          ? positionals[0]
          : await readTextInput(
              path,
              str(values, 'workdir') ?? '.',
              signal,
              CONTENT_INPUT_MAX_BYTES,
            ),
      );
      return { json: check, text: cardCheckText(check) };
    },
  };
}

/** Execute a resolved call; JSON output is the RPC response in proto JSON. */
export async function executeNotificationCall(
  transport: Transport,
  call: NotificationCall,
  signal: AbortSignal = new AbortController().signal,
): Promise<{ json: JsonValue; text: string }> {
  const client = createClient(
    NotificationService,
    transport,
  ) as unknown as Record<
    Method,
    (request: Record<string, unknown>) => Promise<unknown>
  >;
  const request = Object.fromEntries(
    Object.entries({
      ...call.request,
      ...(call.prepare ? await call.prepare(signal) : {}),
    }).filter(([, value]) => value !== undefined),
  );
  const response = await client[call.method](request);
  const json = toJson(
    NotificationService.method[call.method].output,
    response as never,
    { alwaysEmitImplicit: true },
  );
  call.verify?.(json as Record<string, unknown>);
  return {
    json,
    text: call.text(json as Record<string, unknown>),
  };
}

export async function runNotification(
  args: readonly string[],
  offset: number,
  signal: AbortSignal,
) {
  if (args[offset + 1] === 'card') {
    const command = parseNotificationCardCommand(args, offset);
    const result = await command.run(signal);
    process.stdout.write(
      command.values.json
        ? `${JSON.stringify(result.json)}\n`
        : `${result.text}\n`,
    );
    return;
  }
  const parsed = parseNotificationCommand(args, offset);
  const { values } = parsed;
  // Read and check file inputs before looking for a credential, so bad
  // content is reported as such even where no one is signed in.
  const call: NotificationCall = parsed.call.prepare
    ? {
        ...parsed.call,
        request: {
          ...parsed.call.request,
          ...(await parsed.call.prepare(signal)),
        },
        prepare: undefined,
      }
    : parsed.call;
  const seconds =
    values.timeout === undefined ? 30 : Number(values.timeout as string);
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 3600)
    throw new CliError(
      'invalid_timeout',
      '--timeout must be between 0 and 3600 seconds.',
    );
  if (
    values.profile !== undefined &&
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(String(values.profile))
  )
    throw new CliError('invalid_arguments', 'Invalid profile name.');
  if (values.config === '')
    throw new CliError('invalid_arguments', 'Paths must not be empty.');
  const credential = await resolveCredential(
    process.env,
    configPath(process.env, values.config as string | undefined),
    values.profile as string | undefined,
  );
  const result = await executeNotificationCall(
    platformTransport(credential, Math.ceil(seconds * 1000), signal),
    call,
    signal,
  );
  process.stdout.write(
    values.json ? `${JSON.stringify(result.json)}\n` : `${result.text}\n`,
  );
}
