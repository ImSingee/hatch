import { sql } from 'drizzle-orm';
import {
  timestamp as _timestamp,
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  primaryKey,
  smallint,
  snakeCase,
  text,
  uniqueIndex,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { monotonicFactory } from 'ulid';
import { session, user } from './auth-schema';
import type { HomepageTarget } from '../homepage';
import type { RunStatus, RunStepStatus } from '../lib/runs';
import type {
  ReplyAnswers,
  ReplyForm,
} from '../../packages/hatch-platform-api/notification-reply';
import type {
  ContentNode,
  NotificationFormat,
} from '../../packages/hatch-platform-api/notification-content';

export * from './auth-schema';

/** ================== utils ================== */
function timestamp(name?: string) {
  if (!name) {
    return _timestamp({ withTimezone: true, mode: 'date' });
  }
  return _timestamp(name, { withTimezone: true, mode: 'date' });
}

/**
 * A timestamp kept to the millisecond, like a JavaScript `Date`. Use it for
 * values code compares or writes back (positions and cursors): a microsecond
 * `now()` read into a `Date` loses its last digits and no longer equals
 * itself in SQL.
 */
function msTimestamp(name: string) {
  return _timestamp(name, { withTimezone: true, mode: 'date', precision: 3 });
}

// Monotonic within a process, so ids also order rows created in the same
// millisecond (Agent runs rely on id order to find a session's latest run).
const genUlid0 = monotonicFactory();

function genUlid() {
  return genUlid0().toLowerCase();
}

function ulid(name?: string) {
  if (!name) {
    return text();
  } else {
    return text(name);
  }
}

/** JSON-serializable value, used for jsonb columns so server fns stay serializable. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

const createdAt = timestamp('created_at').notNull().defaultNow();
const updatedAt = timestamp('updated_at')
  .notNull()
  .defaultNow()
  // use sql`now()` if https://github.com/drizzle-team/drizzle-orm/issues/2388 get fixed
  .$onUpdate(() => new Date());

/** ================== platform domain types ================== */

export type AppCapabilities = {
  database: boolean;
  frontend: boolean;
  widgets: boolean;
  backend: boolean;
  cron: boolean;
  webhook: boolean;
  /** Private persistent directory exposed only to the app backend. */
  storage?: boolean;
  /** Simple per-app key/value store (platform DB) for small tokens/config. */
  kv: boolean;
  /** Platform-managed typed tables with migrations and realtime queries. */
  dataTable?: boolean;
  /** Declares notification kinds and/or accepts routed notifications. */
  notifications?: boolean;
  /** Declares runnable backend RPC methods (tasks) with run history. */
  tasks?: boolean;
  /** Calls the platform's configured AI models through declared roles. */
  ai?: boolean;
};

export type AppStatus =
  | 'draft'
  | 'building'
  | 'deployed'
  | 'failed'
  | 'archived';

export type DeploymentStatus = 'building' | 'deployed' | 'failed';

/**
 * Lifecycle of a deployment request (`app_builds`): a builder-mode request
 * waits in `queued` for the dedicated Builder, a local-mode request waits in
 * `awaiting_artifact` for the CLI's upload. Both are then `verifying` (the
 * platform accepts the build package) and `releasing`.
 */
export type AppBuildStatus =
  | 'queued'
  | 'awaiting_artifact'
  | 'building'
  | 'verifying'
  | 'releasing'
  | 'ready'
  | 'failed'
  | 'canceled'
  | 'superseded';

/** Where a deployment's build package is produced. */
export type AppBuildMode = 'builder' | 'local';

/** Who produced a recorded deployment's artifact; null rows predate builds. */
export type DeploymentBuildOrigin = AppBuildMode;

/** How an app cron job run was triggered. */
export type AppCronTrigger = 'scheduled' | 'manual';

/** How an App task run was started (`app` = enqueued by the App backend). */
export type AppTaskTrigger = 'manual' | 'cron' | 'webhook' | 'app';

/** Lifecycle of an App task run. */
export type AppTaskRunStatus = RunStatus;

export type AppTaskRunStepStatus = RunStepStatus;

/** Wire API the platform speaks to a provider with (mirrors pi-ai `model.api`). */
export type ProviderApiType =
  | 'openai-responses'
  | 'openai-completions'
  | 'anthropic-messages';

/**
 * What a provider model does. Chat models run the Agent; image models
 * generate images. Changing it moves the model between the two.
 */
export type AgentModelKind = 'chat' | 'image';

export type AgentRunStatus =
  | 'running'
  | 'blocked'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted';

export type AgentWorkspaceAffinityState = 'uninitialized' | 'claimed';

/**
 * How a message sent while an Agent run is working is delivered: `queue`
 * waits for the run to finish and starts its own run; `steer` is injected into
 * the running run after its current tool calls finish.
 */
export type AgentMessageMode = 'queue' | 'steer';

/** Thinking effort for a reasoning model; `off` answers without thinking. */
export type AgentThinkingLevel =
  | 'off'
  | 'minimal'
  | 'low'
  | 'medium'
  | 'high'
  | 'xhigh'
  | 'max';

/**
 * `pending` is editable; `claimed` was handed to a running run's Runner for
 * injection and `injected` is in that run's context, kept until its
 * transcript is persisted; `sending` is being started as a run by Send now.
 */
export type AgentPendingMessageStatus =
  | 'pending'
  | 'claimed'
  | 'injected'
  | 'sending';

/** ================== apps ================== */

/**
 * An app is the unit AI Agent creates / maintains.
 *
 * `id` is an immutable internal key (a ULID for apps created after the
 * id/slug split; legacy apps keep their original kebab id). It keys the Git
 * repo, build artifacts, every `/api/app/<id>/...` runtime URL, and all FKs,
 * so it never changes once an app exists.
 *
 * `slug` is the mutable, unique, human-facing URL segment used in
 * `/app/<slug>`. Renaming it is cheap (no rebuild) because nothing technical
 * is keyed off it.
 */
export const apps = snakeCase.table(
  'apps',
  {
    id: text().primaryKey(),
    /** Mutable, unique URL slug for `/app/<slug>`. */
    slug: text().notNull(),
    name: text().notNull(),
    description: text(),
    status: text().$type<AppStatus>().notNull().default('draft'),
    /** Capabilities of the current successful deployment; null before one exists. */
    capabilities: jsonb().$type<AppCapabilities>(),
    /** Manifest metadata for the current successful deployment; null before one exists. */
    manifest: jsonb().$type<JsonObject>(),
    /** Git bare repository path for this app's source. */
    repoPath: text(),
    /** Current commit of the authoritative master branch. */
    currentSourceCommit: text(),
    /** Backend mode of the current successful deployment; null before one exists. */
    backendMode: text().$type<'serverless' | 'long-running'>(),
    /**
     * Registered per-app Postgres database. Retained when the capability is
     * disabled, then cleared only after an explicit permanent deletion.
     */
    dbName: text(),
    /**
     * Versioned authenticated ciphertext for the per-app database password.
     * Never stores the plaintext credential.
     */
    dbPasswordCiphertext: text(),
    /** Reserved or provisioned platform-managed Postgres database name. */
    dataDbName: text(),
    /**
     * Versioned authenticated ciphertext for the managed Data Table database
     * password. Never stores the plaintext credential.
     */
    dataDbPasswordCiphertext: text(),
    /** Hash of the latest successfully applied managed Data Table schema. */
    dataSchemaHash: text(),
    /**
     * Deployment currently cutting over a managed Data Table schema. While set,
     * Data Table APIs fail closed until matching code has been activated.
     */
    dataActivationId: ulid(),
    /** Shared secret for verifying inbound webhook calls (webhook capability). */
    webhookSecret: text(),
    /**
     * Per-app HMAC key the platform uses to sign requests it makes INTO the
     * backend (cron RPC calls today; reused by authenticated webhooks/KV). The
     * backend gets it as `HATCH_SIGNING_SECRET` and verifies the signature so it
     * can trust a request originated from the platform. Generated on the first
     * deploy of a backend-capable app; never exposed to the browser.
     */
    signingSecret: text(),
    /**
     * Key of the stored icon files under the App's icon directory; changes
     * every time the icon is replaced. Null means the monogram fallback.
     */
    icon: text(),
    /**
     * Names the App's home-screen page (`/s/<token>`), which anyone may
     * open; null while the shortcut is off. Changes only when the user asks
     * for a new address, because icons on home screens hold the old one.
     */
    shortcutToken: text(),
    /**
     * Key of the shortcut's own picture, stored beside the App's icon; null
     * means the shortcut shows the App's icon, or else its monogram.
     */
    shortcutIcon: text(),
    currentDeploymentId: ulid(),
    /**
     * Grows by one in every transaction that makes a deployment live
     * (deploy or rollback). A native App's signed package carries it as its
     * build number, so a rollback ships older code under a newer build,
     * which native shells accept. Read only for native deployments.
     */
    activationSeq: integer().notNull().default(0),
    /**
     * Set on a test App: the App it was made from. A test App is an App of
     * its own (source, databases, files, address) that runs the other App's
     * source. Its test Apps are deleted before an App is, so the row must
     * not go first.
     */
    testSourceAppId: text('test_source_app_id').references(
      (): AnyPgColumn => apps.id,
      { onDelete: 'restrict' },
    ),
    /** When a test App is deleted with everything it has. */
    testExpiresAt: timestamp('test_expires_at'),
    createdAt,
    updatedAt,
  },
  (table) => [
    uniqueIndex('apps_slug_idx').on(table.slug),
    uniqueIndex('apps_shortcut_token_idx').on(table.shortcutToken),
    index('apps_test_source_idx').on(table.testSourceAppId),
    check(
      'apps_test_check',
      sql`(${table.testSourceAppId} is null) = (${table.testExpiresAt} is null)`,
    ),
  ],
);

/**
 * Slugs an App had before a rename, so an old `/app/<slug>` address (an open
 * tab, a running frame, a notification or chat link, a bookmark) still
 * reaches it. Consulted only for a slug no App holds now, and the App that
 * takes a slug deletes its row, so the current owner always wins.
 */
export const appSlugHistory = snakeCase.table(
  'app_slug_history',
  {
    slug: text().primaryKey(),
    appId: text()
      .notNull()
      .references(() => apps.id, { onDelete: 'cascade' }),
    /** When the App left this slug. */
    renamedAt: timestamp('renamed_at').notNull().defaultNow(),
  },
  (table) => [index('app_slug_history_app_idx').on(table.appId)],
);

/** ================== deployments ================== */

export const deployments = snakeCase.table(
  'deployments',
  {
    id: ulid().$defaultFn(genUlid).primaryKey(),
    appId: text()
      .notNull()
      .references(() => apps.id, { onDelete: 'cascade' }),
    version: integer().notNull().default(1),
    /**
     * Platform runtime contract captured by a successful final deploy. Null
     * denotes legacy compatibility v1 so historical rows remain untouched.
     */
    compatibilityVersion: integer(),
    status: text().$type<DeploymentStatus>().notNull().default('building'),
    /**
     * Release note for this deployment. Required for new deploys (the Agent
     * supplies it via deploy_app); nullable so pre-existing rows stay empty
     * (not backfilled).
     */
    message: text(),
    /** Normalized manifest produced by the builder (deployed URLs etc). */
    manifestNormalized: jsonb().$type<JsonObject>(),
    /** Managed Data Table schema associated with this code deployment. */
    dataSchemaSnapshot: jsonb().$type<JsonObject>(),
    dataSchemaHash: text(),
    /** Generated migration plan applied for this deployment. */
    dataMigrationSummary: jsonb().$type<JsonObject>(),
    /** Commit deployed from the app's master branch. */
    sourceCommit: text(),
    /** Immutable deploy/v<version> Git tag for this deployment. */
    sourceTag: text(),
    /** Versioned filesystem artifact associated with sourceTag. */
    artifactPath: text(),
    buildLog: text(),
    error: text(),
    /** The deployment request (`app_builds.id`); null for older rows. */
    buildId: ulid('build_id'),
    /** Where the artifact was built; null when the platform built it. */
    buildOrigin: text('build_origin').$type<DeploymentBuildOrigin>(),
    createdAt,
  },
  (table) => [
    // Version is allocated as max(version)+1 per app; enforce it at the DB so
    // overlapping deploys can't record the same version / force-move one tag.
    uniqueIndex('deployments_app_version_idx').on(table.appId, table.version),
  ],
);

/** ================== app deployment builds ================== */

/**
 * One deployment request, from its creation to its release. The id is the
 * deployment id: the build bakes it into the package, and a successful
 * release records the `deployments` row under the same id.
 */
export const appBuilds = snakeCase.table(
  'app_builds',
  {
    id: ulid().primaryKey(),
    appId: text()
      .notNull()
      .references(() => apps.id, { onDelete: 'cascade' }),
    /** Increases per App in creation order; a newer release supersedes. */
    seq: integer().notNull(),
    /** The pushed master commit this deployment releases. */
    commit: text().notNull(),
    message: text().notNull(),
    mode: text().$type<AppBuildMode>().notNull(),
    trigger: text().$type<'cli' | 'ui'>().notNull(),
    /** Who asked: a user id, or `agent` for an Agent Run. */
    actor: text(),
    status: text().$type<AppBuildStatus>().notNull(),
    /** The App generation (`apps.created_at`) the request was made for. */
    expectedGeneration: text('expected_generation'),
    allowDestructiveDataMigration: boolean('allow_destructive_data_migration')
      .notNull()
      .default(false),
    dataMigrationApprovalToken: text('data_migration_approval_token'),
    /** Post a platform notification when it is released or fails. */
    notifyOnFinish: boolean('notify_on_finish').notNull().default(false),
    /** Builder holding the build, and until when (builder mode). */
    builderId: text('builder_id'),
    leaseExpiresAt: msTimestamp('lease_expires_at'),
    attempts: integer().notNull().default(0),
    /** Last log line sequence number. */
    logSeq: integer('log_seq').notNull().default(0),
    artifactSha256: text('artifact_sha256'),
    /** Toolchain the package records (see src/app-build/format.ts). */
    buildMetadata: jsonb('build_metadata').$type<JsonObject>(),
    /** Stable machine-readable failure code. */
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    /** Version of the recorded deployment once released. */
    deploymentVersion: integer('deployment_version'),
    startedAt: timestamp('started_at'),
    finishedAt: timestamp('finished_at'),
    createdAt,
    updatedAt,
  },
  (table) => [
    uniqueIndex('app_builds_app_seq_idx').on(table.appId, table.seq),
    // One build per App at a time, whatever claims race (see leaseBuild).
    uniqueIndex('app_builds_one_building_idx')
      .on(table.appId)
      .where(sql`${table.status} = 'building'`),
    index('app_builds_app_created_idx').on(table.appId, table.createdAt),
    // Builder leases and the sweeper scan only unfinished builds.
    index('app_builds_active_idx')
      .on(table.status, table.createdAt)
      .where(
        sql`${table.status} in ('queued', 'awaiting_artifact', 'building', 'verifying', 'releasing')`,
      ),
  ],
);

/** Build and release log lines of one deployment request. */
export const appBuildLogs = snakeCase.table(
  'app_build_logs',
  {
    buildId: ulid('build_id')
      .notNull()
      .references(() => appBuilds.id, { onDelete: 'cascade' }),
    seq: integer().notNull(),
    /** `build` (the builder's output) or `platform` (verify and release). */
    stream: text().$type<'build' | 'platform'>().notNull(),
    text: text().notNull(),
    at: msTimestamp('at').notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.buildId, table.seq] })],
);

