/**
 * The notifications as `NotificationService` sends them in Connect JSON, read
 * into the shapes the shared timeline, version and answer modules take.
 * Connect JSON leaves out fields at their default (an empty string or list,
 * `0`, `false`, an unset message), so every reader fills them back in, and a
 * render tree that cannot be read falls back to the plain text.
 */
import { UiError } from './errors';
import type {
  ContentChild,
  ContentNode,
  ContentPropValue,
  NotificationFormat,
} from './shared/content.gen';
import {
  DEFAULT_SUBMIT_LABEL,
  DEFAULT_TEXT_MAX_LENGTH,
} from './shared/reply.gen';
import type {
  ReplyAnswers,
  ReplyField,
  ReplyForm,
  ReplyOption,
} from './shared/reply.gen';
import { record } from './types';

export type NotificationAnswer = {
  round: number;
  respondedByUserId: string | null;
  answers: ReplyAnswers;
  respondedByName: string;
  /** `push`, `mobile`, `desktop`, `web` or `cli`; others may come. */
  via: string;
  respondedAt: string;
};

export type NotificationSummary = {
  id: string;
  /** `app`, `channel`, `platform` or `user`. */
  sourceType: string;
  /** The App, Channel or sending user; `null` for the platform. */
  sourceId: string | null;
  sourceName: string;
  kind: string;
  kindName: string;
  /** `text`: title and body. `markdown` and `card`: the summary and the
   * render tree; title and body are `null`. */
  format: NotificationFormat;
  title: string | null;
  body: string | null;
  /** One plain line for lists and pushes; always set for Markdown and
   * cards. */
  summary: string | null;
  /** The Markdown source of a Markdown notification. */
  markdown: string | null;
  /** The render tree of a Markdown or card notification. */
  content: ContentNode | null;
  /** The content as plain text, shown when the tree cannot be read. */
  text: string | null;
  url: string | null;
  occurredAt: string;
  status: string;
  /** -2 lowest (not pushed to phones), -1 low, 0 normal, 1 high. */
  priority: number;
  editedAt: string | null;
  /** 1 for the original; every edit, answer and the recall raise it. */
  revision: number;
  /** Versions an edit replaced; 0 when never edited. */
  earlierVersions: number;
  recalledAt: string | null;
  /** The question it asks now; each round takes one answer. */
  reply: ReplyForm | null;
  replyRound: number;
  respondedAt: string | null;
  /** The answer to the current round, once given. */
  response: NotificationAnswer | null;
  /** When it was sent or last edited: the stream's order. */
  activityAt: string;
  /** When the instance received it: the delivery log's order. */
  createdAt: string;
  /** Pressing the push opens `url` instead of the notification. */
  autoOpenUrl: boolean;
};

export type NotificationDelivery = {
  id: string;
  /** `device`, `webhook`, `app` or `agent`; others may come. */
  destinationType: string;
  destinationName: string;
  /** `null` once the destination was removed, and for an Agent chat. */
  destinationId: string | null;
  /** `pending`, `in_progress`, `succeeded`, `failed` or `canceled`. */
  status: string;
  attempts: number;
  nextAttemptAt: string | null;
  completedAt: string | null;
  lastError: string | null;
  httpStatus: number | null;
  result: string | null;
  /** The notification's revision the destination last received. */
  deliveredRevision: number | null;
};

/** The revision of the content itself (sent, edited, recalled). An answer
 * adds one of its own, which only devices are sent: while it is the latest
 * change, the content's is the one before it. */
export function contentRevision(
  item: Pick<
    NotificationSummary,
    'revision' | 'respondedAt' | 'activityAt' | 'recalledAt'
  >,
): number {
  // A recalled notification takes no answer, so the recall came last.
  if (item.recalledAt || !item.respondedAt) return item.revision;
  // Every edit moves `activityAt`, also one that only alerts again; an
  // answer does not, and is never dated before the version it answers.
  return Date.parse(item.respondedAt) >= Date.parse(item.activityAt)
    ? item.revision - 1
    : item.revision;
}

/** Whether the instance takes a retry of `delivery`: it failed, and there
 * still is somewhere to deliver it. */
export function canRetry(delivery: NotificationDelivery): boolean {
  return (
    delivery.status === 'failed' &&
    (delivery.destinationId !== null || delivery.destinationType === 'agent')
  );
}

