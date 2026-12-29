/**
 * Where notifications go: the destinations and their groups, the channels
 * other services send through, the routes that join them, and the keys iOS
 * pushes are signed with (`NotificationService`), as the settings read and
 * change them.
 */
import { UiError, mayBeDone } from './errors';
import type { Instance } from './instance';
import { record } from './types';

const records = (value: unknown) =>
  (Array.isArray(value) ? value : []).filter(record);
const string = (value: unknown): string =>
  typeof value === 'string' ? value : '';
const text = (value: unknown): string | null => string(value) || null;
const strings = (value: unknown): string[] =>
  (Array.isArray(value) ? value : []).filter(
    (one): one is string => typeof one === 'string',
  );
const number = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;

/** Whether the instance can sign what it sends to a device. */
export const PUSH_KEYS = [
  'ready',
  'no_credential',
  'no_environment_key',
  'misconfigured',
] as const;
export type PushKey = (typeof PUSH_KEYS)[number];

export type Destination = {
  id: string;
  /** `device`, `webhook` or `app`; others may come. */
  type: string;
  name: string;
  enabled: boolean;
  lastError: string | null;
  /** It is told of edits and recalls. */
  edits: boolean;
  /** Answers can be sent to it. */
  answers: boolean;
  device: {
    platform: string;
    /** A development build. */
    sandbox: boolean;
    user: string | null;
    /** The bundle id of its app. */
    topic: string | null;
    key: PushKey;
    /** The one App its app was made for: it gets that App's notifications and
     * no others, so no group or route may name it. */
    onlyApp: string | null;
  } | null;
  url: string | null;
  /** `accepting`: its live version still takes notifications. */
  app: { slug: string | null; accepting: boolean } | null;
};

export type Group = {
  id: string;
  name: string;
  description: string | null;
  members: string[];
  /** Devices that register later join it. */
  addsDevices: boolean;
};

export type Kind = { kind: string; name: string; description: string | null };

export type Channel = {
  id: string;
  name: string;
  description: string | null;
  kinds: Kind[];
  enabled: boolean;
  /** Where other services send to. */
  url: string;
};

export type SourceType = 'any' | 'app' | 'channel';

/** Which notifications a route is about; `null`: any. */
export type Match = {
  sourceType: SourceType;
  sourceId: string | null;
  kind: string | null;
};

export type Route = Match & {
  id: string;
  name: string | null;
  enabled: boolean;
  target: { type: 'group' | 'destination'; id: string };
};

/** Where the answers to a notification's question go. */
export type ResponseRoute = Match & {
  id: string;
  name: string | null;
  enabled: boolean;
  target:
    | { destinationId: string }
    | {
        /** The one chat every answer goes to; `null`: a chat per
         * notification. */
        chatId: string | null;
        instructions: string | null;
      };
};

export type Source = { id: string; name: string; kinds: Kind[] };
export type Sources = { apps: Source[]; channels: Source[] };

/** The APNs environments a key serves. */
export type Environments = { production: boolean; sandbox: boolean };

export type ApnsKey = Environments & {
  id: string;
  topic: string;
  teamId: string;
  keyId: string;
  devices: number;
  /** How many of them are left without a key once it is deleted. */
  devicesWithout: number;
};

/** The key that comes with Hatch, or with the server's own settings. */
export type DefaultApnsKey = Environments & {
  builtIn: boolean;
  topic: string | null;
  teamId: string | null;
  error: string | null;
  devices: number;
  /** Where a key added for the same app is used in its place. */
  overridden: Environments;
};

export type Delivery = {
  destinations: Destination[];
  groups: Group[];
  channels: Channel[];
  routes: Route[];
  responseRoutes: ResponseRoute[];
  sources: Sources;
  defaultKey: DefaultApnsKey;
  keys: ApnsKey[];
};