/**
 * Create requests and the deployment each one got: the one it made, or the
 * identical build it joined. A retried or uncertain create finds its
 * deployment by its client-chosen id instead of making another.
 */
export const appBuildRequests = snakeCase.table(
  'app_build_requests',
  {
    appId: text('app_id')
      .notNull()
      .references(() => apps.id, { onDelete: 'cascade' }),
    requestId: text('request_id').notNull(),
    buildId: ulid('build_id')
      .notNull()
      .references(() => appBuilds.id, { onDelete: 'cascade' }),
    createdAt,
  },
  (table) => [primaryKey({ columns: [table.appId, table.requestId] })],
);

/**
 * Dedicated Builders that asked this platform for work, for their status.
 * A Builder is online while it keeps asking for work or renewing a lease
 * (see src/server/apps/builders.ts); its running builds are the
 * `app_builds` rows it holds.
 */
export const appBuilders = snakeCase.table('app_builders', {
  /** `HATCH_BUILDER_ID` of the Builder. */
  id: text().primaryKey(),
  /** Builds it runs at once (`BUILDER_CONCURRENCY`). */
  concurrency: integer().notNull(),
  lastSeenAt: msTimestamp('last_seen_at').notNull(),
  createdAt,
});

/** ================== app task runs ================== */

/**
 * One run of an App task: a backend RPC method the manifest declares as
 * runnable. Each run executes in its own backend instance, so the row also
 * records which deployment served it.
 */
export const appTaskRuns = snakeCase.table(
  'app_task_runs',
  {
    id: ulid().$defaultFn(genUlid).primaryKey(),
    appId: text()
      .notNull()
      .references(() => apps.id, { onDelete: 'cascade' }),
    /** Task name as declared in the manifest. */
    taskName: text('task_name').notNull(),
    /** Deployment whose instance served the run; set when it starts. */
    deploymentId: ulid('deployment_id'),
    version: integer(),
    trigger: text().$type<AppTaskTrigger>().notNull(),
    /** Cron job name for scheduled runs. */
    cronName: text('cron_name'),
    /** Who started a manual run: a user id, or `agent` for an Agent Run. */
    actor: text(),
    status: text().$type<AppTaskRunStatus>().notNull().default('queued'),
    /** Validated input (with declared defaults applied). */
    input: jsonb().$type<JsonValue>(),
    /** Connect JSON response of the method on success. */
    output: jsonb().$type<JsonValue>(),
    error: text(),
    /** Instance stdout/stderr that was not part of the step event stream. */
    log: text(),
    startedAt: timestamp('started_at'),
    finishedAt: timestamp('finished_at'),
    createdAt,
  },
  (table) => [
    index('app_task_runs_app_created_idx').on(table.appId, table.createdAt),
    index('app_task_runs_app_task_created_idx').on(
      table.appId,
      table.taskName,
      table.createdAt,
    ),
    // The dispatcher and boot recovery scan only unfinished runs.
    index('app_task_runs_active_idx')
      .on(table.status, table.createdAt)
      .where(sql`${table.status} in ('queued', 'running')`),
  ],
);

export const appTaskRunSteps = snakeCase.table(
  'app_task_run_steps',
  {
    id: ulid().$defaultFn(genUlid).primaryKey(),
    runId: ulid('run_id')
      .notNull()
      .references(() => appTaskRuns.id, { onDelete: 'cascade' }),
    seq: integer().notNull(),
    name: text().notNull(),
    status: text().$type<AppTaskRunStepStatus>().notNull(),
    attempt: integer().notNull().default(1),
    output: jsonb().$type<JsonValue>(),
    error: text(),
    startedAt: timestamp('started_at'),
    finishedAt: timestamp('finished_at'),
    createdAt,
  },
  (table) => [
    uniqueIndex('app_task_run_steps_run_seq_attempt_idx').on(
      table.runId,
      table.seq,
      table.attempt,
    ),
  ],
);