export type NotificationDetail = NotificationSummary & {
  deliveries: NotificationDelivery[];
  /** Where the answers went, of every round. */
  responseDeliveries: NotificationDelivery[];
  /** What the sender attached for Apps and webhooks: a JSON object, as
   * indented text. */
  data: string | null;
  dedupeKey: string | null;
};

/** What the delivery log lists; `null`: any. */
export type NotificationFilters = {
  /** `app:<id>`, `channel:<id>`, `user` or `platform`. */
  source: string | null;
  kind: string | null;
  status: string | null;
  /** `awaiting` or `answered`. */
  replyState: string | null;
};

export type NotificationKind = { kind: string; name: string };

/** Who sends notifications, and the kinds each may send. */
export type NotificationSources = {
  apps: { id: string; name: string; kinds: NotificationKind[] }[];
  channels: { id: string; name: string; kinds: NotificationKind[] }[];
  /** Kinds of the kept notifications people sent. */
  userKinds: NotificationKind[];
};

/** `source` of the filters as its type and, for an App or a Channel, its
 * id. */
export function filterSource(source: string): { type: string; id?: string } {
  const at = source.indexOf(':');
  return at < 0
    ? { type: source }
    : { type: source.slice(0, at), id: source.slice(at + 1) };
}

/** The kinds the notifications of `source` (`null`: any) may have, each
 * once. */
export function kindsOf(
  sources: NotificationSources,
  source: string | null,
): NotificationKind[] {
  const only = source === null ? null : filterSource(source);
  const kinds = [
    ...sources.apps.map((app) => ({ type: 'app', ...app })),
    ...sources.channels.map((channel) => ({ type: 'channel', ...channel })),
    { type: 'user', id: undefined, kinds: sources.userKinds },
  ]
    .filter((one) => !only || (one.type === only.type && one.id === only.id))
    .flatMap((one) => one.kinds);
  const seen = new Map<string, NotificationKind>();
  for (const kind of kinds) if (!seen.has(kind.kind)) seen.set(kind.kind, kind);
  return [...seen.values()];
}

export type NotificationPage = {
  items: NotificationSummary[];
  nextCursor: string | null;
};

/** A version an edit replaced. */
export type NotificationVersion = {
  revision: number;
  format: NotificationFormat;
  title: string | null;
  body: string | null;
  summary: string | null;
  markdown: string | null;
  content: ContentNode | null;
  text: string | null;
  url: string | null;
  reply: ReplyForm | null;
  replyRound: number;
  /** What the sender attached then, as `NotificationDetail.data`. */
  data: string | null;
  activityAt: string;
  replacedAt: string;
};

/** Earlier versions, newest first, with their rounds' answers. */
export type NotificationVersionsPage = {
  versions: NotificationVersion[];
  answers: NotificationAnswer[];
  nextCursor: string | null;
};

/** A read position to count unread notifications from, as
 * `GetNotificationReadState` takes it: after a notification read at an
 * activity time, or after a time with none read at it. */
export type ReadFrom =
  | { after: { notificationId: string; activityAt: string } }
  | { afterTime: string };

/** Where `read` stood, to count from later as its own position moves on;
 * `null` when the instance did not say. */
export function readFromState(read: NotificationReadState): ReadFrom | null {
  if (!read.readThroughAt) return null;
  return read.readThroughId
    ? {
        after: {
          notificationId: read.readThroughId,
          activityAt: read.readThroughAt,
        },
      }
    : { afterTime: read.readThroughAt };
}

/** How far the user read the stream, on every device. */
export type NotificationReadState = {
  readThroughId: string | null;
  /** The read position's activity time; `null` when the instance did not
   * say. */
  readThroughAt: string | null;
  unreadCount: number;
  firstUnreadId: string | null;
};

/** This device's push destination on the instance (`GetCurrentDevice`). */
export type PushDevice = {
  id: string;
  name: string;
  enabled: boolean;
  lastError: string | null;
};

function string(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}
function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}
function bool(value: unknown): boolean {
  return value === true;
}
function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
function strings(value: unknown): string[] {
  return list(value).filter((item): item is string => typeof item === 'string');
}

/** Far deeper than the platform allows; it only bounds recursion. */
const MAX_DEPTH = 32;

function propValue(value: unknown): ContentPropValue | undefined {
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number')
    return Number.isFinite(value) ? value : undefined;
  if (Array.isArray(value)) {
    const numbers = value.filter(
      (item): item is number =>
        typeof item === 'number' && Number.isFinite(item),
    );
    return numbers.length === value.length ? numbers : undefined;
  }
  return undefined;
}

