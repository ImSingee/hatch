// @ts-self-types="./data.d.ts"
/** @hatch/app/data — schema DSL and runtime client for managed Data Tables. */

import { isStaleAnswer, reloadStalePage } from './data-stale.js';
import { hmacHeaders, runtimeEnv } from './signing.js';

declare const __DATA_DEPLOYMENT_ID__: string;

export const DATA_DEPLOYMENT_HEADER = 'x-hatch-data-deployment';

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export type DataFieldKind =
  | 'string'
  | 'integer'
  | 'number'
  | 'boolean'
  | 'datetime'
  | 'json'
  | 'enum'
  | 'reference';

export type DataFieldDescriptor = {
  kind: DataFieldKind;
  optional: boolean;
  default?: JsonValue | { $hatch: 'now' };
  enumValues?: string[];
  referenceTable?: string;
  renamedFrom?: string;
};

type FieldFlags = { optional: boolean; hasDefault: boolean };

type FieldDefaultValue<
  TValue,
  TKind extends DataFieldKind,
> = 'reference' extends TKind
  ? never
  : [TKind] extends ['json']
    ? TValue extends JsonValue
      ? TValue
      : JsonValue
    : [TKind] extends ['enum']
      ? Extract<NonNullable<TValue>, string>
      : [TKind] extends ['string' | 'datetime']
        ? string
        : [TKind] extends ['integer' | 'number']
          ? number
          : [TKind] extends ['boolean']
            ? boolean
            : never;

export class DataField<
  TValue,
  TFlags extends FieldFlags = { optional: false; hasDefault: false },
  TKind extends DataFieldKind = DataFieldKind,
> {
  declare readonly _value: TValue;
  declare readonly _flags: TFlags;
  declare readonly _kind: TKind;

  constructor(readonly descriptor: DataFieldDescriptor) {}

  optional(): DataField<
    TValue | null,
    { optional: true; hasDefault: TFlags['hasDefault'] },
    TKind
  > {
    return new DataField({ ...this.descriptor, optional: true });
  }

  default(
    this: 'reference' extends TKind ? never : DataField<TValue, TFlags, TKind>,
    value: FieldDefaultValue<TValue, TKind>,
  ): DataField<
    TValue,
    { optional: TFlags['optional']; hasDefault: true },
    TKind
  > {
    return new DataField({
      ...this.descriptor,
      default: value as JsonValue,
    });
  }

  defaultNow(
    this: DataField<TValue, TFlags, 'datetime'>,
  ): DataField<
    TValue,
    { optional: TFlags['optional']; hasDefault: true },
    'datetime'
  > {
    return new DataField({
      ...this.descriptor,
      default: { $hatch: 'now' },
    });
  }

  renamedFrom(name: string): DataField<TValue, TFlags, TKind> {
    return new DataField({ ...this.descriptor, renamedFrom: name });
  }
}

function field<T, TKind extends DataFieldKind>(
  kind: TKind,
): DataField<T, { optional: false; hasDefault: false }, TKind> {
  return new DataField({ kind, optional: false });
}

export const t = {
  string: () => field<string, 'string'>('string'),
  integer: () => field<number, 'integer'>('integer'),
  number: () => field<number, 'number'>('number'),
  boolean: () => field<boolean, 'boolean'>('boolean'),
  datetime: () => field<string, 'datetime'>('datetime'),
  json: <T extends JsonValue = JsonValue>() => field<T, 'json'>('json'),
  enum: <const TValues extends readonly [string, ...string[]]>(
    values: TValues,
  ) =>
    new DataField<
      TValues[number],
      { optional: false; hasDefault: false },
      'enum'
    >({
      kind: 'enum',
      optional: false,
      enumValues: [...values],
    }),
  ref: <TTable extends string>(table: TTable) =>
    new DataField<string, { optional: false; hasDefault: false }, 'reference'>({
      kind: 'reference',
      optional: false,
      referenceTable: table,
    }),
};

type AnyDataField = {
  [TKind in DataFieldKind]: DataField<unknown, FieldFlags, TKind>;
}[DataFieldKind];

export type DataFields = Record<string, AnyDataField>;

export type DataIndexDescriptor = {
  name: string;
  fields: string[];
  unique: boolean;
};