/** ================== app cron runs ================== */

/**
 * History of app cron job invocations (both scheduled fires and manual "Run
 * now" triggers). One row per attempt, written by the scheduler after the call
 * completes, so the app's manage page can show a trigger history. Distinct from
 * `logs` (a free-text backend/agent log stream) — this is structured run data
 * (status, duration, trigger).
 */
export const appCronRuns = snakeCase.table(
  'app_cron_runs',
  {
    id: ulid().$defaultFn(genUlid).primaryKey(),
    appId: text()
      .notNull()
      .references(() => apps.id, { onDelete: 'cascade' }),
    /** Cron job name as declared in the manifest. */
    jobName: text('job_name').notNull(),
    trigger: text().$type<AppCronTrigger>().notNull().default('scheduled'),
    /** HTTP status the backend returned, or null if the call threw first. */
    status: integer(),
    ok: boolean().notNull().default(false),
    /** Backend target invoked: an RPC `/service/Method` or a legacy raw path. */
    target: text(),
    /** Truncated response body (or error message) for quick diagnosis. */
    detail: text(),
    /** Wall-clock duration of the invocation in milliseconds. */
    durationMs: integer('duration_ms'),
    createdAt,
  },
  (table) => [
    // Listing is always "newest first for one app", so index that access path.
    index('app_cron_runs_app_created_idx').on(table.appId, table.createdAt),
  ],
);

/** ================== app key/value store ================== */

/**
 * A simple per-app key/value store kept in the PLATFORM database (not the app's
 * optional per-app Postgres), so an app can persist small bits of state — tokens,
 * config, counters — without provisioning the full database capability. Inspired
 * by Cloudflare Workers KV / Deno KV but deliberately minimal: no TTL/caching,
 * just durable string values keyed per app.
 *
 * Values are stored as text (the app serializes its own JSON). Secret values
 * use authenticated encryption when written; legacy secret rows may retain
 * plaintext until they are overwritten.
 */
export const appKv = snakeCase.table(
  'app_kv',
  {
    id: ulid().$defaultFn(genUlid).primaryKey(),
    appId: text()
      .notNull()
      .references(() => apps.id, { onDelete: 'cascade' }),
    key: text().notNull(),
    value: text(),
    valueCiphertext: text('value_ciphertext'),
    /** When true, the manage UI masks the value (overwrite-only). */
    secret: boolean().notNull().default(false),
    createdAt,
    updatedAt,
  },
  (table) => [
    // One value per (app, key); also the lookup path for get/set/delete.
    uniqueIndex('app_kv_app_key_idx').on(table.appId, table.key),
    // Converted v2 snapshots retain explicit table qualification.
    check(
      'app_kv_value_storage_check',
      sql`(
        (not "app_kv"."secret" and "app_kv"."value" is not null and "app_kv"."value_ciphertext" is null)
        or
        ("app_kv"."secret" and (("app_kv"."value" is not null) <> ("app_kv"."value_ciphertext" is not null)))
      )`,
    ),
  ],
);

/** ================== app AI ================== */

/**
 * The model the owner picked for one of an App's declared AI roles. A role
 * without a row, or whose model was deleted, uses the default model of its
 * kind.
 */
export const appAiRoleBindings = snakeCase.table(
  'app_ai_role_bindings',
  {
    appId: text()
      .notNull()
      .references(() => apps.id, { onDelete: 'cascade' }),
    role: text().notNull(),
    /** `agent_models.id` of a model whose kind matches the role's kind. */
    modelRowId: ulid()
      .notNull()
      .references(() => agentModels.id, { onDelete: 'cascade' }),
    updatedAt,
  },
  (table) => [primaryKey({ columns: [table.appId, table.role] })],
);

/** ================== app native capabilities ================== */

/**
 * A native capability granted to an App (`app.native` in its manifest).
 * The grant applies while the live deployment declares the capability, and
 * only to the params it declares too; a row outlives deployments that stop
 * declaring it, so a rollback restores it.
 */
export const appNativeGrants = snakeCase.table(
  'app_native_grants',
  {
    appId: text()
      .notNull()
      .references(() => apps.id, { onDelete: 'cascade' }),
    /** A catalog id (`packages/hatch-manifest/src/native-capabilities.ts`). */
    capability: text().notNull(),
    /** Granted static params: param name to a sorted list of values. */
    params: jsonb().$type<Record<string, string[]>>().notNull().default({}),
    grantedAt: timestamp('granted_at').notNull().defaultNow(),
    /** Who granted it: a user id, or `agent` for an Agent Run. */
    grantedBy: text('granted_by').notNull(),
  },
  (table) => [primaryKey({ columns: [table.appId, table.capability] })],
);

export type AppAiCallKind = 'chat' | 'image';
export type AppAiCallStatus = 'ok' | 'error' | 'aborted';

/**
 * One AI call an App backend made. Metadata only: prompts and responses are
 * never stored.
 */
export const appAiUsage = snakeCase.table(
  'app_ai_usage',
  {
    id: ulid().$defaultFn(genUlid).primaryKey(),
    appId: text()
      .notNull()
      .references(() => apps.id, { onDelete: 'cascade' }),
    deploymentId: ulid(),
    role: text().notNull(),
    kind: text().$type<AppAiCallKind>().notNull(),
    /** Provider and model at call time; kept as text so history survives deletes. */
    providerName: text().notNull(),
    modelId: text().notNull(),
    inputTokens: integer().notNull().default(0),
    outputTokens: integer().notNull().default(0),
    cacheReadTokens: integer().notNull().default(0),
    cacheWriteTokens: integer().notNull().default(0),
    images: integer().notNull().default(0),
    status: text().$type<AppAiCallStatus>().notNull(),
    errorCode: text(),
    durationMs: integer().notNull().default(0),
    createdAt,
  },
  (table) => [
    index('app_ai_usage_app_created_idx').on(table.appId, table.createdAt),
  ],
);

/** ================== agent providers / models ================== */

/**
 * LLM provider config. Configured from the platform UI (not env vars) so the
 * user can register multiple providers and pick per agent session.
 */
export const agentProviders = snakeCase.table('agent_providers', {
  id: ulid().$defaultFn(genUlid).primaryKey(),
  name: text().notNull(),
  apiType: text().$type<ProviderApiType>().notNull(),
  baseUrl: text().notNull(),
  apiKey: text().notNull(),
  /**
   * Built-in catalog provider this provider is (or proxies). Drives the icon,
   * the recommended models and catalog matching. Null for unlinked ones.
   */
  catalogProviderId: text(),
  enabled: boolean().notNull().default(true),
  sortOrder: integer().notNull().default(0),
  createdAt,
  updatedAt,
});

export const agentModels = snakeCase.table('agent_models', {
  id: ulid().$defaultFn(genUlid).primaryKey(),
  providerId: ulid()
    .notNull()
    .references(() => agentProviders.id, { onDelete: 'cascade' }),
  /** Model id sent to the provider (e.g. "gpt-5.5"). */
  modelId: text().notNull(),
  name: text().notNull(),
  kind: text().$type<AgentModelKind>().notNull().default('chat'),
  /** What the model is good at, so the Agent can pick between models. */
  description: text().notNull().default(''),
  /**
   * Catalog entry supplying this model's metadata
   * (`<catalog provider>/<model id>`), or null for a model without one.
   */
  catalogRef: text(),
  /**
   * Overrides of the catalog metadata. Null follows the catalog (or the
   * built-in fallback when the model has no catalog entry).
   */
  reasoning: boolean(),
  nativeWebSearch: boolean(),
  contextWindow: integer(),
  maxTokens: integer(),
  enabled: boolean().notNull().default(true),
  sortOrder: integer().notNull().default(0),
  createdAt,
});

/** ================== agent sessions ================== */

export const agentSessions = snakeCase.table(
  'agent_sessions',
  {
    id: ulid().$defaultFn(genUlid).primaryKey(),
    title: text().notNull().default('New chat'),
    providerId: ulid(),
    modelId: text(),
    /** Thinking level picked for this chat; null uses the model default. */
    thinkingLevel: text('thinking_level').$type<AgentThinkingLevel>(),
    /** Persisted pi `AgentMessage[]` (stored as JSON). */
    messages: jsonb().$type<JsonValue[]>().notNull().default([]),
    /** Runner whose local volume owns this session workspace and its `.env`. */
    workspaceRunnerId: text('workspace_runner_id'),
    /**
     * New sessions start `uninitialized`; an exact run.accepted or a hello
     * claim makes them `claimed` together with workspaceRunnerId. Migration
     * backfills the latest recorded Runner before any new dispatch can race.
     */
    workspaceAffinityState: text('workspace_affinity_state')
      .$type<AgentWorkspaceAffinityState>()
      .notNull()
      .default('uninitialized'),
    /**
     * Pending messages stop being delivered automatically after the user
     * stopped a run or a run failed for good; Resume or Send now clears it.
     */
    pendingPaused: boolean('pending_paused').notNull().default(false),
    createdAt,
    updatedAt,
  },
  () => [
    check(
      'agent_sessions_thinking_level_check',
      sql`"agent_sessions"."thinking_level" in ('off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max')`,
    ),
    // Converted v2 snapshots retain explicit table qualification.
    check(
      'agent_sessions_workspace_affinity_check',
      sql`(
        ("agent_sessions"."workspace_affinity_state" = 'claimed' and "agent_sessions"."workspace_runner_id" is not null)
        or
        ("agent_sessions"."workspace_affinity_state" = 'uninitialized' and "agent_sessions"."workspace_runner_id" is null)
      )`,
    ),
  ],
);