function readNode(value: unknown, depth: number): ContentNode | null {
  if (!record(value) || typeof value.type !== 'string' || !value.type)
    return null;
  const node: ContentNode = { type: value.type };
  if (record(value.props)) {
    const props: Record<string, ContentPropValue> = {};
    for (const [name, raw] of Object.entries(value.props)) {
      const prop = propValue(raw);
      if (prop !== undefined) props[name] = prop;
    }
    node.props = props;
  }
  if (Array.isArray(value.children) && depth < MAX_DEPTH) {
    const children: ContentChild[] = [];
    for (const child of value.children) {
      if (typeof child === 'string') {
        if (child) children.push(child);
        continue;
      }
      const read = readNode(child, depth + 1);
      if (read) children.push(read);
    }
    node.children = children;
  }
  return node;
}

/**
 * The tree in `contentJson`, or `null` when it is absent or unreadable. The
 * platform checked the tree when it was sent; this only makes sure that
 * whatever arrives, from this instance or a newer one, can be walked.
 */
export function contentFromJson(json: unknown): ContentNode | null {
  if (typeof json !== 'string' || !json) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  return readNode(parsed, 0);
}

function knownFormat(value: unknown): NotificationFormat {
  return value === 'markdown' || value === 'card' ? value : 'text';
}

/** The content of a notification or a kept version. */
function readContent(value: Record<string, unknown>) {
  const format = knownFormat(value.format);
  if (format === 'text')
    return {
      format,
      title: string(value.title) ?? '',
      body: string(value.body),
      summary: string(value.summary),
      markdown: null,
      content: null,
      text: null,
    };
  return {
    format,
    title: null,
    body: null,
    summary: string(value.summary) ?? '',
    markdown: format === 'markdown' ? string(value.markdown) : null,
    content: contentFromJson(value.contentJson),
    text: string(value.text),
  };
}

function readOption(value: unknown): ReplyOption | null {
  if (!record(value)) return null;
  const id = string(value.id);
  if (!id) return null;
  const note = string(value.note);
  const badge = string(value.badge);
  return {
    id,
    label: string(value.label) ?? '',
    ...(value.destructive === true ? { destructive: true as const } : {}),
    ...(value.primary === true ? { primary: true as const } : {}),
    ...(note ? { note } : {}),
    ...(badge ? { badge } : {}),
  };
}

function readField(value: unknown): ReplyField | null {
  if (!record(value)) return null;
  const id = string(value.id);
  if (!id) return null;
  const description = string(value.description);
  const base = {
    id,
    label: string(value.label) ?? '',
    ...(description ? { description } : {}),
    // Unset is required, as the platform stores it.
    required: value.required !== false,
  };
  const options = list(value.options).flatMap((option) => {
    const read = readOption(option);
    return read ? [read] : [];
  });
  const defaults = strings(value.defaults);
  switch (value.type) {
    case 'text': {
      const placeholder = string(value.placeholder);
      return {
        ...base,
        type: 'text',
        ...(placeholder ? { placeholder } : {}),
        multiline: bool(value.multiline),
        maxLength: count(value.maxLength) || DEFAULT_TEXT_MAX_LENGTH,
      };
    }
    case 'multiple':
      return {
        ...base,
        type: 'multiple',
        options,
        minSelected: count(value.minSelected) || 1,
        maxSelected: count(value.maxSelected) || options.length,
        ...(defaults.length > 0 ? { default: defaults } : {}),
      };
    default:
      // As `replyFromMessage` reads it: a type it does not know is a
      // single choice.
      return {
        ...base,
        type: value.type === 'buttons' ? 'buttons' : 'single',
        options,
        ...(value.type === 'single' && defaults[0]
          ? { default: defaults[0] }
          : {}),
      };
  }
}

/** `NotificationReply` in Connect JSON, as `replyFromMessage` reads its
 * message; `null` for none. */
export function replyFromJson(value: unknown): ReplyForm | null {
  if (!record(value)) return null;
  const fields = list(value.fields).flatMap((field) => {
    const read = readField(field);
    return read ? [read] : [];
  });
  if (fields.length === 0) return null;
  return {
    submitLabel: string(value.submitLabel) || DEFAULT_SUBMIT_LABEL,
    fields,
  };
}

/** `map<string, NotificationAnswer>` in Connect JSON as plain answers. */
export function answersFromJson(value: unknown): ReplyAnswers {
  const answers: ReplyAnswers = {};
  if (!record(value)) return answers;
  for (const [fieldId, answer] of Object.entries(value)) {
    if (!record(answer)) continue;
    if (typeof answer.value === 'string') answers[fieldId] = answer.value;
    else if (record(answer.optionIds))
      answers[fieldId] = strings(answer.optionIds.ids);
  }
  return answers;
}

