/** What an App says of itself to those who call it: the reference of its RPC
 * API, made from its proto, and the documents it publishes. */
import { UiError } from './errors';
import type { Instance } from './instance';
import { record } from './types';

const string = (value: unknown): string =>
  typeof value === 'string' ? value : '';
const text = (value: unknown): string | null => string(value) || null;
const records = (value: unknown) =>
  (Array.isArray(value) ? value : []).filter(record);
const wrong = (what: string) =>
  new UiError('invalid_response', `The instance sent no ${what}.`);

export type ApiMethod = {
  name: string;
  /** Markdown, as the others here. */
  description: string | null;
  /** Whole names of messages. */
  input: string;
  output: string;
  /** Which side sends more than one message. */
  streams: { input: boolean; output: boolean };
  deprecated: boolean;
  /** Why it can be called again after a timeout. */
  repeatable: 'no_side_effects' | 'idempotent' | null;
};

export type ApiField = {
  name: string;
  /** With `repeated` or `map<…>`. */
  type: string;
  optional: boolean;
  oneof: string | null;
  deprecated: boolean;
  description: string | null;
};

export type ApiService = {
  name: string;
  description: string | null;
  methods: ApiMethod[];
};

export type ApiReference = {
  services: ApiService[];
  /** The fields of each message; `null` for a version built before the
   * platform kept them. */
  messages: ReadonlyMap<string, ApiField[]> | null;
  files: { path: string; content: string }[];
};

function readField(field: Record<string, unknown>): ApiField {
  const type = string(field.type);
  return {
    name: string(field.jsonName) || string(field.name),
    type:
      field.label === 'map'
        ? `map<${string(field.mapKey)}, ${type}>`
        : field.label === 'repeated'
          ? `repeated ${type}`
          : type,
    optional: field.label === 'optional',
    oneof: text(field.oneof),
    deprecated: field.deprecated === true,
    description: text(field.description),
  };
}

export function readApiReference(value: unknown): ApiReference {
  if (!record(value)) throw wrong('API reference');
  return {
    services: records(value.services).map((service) => ({
      name: string(service.name),
      description: text(service.description),
      methods: records(service.methods).map((method) => ({
        name: string(method.name),
        description: text(method.description),
        input: string(method.inputType),
        output: string(method.outputType),
        streams: {
          input: method.clientStreaming === true,
          output: method.serverStreaming === true,
        },
        deprecated: method.deprecated === true,
        repeatable:
          method.idempotency === 'no_side_effects' ||
          method.idempotency === 'idempotent'
            ? method.idempotency
            : null,
      })),
    })),
    messages: record(value.types)
      ? new Map(
          records(value.types.messages).map((message) => [
            string(message.name),
            records(message.fields).map(readField),
          ]),
        )
      : null,
    files: records(value.protoFiles).map((file) => ({
      path: string(file.path),
      content: string(file.content),
    })),
  };
}

/** The last word of a whole name. */
export const shortName = (name: string): string =>
  name.slice(name.lastIndexOf('.') + 1);

/** Why the live version has none to show: there is no live version, as when
 * the App is archived, or it has no API. */
export type NothingLive = 'notLive' | 'noApi';

/** What `work` reads of the live version, or why there is nothing. */
export async function ofLive<T>(work: Promise<T>): Promise<T | NothingLive> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof UiError && error.code === 'conflict') return 'notLive';
    throw error;
  }
}

export type AppDoc = { id: string; title: string; description: string | null };

export function docsRequests(instance: Pick<Instance, 'rpc'>, id: string) {
  const call = (
    method: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ) => instance.rpc('AppService', method, { id, ...body }, signal);
  const readDoc = (value: unknown): AppDoc => {
    if (!record(value) || !string(value.id)) throw wrong('document');
    return {
      id: string(value.id),
      title: string(value.title) || string(value.id),
      description: text(value.description),
    };
  };
  return {
    async api(signal?: AbortSignal): Promise<ApiReference | NothingLive> {
      try {
        return await ofLive(
          call('GetAppRpcReference', {}, signal).then(readApiReference),
        );
      } catch (error) {
        if (!(error instanceof UiError) || error.code !== 'not_found')
          throw error;
        // The same answer as for an App that is gone.
        await call('GetApp', { byAddress: true }, signal);
        return 'noApi';
      }
    },
    /** In the App's order. */
    docs(signal?: AbortSignal): Promise<AppDoc[] | NothingLive> {
      return ofLive(
        call('ListAppDocs', {}, signal).then((answer) =>
          (record(answer) && Array.isArray(answer.docs) ? answer.docs : []).map(
            readDoc,
          ),
        ),
      );
    },
    /** `content`: Markdown. */
    doc(
      docId: string,
      signal?: AbortSignal,
    ): Promise<(AppDoc & { content: string }) | NothingLive> {
      return ofLive(
        call('GetAppDoc', { docId }, signal).then((answer) => {
          if (!record(answer)) throw wrong('document');
          return { ...readDoc(answer.doc), content: string(answer.content) };
        }),
      );
    },
  };
}