/** Apps whose source or deployment lifecycle this conversation edited. */
export const agentSessionApps = snakeCase.table(
  'agent_session_apps',
  {
    sessionId: ulid('session_id')
      .notNull()
      .references(() => agentSessions.id, { onDelete: 'cascade' }),
    appId: text('app_id')
      .notNull()
      .references(() => apps.id, { onDelete: 'cascade' }),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.appId] }),
    index('agent_session_apps_app_session_idx').on(
      table.appId,
      table.sessionId,
    ),
  ],
);

export const agentAttachments = snakeCase.table(
  'agent_attachments',
  {
    id: text().primaryKey(),
    sessionId: ulid('session_id')
      .notNull()
      .references(() => agentSessions.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    contentType: text('content_type').notNull(),
    size: integer().notNull(),
    /** Null while uploaded but not yet committed into a chat turn. */
    attachedAt: timestamp('attached_at'),
    createdAt,
  },
  (table) => [index('agent_attachments_session_idx').on(table.sessionId)],
);

export const agentRuns = snakeCase.table(
  'agent_runs',
  {
    id: ulid().$defaultFn(genUlid).primaryKey(),
    sessionId: ulid('session_id')
      .notNull()
      .references(() => agentSessions.id, { onDelete: 'cascade' }),
    providerId: ulid('provider_id').notNull(),
    modelId: text('model_id').notNull(),
    /** Thinking level the run used; null for runs recorded before it was. */
    thinkingLevel: text('thinking_level').$type<AgentThinkingLevel>(),
    status: text().$type<AgentRunStatus>().notNull().default('running'),
    /**
     * User who sent the prompt this run answers (an automatic retry keeps the
     * failed run's user). Null for runs created before it was recorded or
     * after the user was deleted. A Run credential acts for this user.
     */
    userId: text('user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    /**
     * The user input that started the run, stored for diagnostics/replay,
     * plus its `userTurn` binding to the transcript (`~agent/user-turns`).
     */
    input: jsonb().$type<JsonObject>().notNull(),
    /** The currently pending ask, if the run is blocked waiting for the user. */
    pendingAsk: jsonb('pending_ask').$type<JsonObject>(),
    /**
     * Answer accepted while the run's Agent Runner was briefly offline; the
     * hub delivers it when the runner reconnects and reclaims the run.
     */
    pendingAnswer: jsonb('pending_answer').$type<JsonObject>(),
    /**
     * Safe metadata for a pending environment request. Values are forwarded
     * directly to the Runner and are never stored in the platform database.
     */
    pendingEnvRequest: jsonb('pending_env_request').$type<JsonObject>(),
    /** Agent Runner executing this run (null before a runner accepted it). */
    runnerId: text('runner_id'),
    /**
     * Lease expiry for the executing runner. Renewed by runner heartbeats and
     * events; the sweeper interrupts active runs whose lease expired (runner
     * crashed or stayed disconnected past the grace window).
     */
    leaseExpiresAt: timestamp('lease_expires_at'),
    error: text(),
    completedAt: timestamp('completed_at'),
    /**
     * Consecutive failed runs in this session up to and including this run.
     * A completed run resets it to 0; a cancelled run carries the previous
     * value. Automatic retries stop once it exceeds the retry limit.
     */
    failureStreak: integer('failure_streak').notNull().default(0),
    /**
     * When the platform replays this failed run's turn automatically. Cleared
     * when the retry fires, the user stops it, or any newer run starts.
     */
    autoRetryAt: timestamp('auto_retry_at'),
    /**
     * True while `runnerId` may be executing this run without having said
     * so: set when the run is assigned to a Runner, cleared once that Runner
     * accepts it, reports it, or reconnects and lists (or omits) it. A run
     * that ends while this is set gets no automatic retry until its Runner
     * settles it, so a replay never overlaps a copy still executing.
     */
    runnerConfirmationPending: boolean('runner_confirmation_pending')
      .notNull()
      .default(false),
    createdAt,
    updatedAt,
  },
  (table) => [
    // Converted v2 snapshots retain explicit table qualification.
    uniqueIndex('agent_runs_active_session_idx')
      .on(table.sessionId)
      .where(sql`"agent_runs"."status" in ('running', 'blocked')`),
    // A chat's newest run (the chat list's activity) without reading the
    // rest of its runs. NULLS FIRST is PostgreSQL's order for `desc`, so an
    // `order by created_at desc, id desc` reads the index as it is.
    index('agent_runs_session_latest_idx').on(
      table.sessionId,
      table.createdAt.desc().nullsFirst(),
      table.id.desc().nullsFirst(),
    ),
    index('agent_runs_auto_retry_at_idx')
      .on(table.autoRetryAt)
      .where(sql`"agent_runs"."auto_retry_at" is not null`),
    check(
      'agent_runs_thinking_level_check',
      sql`"agent_runs"."thinking_level" in ('off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max')`,
    ),
  ],
);

/**
 * Messages sent while a run was working, not yet delivered (see
 * `~server/agent-pending-messages`). Rows are ordered by id (monotonic ULID)
 * and deleted once they become part of the transcript.
 */
export const agentPendingMessages = snakeCase.table(
  'agent_pending_messages',
  {
    id: ulid().$defaultFn(genUlid).primaryKey(),
    sessionId: ulid('session_id')
      .notNull()
      .references(() => agentSessions.id, { onDelete: 'cascade' }),
    /** Sender; the run that delivers the message acts for this user. */
    userId: text('user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    mode: text().$type<AgentMessageMode>().notNull(),
    status: text()
      .$type<AgentPendingMessageStatus>()
      .notNull()
      .default('pending'),
    /** Run whose Runner claimed (and maybe injected) this steer message. */
    claimedRunId: ulid('claimed_run_id').references(() => agentRuns.id, {
      onDelete: 'set null',
    }),
    /** Composer input parts (`ComposerInputPart[]`). */
    content: jsonb().$type<JsonValue[]>().notNull(),
    /** Inline images with their base64 data (`SendImage[]`). */
    images: jsonb().$type<JsonValue[]>().notNull().default([]),
    /**
     * Uploaded attachments (`AgentAttachmentRef[]`). Enqueueing commits them
     * (`attached_at`) so they cannot be pruned or reused elsewhere.
     */
    attachments: jsonb().$type<JsonValue[]>().notNull().default([]),
    providerId: ulid('provider_id').notNull(),
    modelId: text('model_id').notNull(),
    /** Thinking level to send with; null uses the model default. */
    thinkingLevel: text('thinking_level').$type<AgentThinkingLevel>(),
    createdAt,
    updatedAt,
  },
  (table) => [
    index('agent_pending_messages_session_idx').on(table.sessionId, table.id),
    check(
      'agent_pending_messages_thinking_level_check',
      sql`"agent_pending_messages"."thinking_level" in ('off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max')`,
    ),
    check(
      'agent_pending_messages_mode_check',
      sql`"agent_pending_messages"."mode" in ('queue', 'steer')`,
    ),
    check(
      'agent_pending_messages_status_check',
      sql`"agent_pending_messages"."status" in ('pending', 'claimed', 'injected', 'sending')`,
    ),
  ],
);

/**
 * One row per chat message a client sent with a `clientMessageId`, so a
 * resend after a lost response returns the original outcome instead of
 * delivering the message again (see `~server/agent-message-receipts`). It
 * outlives the pending row, which is deleted once delivered.
 */
export const agentMessageReceipts = snakeCase.table(
  'agent_message_receipts',
  {
    sessionId: ulid('session_id')
      .notNull()
      .references(() => agentSessions.id, { onDelete: 'cascade' }),
    clientMessageId: text('client_message_id').notNull(),
    /** Hash of the message as first sent; a resend must match it. */
    fingerprint: text().notNull(),
    /**
     * The pending message it became, when sent while a run worked. Not a
     * foreign key: the receipt stays after that row is delivered.
     */
    pendingMessageId: ulid('pending_message_id'),
    /** The run that delivered the message (its prompt or a steer), once one did. */
    runId: ulid('run_id').references(() => agentRuns.id, {
      onDelete: 'set null',
    }),
    createdAt,
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.clientMessageId] }),
    index('agent_message_receipts_pending_idx').on(
      table.sessionId,
      table.pendingMessageId,
    ),
  ],
);

export const agentRunEvents = snakeCase.table(
  'agent_run_events',
  {
    id: ulid().$defaultFn(genUlid).primaryKey(),
    runId: ulid('run_id')
      .notNull()
      .references(() => agentRuns.id, { onDelete: 'cascade' }),
    seq: integer().notNull(),
    /**
     * Runner-assigned per-run sequence, used to dedupe events the runner
     * resends after a reconnect. Null for platform-originated events
     * (cancel/interrupt); Postgres treats NULLs as distinct in the unique
     * index, so those never collide.
     */
    runnerSeq: integer('runner_seq'),
    type: text().notNull(),
    payload: jsonb().$type<JsonObject>().notNull(),
    createdAt,
  },
  (table) => [
    uniqueIndex('agent_run_events_run_seq_idx').on(table.runId, table.seq),
    uniqueIndex('agent_run_events_run_runner_seq_idx').on(
      table.runId,
      table.runnerSeq,
    ),
  ],
);

/** ================== dashboard & sidebar ================== */

/**
 * A dashboard is a named board the user arranges widgets on. Users can create
 * multiple dashboards; each owns its own set of widget placements. Dashboards
 * are shared; whether each user pins one, and where it sits in their order,
 * is in `user_dashboards`.
 */