/** Plain answers as `RespondToNotification` takes them. */
export function answersToJson(answers: ReplyAnswers): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(answers).map(([fieldId, answer]) => [
      fieldId,
      Array.isArray(answer)
        ? { optionIds: { ids: answer } }
        : { value: answer },
    ]),
  );
}

export function readAnswer(value: unknown): NotificationAnswer | null {
  if (!record(value)) return null;
  return {
    round: count(value.round) || 1,
    respondedByUserId: string(value.respondedByUserId),
    answers: answersFromJson(value.answers),
    respondedByName: string(value.respondedByName) ?? '',
    via: string(value.via) ?? '',
    respondedAt: string(value.respondedAt) ?? '',
  };
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;

function readSummary(value: unknown): NotificationSummary | null {
  if (!record(value)) return null;
  const id = string(value.id);
  if (!id || !ID.test(id)) return null;
  const createdAt = string(value.createdAt) ?? '';
  return {
    id,
    sourceType: string(value.sourceType) ?? '',
    sourceId: string(value.sourceId),
    sourceName: string(value.sourceName) ?? '',
    kind: string(value.kind) ?? '',
    kindName: string(value.kindName) ?? '',
    ...readContent(value),
    url: string(value.url),
    occurredAt: string(value.occurredAt) ?? createdAt,
    status: string(value.status) ?? '',
    priority: count(value.priority),
    editedAt: string(value.editedAt),
    revision: count(value.revision) || 1,
    earlierVersions: count(value.earlierVersions),
    recalledAt: string(value.recalledAt),
    reply: replyFromJson(value.reply),
    replyRound: count(value.replyRound) || 1,
    respondedAt: string(value.respondedAt),
    response: readAnswer(value.response),
    // Instances from before the timeline have no activity time.
    activityAt: string(value.activityAt) || createdAt,
    createdAt,
    autoOpenUrl: bool(value.autoOpenUrl),
  };
}

/** `ListNotifications`' answer: unreadable entries left out. */
export function readNotificationPage(value: unknown): NotificationPage {
  if (!record(value) || !Array.isArray(value.notifications ?? []))
    throw new UiError('invalid_response', 'The instance sent no list.');
  return {
    items: list(value.notifications).flatMap((entry) => {
      const item = readSummary(entry);
      return item ? [item] : [];
    }),
    nextCursor: string(value.nextCursor) || null,
  };
}

function readDeliveries(value: unknown): NotificationDelivery[] {
  return list(value).flatMap((entry) => {
    const id = record(entry) ? string(entry.id) : null;
    if (!record(entry) || !id) return [];
    return [
      {
        id,
        destinationType: string(entry.destinationType) ?? '',
        destinationName: string(entry.destinationName) ?? '',
        destinationId: string(entry.destinationId),
        status: string(entry.status) ?? '',
        attempts: count(entry.attempts),
        nextAttemptAt: string(entry.nextAttemptAt),
        completedAt: string(entry.completedAt),
        lastError: string(entry.lastError),
        httpStatus: count(entry.httpStatus) || null,
        result: string(entry.result),
        deliveredRevision: count(entry.deliveredRevision) || null,
      },
    ];
  });
}

/** The JSON in `value` with one field a line; as it is when it is not
 * JSON. */
function indented(value: unknown): string | null {
  const json = string(value);
  if (!json) return null;
  try {
    return JSON.stringify(JSON.parse(json), null, 2);
  } catch {
    return json;
  }
}

/** `GetNotification`'s answer. */
export function readNotificationDetail(value: unknown): NotificationDetail {
  const detail = record(value) ? value.notification : undefined;
  const summary = record(detail) ? readSummary(detail.summary) : null;
  if (!record(detail) || !summary)
    throw new UiError('invalid_response', 'The instance sent no notification.');
  return {
    ...summary,
    // The detail's answer is the current round's, as the summary's is.
    response: readAnswer(detail.response) ?? summary.response,
    deliveries: readDeliveries(detail.deliveries),
    responseDeliveries: readDeliveries(detail.responseDeliveries),
    data: indented(detail.dataJson),
    dedupeKey: string(detail.dedupeKey),
  };
}

/** `ListNotificationSources`' answer. */
export function readSources(value: unknown): NotificationSources {
  if (!record(value))
    throw new UiError('invalid_response', 'The instance sent no sources.');
  const kinds = (entries: unknown): NotificationKind[] =>
    list(entries).flatMap((entry) => {
      const kind = record(entry) ? string(entry.kind) : null;
      return record(entry) && kind
        ? [{ kind, name: string(entry.name) || kind }]
        : [];
    });
  const senders = (entries: unknown) =>
    list(entries).flatMap((entry) => {
      const id = record(entry) ? string(entry.id) : null;
      return record(entry) && id
        ? [{ id, name: string(entry.name) || id, kinds: kinds(entry.kinds) }]
        : [];
    });
  return {
    apps: senders(value.apps),
    channels: senders(value.channels),
    userKinds: kinds(value.userKinds),
  };
}

/** `ListNotificationRevisions`' answer. */
export function readVersionsPage(value: unknown): NotificationVersionsPage {
  if (!record(value))
    throw new UiError('invalid_response', 'The instance sent no versions.');
  return {
    versions: list(value.revisions).flatMap((entry) => {
      if (!record(entry)) return [];
      return [
        {
          revision: count(entry.revision),
          ...readContent(entry),
          url: string(entry.url),
          reply: replyFromJson(entry.reply),
          replyRound: count(entry.replyRound) || 1,
          data: indented(entry.dataJson),
          activityAt: string(entry.activityAt) ?? '',
          replacedAt: string(entry.replacedAt) ?? '',
        },
      ];
    }),
    answers: list(value.responses).flatMap((entry) => {
      const answer = readAnswer(entry);
      return answer ? [answer] : [];
    }),
    nextCursor: string(value.nextCursor) || null,
  };
}

/** `GetNotificationReadState`'s and `MarkNotificationsRead`'s answer. */
export function readReadState(value: unknown): NotificationReadState {
  const state = record(value) && record(value.state) ? value.state : {};
  return {
    readThroughId: string(state.readThroughId),
    readThroughAt: string(state.readThroughAt),
    unreadCount: count(state.unreadCount),
    firstUnreadId: string(state.firstUnreadId),
  };
}

/** `GetCurrentDevice`'s answer: `null` while this device is not
 * registered. */
export function readCurrentDevice(value: unknown): PushDevice | null {
  const destination = record(value) ? value.destination : undefined;
  if (!record(destination) || !string(destination.id)) return null;
  return {
    id: string(destination.id)!,
    name: string(destination.name) ?? '',
    enabled: bool(destination.enabled),
    lastError: string(destination.lastError),
  };
}

/** The platform events the Notifications section follows
 * (`/api/events`). `resync`: the stream (re)connected, and anything may
 * have changed meanwhile. */
export type NotificationEvent =
  | { type: 'resync' }
  | {
      type:
        | 'notification.created'
        | 'notification.updated'
        | 'notification.deleted'
        | 'notification.delivery.updated';
      notificationId: string;
    }
  | { type: 'notification.read' };

/** Whether one event's data from `/api/events` may change the theme the user
 * sees: they picked another, or someone edited a theme of the shared library.
 * So may the `resync` each connection begins with. */
export function changesTheme(data: string): boolean {
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return false;
  }
  return (
    record(value) &&
    (value.type === undefined ||
      value.type === 'theme.updated' ||
      value.type === 'themes.updated')
  );
}

/** The events about one notification. */
const NOTIFICATION_EVENTS = [
  'notification.created',
  'notification.updated',
  'notification.deleted',
  'notification.delivery.updated',
] as const;

/** Whether one event's data from `/api/events` says the Apps may have
 * changed: one was archived, restored, deleted, renamed or deployed, what it
 * may do changed, or the stream (re)connected (`resync`). */
export function saysAppsChanged(data: string): boolean {
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return false;
  }
  return (
    record(value) &&
    // The resync event's data is an empty object.
    (value.type === undefined ||
      value.type === 'apps.updated' ||
      value.type === 'app.deployment.activated')
  );
}

/** One event's data from `/api/events`; `null` for events of other
 * areas. */
export function readNotificationEvent(data: string): NotificationEvent | null {
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return null;
  }
  if (!record(value)) return null;
  // The resync event's data is an empty object.
  if (value.type === undefined) return { type: 'resync' };
  if (value.type === 'notification.read') return { type: 'notification.read' };
  const type = NOTIFICATION_EVENTS.find((known) => known === value.type);
  const notificationId = string(value.notificationId);
  return type && notificationId ? { type, notificationId } : null;
}