export type DataTableDescriptor = {
  fields: Record<string, DataFieldDescriptor>;
  indexes: DataIndexDescriptor[];
  renamedFrom?: string;
};

export class DataTable<TFields extends DataFields> {
  constructor(
    readonly fields: TFields,
    readonly descriptor: DataTableDescriptor,
  ) {}

  index(
    name: string,
    fields: readonly (
      | (keyof TFields & string)
      | 'id'
      | 'createdAt'
      | 'updatedAt'
    )[],
  ): this {
    this.descriptor.indexes.push({ name, fields: [...fields], unique: false });
    return this;
  }

  uniqueIndex(
    name: string,
    fields: readonly (
      | (keyof TFields & string)
      | 'id'
      | 'createdAt'
      | 'updatedAt'
    )[],
  ): this {
    this.descriptor.indexes.push({ name, fields: [...fields], unique: true });
    return this;
  }

  renamedFrom(name: string): this {
    this.descriptor.renamedFrom = name;
    return this;
  }
}

export function defineTable<TFields extends DataFields>(
  fields: TFields,
): DataTable<TFields> {
  return new DataTable(fields, {
    fields: Object.fromEntries(
      Object.entries(fields).map(([name, value]) => [name, value.descriptor]),
    ),
    indexes: [],
  });
}

export type DataSchemaTables = Record<string, DataTable<DataFields>>;

export type DataSchema<TTables extends DataSchemaTables = DataSchemaTables> = {
  readonly tables: TTables;
  readonly descriptor: {
    version: 1;
    tables: Record<string, DataTableDescriptor>;
  };
};

export function defineSchema<TTables extends DataSchemaTables>(
  tables: TTables,
): DataSchema<TTables> {
  return {
    tables,
    descriptor: {
      version: 1,
      tables: Object.fromEntries(
        Object.entries(tables).map(([name, table]) => [name, table.descriptor]),
      ),
    },
  };
}

type FieldValue<TField> =
  TField extends DataField<
    infer TValue,
    FieldFlags,
    infer _TKind extends DataFieldKind
  >
    ? TValue
    : never;

type FieldOptional<TField> =
  TField extends DataField<
    unknown,
    infer TFlags,
    infer _TKind extends DataFieldKind
  >
    ? TFlags['optional'] extends true
      ? true
      : TFlags['hasDefault'] extends true
        ? true
        : false
    : false;

type OptionalKeys<TFields extends DataFields> = {
  [K in keyof TFields]: FieldOptional<TFields[K]> extends true ? K : never;
}[keyof TFields];

type UnsettableKeys<TFields extends DataFields> = {
  [K in keyof TFields]: TFields[K]['_flags']['optional'] extends false
    ? never
    : K;
}[keyof TFields];

type IncrementableKeys<TFields extends DataFields> = {
  [K in keyof TFields]: TFields[K]['_flags']['optional'] extends false
    ? TFields[K]['_kind'] extends 'integer' | 'number'
      ? K
      : never
    : never;
}[keyof TFields];

type RequiredKeys<TFields extends DataFields> = Exclude<
  keyof TFields,
  OptionalKeys<TFields>
>;

export type DataRow<TTable extends DataTable<DataFields>> = {
  id: string;
  createdAt: string;
  updatedAt: string;
} & {
  [K in keyof TTable['fields']]: FieldValue<TTable['fields'][K]>;
};

export type DataInsert<TTable extends DataTable<DataFields>> = {
  [K in RequiredKeys<TTable['fields']>]: FieldValue<TTable['fields'][K]>;
} & {
  [K in OptionalKeys<TTable['fields']>]?: FieldValue<TTable['fields'][K]>;
};

export type DataPatch<TTable extends DataTable<DataFields>> = Partial<
  DataInsert<TTable>
>;

export type DataPatchOptions<TTable extends DataTable<DataFields>> = {
  unset?: readonly (UnsettableKeys<TTable['fields']> & string)[];
};

export type DataWhere = {
  field: string;
  op: 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte' | 'in';
  value: JsonValue;
};

export type DataQuery = {
  table: string;
  where?: DataWhere[];
  orderBy?: { field: string; direction?: 'asc' | 'desc' };
  cursor?: string;
  limit?: number;
};