export const dashboards = snakeCase.table('dashboards', {
  id: ulid().$defaultFn(genUlid).primaryKey(),
  name: text().notNull(),
  /** Optional free-form subtitle shown in the dashboard page header. */
  description: text(),
  /**
   * Auto-refresh interval in seconds; 0 disables it. When > 0 the dashboard
   * periodically refreshes every widget (Grafana-style).
   */
  autoRefresh: integer('auto_refresh').notNull().default(0),
  /** Monotonic version for widget membership and breakpoint layout drafts. */
  editorRevision: integer('editor_revision').notNull().default(0),
  /**
   * Legacy: the instance-wide pin and order from before they became per user
   * (`user_dashboards`). Unused, and kept one release so a server still on
   * the previous release can read dashboards; see docs/database-cleanups.md.
   */
  pinned: boolean().notNull().default(true),
  /** Legacy, like `pinned`. */
  sortOrder: integer().notNull().default(0),
  createdAt,
  updatedAt,
});

/**
 * One user's view of a dashboard: whether it is pinned to their navigation
 * and its place in their dashboard order. A dashboard without a row for a
 * user is unpinned and sorts after that user's rows, oldest first.
 */
export const userDashboards = snakeCase.table(
  'user_dashboards',
  {
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    dashboardId: text()
      .notNull()
      .references(() => dashboards.id, { onDelete: 'cascade' }),
    pinned: boolean().notNull().default(false),
    sortOrder: integer().notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.userId, table.dashboardId] })],
);

export const dashboardBreakpoint = pgEnum('dashboard_breakpoint', [
  'desktop',
  'tablet',
  'mobile',
]);

export const dashboardWidgets = snakeCase.table(
  'dashboard_widgets',
  {
    id: ulid().$defaultFn(genUlid).primaryKey(),
    dashboardId: text()
      .notNull()
      .references(() => dashboards.id, { onDelete: 'cascade' }),
    appId: text()
      .notNull()
      .references(() => apps.id, { onDelete: 'cascade' }),
    /** Widget id as declared in the app manifest. */
    widgetId: text().notNull(),
    config: jsonb().$type<JsonObject>(),
    sortOrder: integer().notNull().default(0),
    createdAt,
  },
  (table) => [
    // One placement per (dashboard, app, widget): the add path returns an existing
    // row, so the DB must reject duplicate concurrent inserts.
    uniqueIndex('dashboard_widgets_dash_app_widget_idx').on(
      table.dashboardId,
      table.appId,
      table.widgetId,
    ),
  ],
);

export const dashboardWidgetLayouts = snakeCase.table(
  'dashboard_widget_layouts',
  {
    dashboardWidgetId: text('dashboard_widget_id')
      .notNull()
      .references(() => dashboardWidgets.id, { onDelete: 'cascade' }),
    breakpoint: dashboardBreakpoint().notNull(),
    x: integer().notNull().default(0),
    y: integer().notNull().default(0),
    w: integer().notNull().default(4),
    h: integer().notNull().default(3),
  },
  (table) => [
    primaryKey({ columns: [table.dashboardWidgetId, table.breakpoint] }),
  ],
);

/** One App shortcut in a user's navigation; each user has their own. */
export const sidebarItems = snakeCase.table(
  'sidebar_items',
  {
    id: ulid().$defaultFn(genUlid).primaryKey(),
    /**
     * Always set by this release, which never reads or changes a row
     * without it. Nullable for one release so a server still on the
     * previous one can pin Apps; see docs/database-cleanups.md.
     */
    userId: text().references(() => user.id, { onDelete: 'cascade' }),
    appId: text()
      .notNull()
      .references(() => apps.id, { onDelete: 'cascade' }),
    label: text().notNull(),
    icon: text(),
    /**
     * Optional hash entry point into the app (apps use hash routing), stored as
     * the fragment without the leading '#', e.g. '/settings'. null/empty opens
     * the app root. Lets a pin deep-link to a specific page within the app.
     */
    entryHash: text(),
    sortOrder: integer().notNull().default(0),
    createdAt,
  },
  (table) => [
    // Apps may be pinned multiple times (each pin carries its own label and
    // entry hash), so this is a plain lookup index, not a unique constraint.
    index('sidebar_items_app_idx').on(table.appId),
    index('sidebar_items_user_order_idx').on(table.userId, table.sortOrder),
  ],
);

/** ================== logs ================== */

export type LogSource =
  | 'agent'
  | 'build'
  | 'deploy'
  | 'backend'
  | 'webhook'
  | 'cron';

export const logs = snakeCase.table('logs', {
  id: ulid().$defaultFn(genUlid).primaryKey(),
  appId: text(),
  source: text().$type<LogSource>().notNull(),
  level: text()
    .$type<'debug' | 'info' | 'warn' | 'error'>()
    .notNull()
    .default('info'),
  message: text().notNull(),
  data: jsonb().$type<JsonObject>(),
  createdAt,
});

/** ================== platform config ================== */

/**
 * Global, mutable platform settings as a small key/value store (e.g. whether
 * self-service sign-up is open). The DB layer keeps `value` as free-form
 * jsonb so new settings never need a migration; the application layer gates
 * every read/write through a typed, Zod-validated registry
 * (`~server/platform-config`), so this never becomes an arbitrary state bag.
 */
export const platformConfig = snakeCase.table('platform_config', {
  key: text().primaryKey(),
  value: jsonb().$type<JsonValue>().notNull(),
  updatedAt,
});

/**
 * Custom themes of the instance (`~server/theme-settings`): theme documents
 * people and the Agent author on the web or with the CLI. Presets are not
 * stored. The library is shared; which theme each user has active is in
 * their `user_preferences`.
 * `document` is checked when it is saved; a row that no longer passes the
 * current rules is still listed (flagged) but cannot be activated.
 */
export const themes = snakeCase.table(
  'themes',
  {
    id: text().primaryKey(),
    name: text().notNull(),
    document: jsonb().$type<JsonValue>().notNull(),
    createdAt,
    updatedAt,
  },
  // A name picks one theme, ignoring case (the service also keeps the
  // preset names free).
  (table) => [uniqueIndex('themes_name_idx').on(sql`lower(${table.name})`)],
);

/**
 * Model catalogs fetched by the background refresh (`~server/model-catalog`),
 * already trimmed and validated. The newest row is the candidate; the
 * bundled snapshot is used instead when it has newer data.
 */
export const modelCatalogSnapshots = snakeCase.table(
  'model_catalog_snapshots',
  {
    id: ulid().$defaultFn(genUlid).primaryKey(),
    sourceUrl: text().notNull(),
    /** When the upstream data was generated (`catalog.source.generatedAt`). */
    generatedAt: timestamp('generated_at').notNull(),
    /** Trimmed `Catalog`, validated before it was stored. */
    data: jsonb().$type<JsonValue>().notNull(),
    providerCount: integer().notNull(),
    modelCount: integer().notNull(),
    createdAt,
  },
);

/** Personal account preferences; platform resources remain shared. */
export const userPreferences = snakeCase.table(
  'user_preferences',
  {
    userId: text()
      .primaryKey()
      .references(() => user.id, { onDelete: 'cascade' }),
    homepage: jsonb().$type<HomepageTarget>().notNull(),
    agentMessageMode: text('agent_message_mode')
      .$type<AgentMessageMode>()
      .notNull()
      .default('steer'),
    /**
     * The Web UI language the user picked (a `Locale`); null until they pick
     * one, when each browser follows its own language. Validated by the
     * service rather than a check constraint, so adding a catalog needs no
     * migration.
     */
    language: text(),
    /** Minutes a minimised App keeps running before the Desk stops it. */
    deskBackgroundMinutes: integer('desk_background_minutes')
      .notNull()
      .default(5),
    /**
     * The accent that replaces the active theme's primary (an `AccentName`);
     * null draws the theme's own primary. Validated by the service, so
     * retiring an accent needs no migration: a stored name the tokens no
     * longer define reads as the default accent.
     */
    accent: text(),
    /** Whether the web dock shows tile names; null keeps the default (off). */
    dockLabels: boolean('dock_labels'),
    /**
     * The user's active theme when it is a preset (`desk`, `desk-dark`).
     * With neither this nor `customThemeId` set, the user draws the default
     * preset.
     */
    themePreset: text('theme_preset'),
    /**
     * The user's active theme when it is a custom theme of the shared
     * library. Deleting that theme clears it, so the user falls back to the
     * default preset.
     */
    customThemeId: text('custom_theme_id').references(() => themes.id, {
      onDelete: 'set null',
    }),
    /**
     * Whether the user's first visit already pinned the default dashboard.
     * Kept apart from `user_dashboards` so that losing those rows (their
     * dashboards were deleted) never makes the user look new again.
     */
    dashboardDefaultsApplied: boolean('dashboard_defaults_applied')
      .notNull()
      .default(false),
    updatedAt,
  },
  () => [
    check(
      'user_preferences_agent_message_mode_check',
      sql`"user_preferences"."agent_message_mode" in ('queue', 'steer')`,
    ),
    check(
      'user_preferences_desk_background_minutes_check',
      sql`"user_preferences"."desk_background_minutes" between 1 and 1440`,
    ),
  ],
);

/**
 * A user's own theme for one App (`~server/theme-settings`): a theme, an
 * accent, or both. An App without a row follows the user's active theme; a
 * row is removed once neither is set.
 */
export const userAppThemes = snakeCase.table(
  'user_app_themes',
  {
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    appId: text()
      .notNull()
      .references(() => apps.id, { onDelete: 'cascade' }),
    /** The App's theme when it is a preset; see `userPreferences`. */
    themePreset: text('theme_preset'),
    /**
     * The App's theme when it is a custom theme of the shared library.
     * Deleting that theme clears it (and the service removes a row that had
     * nothing else), so the App follows the user's active theme again.
     */
    customThemeId: text('custom_theme_id').references(() => themes.id, {
      onDelete: 'set null',
    }),
    /** The App's accent (an `AccentName`); null draws the theme's primary. */
    accent: text(),
    updatedAt,
  },
  (table) => [primaryKey({ columns: [table.userId, table.appId] })],
);

/** ================== notifications ================== */