function readDestination(value: Record<string, unknown>): Destination {
  const { device, webhook, app } = value;
  return {
    id: string(value.id),
    type: string(value.type),
    name: string(value.name),
    enabled: value.enabled === true,
    lastError: text(value.lastError),
    edits: value.lifecycleEvents === true,
    answers: value.acceptsResponses === true,
    device: record(device)
      ? {
          platform: string(device.platform),
          sandbox: device.environment === 'sandbox',
          user: text(device.userName),
          topic: text(device.topic),
          key:
            PUSH_KEYS.find((one) => one === device.pushCredential) ?? 'ready',
          onlyApp: record(device.onlyApp) ? string(device.onlyApp.name) : null,
        }
      : null,
    url: record(webhook) ? text(webhook.url) : null,
    app: record(app)
      ? { slug: text(app.slug), accepting: app.accepting === true }
      : null,
  };
}

const readKinds = (value: unknown): Kind[] =>
  records(value).map((kind) => ({
    kind: string(kind.kind),
    name: string(kind.name) || string(kind.kind),
    description: text(kind.description),
  }));

const readChannel = (value: Record<string, unknown>): Channel => ({
  id: string(value.id),
  name: string(value.name),
  description: text(value.description),
  kinds: readKinds(value.kinds),
  enabled: value.enabled === true,
  url: string(value.pushUrl),
});

function readMatch(value: Record<string, unknown>): Match {
  const { sourceType } = value;
  return {
    sourceType:
      sourceType === 'app' || sourceType === 'channel' ? sourceType : 'any',
    sourceId: text(value.sourceId),
    kind: text(value.kind),
  };
}

const readRoute = (value: Record<string, unknown>): Route => ({
  ...readMatch(value),
  id: string(value.id),
  name: text(value.name),
  enabled: value.enabled === true,
  target: {
    type: value.targetType === 'group' ? 'group' : 'destination',
    id: string(value.targetId),
  },
});

const readResponseRoute = (value: Record<string, unknown>): ResponseRoute => ({
  ...readMatch(value),
  id: string(value.id),
  name: text(value.name),
  enabled: value.enabled === true,
  target:
    value.targetType === 'agent'
      ? {
          chatId: text(value.agentSessionId),
          instructions: text(value.agentInstructions),
        }
      : { destinationId: string(value.destinationId) },
});

const readSources = (value: unknown): Source[] =>
  records(value).map((source) => ({
    id: string(source.id),
    name: string(source.name),
    kinds: readKinds(source.kinds),
  }));

function readDefaultKey(value: unknown): DefaultApnsKey {
  const key = record(value) ? value : {};
  return {
    builtIn: key.source !== 'environment',
    topic: text(key.topic),
    teamId: text(key.teamId),
    production: key.production === true,
    sandbox: key.sandbox === true,
    error: text(key.error),
    devices: number(key.deviceCount),
    overridden: {
      production: key.overriddenProduction === true,
      sandbox: key.overriddenSandbox === true,
    },
  };
}

const readKey = (value: Record<string, unknown>): ApnsKey => ({
  id: string(value.id),
  topic: string(value.topic),
  teamId: string(value.teamId),
  keyId: string(value.keyId),
  production: value.production === true,
  sandbox: value.sandbox === true,
  devices: number(value.deviceCount),
  devicesWithout: number(value.devicesWithoutKey),
});

/** The kinds a route from there can ask for, each once. What people send by
 * hand has free labels, and no route is about it. */
export function kindsFrom(
  sources: Sources,
  { sourceType, sourceId }: Pick<Match, 'sourceType' | 'sourceId'>,
): Kind[] {
  const kinds = [
    ...(sourceType === 'channel' ? [] : sources.apps),
    ...(sourceType === 'app' ? [] : sources.channels),
  ]
    .filter((source) => sourceId === null || source.id === sourceId)
    .flatMap((source) => source.kinds);
  const seen = new Map<string, Kind>();
  for (const kind of kinds) if (!seen.has(kind.kind)) seen.set(kind.kind, kind);
  return [...seen.values()];
}