export type DataQueryResult<TRow = Record<string, JsonValue>> = {
  items: TRow[];
  cursor: string | null;
  revision: number;
};

export type DataTableName<TSchema extends DataSchema> =
  keyof TSchema['tables'] & string;

export type DataQueryFor<
  TSchema extends DataSchema,
  TName extends DataTableName<TSchema>,
> = Omit<DataQuery, 'table'> & { table: TName };

export type DataQueryResultFor<
  TSchema extends DataSchema,
  TName extends DataTableName<TSchema>,
> = DataQueryResult<DataRow<TSchema['tables'][TName]>>;

export type DataMutation =
  | { type: 'insert'; table: string; value: Record<string, JsonValue> }
  | {
      type: 'patch';
      table: string;
      id: string;
      value: Record<string, JsonValue>;
      unset?: string[];
    }
  | {
      type: 'increment';
      table: string;
      id: string;
      field: string;
      amount: number;
    }
  | { type: 'delete'; table: string; id: string };

export type DataMutationResult = {
  results: Array<Record<string, JsonValue> | null>;
  revision: number;
};

export class DataRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'DataRequestError';
  }
}

export type DataClient<TSchema extends DataSchema> = {
  /** Stable namespace used by framework adapters to isolate shared caches. */
  readonly cacheNamespace: string;
  query<TName extends DataTableName<TSchema>>(
    query: DataQueryFor<TSchema, TName>,
  ): Promise<DataQueryResultFor<TSchema, TName>>;
  get<TName extends keyof TSchema['tables'] & string>(
    table: TName,
    id: string,
  ): Promise<DataRow<TSchema['tables'][TName]> | null>;
  insert<TName extends keyof TSchema['tables'] & string>(
    table: TName,
    value: DataInsert<TSchema['tables'][TName]>,
  ): Promise<DataRow<TSchema['tables'][TName]>>;
  patch<TName extends keyof TSchema['tables'] & string>(
    table: TName,
    id: string,
    value: DataPatch<TSchema['tables'][TName]>,
    options?: DataPatchOptions<TSchema['tables'][TName]>,
  ): Promise<DataRow<TSchema['tables'][TName]> | null>;
  increment<
    TName extends keyof TSchema['tables'] & string,
    TField extends IncrementableKeys<TSchema['tables'][TName]['fields']> &
      string,
  >(
    table: TName,
    id: string,
    field: TField,
    amount: number,
  ): Promise<DataRow<TSchema['tables'][TName]> | null>;
  delete<TName extends keyof TSchema['tables'] & string>(
    table: TName,
    id: string,
  ): Promise<boolean>;
  transaction(operations: DataMutation[]): Promise<DataMutationResult>;
  /**
   * Live results of `query`. `listener` gets a snapshot at once, after each
   * change and after each recovery from a failure.
   *
   * The watch recovers by itself: it tries again after a failure, and at
   * once when the App comes back to the front or the network returns.
   * `onError` hears of a failure that lasts, once, and of a short one not at
   * all; the next snapshot means it is over, so clear an error there. Only a
   * query the platform refuses as wrong, or a deployment whose Data Tables
   * have changed since (the App is then loaded again), ends a watch.
   */
  watch<TName extends DataTableName<TSchema>>(
    query: DataQueryFor<TSchema, TName>,
    listener: (result: DataQueryResultFor<TSchema, TName>) => void,
    onError?: (error: unknown) => void,
  ): () => void;
};

function runtimeDeploymentId(): string | undefined {
  if (typeof __DATA_DEPLOYMENT_ID__ !== 'undefined' && __DATA_DEPLOYMENT_ID__) {
    return __DATA_DEPLOYMENT_ID__;
  }
  return runtimeEnv('HATCH_DEPLOYMENT_ID');
}

async function responseError(
  response: Response,
  fallback: string,
): Promise<DataRequestError> {
  return new DataRequestError(
    (await response.text()) || `${fallback} (${response.status})`,
    response.status,
  );
}