/** A notification kind declared by an App manifest or a Channel. */
export type NotificationKindDeclaration = {
  kind: string;
  name: string;
  description?: string;
};

/**
 * `user`: a signed-in user or API key addressed one group or destination
 * directly (`SendNotification`); never routed.
 */
export type NotificationSourceType = 'app' | 'channel' | 'platform' | 'user';
export type NotificationRouteSourceType = 'app' | 'channel' | 'any';
export type NotificationDestinationType = 'device' | 'webhook' | 'app';
/** Where an answer goes: a webhook or App destination, or an Agent chat. */
export type NotificationResponseDeliveryType = 'webhook' | 'app' | 'agent';
export type NotificationApnsEnvironment = 'sandbox' | 'production';
/**
 * Why a destination is disabled: `user` in settings (only settings re-enable
 * it), `device` turned push off on the phone (the phone re-enables it), or
 * `unregistered` by APNs (a new token revives it).
 */
export type NotificationDisabledReason = 'user' | 'device' | 'unregistered';
/**
 * `canceled`: the notification was recalled before this destination ever
 * received it, so its content is never sent there.
 */
export type NotificationDeliveryStatus =
  | 'pending'
  | 'in_progress'
  | 'succeeded'
  | 'failed'
  | 'canceled';

/**
 * External notification sources. Callers authenticate with a channel token
 * whose sha256 is stored here; the plaintext is shown once at creation.
 */
export const notificationChannels = snakeCase.table(
  'notification_channels',
  {
    id: ulid().$defaultFn(genUlid).primaryKey(),
    name: text().notNull(),
    description: text(),
    kinds: jsonb().$type<NotificationKindDeclaration[]>().notNull(),
    tokenHash: text().notNull(),
    enabled: boolean().notNull().default(true),
    createdAt,
    updatedAt,
  },
  (table) => [
    uniqueIndex('notification_channels_token_hash_idx').on(table.tokenHash),
  ],
);

/**
 * Which content columns each format uses: text has a title (and maybe a body
 * and summary); markdown and card have a summary and a tree instead, and
 * markdown also its source.
 */
function contentCheck(table: string) {
  const column = (name: string) => sql.raw(`"${table}"."${name}"`);
  return sql`(
    (${column('format')} = 'text' and ${column('title')} is not null and ${column('markdown')} is null and ${column('content')} is null)
    or (${column('format')} in ('markdown', 'card') and ${column('title')} is null and ${column('body')} is null and ${column('summary')} is not null and ${column('content')} is not null
      and (${column('format')} = 'markdown') = (${column('markdown')} is not null))
  )`;
}

/**
 * Every accepted notification. Source names and kind names are snapshots so
 * history stays readable after the App or Channel is renamed or removed.
 */
export const notifications = snakeCase.table(
  'notifications',
  {
    id: ulid().$defaultFn(genUlid).primaryKey(),
    sourceType: text().$type<NotificationSourceType>().notNull(),
    appId: text().references(() => apps.id, { onDelete: 'set null' }),
    channelId: ulid().references(() => notificationChannels.id, {
      onDelete: 'set null',
    }),
    /** Sender of a `user` notification; cleared when the user is deleted. */
    userId: text().references(() => user.id, { onDelete: 'set null' }),
    /**
     * The Agent chat answers continue: the one whose Run sent it, or the one
     * an Agent response route opened for it. Cleared with the chat.
     */
    agentSessionId: ulid('agent_session_id').references(
      () => agentSessions.id,
      { onDelete: 'set null' },
    ),
    /**
     * A Run sent it (directly or as a Channel), so every answer goes back to
     * its chat. A chat a route opened gets answers only while a route picks it.
     */
    agentAsked: boolean('agent_asked').notNull().default(false),
    sourceName: text().notNull(),
    kind: text().notNull(),
    kindName: text().notNull(),
    /**
     * How the content is written: `text` (title and body), `markdown` or
     * `card`; see notification-content.ts and the content check below.
     */
    format: text().$type<NotificationFormat>().notNull().default('text'),
    /** Text notifications only. */
    title: text(),
    body: text(),
    /**
     * One plain line naming it where the content is not shown (push, lists).
     * Optional for text, required for markdown and card.
     */
    summary: text(),
    /** The Markdown source of a markdown notification. */
    markdown: text(),
    /** The render tree (root `Document` or `Card`) of markdown and card. */
    content: jsonb().$type<ContentNode>(),
    url: text(),
    /** Tapping the phone push opens `url` instead of the notification. */
    autoOpenUrl: boolean().notNull().default(false),
    /**
     * Pushover-style priority: -2 lowest (history only, no phone push), -1
     * low (quiet), 0 normal, 1 high (time-sensitive). Never changes.
     */
    priority: smallint().notNull().default(0),
    data: jsonb().$type<JsonObject>(),
    dedupeKey: text(),
    occurredAt: timestamp('occurred_at').notNull(),
    /**
     * Starts at 1; every edit and the recall increment it. Deliveries record
     * the revision they last delivered, so destinations catch up in order.
     */
    revision: integer().notNull().default(1),
    /** Latest edit requesting another alert; 0 preserves historical edits. */
    alertRevision: integer('alert_revision').notNull().default(0),
    /** Last time the source edited the content. */
    editedAt: timestamp('edited_at'),
    /**
     * When the source last pushed or edited it, with an edit that changed the
     * content or asked to alert again. Orders the timeline, so an update moves
     * the notification to the end; answers and recalls leave it in place.
     */
    activityAt: msTimestamp('activity_at').notNull().defaultNow(),
    /** Set once when the source recalls the notification. */
    recalledAt: timestamp('recalled_at'),
    /**
     * Form the notification asks people to answer now. An edit may replace or
     * clear it, which starts the next round; each round takes one answer.
     */
    reply: jsonb().$type<ReplyForm>(),
    /** Which question `reply` is: 1 for the form it was sent with. */
    replyRound: integer('reply_round').notNull().default(1),
    /** Set when someone answers the current round; cleared by a new round. */
    respondedAt: timestamp('responded_at'),
    /**
     * The revision the latest answer created. Only phones are told about it,
     * so webhooks and Apps do not count it as a change they missed.
     */
    responseRevision: integer(),
    createdAt,
  },
  (table) => [
    index('notifications_created_idx').on(table.createdAt),
    index('notifications_activity_idx').on(table.activityAt, table.id),
    index('notifications_app_created_idx').on(table.appId, table.createdAt),
    index('notifications_channel_created_idx').on(
      table.channelId,
      table.createdAt,
    ),
    uniqueIndex('notifications_app_dedupe_idx')
      .on(table.appId, table.dedupeKey)
      .where(
        sql`"notifications"."app_id" is not null and "notifications"."dedupe_key" is not null`,
      ),
    uniqueIndex('notifications_channel_dedupe_idx')
      .on(table.channelId, table.dedupeKey)
      .where(
        sql`"notifications"."channel_id" is not null and "notifications"."dedupe_key" is not null`,
      ),
    uniqueIndex('notifications_user_dedupe_idx')
      .on(table.userId, table.dedupeKey)
      .where(
        sql`"notifications"."user_id" is not null and "notifications"."dedupe_key" is not null`,
      ),
    // Platform sends (an Agent Run's direct sends) share one dedupe scope.
    uniqueIndex('notifications_platform_dedupe_idx')
      .on(table.dedupeKey)
      .where(
        sql`"notifications"."source_type" = 'platform' and "notifications"."dedupe_key" is not null`,
      ),
    check(
      'notifications_priority_check',
      sql`"notifications"."priority" between -2 and 1`,
    ),
    check(
      'notifications_source_check',
      sql`(
        ("notifications"."source_type" = 'app' and "notifications"."channel_id" is null and "notifications"."user_id" is null)
        or ("notifications"."source_type" = 'channel' and "notifications"."app_id" is null and "notifications"."user_id" is null)
        or ("notifications"."source_type" = 'platform' and "notifications"."app_id" is null and "notifications"."channel_id" is null and "notifications"."user_id" is null)
        or ("notifications"."source_type" = 'user' and "notifications"."app_id" is null and "notifications"."channel_id" is null)
      )`,
    ),
    check('notifications_content_check', contentCheck('notifications')),
  ],
);

/**
 * How far each reader has read the timeline: everything at or before
 * (`activityAt`, `notificationId`) in timeline order is read. One row per
 * user, shared by all their devices, and one for the platform Agent (Runs have
 * no user of their own). The position only moves forward.
 */