export type KindDraft = { kind: string; name: string; description: string };
const KIND = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** What keeps a channel's kinds from being saved, and in which row. */
export function kindsProblem(
  kinds: readonly KindDraft[],
): { row: number; problem: 'id' | 'name' | 'twice' } | null {
  const seen = new Set<string>();
  for (const [row, { kind, name }] of kinds.entries()) {
    if (!KIND.test(kind)) return { row, problem: 'id' };
    if (seen.has(kind)) return { row, problem: 'twice' };
    if (!name.trim()) return { row, problem: 'name' };
    seen.add(kind);
  }
  return null;
}

const MAX_ADDRESS = 2048;
/** What the instance takes for an address (RFC 3986): its host, then the
 * rest. A browser's `URL` leaves a few more characters as they are. */
const ADDRESS =
  /^https?:\/\/(?:\[[\da-f:.]+\]|(?:[\w.~!$&'()*+,;=:@-]|%[\da-f]{2})+)(?::\d+)?(?:[/?](?:[\w.~!$&'()*+,;=:@/?-]|%[\da-f]{2})*)?(?:#(?:[\w.~!$&'()*+,;=:@/?-]|%[\da-f]{2})*)?$/i;

/** An address a server can call, as the instance takes it, or why not. */
export function webAddress(
  value: string,
): { href: string } | { problem: 'address' | 'characters' } {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return { problem: 'address' };
  }
  const { href, protocol } = url;
  if (protocol !== 'http:' && protocol !== 'https:')
    return { problem: 'address' };
  return href.length <= MAX_ADDRESS && ADDRESS.test(href)
    ? { href }
    : { problem: 'characters' };
}

/** Apple names the file it gives `AuthKey_<key id>.p8`. */
export const keyIdOf = (file: string): string | null =>
  /^AuthKey_([A-Z0-9]{10})\b/.exec(file)?.[1] ?? null;

/** Apple's file has under 300 bytes; anything this large is another file. */
export const MAX_KEY_BYTES = 4096;

export type KeyDraft = Environments & {
  topic: string;
  teamId: string;
  keyId: string;
  /** The text of the file; `null`: none chosen. */
  file: string | null;
};

const APPLE_ID = /^[A-Z0-9]{10}$/;

/** What keeps a key from being saved, by the field it is about. `replacing`:
 * the id of the one whose place it takes. */
export function apnsKeyProblem(
  draft: KeyDraft,
  { keys, defaultKey }: Pick<Delivery, 'keys' | 'defaultKey'>,
  replacing: string | null,
):
  | { field: 'topic'; problem: 'invalid' }
  | { field: 'file'; problem: 'missing' | 'invalid' }
  | { field: 'keyId' | 'teamId'; problem: 'invalid' }
  | { field: 'teamId'; problem: 'other'; team: string }
  | { field: 'environments'; problem: 'none' }
  /** Another key serves the app there: told at a field that shows. */
  | { field: 'topic' | 'environments'; problem: 'taken' }
  | null {
  const topic = draft.topic.trim();
  const teamId = draft.teamId.trim();
  if (!/^[A-Za-z0-9.-]{1,155}$/.test(topic) || topic.includes('.push-type.'))
    return { field: 'topic', problem: 'invalid' };
  if (draft.file === null) return { field: 'file', problem: 'missing' };
  if (!draft.file.includes('-----BEGIN PRIVATE KEY-----'))
    return { field: 'file', problem: 'invalid' };
  if (!APPLE_ID.test(draft.keyId.trim()))
    return { field: 'keyId', problem: 'invalid' };
  if (!APPLE_ID.test(teamId)) return { field: 'teamId', problem: 'invalid' };
  if (!draft.production && !draft.sandbox)
    return { field: 'environments', problem: 'none' };
  const others = keys.filter(
    (key) => key.topic === topic && key.id !== replacing,
  );
  // An app that moved to another team has its keys replaced one by one.
  const team =
    (replacing === null ? others[0]?.teamId : null) ??
    (defaultKey.topic === topic ? defaultKey.teamId : null);
  if (team && team !== teamId)
    return { field: 'teamId', problem: 'other', team };
  return others.some(
    (key) =>
      (key.production && draft.production) || (key.sandbox && draft.sandbox),
  )
    ? { field: replacing === null ? 'topic' : 'environments', problem: 'taken' }
    : null;
}