/** Statuses that pass by themselves, as a network failure does. */
const TRANSIENT_STATUSES = new Set([408, 425, 429]);
/**
 * Refusals that may end without the App changing: the user signs in again, a
 * proxy or a restarting platform stops answering for it.
 */
const BLOCKED_STATUSES = new Set([401, 403, 404]);

/** How a watch goes on after a failure. */
type FailureKind = 'retry' | 'blocked' | 'permanent';

function failureKind(error: unknown): FailureKind {
  if (
    !(error instanceof DataRequestError) ||
    error.status < 400 ||
    error.status >= 500 ||
    TRANSIENT_STATUSES.has(error.status)
  )
    return 'retry';
  return BLOCKED_STATUSES.has(error.status) ? 'blocked' : 'permanent';
}

/** Waits before another try, after one failure, two, and so on. */
const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000];
/** How often a refused watch asks again while nothing else wakes it. */
const BLOCKED_RETRY_MS = 60_000;
/** A watch that has shown data reports an outage after this many failures in
 * a row, or this long. */
const REPORTED_FAILURES = 4;
const REPORTED_OUTAGE_MS = 15_000;
/** A connection that lasted this long worked: the next try comes soon. */
const HELD_MS = 10_000;
/** A connection left alone this long may be dead without having said so. */
const SUSPECT_AFTER_MS = 5_000;
/** How long a query may take. The platform waits 10 s for a deploy. */
const QUERY_TIMEOUT_MS = 30_000;
/** The platform sends a line every 20 s; without one the stream is dead. */
const STREAM_IDLE_MS = 50_000;

/**
 * What is known of the App's page or window: when it goes out of sight and
 * comes back, and when the device has a network again.
 */
export type DataLifecycle = {
  hidden(): boolean;
  subscribe(
    listener: (event: 'hidden' | 'shown' | 'online') => void,
  ): () => void;
};

/** The lifecycle of a browser page; none in a backend. */
function pageLifecycle(): DataLifecycle | undefined {
  if (typeof window === 'undefined' || typeof document === 'undefined')
    return undefined;
  return {
    hidden: () => document.visibilityState === 'hidden',
    subscribe(listener) {
      const changed = () =>
        listener(document.visibilityState === 'hidden' ? 'hidden' : 'shown');
      const online = () => listener('online');
      document.addEventListener('visibilitychange', changed);
      window.addEventListener('pageshow', changed);
      window.addEventListener('online', online);
      return () => {
        document.removeEventListener('visibilitychange', changed);
        window.removeEventListener('pageshow', changed);
        window.removeEventListener('online', online);
      };
    },
  };
}

/** One change notification for a watched table. */
export type DataChangeEvent = {
  /** The table revision the change produced, when the server reported one. */
  revision?: number;
  /** The server could not replay history from the cursor: start over here. */
  reset: boolean;
};

/**
 * How a data client reaches the Data API. Browsers and backends use HTTP;
 * an App on the native runtime uses the host bridge (`@hatch/app/native`).
 */
export type DataTransport = {
  /** POST `body` to the `query` or `mutate` action and return its JSON. */
  post<T>(
    action: 'query' | 'mutate',
    body: unknown,
    signal?: AbortSignal,
  ): Promise<T>;
  /**
   * Report changes to `table` after revision `since` until `signal` aborts
   * or the connection ends (resolve), or fails (reject). After a
   * `DataRequestError` with status 400, 409 or another 4xx that no waiting
   * mends the watch stops; after any other failure it connects again.
   */
  changes(
    table: string,
    since: number,
    signal: AbortSignal,
    onChange: (event: DataChangeEvent) => void,
  ): Promise<void>;
  /** When the App goes out of sight and comes back. */
  lifecycle?: DataLifecycle;
};

/** `work`, or an error once it has taken `ms`. */
async function within<T>(
  work: Promise<T>,
  ms: number,
  message: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** `work`, or an error as soon as `signal` aborts, whether or not it stops. */
async function unlessAborted<T>(
  work: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  let stop = () => {};
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        stop = () => reject(new Error('The attempt was given up.'));
        if (signal.aborted) stop();
        else signal.addEventListener('abort', stop, { once: true });
      }),
    ]);
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

type HttpDataOptions = {
  baseUrl: string;
  signingSecret?: string;
  /** Defaults to the platform-injected browser constant or backend env value. */
  deploymentId?: string;
};