export const notificationReadCursors = snakeCase.table(
  'notification_read_cursors',
  {
    /** `user:<id>` or `agent`. */
    reader: text().primaryKey(),
    userId: text().references(() => user.id, { onDelete: 'cascade' }),
    activityAt: msTimestamp('activity_at').notNull(),
    /** Breaks ties between notifications with one activity time; "" before any. */
    notificationId: text().notNull().default(''),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  () => [
    check(
      'notification_read_cursors_reader_check',
      sql`("notification_read_cursors"."reader" = 'agent' and "notification_read_cursors"."user_id" is null) or ("notification_read_cursors"."user_id" is not null and "notification_read_cursors"."reader" = 'user:' || "notification_read_cursors"."user_id")`,
    ),
  ],
);

/**
 * Where notifications can be delivered. A device is one signed-in mobile
 * session; a webhook is an outbound URL; an app is an App whose manifest
 * accepts routed notifications.
 */
export const notificationDestinations = snakeCase.table(
  'notification_destinations',
  {
    id: ulid().$defaultFn(genUlid).primaryKey(),
    type: text().$type<NotificationDestinationType>().notNull(),
    name: text().notNull(),
    enabled: boolean().notNull().default(true),
    sessionId: text().references(() => session.id, { onDelete: 'cascade' }),
    userId: text().references(() => user.id, { onDelete: 'cascade' }),
    platform: text().$type<'ios'>(),
    apnsToken: text(),
    apnsEnvironment: text().$type<NotificationApnsEnvironment>(),
    /**
     * The iOS app's bundle id, which is its APNs topic. Null for an app that
     * did not send one: it is the app the instance's default APNs credential
     * is for.
     */
    apnsTopic: text(),
    /**
     * A device that is an iOS app made for one App: it gets that App's
     * notifications and Live Activities, without a route, and no others.
     */
    onlyAppId: text().references(() => apps.id, { onDelete: 'cascade' }),
    e2eKeyId: text(),
    e2eKeyCiphertext: text(),
    url: text(),
    secretCiphertext: text(),
    appId: text().references(() => apps.id, { onDelete: 'cascade' }),
    /** Set while disabled: by a person, or by APNs rejecting the token. */
    disabledReason: text().$type<NotificationDisabledReason>(),
    /** Last provider/configuration error, kept for the settings UI. */
    lastError: text(),
    /**
     * Webhook and App destinations also receive edit and recall events. A
     * person sets it for a webhook; an App declares it in its manifest.
     * Devices always receive them.
     */
    lifecycleEvents: boolean().notNull().default(false),
    /**
     * An App destination whose manifest accepts reply events, so response
     * routes may target it. Webhooks always may; devices never.
     */
    acceptsResponses: boolean().notNull().default(false),
    createdAt,
    updatedAt,
  },
  (table) => [
    uniqueIndex('notification_destinations_session_idx')
      .on(table.sessionId)
      .where(sql`"notification_destinations"."session_id" is not null`),
    uniqueIndex('notification_destinations_apns_token_idx')
      .on(table.apnsToken)
      .where(sql`"notification_destinations"."apns_token" is not null`),
    uniqueIndex('notification_destinations_app_idx')
      .on(table.appId)
      .where(sql`"notification_destinations"."app_id" is not null`),
    check(
      'notification_destinations_type_check',
      sql`(
        ("notification_destinations"."type" = 'device'
          and "notification_destinations"."session_id" is not null
          and "notification_destinations"."user_id" is not null
          and "notification_destinations"."platform" is not null
          and "notification_destinations"."apns_token" is not null
          and "notification_destinations"."apns_environment" is not null
          and "notification_destinations"."e2e_key_id" is not null
          and "notification_destinations"."e2e_key_ciphertext" is not null
          and "notification_destinations"."url" is null
          and "notification_destinations"."app_id" is null)
        or ("notification_destinations"."type" = 'webhook'
          and "notification_destinations"."url" is not null
          and "notification_destinations"."secret_ciphertext" is not null
          and "notification_destinations"."session_id" is null
          and "notification_destinations"."app_id" is null)
        or ("notification_destinations"."type" = 'app'
          and "notification_destinations"."app_id" is not null
          and "notification_destinations"."session_id" is null
          and "notification_destinations"."url" is null)
      )`,
    ),
    check(
      'notification_destinations_only_app_check',
      sql`"notification_destinations"."only_app_id" is null or "notification_destinations"."type" = 'device'`,
    ),
  ],
);

/**
 * APNs signing keys for iOS apps other than the one the instance's default
 * credential (built in, or `HATCH_APNS_*`) is for. A bundle id belongs to one
 * Apple team, so the topic alone picks the key; Apple's keys can be limited
 * to one environment, so a topic has at most one key for each.
 */
export const apnsCredentials = snakeCase.table(
  'apns_credentials',
  {
    id: ulid().$defaultFn(genUlid).primaryKey(),
    /** The app's bundle id, without a push-type suffix. */
    topic: text().notNull(),
    teamId: text().notNull(),
    keyId: text().notNull(),
    /** The .p8 key, encrypted; never returned. */
    privateKeyCiphertext: text().notNull(),
    /** The APNs environments the key signs for. */
    production: boolean().notNull(),
    sandbox: boolean().notNull(),
    createdAt,
    updatedAt,
  },
  (table) => [
    uniqueIndex('apns_credentials_production_idx')
      .on(table.topic)
      .where(sql`"apns_credentials"."production"`),
    uniqueIndex('apns_credentials_sandbox_idx')
      .on(table.topic)
      .where(sql`"apns_credentials"."sandbox"`),
    check(
      'apns_credentials_environment_check',
      sql`"apns_credentials"."production" or "apns_credentials"."sandbox"`,
    ),
  ],
);

/**
 * A device's Live Activity and widget push tokens (`docs/glance.md`), beside
 * its notification destination: they share its session, APNs environment
 * and topic, and go with it.
 */
export const notificationGlanceTokens = snakeCase.table(
  'notification_glance_tokens',
  {
    destinationId: ulid()
      .primaryKey()
      .references(() => notificationDestinations.id, { onDelete: 'cascade' }),
    /** Starts Live Activities (`HatchGlanceAttributes`); iOS 17.2 and later. */
    pushToStartToken: text(),
    /** Asks the widget extension to reload; iOS 26 and later. */
    widgetPushToken: text(),
    createdAt,
    updatedAt,
  },
  (table) => [
    uniqueIndex('notification_glance_tokens_push_to_start_idx')
      .on(table.pushToStartToken)
      .where(
        sql`"notification_glance_tokens"."push_to_start_token" is not null`,
      ),
    uniqueIndex('notification_glance_tokens_widget_push_idx')
      .on(table.widgetPushToken)
      .where(sql`"notification_glance_tokens"."widget_push_token" is not null`),
  ],
);

/**
 * An App's home-screen widget layout: the latest glance document the App's
 * backend stored for one of its widget ids. Devices read it when the widget
 * reloads.
 */
export const appGlanceWidgets = snakeCase.table(
  'app_glance_widgets',
  {
    appId: text()
      .notNull()
      .references(() => apps.id, { onDelete: 'cascade' }),
    widgetId: text().notNull(),
    document: jsonb().$type<JsonObject>().notNull(),
    createdAt,
    updatedAt: msTimestamp('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [primaryKey({ columns: [table.appId, table.widgetId] })],
);

/**
 * An App's item in the macOS menu bar: the glance document its backend
 * stored (`docs/glance.md`), which every signed-in Mac draws.
 */
export const appMenuBarItems = snakeCase.table('app_menu_bar_items', {
  appId: text()
    .primaryKey()
    .references(() => apps.id, { onDelete: 'cascade' }),
  document: jsonb().$type<JsonObject>().notNull(),
  createdAt,
  /** When the document last changed; storing an equal one leaves it. */
  updatedAt: msTimestamp('updated_at').notNull().defaultNow(),
});

export type AppLiveActivityState = 'active' | 'ended';

/**
 * A Live Activity an App's backend started: the content every device shows,
 * pushed to each iOS device that registered a token.
 */
export const appLiveActivities = snakeCase.table(
  'app_live_activities',
  {
    id: ulid().$defaultFn(genUlid).primaryKey(),
    appId: text()
      .notNull()
      .references(() => apps.id, { onDelete: 'cascade' }),
    /** The App's own name for it; unique among the App's active ones. */
    key: text(),
    state: text().$type<AppLiveActivityState>().notNull().default('active'),
    /** The current glance document (the push's `content-state`). */
    document: jsonb().$type<JsonObject>().notNull(),
    staleAt: timestamp('stale_at'),
    relevance: doublePrecision(),
    /** When iOS removes an ended activity; null leaves it to iOS. */
    dismissAt: timestamp('dismiss_at'),
    startedAt: msTimestamp('started_at').notNull().defaultNow(),
    /** When it last changed: its start, an update or its end. */
    updatedAt: msTimestamp('updated_at').notNull().defaultNow(),
    endedAt: msTimestamp('ended_at'),
    /**
     * The push `timestamp` of its current version: its start, then at
     * least a second after the one before for each change, so it can run
     * ahead of the clock. Internal; `updatedAt` is the wall-clock time.
     */
    pushAt: msTimestamp('push_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('app_live_activities_key_idx')
      .on(table.appId, table.key)
      .where(
        sql`"app_live_activities"."state" = 'active' and "app_live_activities"."key" is not null`,
      ),
    index('app_live_activities_app_idx').on(table.appId, table.id),
    check(
      'app_live_activities_state_check',
      sql`(
        ("app_live_activities"."state" = 'active'
          and "app_live_activities"."ended_at" is null)
        or ("app_live_activities"."state" = 'ended'
          and "app_live_activities"."ended_at" is not null)
      )`,
    ),
  ],
);

/** A Live Activity's update token on one device; it rotates. */
export const appLiveActivityTokens = snakeCase.table(
  'app_live_activity_tokens',
  {
    activityId: ulid()
      .notNull()
      .references(() => appLiveActivities.id, { onDelete: 'cascade' }),
    destinationId: ulid()
      .notNull()
      .references(() => notificationDestinations.id, { onDelete: 'cascade' }),
    token: text().notNull(),
    createdAt,
    updatedAt,
  },
  (table) => [
    primaryKey({ columns: [table.activityId, table.destinationId] }),
    uniqueIndex('app_live_activity_tokens_token_idx').on(table.token),
  ],
);

export const notificationGroups = snakeCase.table('notification_groups', {
  id: ulid().$defaultFn(genUlid).primaryKey(),
  name: text().notNull(),
  description: text(),
  /**
   * Device destinations created later join this group on creation. Existing
   * members are untouched, and a removed device stays removed.
   */
  autoAddDevices: boolean().notNull().default(false),
  createdAt,
  updatedAt,
});

export const notificationGroupMembers = snakeCase.table(
  'notification_group_members',
  {
    groupId: ulid()
      .notNull()
      .references(() => notificationGroups.id, { onDelete: 'cascade' }),
    destinationId: ulid()
      .notNull()
      .references(() => notificationDestinations.id, { onDelete: 'cascade' }),
    createdAt,
  },
  (table) => [
    primaryKey({ columns: [table.groupId, table.destinationId] }),
    index('notification_group_members_destination_idx').on(table.destinationId),
  ],
);

/**
 * Routing rule: notifications matching (source, kind) go to one group or one
 * destination. A null sourceId/kind matches any value.
 */
export const notificationRoutes = snakeCase.table(
  'notification_routes',
  {
    id: ulid().$defaultFn(genUlid).primaryKey(),
    name: text(),
    sourceType: text().$type<NotificationRouteSourceType>().notNull(),
    appId: text().references(() => apps.id, { onDelete: 'cascade' }),
    channelId: ulid().references(() => notificationChannels.id, {
      onDelete: 'cascade',
    }),
    kind: text(),
    targetGroupId: ulid().references(() => notificationGroups.id, {
      onDelete: 'cascade',
    }),
    targetDestinationId: ulid().references(() => notificationDestinations.id, {
      onDelete: 'cascade',
    }),
    enabled: boolean().notNull().default(true),
    createdAt,
    updatedAt,
  },
  () => [
    check(
      'notification_routes_target_check',
      sql`(("notification_routes"."target_group_id" is null) <> ("notification_routes"."target_destination_id" is null))`,
    ),
    check(
      'notification_routes_source_check',
      sql`(
        ("notification_routes"."source_type" = 'app' and "notification_routes"."channel_id" is null)
        or ("notification_routes"."source_type" = 'channel' and "notification_routes"."app_id" is null)
        or ("notification_routes"."source_type" = 'any' and "notification_routes"."app_id" is null and "notification_routes"."channel_id" is null)
      )`,
    ),
  ],
);

/** One delivery per (notification, destination), with durable retry state. */
export const notificationDeliveries = snakeCase.table(
  'notification_deliveries',
  {
    id: ulid().$defaultFn(genUlid).primaryKey(),
    notificationId: ulid()
      .notNull()
      .references(() => notifications.id, { onDelete: 'cascade' }),
    destinationId: ulid().references(() => notificationDestinations.id, {
      onDelete: 'set null',
    }),
    destinationType: text().$type<NotificationDestinationType>().notNull(),
    destinationName: text().notNull(),
    status: text()
      .$type<NotificationDeliveryStatus>()
      .notNull()
      .default('pending'),
    attempts: integer().notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at').notNull().defaultNow(),
    leaseExpiresAt: timestamp('lease_expires_at'),
    lastError: text(),
    httpStatus: integer(),
    /** Free-form string returned by an App destination; never interpreted. */
    result: text(),
    /** Notification revision this destination last received; null = never. */
    deliveredRevision: integer(),
    routeIds: jsonb().$type<string[]>().notNull(),
    completedAt: timestamp('completed_at'),
    createdAt,
    updatedAt,
  },
  (table) => [
    uniqueIndex('notification_deliveries_notification_destination_idx').on(
      table.notificationId,
      table.destinationId,
    ),
    index('notification_deliveries_due_idx')
      .on(table.status, table.nextAttemptAt)
      .where(
        sql`"notification_deliveries"."status" in ('pending', 'in_progress')`,
      ),
  ],
);

export type NotificationResponseVia =
  | 'push'
  | 'mobile'
  | 'desktop'
  | 'web'
  | 'cli';

/**
 * The answer to one round of a notification's reply form: one per round,
 * never changed.
 */
export const notificationResponses = snakeCase.table(
  'notification_responses',
  {
    notificationId: ulid()
      .notNull()
      .references(() => notifications.id, { onDelete: 'cascade' }),
    /** The `replyRound` this answers. */
    round: integer().notNull().default(1),
    /** The notification revision this answer created. */
    revision: integer(),
    answers: jsonb().$type<ReplyAnswers>().notNull(),
    respondedByUserId: text().references(() => user.id, {
      onDelete: 'set null',
    }),
    /** Snapshot so the answer stays attributed after the user is removed. */
    respondedByName: text().notNull(),
    via: text().$type<NotificationResponseVia>().notNull(),
    /** Device that answered from the push itself. */
    destinationId: ulid().references(() => notificationDestinations.id, {
      onDelete: 'set null',
    }),
    createdAt,
  },
  (table) => [primaryKey({ columns: [table.notificationId, table.round] })],
);

/**
 * What a notification said before an edit changed it: one row per replaced
 * version, so the timeline can show how it got here.
 */
export const notificationRevisions = snakeCase.table(
  'notification_revisions',
  {
    notificationId: ulid()
      .notNull()
      .references(() => notifications.id, { onDelete: 'cascade' }),
    /** The notification's revision while this version was current. */
    revision: integer().notNull(),
    /** Content columns as on `notifications`. */
    format: text().$type<NotificationFormat>().notNull().default('text'),
    title: text(),
    body: text(),
    summary: text(),
    markdown: text(),
    content: jsonb().$type<ContentNode>(),
    url: text(),
    autoOpenUrl: boolean('auto_open_url').notNull().default(false),
    data: jsonb().$type<JsonObject>(),
    reply: jsonb().$type<ReplyForm>(),
    replyRound: integer('reply_round').notNull(),
    /** When this version became current (its activity time). */
    activityAt: msTimestamp('activity_at').notNull(),
    /** When an edit replaced it. */
    replacedAt: timestamp('replaced_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.notificationId, table.revision] }),
    check(
      'notification_revisions_content_check',
      contentCheck('notification_revisions'),
    ),
  ],
);

export type NotificationResponseTargetType = 'destination' | 'agent';

/**
 * Where answers go: answers to notifications matching (source, kind) are
 * sent to one webhook or App destination, or to the Agent as a message in a
 * chat. A null sourceId/kind matches any value.
 */
export const notificationResponseRoutes = snakeCase.table(
  'notification_response_routes',
  {
    id: ulid().$defaultFn(genUlid).primaryKey(),
    name: text(),
    sourceType: text().$type<NotificationRouteSourceType>().notNull(),
    appId: text().references(() => apps.id, { onDelete: 'cascade' }),
    channelId: ulid().references(() => notificationChannels.id, {
      onDelete: 'cascade',
    }),
    kind: text(),
    targetType: text('target_type')
      .$type<NotificationResponseTargetType>()
      .notNull()
      .default('destination'),
    /** The webhook or App, for a `destination` target. */
    targetDestinationId: ulid().references(() => notificationDestinations.id, {
      onDelete: 'cascade',
    }),
    /**
     * For an `agent` target: the chat every answer goes to, or null for one
     * chat per notification (opened by its first answer). Deleting that chat
     * deletes the route, like deleting a destination does; it never turns
     * into the other mode.
     */
    agentSessionId: ulid('agent_session_id').references(
      () => agentSessions.id,
      { onDelete: 'cascade' },
    ),
    /** For an `agent` target: what the Agent should do with the answer. */
    agentInstructions: text('agent_instructions'),
    enabled: boolean().notNull().default(true),
    createdAt,
    updatedAt,
  },
  () => [
    check(
      'notification_response_routes_target_check',
      sql`(
        ("notification_response_routes"."target_type" = 'destination' and "notification_response_routes"."target_destination_id" is not null and "notification_response_routes"."agent_session_id" is null and "notification_response_routes"."agent_instructions" is null)
        or ("notification_response_routes"."target_type" = 'agent' and "notification_response_routes"."target_destination_id" is null)
      )`,
    ),
    check(
      'notification_response_routes_source_check',
      sql`(
        ("notification_response_routes"."source_type" = 'app' and "notification_response_routes"."channel_id" is null)
        or ("notification_response_routes"."source_type" = 'channel' and "notification_response_routes"."app_id" is null)
        or ("notification_response_routes"."source_type" = 'any' and "notification_response_routes"."app_id" is null and "notification_response_routes"."channel_id" is null)
      )`,
    ),
  ],
);

/** One answer delivery per (notification, round, destination), retried like any. */
export const notificationResponseDeliveries = snakeCase.table(
  'notification_response_deliveries',
  {
    id: ulid().$defaultFn(genUlid).primaryKey(),
    notificationId: ulid()
      .notNull()
      .references(() => notifications.id, { onDelete: 'cascade' }),
    /** The round whose answer this delivers. */
    round: integer().notNull().default(1),
    /** Null for an Agent chat, and once the destination is removed. */
    destinationId: ulid().references(() => notificationDestinations.id, {
      onDelete: 'set null',
    }),
    destinationType: text().$type<NotificationResponseDeliveryType>().notNull(),
    destinationName: text().notNull(),
    /**
     * The Agent chat an `agent` delivery queues the answer in; null for the
     * notification's own chat (the one whose Run asked, or the one its first
     * answer opens).
     */
    agentSessionId: text('agent_session_id'),
    /** What the Agent routes that picked this chat ask the Agent to do. */
    agentInstructions: jsonb('agent_instructions').$type<string[]>(),
    status: text()
      .$type<NotificationDeliveryStatus>()
      .notNull()
      .default('pending'),
    attempts: integer().notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at').notNull().defaultNow(),
    leaseExpiresAt: timestamp('lease_expires_at'),
    lastError: text(),
    httpStatus: integer(),
    /** Free-form string returned by an App destination; never interpreted. */
    result: text(),
    routeIds: jsonb().$type<string[]>().notNull(),
    completedAt: timestamp('completed_at'),
    createdAt,
    updatedAt,
  },
  (table) => [
    uniqueIndex(
      'notification_response_deliveries_notification_destination_idx',
    ).on(table.notificationId, table.round, table.destinationId),
    index('notification_response_deliveries_due_idx')
      .on(table.status, table.nextAttemptAt)
      .where(
        sql`"notification_response_deliveries"."status" in ('pending', 'in_progress')`,
      ),
  ],
);