export function deliveryRequests(instance: Pick<Instance, 'rpc'>) {
  const call = (
    method: string,
    body: Record<string, unknown> = {},
    stop?: AbortSignal,
  ) => instance.rpc('NotificationService', method, body, stop);
  const listed = async (method: string, name: string, stop?: AbortSignal) => {
    const answer = await call(method, {}, stop);
    if (!record(answer))
      throw new UiError('invalid_response', `The instance sent no ${name}.`);
    return records(answer[name]);
  };
  /** The only list that comes in pages. */
  const responseRoutes = async (stop?: AbortSignal) => {
    const read: Record<string, unknown>[] = [];
    for (let cursor = ''; ;) {
      const answer = await call(
        'ListResponseRoutes',
        { limit: 100, ...(cursor ? { cursor } : {}) },
        stop,
      );
      if (!record(answer))
        throw new UiError('invalid_response', 'The instance sent no routes.');
      read.push(...records(answer.routes));
      const next = string(answer.nextCursor);
      if (!next || next === cursor) return read;
      cursor = next;
    }
  };
  const made = async (method: string, body: Record<string, unknown>) => {
    const answer = await call(method, body);
    if (!record(answer))
      throw new UiError('invalid_response', 'The instance sent no answer.');
    return answer;
  };
  /** What a caller proves itself with, which comes once. */
  const secretOf = (answer: Record<string, unknown>, name: string): string => {
    const secret = string(answer[name]);
    if (!secret)
      throw new UiError('invalid_response', `The instance sent no ${name}.`);
    return secret;
  };
  const matched = ({ sourceType, sourceId, kind }: Match) => ({
    sourceType,
    ...(sourceId ? { sourceId } : {}),
    ...(kind ? { kind } : {}),
  });
  const named = (name: string) => (name.trim() ? { name: name.trim() } : {});
  const changing = (method: string) => async (body: Record<string, unknown>) =>
    void (await call(method, body));
  /** By what a form started from: the fields, and the members of a group,
   * that a save without an answer may have changed. The next save says them
   * again, also when they are to be as they were. */
  const unsure = new WeakMap<
    object,
    { fields: readonly string[]; members: readonly string[] }
  >();
  /** Sends what of `next` is not as in `before`, which the user started from:
   * what another changed meanwhile stays. */
  const update = async (
    method: string,
    of: { id: string },
    before: Record<string, unknown>,
    next: Record<string, unknown>,
    members: readonly string[] = [],
    check?: (answer: unknown) => void,
  ): Promise<void> => {
    const tried = unsure.get(of);
    const changed = Object.entries(next).filter(
      ([name, value]) =>
        tried?.fields.includes(name) ||
        JSON.stringify(value) !== JSON.stringify(before[name]),
    );
    if (changed.length === 0) return;
    let answered = false;
    try {
      const answer = await call(method, {
        id: of.id,
        ...Object.fromEntries(changed),
      });
      answered = true;
      check?.(answer);
    } catch (error) {
      // Refused by `check`, it was done in part.
      if (answered || mayBeDone(error))
        unsure.set(of, {
          // What was tried before is in these.
          fields: changed.map(([name]) => name),
          members,
        });
      throw error;
    }
  };
  /** `ids` without the destinations that are gone, which no group takes. */
  const stillThere = async (ids: readonly string[]): Promise<string[]> => {
    if (ids.length === 0) return [];
    const destinations = await listed('ListDestinations', 'destinations');
    return destinations
      .map(({ id }) => string(id))
      .filter((id) => ids.includes(id));
  };
  return {
    async read(stop?: AbortSignal): Promise<Delivery> {
      const [
        destinations,
        groups,
        channels,
        routes,
        answerRoutes,
        sources,
        keys,
      ] = await Promise.all([
        listed('ListDestinations', 'destinations', stop),
        listed('ListGroups', 'groups', stop),
        listed('ListChannels', 'channels', stop),
        listed('ListRoutes', 'routes', stop),
        responseRoutes(stop),
        call('ListNotificationSources', {}, stop),
        call('ListApnsCredentials', {}, stop),
      ]);
      if (!record(sources) || !record(keys))
        throw new UiError('invalid_response', 'The instance sent no answer.');
      return {
        destinations: destinations.map(readDestination),
        groups: groups.map((group) => ({
          id: string(group.id),
          name: string(group.name),
          description: text(group.description),
          members: strings(group.destinationIds),
          addsDevices: group.autoAddDevices === true,
        })),
        channels: channels.map(readChannel),
        routes: routes.map(readRoute),
        responseRoutes: answerRoutes.map(readResponseRoute),
        sources: {
          apps: readSources(sources.apps),
          channels: readSources(sources.channels),
        },
        defaultKey: readDefaultKey(keys.defaultCredential),
        keys: records(keys.credentials).map(readKey),
      };
    },
    destinations: {
      rename: (of: Destination, next: string) =>
        update(
          'UpdateDestination',
          of,
          { name: of.name },
          { name: next.trim() },
        ),
      enable: (id: string, enabled: boolean) =>
        changing('UpdateDestination')({ id, enabled }),
      /** Sends it a notification of its own. */
      test: (id: string) =>
        changing('SendTestNotification')({ destinationId: id }),
      remove: (id: string) => changing('DeleteDestination')({ id }),
      /** The secret its deliveries are signed with. */
      addWebhook: async (webhook: WebhookDraft): Promise<string> =>
        secretOf(await made('CreateWebhook', webhookBody(webhook)), 'secret'),
      changeWebhook: (of: Destination, webhook: WebhookDraft) =>
        update(
          'UpdateDestination',
          of,
          { name: of.name, url: of.url, lifecycleEvents: of.edits },
          {
            ...webhookBody(webhook),
            // One from before may have an address that is refused now.
            ...(webhook.url === of.url ? { url: of.url } : {}),
          },
        ),
      newSecret: async (id: string): Promise<string> =>
        secretOf(await made('RotateWebhookSecret', { id }), 'secret'),
    },
    groups: {
      /** `of`: the one the user changed; `null`: a new one. */
      async save(of: Group | null, group: Omit<Group, 'id'>): Promise<void> {
        const body = (one: Omit<Group, 'id'>) => ({
          name: one.name.trim(),
          description: one.description?.trim() ?? '',
          autoAddDevices: one.addsDevices,
        });
        const { members } = group;
        const before = of?.members ?? [];
        const tried = (of && unsure.get(of)?.members) ?? [];
        const changed = [...new Set([...before, ...members, ...tried])].filter(
          (id) =>
            tried.includes(id) || before.includes(id) !== members.includes(id),
        );
        if (!of) {
          await call('CreateGroup', {
            ...body(group),
            destinationIds: { ids: await stillThere(members) },
          });
          return;
        }
        // Only these, not the whole list: the instance applies them to the
        // members the group has by then.
        const added = await stillThere(
          changed.filter((id) => members.includes(id)),
        );
        const removed = changed.filter((id) => !members.includes(id));
        const next = {
          ...body(group),
          ...(added.length > 0 ? { addDestinationIds: added } : {}),
          ...(removed.length > 0 ? { removeDestinationIds: removed } : {}),
        };
        await update('UpdateGroup', of, body(of), next, changed, (answer) => {
          if (!record(answer) || !record(answer.group)) return;
          // An older instance skips the two lists and says it is done.
          const now = strings(answer.group.destinationIds);
          if (
            added.some((id) => !now.includes(id)) ||
            removed.some((id) => now.includes(id))
          )
            throw new UiError(
              'outdated',
              'The instance cannot change single members of a group.',
            );
        });
      },
      remove: (id: string) => changing('DeleteGroup')({ id }),
    },
    channels: {
      /** The channel and its token. */
      async add(
        channel: ChannelDraft,
      ): Promise<{ channel: Channel; token: string }> {
        const answer = await made('CreateChannel', channelBody(channel));
        const token = secretOf(answer, 'token');
        if (!record(answer.channel))
          throw new UiError(
            'invalid_response',
            'The instance sent no channel.',
          );
        return { channel: readChannel(answer.channel), token };
      },
      change: (of: Channel, channel: ChannelDraft) =>
        update(
          'UpdateChannel',
          of,
          channelBody(channelDraft(of)),
          channelBody(channel),
        ),
      enable: (id: string, enabled: boolean) =>
        changing('UpdateChannel')({ id, enabled }),
      newToken: async (id: string): Promise<string> =>
        secretOf(await made('RotateChannelToken', { id }), 'token'),
      remove: (id: string) => changing('DeleteChannel')({ id }),
    },
    routes: {
      add: (match: Match, target: Route['target'], name: string) =>
        changing('CreateRoute')({
          ...matched(match),
          ...named(name),
          targetType: target.type,
          targetId: target.id,
        }),
      enable: (id: string, enabled: boolean) =>
        changing('UpdateRoute')({ id, enabled }),
      remove: (id: string) => changing('DeleteRoute')({ id }),
    },
    responseRoutes: {
      /** `target`: a destination, or what the Agent is asked to do with each
       * answer, in a chat per notification. */
      add: (
        match: Match,
        target: { destinationId: string } | { instructions: string },
        name: string,
      ) =>
        changing('CreateResponseRoute')({
          ...matched(match),
          ...named(name),
          ...('destinationId' in target
            ? { destinationId: target.destinationId }
            : {
                agent: true,
                ...(target.instructions.trim()
                  ? { agentInstructions: target.instructions.trim() }
                  : {}),
              }),
        }),
      enable: (id: string, enabled: boolean) =>
        changing('UpdateResponseRoute')({ id, enabled }),
      remove: (id: string) => changing('DeleteResponseRoute')({ id }),
    },
    keys: {
      /** `id: null`: a new one, for the app `topic`. */
      save: (id: string | null, key: KeyDraft) =>
        changing(id ? 'ReplaceApnsCredential' : 'CreateApnsCredential')({
          ...(id ? { id } : { topic: key.topic.trim() }),
          teamId: key.teamId.trim(),
          keyId: key.keyId.trim(),
          privateKey: key.file,
          production: key.production,
          sandbox: key.sandbox,
        }),
      remove: (id: string) => changing('DeleteApnsCredential')({ id }),
    },
  };
}

export type WebhookDraft = { name: string; url: string; edits: boolean };
export type ChannelDraft = {
  name: string;
  description: string;
  kinds: KindDraft[];
};

const webhookBody = ({ name, url, edits }: WebhookDraft) => {
  const address = webAddress(url);
  return {
    name: name.trim(),
    url: 'href' in address ? address.href : url.trim(),
    lifecycleEvents: edits,
  };
};

/** What the user starts from. */
export const channelDraft = ({
  name,
  description,
  kinds,
}: Channel): ChannelDraft => ({
  name,
  description: description ?? '',
  kinds: kinds.map((kind) => ({
    ...kind,
    description: kind.description ?? '',
  })),
});

const channelBody = ({ name, description, kinds }: ChannelDraft) => ({
  name: name.trim(),
  description: description.trim(),
  kinds: {
    kinds: kinds.map((kind) => ({
      kind: kind.kind,
      name: kind.name.trim(),
      ...(kind.description.trim()
        ? { description: kind.description.trim() }
        : {}),
    })),
  },
});

export type DeliveryRequests = ReturnType<typeof deliveryRequests>;