function httpDataTransport(options: HttpDataOptions): DataTransport {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const deploymentId = options.deploymentId ?? runtimeDeploymentId();
  const deploymentHeaders = (): Record<string, string> =>
    deploymentId ? { [DATA_DEPLOYMENT_HEADER]: deploymentId } : {};
  const refused = async (response: Response, fallback: string) => {
    if (deploymentId && isStaleAnswer(response)) reloadStalePage(deploymentId);
    return responseError(response, fallback);
  };
  return {
    lifecycle: pageLifecycle(),
    async post<T>(
      action: 'query' | 'mutate',
      body: unknown,
      signal?: AbortSignal,
    ): Promise<T> {
      const raw = JSON.stringify(body);
      const response = await fetch(`${baseUrl}/${action}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'content-type': 'application/json',
          ...deploymentHeaders(),
          ...(options.signingSecret
            ? await hmacHeaders(options.signingSecret, raw)
            : {}),
        },
        body: raw,
        signal,
      });
      if (!response.ok) {
        throw await refused(response, 'Data request failed');
      }
      return (await response.json()) as T;
    },
    async changes(table, since, signal, onChange) {
      const headers = {
        ...deploymentHeaders(),
        ...(options.signingSecret
          ? await hmacHeaders(options.signingSecret, '')
          : {}),
      };
      const response = await fetch(
        `${baseUrl}/events?since=${since}&table=${encodeURIComponent(table)}`,
        { credentials: 'same-origin', headers, signal },
      );
      if (!response.ok) {
        throw await refused(response, 'Data stream failed');
      }
      if (!response.body) {
        throw new Error('Data stream returned no response body.');
      }
      const reader = response.body
        .pipeThrough(new TextDecoderStream())
        .getReader();
      let buffer = '';
      for (;;) {
        // A phone that slept, or a network that changed, can leave a stream
        // open that will never say anything again.
        const { done, value } = await within(
          reader.read(),
          STREAM_IDLE_MS,
          'The data stream stopped responding.',
        ).catch((error: unknown) => {
          void reader.cancel().catch(() => undefined);
          throw error;
        });
        if (done) return;
        buffer += value;
        const events = buffer.split('\n\n');
        buffer = events.pop() ?? '';
        for (const event of events) {
          const lines = event.split('\n');
          if (!lines.some((line) => line.startsWith('event:'))) continue;
          const id = lines
            .find((line) => line.startsWith('id:'))
            ?.slice(3)
            .trim();
          const eventType = lines
            .find((line) => line.startsWith('event:'))
            ?.slice(6)
            .trim();
          const revision = Number(id);
          onChange({
            revision:
              id && Number.isSafeInteger(revision) && revision >= 0
                ? revision
                : undefined,
            reset: eventType === 'reset',
          });
        }
      }
    },
  };
}

export function createDataClient<TSchema extends DataSchema>(
  options:
    | (HttpDataOptions & {
        /** Overrides the framework-cache namespace when one endpoint has partitions. */
        cacheNamespace?: string;
      })
    | {
        /** Reach the Data API another way (the native host bridge). */
        transport: DataTransport;
        /**
         * The framework-cache namespace of this transport's data. Required:
         * nothing else tells two custom transports' cached queries apart.
         */
        cacheNamespace: string;
        baseUrl?: never;
        signingSecret?: never;
        deploymentId?: never;
      },
): DataClient<TSchema> {
  const custom = 'transport' in options && options.transport ? options : null;
  if (custom && !custom.cacheNamespace) {
    throw new Error(
      'createDataClient: a custom transport needs a cacheNamespace.',
    );
  }
  const transport =
    custom?.transport ?? httpDataTransport(options as HttpDataOptions);
  const cacheNamespace =
    options.cacheNamespace ??
    JSON.stringify([
      (options as HttpDataOptions).baseUrl.replace(/\/+$/, ''),
      (options as HttpDataOptions).deploymentId ??
        runtimeDeploymentId() ??
        null,
    ]);

  const rawQuery = <TResult extends DataQueryResult>(
    input: DataQuery,
    signal?: AbortSignal,
  ) => transport.post<TResult>('query', input, signal);

  const transaction = (operations: DataMutation[]) =>
    transport.post<DataMutationResult>('mutate', { operations });

  return {
    cacheNamespace,
    query: (input) => rawQuery(input) as never,
    async get(table, id) {
      const result = await rawQuery<DataQueryResult>({
        table,
        where: [{ field: 'id', op: 'eq', value: id }],
        limit: 1,
      });
      return (result.items[0] ?? null) as never;
    },
    async insert(table, value) {
      const result = await transaction([
        { type: 'insert', table, value: value as Record<string, JsonValue> },
      ]);
      return result.results[0] as never;
    },
    async patch(table, id, value, options) {
      const result = await transaction([
        {
          type: 'patch',
          table,
          id,
          value: value as Record<string, JsonValue>,
          ...(options?.unset ? { unset: [...options.unset] as string[] } : {}),
        },
      ]);
      return result.results[0] as never;
    },
    async increment(table, id, field, amount) {
      const result = await transaction([
        { type: 'increment', table, id, field, amount },
      ]);
      return result.results[0] as never;
    },
    async delete(table, id) {
      const result = await transaction([{ type: 'delete', table, id }]);
      return result.results[0] !== null;
    },
    transaction,
    watch(input, listener, onError) {
      /** Ends the watch. */
      const abort = new AbortController();
      const { lifecycle } = transport;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let timerDeadline: number | undefined;
      let revision = 0;
      /** Resets seen so far; a query compares it across its run. */
      let resets = 0;
      let refetching:
        | { done: Promise<boolean>; signal: AbortSignal }
        | undefined;
      let refetchAgain = false;
      /** The connection in use; given up when it may be dead. */
      let connection = new AbortController();
      /** Ends the wait before the next try. */
      let proceed = () => {};
      /** Failures since the last snapshot, since when, and the one told. */
      let failures = 0;
      let failingSince = 0;
      let told: FailureKind | undefined;
      let blocked = false;
      /** Tries since a connection last held, for the wait before the next. */
      let tries = 0;
      let hasData = false;
      let hidden = lifecycle?.hidden() ?? false;
      let hiddenSince = Date.now();

      /** Calls the App, whose own mistakes must not end the watch. */
      const tell = (call: () => void) => {
        try {
          call();
        } catch (error) {
          console.error('A Data Table watch callback failed:', error);
        }
      };

      const stopWatching = () => {
        abort.abort();
        connection.abort();
        clearTimeout(timer);
        timer = undefined;
        timerDeadline = undefined;
        proceed();
        unsubscribe?.();
      };

      /** Notes a failure; ends the watch after one that no try mends. */
      const failed = (error: unknown) => {
        const kind = failureKind(error);
        if (failures === 0) failingSince = Date.now();
        failures += 1;
        tries += 1;
        blocked = kind === 'blocked';
        // A short outage is no news to an App that shows data, and neither is
        // one while nobody looks: phones cut the connections of an App in the
        // background, and it has them again a moment after it is back.
        const lasts =
          !hidden &&
          (failures >= REPORTED_FAILURES ||
            Date.now() - failingSince >= REPORTED_OUTAGE_MS);
        const news = kind !== 'retry' || !hasData || lasts;
        if (kind === 'permanent') stopWatching();
        if (news && told !== kind) {
          told = kind;
          tell(() => onError?.(error));
        }
      };

      /** Reads a snapshot; whether the App has a fresh one. */
      const refetch = (): Promise<boolean> => {
        const { signal } = connection;
        // One of an earlier connection was given up: it tells nothing.
        if (refetching?.signal === signal) {
          // A change that arrives during a query must cause one more query after
          // the in-flight snapshot completes; merely sharing that promise can
          // otherwise acknowledge the event without ever reading its row.
          refetchAgain = true;
          return refetching.done;
        }
        const pending = (async () => {
          do {
            refetchAgain = false;
            const startedAfterReset = resets;
            let result: DataQueryResult;
            try {
              result = await unlessAborted(
                within(
                  rawQuery<DataQueryResult>({ ...input }, signal),
                  QUERY_TIMEOUT_MS,
                  'The data request took too long.',
                ),
                signal,
              );
            } catch (error) {
              // Given up, not failed: whoever did so starts another.
              if (!signal.aborted) failed(error);
              return false;
            }
            if (signal.aborted) return false;
            // A query that began before a reset may carry the old, higher
            // revision; it must not move the cursor back above the reset.
            // The reset also asked for another query, which sets it.
            if (startedAfterReset === resets) {
              revision = Math.max(revision, result.revision);
            }
            failures = 0;
            told = undefined;
            blocked = false;
            hasData = true;
            tell(() => listener(result as never));
          } while (refetchAgain && !signal.aborted);
          return !signal.aborted;
        })();
        const current = { done: pending, signal };
        refetching = current;
        void pending.then(() => {
          if (refetching === current) refetching = undefined;
        });
        return pending;
      };

      const scheduleRefetch = (delay: number) => {
        const deadline = Date.now() + delay;
        // Coalesce bursts without allowing sustained events to starve the
        // snapshot forever. A new event may accelerate a pending retry, but it
        // must never move an already scheduled refresh further into the future.
        if (
          timer !== undefined &&
          timerDeadline !== undefined &&
          timerDeadline <= deadline
        ) {
          return;
        }
        clearTimeout(timer);
        timerDeadline = deadline;
        timer = setTimeout(
          () => {
            timer = undefined;
            timerDeadline = undefined;
            const { signal } = connection;
            void refetch().then((fresh) => {
              // The change must still be read: connect again, which begins
              // with a snapshot.
              if (!fresh && !signal.aborted) connection.abort();
            });
          },
          Math.max(0, deadline - Date.now()),
        );
      };

      const wait = (delay: number) =>
        new Promise<void>((resolve) => {
          if (abort.signal.aborted) {
            resolve();
            return;
          }
          const timeout = setTimeout(() => proceed(), delay);
          proceed = () => {
            clearTimeout(timeout);
            proceed = () => {};
            resolve();
          };
        });
      const waitAfterFailure = () =>
        wait(
          blocked
            ? BLOCKED_RETRY_MS
            : RETRY_DELAYS_MS[
                Math.min(Math.max(tries, 1), RETRY_DELAYS_MS.length) - 1
              ],
        );

      /** Follows the changes over one connection, until it fails. */
      const follow = async () => {
        const { signal } = connection;
        while (!signal.aborted) {
          const opened = Date.now();
          try {
            await unlessAborted(
              transport.changes(input.table, revision, signal, (event) => {
                if (signal.aborted) return;
                if (event.reset) resets += 1;
                if (event.revision !== undefined) {
                  revision = event.reset
                    ? event.revision
                    : Math.max(revision, event.revision);
                }
                scheduleRefetch(30);
              }),
              signal,
            );
          } catch (error) {
            if (signal.aborted) return;
            if (Date.now() - opened >= HELD_MS) tries = 0;
            failed(error);
            return;
          }
          // A clean EOF is still a transport disconnect. Back off before
          // reconnecting so a proxy returning empty streams cannot spin the
          // browser in a tight fetch loop.
          if (!signal.aborted) await wait(1000);
        }
      };

      const run = async () => {
        while (!abort.signal.aborted) {
          connection = new AbortController();
          // Each connection begins with a snapshot: it shows that the platform
          // answers again, and takes back an error the App may still show. No
          // stream is opened before one succeeds, or its cursor would be one
          // the App never rendered.
          if (await refetch()) await follow();
          const givenUp = connection.signal.aborted && failures === 0;
          connection.abort();
          if (!abort.signal.aborted && !givenUp) await waitAfterFailure();
        }
      };

      const unsubscribe = lifecycle?.subscribe((event) => {
        if (event === 'hidden') {
          if (!hidden) hiddenSince = Date.now();
          hidden = true;
          return;
        }
        const away = event === 'shown' && hidden ? Date.now() - hiddenSince : 0;
        if (event === 'shown') hidden = false;
        // A query or a stream from before may hang on a dead connection.
        if (event === 'online' || away >= SUSPECT_AFTER_MS) {
          failures = 0;
          tries = 0;
          connection.abort();
        }
        proceed();
      });

      void run();
      return stopWatching;
    },
  };
}
