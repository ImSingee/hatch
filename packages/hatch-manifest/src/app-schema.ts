/**
 * App manifest schema + normalization.
 *
 * This module is intentionally dependency-light (only zod) so it can be imported
 * from both server infrastructure and client UI to share the normalized manifest
 * shape that drives iframe/widget loading.
 */
import { z } from 'zod';
import { extraPermissionsSchema } from './extra-permissions.js';
import { isAppManagedPathSegment } from './app-managed-path.js';
import {
  APP_NAME_MAX_LENGTH,
  isAppNameWithinMaxLength,
} from './app-identity.js';
import { networkPolicySchema } from './network-policy.js';
import {
  APP_ID_RE,
  APP_TASK_NAME_MAX_LENGTH,
  APP_TASK_NAME_RE,
} from './identifiers.js';
import { appAccessSchema } from './app-access.js';
import { appActionsSchema } from './app-actions.js';
import {
  DROPPED_NATIVE_CAPABILITY_IDS,
  NATIVE_CAPABILITY_IDS,
  isNativeCapabilityId,
  normalizeNativeCapabilityParams,
  type NativeCapabilityEntry,
} from './native-capabilities.js';

export {
  APP_ID_RE,
  APP_SLUG_RE,
  APP_TASK_NAME_MAX_LENGTH,
  APP_TASK_NAME_RE,
  isRpcMethodPath,
  isValidAppId,
  isValidAppSlug,
} from './identifiers.js';
import {
  formatKeyboardChord,
  parseKeyboardChord,
} from './keyboard-shortcut.js';

/**
 * Reject manifest-provided paths that would escape the app source tree once
 * joined to it (absolute paths, Windows drive/UNC paths, or any `..` segment).
 * Kept as a pure string check so this module stays isomorphic (no `node:path`).
 */
function isUnsafeSourcePath(p: string): boolean {
  if (p.startsWith('/') || p.startsWith('\\')) return true;
  if (/^[a-zA-Z]:/.test(p)) return true;
  return p.split(/[/\\]/).some((segment) => segment === '..');
}

/**
 * A relative path the build later joins against the app source dir to read or
 * bundle a file. Constrained so a malicious/mistaken manifest can't read files
 * outside the app source (e.g. `../../.env.local`).
 */
const sourceRelativePath = z
  .string()
  .min(1)
  .refine((p) => !isUnsafeSourcePath(p), {
    message:
      'must be a relative path inside the app source (no absolute or ".." paths)',
  })
  .refine((p) => !p.split(/[/\\]/).some(isAppManagedPathSegment), {
    message: 'must not point into the platform-owned ".hatch/" directory',
  });

/**
 * The backend entry must live under the fixed `backend/` source tree. The build
 * uses that tree as the boundary for backend code and emits its runtime entry
 * below the matching artifact directory.
 */
const backendEntryPath = sourceRelativePath
  .refine(
    (p) => {
      const segments = p.split(/[/\\]/);
      return segments.length >= 2 && segments[0] === 'backend';
    },
    { message: 'backend entry must live under the "backend/" directory' },
  )
  .refine(
    (p) => {
      const segments = p
        .split(/[/\\]/)
        .filter((segment) => segment !== '' && segment !== '.');
      return segments[1] !== 'assets';
    },
    {
      message:
        'backend entry must not live under the reserved "backend/assets/" directory',
    },
  );

/**
 * The proto entry must live under the fixed `proto/` tree. `buf.yaml` points the
 * module at `proto/`, the build only uploads `.proto` files from there, and the
 * generated `gen/` output is git-ignored — so a proto elsewhere would neither
 * compile nor be captured. Enforcing the path keeps the app's declared API
 * discoverable by the platform.
 */
const protoEntryPath = sourceRelativePath
  .refine(
    (p) => {
      const segments = p.split(/[/\\]/);
      return segments.length >= 2 && segments[0] === 'proto';
    },
    { message: 'proto entry must live under the "proto/" directory' },
  )
  .refine((p) => p.endsWith('.proto'), {
    message: 'proto entry must name a .proto file',
  });

/** Keep user-facing route metadata on one line. */
const hasNoLineBreak = (s: string): boolean => !/[\r\n]/.test(s);

const singleLineNonEmpty = z
  .string()
  .min(1)
  .refine(hasNoLineBreak, { message: 'must not contain line breaks' });

/** A user-facing route the app exposes through its hash router. */
/** How an App's frontend runs; see `app.runtime`. */
export const APP_FRONTEND_RUNTIMES = ['web', 'native'] as const;
export const appFrontendRuntimeSchema = z.enum(APP_FRONTEND_RUNTIMES, {
  error: () =>
    `app.runtime must be one of: ${APP_FRONTEND_RUNTIMES.join(', ')}`,
});
export type AppFrontendRuntime = z.infer<typeof appFrontendRuntimeSchema>;

export const appRouteSchema = z.object({
  path: singleLineNonEmpty.refine((path) => path.startsWith('/'), {
    message: 'route path must start with "/"',
  }),
  description: singleLineNonEmpty.refine(
    (description) => description.trim().length > 0,
    { message: 'route description must not be blank' },
  ),
});

export type AppRoute = z.infer<typeof appRouteSchema>;

const appRoutesSchema = z
  .array(appRouteSchema)
  .default([])
  .superRefine((routes, ctx) => {
    const seen = new Set<string>();
    for (const [index, route] of routes.entries()) {
      if (seen.has(route.path)) {
        ctx.addIssue({
          code: 'custom',
          message: 'duplicate app route path',
          path: [index, 'path'],
        });
      }
      seen.add(route.path);
    }
  });

/**
 * `app.native`: the native capabilities a `native` App uses, each an id from
 * the catalog (`native-capabilities.ts`) or `{ id, params }` with its static
 * params. Declaring only asks: the App gets a capability once it is granted
 * on the platform. Normalized to `{ id, params }` in declaration order.
 */
export const appNativeCapabilitiesSchema = z
  .array(
    z.union([
      z.string(),
      z
        .object({
          id: z.string(),
          params: z.record(z.string(), z.array(z.string())).optional(),
        })
        .strict(),
    ]),
  )
  .transform((entries, ctx): NativeCapabilityEntry[] => {
    const out: NativeCapabilityEntry[] = [];
    const seen = new Set<string>();
    for (const [index, entry] of entries.entries()) {
      const { id, params } =
        typeof entry === 'string' ? { id: entry, params: undefined } : entry;
      if (DROPPED_NATIVE_CAPABILITY_IDS.has(id)) continue;
      if (!isNativeCapabilityId(id)) {
        ctx.addIssue({
          code: 'custom',
          message: `unknown native capability "${id}"; use one of: ${NATIVE_CAPABILITY_IDS.join(', ')}`,
          path: [index],
        });
        continue;
      }
      if (seen.has(id)) {
        ctx.addIssue({
          code: 'custom',
          message: `native capability "${id}" is declared twice`,
          path: [index],
        });
        continue;
      }
      seen.add(id);
      const normalized = normalizeNativeCapabilityParams(id, params);
      if (!normalized.ok) {
        for (const message of normalized.errors) {
          ctx.addIssue({ code: 'custom', message, path: [index, 'params'] });
        }
        continue;
      }
      out.push({ id, params: normalized.params });
    }
    return out;
  });

export const widgetSizeSchema = z.object({
  w: z.number().int().min(1).max(12).default(4),
  h: z.number().int().min(1).max(12).default(3),
});

/** How a widget runs; see `widgets[].runtime`. */
export const WIDGET_RUNTIMES = ['web', 'native'] as const;
export const widgetRuntimeSchema = z.enum(WIDGET_RUNTIMES, {
  error: () => `widget runtime must be one of: ${WIDGET_RUNTIMES.join(', ')}`,
});
export type WidgetRuntime = z.infer<typeof widgetRuntimeSchema>;

/**
 * Files the build generates directly in `app/` for an App with native
 * widgets: the entry it builds (which loads the widget registry, then the
 * App's own entry) and that registry. Authored source must not use them.
 */
export const NATIVE_GENERATED_ENTRY = 'app/__hatch_entry.tsx';
export const NATIVE_GENERATED_WIDGETS = 'app/__hatch_widgets.tsx';

export const widgetSchema = z.object({
  // Used both as a URL path segment and as the built `<id>.js` filename, so it
  // must be a safe slug — never a value with path separators or `..`.
  id: z
    .string()
    .min(1)
    .regex(
      /^[a-zA-Z0-9_-]+$/,
      'widget id must contain only letters, digits, hyphens, or underscores',
    ),
  name: z.string().min(1),
  entry: sourceRelativePath,
  defaultSize: widgetSizeSchema.default({ w: 4, h: 3 }),
  /**
   * The discrete grid footprints the widget supports. When non-empty the
   * dashboard constrains resizing to these sizes (snapping to the nearest on
   * release) instead of allowing any free-form span. Leave empty for a widget
   * that adapts to any size.
   */
  supportedSizes: z.array(widgetSizeSchema).default([]),
  /**
   * How the widget runs: `web` (the default) is a React bundle exporting
   * `mount(element, context)`, served as `widgets/<id>.js`; `native` is an
   * NSH TSX component in `app/` that default-exports the widget, rendered
   * from the App's native package (only in an App whose `app.runtime` is
   * `native`).
   */
  runtime: widgetRuntimeSchema.default('web'),
});

export const cronJobSchema = z
  .object({
    name: z.string().min(1),
    /** Standard 5-field cron expression: minute hour day-of-month month day-of-week. */
    schedule: z.string().min(1),
    /**
     * Preferred: the name of an RPC method on the app's declared service (e.g.
     * `RunCleanup`). On schedule the platform invokes that method through Connect
     * with an empty request and signs the call (HMAC) so the backend can trust
     * it came from the platform. The method must exist in the app's proto.
     */
    method: z.string().min(1).optional(),
    /**
     * Legacy: a raw backend path the platform POSTs to (e.g. "/__cron/cleanup").
     * Kept so apps authored before the RPC switch keep working; prefer `method`.
     */
    path: z.string().min(1).optional(),
  })
  .refine((j) => Boolean(j.method) !== Boolean(j.path), {
    message: 'each cron job must declare exactly one of "method" or "path"',
  });

export type CronJob = z.infer<typeof cronJobSchema>;

/** Upper bound for `tasks.concurrency` and each task's own `concurrency`. */
export const APP_TASK_MAX_CONCURRENCY = 32;
export const APP_TASK_DEFAULT_CONCURRENCY = 4;

const taskConcurrencySchema = z
  .number()
  .int()
  .min(1)
  .max(APP_TASK_MAX_CONCURRENCY);

/** A schedule that starts a task with a fixed input. */
export const taskCronJobSchema = z
  .object({
    name: z.string().min(1),
    /** Standard 5-field cron expression: minute hour day-of-month month day-of-week. */
    schedule: z.string().min(1),
    /** Input for every scheduled run; validated against the task's input. */
    input: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();

/**
 * A runnable backend RPC method. Every run gets its own backend instance; the
 * method's request message is the run input and drives the generated form.
 */
export const taskDefinitionSchema = z
  .object({
    name: z
      .string()
      .max(APP_TASK_NAME_MAX_LENGTH)
      .regex(
        APP_TASK_NAME_RE,
        'task name must be lowercase letters, digits, and hyphens, starting with a letter or digit',
      )
      // `/app/<slug>/tasks/runs` lists every run of the App.
      .refine((name) => name !== 'runs', {
        message: 'task name "runs" is reserved',
      }),
    /** Unary method on the service named by `rpc.service`. */
    method: z
      .string()
      .regex(
        /^[A-Za-z_][A-Za-z0-9_]*$/,
        'method must be an RPC method name such as "RunDigest"',
      ),
    title: singleLineNonEmpty.optional(),
    description: z.string().max(500).optional(),
    /** Per-task cap on simultaneous runs; at most `tasks.concurrency`. */
    concurrency: taskConcurrencySchema.optional(),
    cron: z.array(taskCronJobSchema).default([]),
    /** Expose `/api/app/<id>/tasks/<name>/run` for webhook callers. */
    webhook: z.boolean().default(false),
  })
  .strict();

export type TaskDefinition = z.infer<typeof taskDefinitionSchema>;
export type TaskCronJob = z.infer<typeof taskCronJobSchema>;

export const tasksConfigSchema = z
  .object({
    /** Cap on simultaneous task runs (dedicated instances) for the App. */
    concurrency: taskConcurrencySchema.default(APP_TASK_DEFAULT_CONCURRENCY),
    definitions: z.array(taskDefinitionSchema).min(1),
  })
  .strict()
  .superRefine((config, ctx) => {
    const names = new Set<string>();
    config.definitions.forEach((task, index) => {
      if (names.has(task.name)) {
        ctx.addIssue({
          code: 'custom',
          message: 'duplicate task name',
          path: ['definitions', index, 'name'],
        });
      }
      names.add(task.name);
      if (
        task.concurrency !== undefined &&
        task.concurrency > config.concurrency
      ) {
        ctx.addIssue({
          code: 'custom',
          message: 'task concurrency exceeds tasks.concurrency',
          path: ['definitions', index, 'concurrency'],
        });
      }
      const cronNames = new Set<string>();
      task.cron.forEach((job, jobIndex) => {
        if (cronNames.has(job.name)) {
          ctx.addIssue({
            code: 'custom',
            message: 'duplicate cron job name in this task',
            path: ['definitions', index, 'cron', jobIndex, 'name'],
          });
        }
        cronNames.add(job.name);
      });
    });
  });

export type TasksConfig = z.infer<typeof tasksConfigSchema>;

/**
 * Inbound-webhook configuration. The webhook itself is always plain HTTP (any
 * verb/body — never Connect RPC); this only controls platform-side auth:
 *
 * - `platform` (default): native platform credentials or the per-App shared
 *   secret authenticate the call. Forwarding signs raw body bytes with the
 *   per-App HMAC key; the credential itself never reaches the App.
 * - `none`: no platform authentication or signature. The App verifies its own
 *   dedicated nonreserved header or provider signature over raw bytes.
 * Both modes strip Authorization and x-api-key (all casing), Cookie and
 * x-hatch-* headers. These reserved headers cannot carry App-private auth;
 * none mode is not full header passthrough.
 */
export const webhookConfigSchema = z.object({
  auth: z.enum(['platform', 'none']).default('platform'),
});

/** Most chords one App may reserve. */
export const APP_RESERVED_SHORTCUTS_MAX_COUNT = 32;

/** One chord, stored in canonical spelling (`mod+shift+k`). */
const reservedShortcutSchema = z.string().transform((text, ctx) => {
  const parsed = parseKeyboardChord(text);
  if (!parsed.ok) {
    ctx.addIssue({ code: 'custom', message: parsed.error });
    return z.NEVER;
  }
  return formatKeyboardChord(parsed.chord);
});

/**
 * Keyboard chords the App handles itself. Platform shortcuts (the command
 * palette's `mod+K`, and any added later) work inside the App's page and
 * widgets by default; a chord listed in `reserve` reaches the App instead
 * while focus is inside it, and the platform does not act on it there.
 */
export const keyboardConfigSchema = z
  .object({
    reserve: z
      .array(reservedShortcutSchema)
      .max(APP_RESERVED_SHORTCUTS_MAX_COUNT)
      .default([])
      .superRefine((chords, ctx) => {
        const seen = new Set<string>();
        for (const [index, chord] of chords.entries()) {
          if (seen.has(chord)) {
            ctx.addIssue({
              code: 'custom',
              message: `duplicate reserved shortcut "${chord}"`,
              path: [index],
            });
          }
          seen.add(chord);
        }
      }),
  })
  .strict();

export type KeyboardConfig = z.infer<typeof keyboardConfigSchema>;

const supportedCapabilitiesSchema = z.object({
  database: z.boolean().default(false),
  frontend: z.boolean().default(false),
  widgets: z.boolean().default(false),
  backend: z.boolean().default(false),
  cron: z.boolean().default(false),
  webhook: z.boolean().default(false),
  /** Private persistent directory exposed only to the app backend. */
  storage: z.boolean().default(false),
  /** Simple per-app key/value store (platform DB) for small tokens/config. */
  kv: z.boolean().default(false),
  /** Platform-managed typed tables with migrations and realtime queries. */
  dataTable: z.boolean().default(false),
  /** Declares notification kinds and/or accepts routed notifications. */
  notifications: z.boolean().default(false),
  /** Declares runnable backend RPC methods (tasks). */
  tasks: z.boolean().default(false),
  /** Calls the platform's configured AI models through declared roles. */
  ai: z.boolean().default(false),
});

export const capabilitiesSchema = supportedCapabilitiesSchema
  .extend({
    /** Removed; retained only so legacy manifests remain parseable. */
    userscripts: z.unknown().optional(),
  })
  .strict()
  .transform((capabilities) => supportedCapabilitiesSchema.parse(capabilities));

/** Notification kind identifier, e.g. `order.shipped`. */
export const NOTIFICATION_KIND_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export const notificationKindSchema = z
  .object({
    kind: z
      .string()
      .regex(
        NOTIFICATION_KIND_RE,
        'kind must be 1-64 lowercase letters, digits, ".", "_" or "-", starting with a letter or digit',
      ),
    name: z.string().trim().min(1).max(80),
    description: z.string().max(500).optional(),
  })
  .strict();

/**
 * Notification declarations. `kinds` lists what the App may push; declaring
 * `destination` makes the App selectable as a notification destination that
 * receives routed notifications on `/__notification`.
 */
export const notificationsConfigSchema = z
  .object({
    kinds: z.array(notificationKindSchema).max(100).default([]),
    destination: z
      .object({
        description: z.string().max(500).optional(),
        /**
         * Also receive `hatch.notification.updated` and
         * `hatch.notification.recalled` when a source edits or recalls a
         * notification this App already received.
         */
        lifecycleEvents: z.boolean().optional(),
        /**
         * Response routes may send this App `hatch.notification.responded`
         * with the answer to a notification's reply form.
         */
        responses: z.boolean().optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((config, ctx) => {
    const seen = new Set<string>();
    config.kinds.forEach((entry, index) => {
      if (seen.has(entry.kind)) {
        ctx.addIssue({
          code: 'custom',
          message: 'duplicate notification kind',
          path: ['kinds', index, 'kind'],
        });
      }
      seen.add(entry.kind);
    });
    if (config.kinds.length === 0 && !config.destination) {
      ctx.addIssue({
        code: 'custom',
        message: 'notifications must declare at least one kind or destination',
        path: [],
      });
    }
  });

/** AI model role name, e.g. `summarize` or `cover-image`. */
export const AI_ROLE_RE = /^[a-z][a-z0-9_-]{0,31}$/;
/** Most model roles one App may declare. */
export const AI_ROLES_MAX_COUNT = 20;

/** What a model role is used for: text/tool chat, or image generation. */
export const aiRoleKindSchema = z.enum(['chat', 'image']);
/** Model features a chat role relies on; the owner is warned when missing. */
export const aiRoleNeedSchema = z.enum(['tools', 'vision', 'reasoning']);

export const aiRoleSchema = z
  .object({
    name: z
      .string()
      .regex(
        AI_ROLE_RE,
        'name must be 1-32 lowercase letters, digits, "_" or "-", starting with a letter',
      ),
    kind: aiRoleKindSchema,
    /** Shown to the owner when picking the model for this role. */
    description: z.string().trim().min(1).max(300),
    needs: z.array(aiRoleNeedSchema).max(3).optional(),
  })
  .strict()
  .superRefine((role, ctx) => {
    if (role.kind === 'image' && role.needs?.length) {
      ctx.addIssue({
        code: 'custom',
        message: 'needs applies only to chat roles',
        path: ['needs'],
      });
    }
  });

/**
 * Model roles the App backend calls through `@hatch/app/ai`. The App names a
 * role; the owner picks which configured model serves it.
 */
export const aiConfigSchema = z
  .object({
    roles: z.array(aiRoleSchema).min(1).max(AI_ROLES_MAX_COUNT),
  })
  .strict()
  .superRefine((config, ctx) => {
    const seen = new Set<string>();
    config.roles.forEach((role, index) => {
      if (seen.has(role.name)) {
        ctx.addIssue({
          code: 'custom',
          message: 'duplicate AI role name',
          path: ['roles', index, 'name'],
        });
      }
      seen.add(role.name);
    });
  });

/** External doc identifier, used in CLI arguments and artifact filenames. */
export const APP_DOC_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** Most external docs one App may publish. */
export const APP_DOCS_MAX_COUNT = 20;

/**
 * External docs live under the fixed `docs/` source tree and are Markdown.
 * Each one is declared explicitly so internal notes in that tree are never
 * published by accident.
 */
const docPath = sourceRelativePath.refine(
  (p) =>
    /^docs(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)+$/.test(p) && p.endsWith('.md'),
  {
    message:
      'doc path must be a .md file under "docs/" using "/" separators (segments may not start with ".")',
  },
);

/**
 * A Markdown document the App publishes for its external callers, such as
 * the request format of its webhook or the contract of its RPC service.
 */
export const appDocSchema = z
  .object({
    id: z
      .string()
      .regex(
        APP_DOC_ID_RE,
        'doc id must be 1-64 lowercase letters, digits or "-", starting with a letter or digit',
      ),
    title: singleLineNonEmpty
      .refine((title) => title.trim().length > 0, {
        message: 'doc title must not be blank',
      })
      .refine((title) => title.length <= 120, {
        message: 'doc title must be at most 120 characters',
      }),
    description: z.string().max(500).optional(),
    path: docPath,
  })
  .strict();

export type AppDoc = z.infer<typeof appDocSchema>;

const appDocsSchema = z
  .array(appDocSchema)
  .max(APP_DOCS_MAX_COUNT)
  .default([])
  .superRefine((docs, ctx) => {
    const ids = new Set<string>();
    const paths = new Set<string>();
    for (const [index, doc] of docs.entries()) {
      if (ids.has(doc.id)) {
        ctx.addIssue({
          code: 'custom',
          message: 'duplicate doc id',
          path: [index, 'id'],
        });
      }
      ids.add(doc.id);
      if (paths.has(doc.path)) {
        ctx.addIssue({
          code: 'custom',
          message: 'duplicate doc path',
          path: [index, 'path'],
        });
      }
      paths.add(doc.path);
    }
  });

/** Backend listener ownership; an omitted value retains self-listening Deno. */
export const backendRuntimeSchema = z.enum(['deno-run', 'deno-serve']);
export type BackendRuntime = z.infer<typeof backendRuntimeSchema>;

/**
 * Top-level fields are strict for both `manifest.ts` and `manifest.json`.
 * Retired fields stay declared as `z.unknown().optional()` so historical
 * source remains parseable; the platform ignores their values.
 */
export const sourceManifestSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .regex(
        APP_ID_RE,
        'id must be lowercase letters, digits, and hyphens (a ULID or kebab slug)',
      ),
    name: z
      .string()
      .min(1)
      .refine(isAppNameWithinMaxLength, {
        message: `name must be at most ${APP_NAME_MAX_LENGTH} characters`,
      }),
    description: z.string().default(''),
    /** Removed; retained only so legacy manifests remain parseable. */
    version: z.unknown().optional(),
    compatibilityVersion: z.number().int().min(1).optional(),
    capabilities: capabilitiesSchema,
    backendMode: z.enum(['serverless', 'long-running']).default('serverless'),
    rpc: z
      .object({ proto: protoEntryPath, service: z.string().min(1) })
      .optional(),
    backend: z
      .object({
        entry: backendEntryPath,
        runtime: backendRuntimeSchema.optional(),
        /** Unified Deno network permission for the deployed backend. */
        network: networkPolicySchema.optional(),
        extraPermissions: extraPermissionsSchema.optional(),
      })
      .strict()
      .optional(),
    app: z
      .object({
        entry: sourceRelativePath,
        /**
         * Frontend runtime: `web` (a React bundle served as a page, the
         * default) or `native` (NSH TSX run by the platform's player and the
         * native shells).
         */
        runtime: appFrontendRuntimeSchema.optional(),
        html: sourceRelativePath.optional(),
        /** Discoverability metadata only; the platform does not register routes. */
        routes: appRoutesSchema,
        /** Native capabilities a `native` frontend asks for. */
        native: appNativeCapabilitiesSchema.optional(),
        /** What the App offers in Siri, Shortcuts and behind the icon. */
        actions: appActionsSchema.optional(),
      })
      .optional(),
    widgets: z.array(widgetSchema).default([]),
    /** Removed; retained only so legacy manifests remain parseable. */
    userscripts: z.unknown().optional(),
    cron: z.array(cronJobSchema).default([]),
    /** Inbound webhook auth mode (see webhookConfigSchema); defaults to platform. */
    webhook: webhookConfigSchema.optional(),
    /** Keyboard chords the App's page and widgets handle instead of the platform. */
    keyboard: keyboardConfigSchema.optional(),
    /**
     * Removed with Workflows. An empty list (the old default, still present in
     * materialized source JSON) is accepted and ignored; a declared call gets
     * the actionable error below instead of a generic unknown-key error.
     */
    workflows: z.unknown().optional(),
    /** Notification kinds and destination declaration (notifications capability). */
    notifications: notificationsConfigSchema.optional(),
    /** Runnable backend RPC methods (tasks capability). */
    tasks: tasksConfigSchema.optional(),
    /** AI model roles the backend calls (ai capability). */
    ai: aiConfigSchema.optional(),
    /**
     * Markdown docs for external callers of this App's webhook or RPC API.
     * Declare them only when the App is meant to be called by other services.
     */
    docs: appDocsSchema,
    /**
     * Other Apps' RPC methods, Data Tables, tasks and webhook paths this
     * App's backend may reach through the platform relay.
     */
    appAccess: appAccessSchema.optional(),
  })
  .strict()
  .superRefine((manifest, ctx) => {
    if (manifest.appAccess && manifest.appAccess.length > 0) {
      if (!manifest.capabilities.backend || !manifest.backend) {
        ctx.addIssue({
          code: 'custom',
          message:
            'appAccess requires capabilities.backend and backend.entry: only the backend reaches other Apps',
          path: ['appAccess'],
        });
      }
      manifest.appAccess.forEach((grant, index) => {
        if (grant.app === manifest.id) {
          ctx.addIssue({
            code: 'custom',
            message:
              "appAccess must name another App; call this App's own code directly",
            path: ['appAccess', index, 'app'],
          });
        }
      });
    }
    if (manifest.app?.runtime === 'native' && manifest.app.html !== undefined) {
      ctx.addIssue({
        code: 'custom',
        message:
          'app.html applies only to the web runtime; a native App has no HTML page',
        path: ['app', 'html'],
      });
    }
    if (
      manifest.app?.native !== undefined &&
      manifest.app.native.length > 0 &&
      manifest.app.runtime !== 'native'
    ) {
      ctx.addIssue({
        code: 'custom',
        message:
          'app.native applies only to the native runtime; set app.runtime to "native"',
        path: ['app', 'native'],
      });
    }
    if (
      Object.keys(manifest.app?.actions ?? {}).length > 0 &&
      !manifest.app?.native?.some((entry) => entry.id === 'actions')
    ) {
      ctx.addIssue({
        code: 'custom',
        message:
          'app.actions needs the native capability "actions"; add \'actions\' to app.native',
        path: ['app', 'actions'],
      });
    }
    if (
      manifest.workflows !== undefined &&
      !(Array.isArray(manifest.workflows) && manifest.workflows.length === 0)
    ) {
      ctx.addIssue({
        code: 'custom',
        message:
          'workflows is no longer supported: Workflows were removed from ' +
          'the platform. Delete the workflows field and move runnable ' +
          'backend work into App tasks (capabilities.tasks and ' +
          'tasks.definitions).',
        path: ['workflows'],
      });
    }
    if (
      manifest.capabilities.storage &&
      (!manifest.capabilities.backend || !manifest.backend)
    ) {
      ctx.addIssue({
        code: 'custom',
        message:
          'capabilities.storage requires capabilities.backend and backend.entry',
        path: ['capabilities', 'storage'],
      });
    }

    if (manifest.capabilities.frontend && !manifest.app) {
      ctx.addIssue({
        code: 'custom',
        message: 'capabilities.frontend is true but app.entry is not declared',
        path: ['app'],
      });
    }
    if (manifest.capabilities.backend && !manifest.backend) {
      ctx.addIssue({
        code: 'custom',
        message:
          'capabilities.backend is true but backend.entry is not declared',
        path: ['backend'],
      });
    }
    if (manifest.rpc && (!manifest.capabilities.backend || !manifest.backend)) {
      ctx.addIssue({
        code: 'custom',
        message:
          'rpc requires capabilities.backend to be true and backend.entry to be declared',
        path: ['rpc'],
      });
    }
    if (
      manifest.capabilities.notifications !== Boolean(manifest.notifications)
    ) {
      ctx.addIssue({
        code: 'custom',
        message: manifest.notifications
          ? 'notifications is declared but capabilities.notifications is false'
          : 'capabilities.notifications is true but notifications is not declared',
        path: ['notifications'],
      });
    }
    if (
      manifest.capabilities.notifications &&
      (!manifest.capabilities.backend || !manifest.backend)
    ) {
      ctx.addIssue({
        code: 'custom',
        message:
          'capabilities.notifications requires capabilities.backend and backend.entry',
        path: ['capabilities', 'notifications'],
      });
    }
    if (manifest.capabilities.ai !== Boolean(manifest.ai)) {
      ctx.addIssue({
        code: 'custom',
        message: manifest.ai
          ? 'ai is declared but capabilities.ai is false'
          : 'capabilities.ai is true but ai is not declared',
        path: ['ai'],
      });
    }
    if (
      manifest.capabilities.ai &&
      (!manifest.capabilities.backend || !manifest.backend)
    ) {
      ctx.addIssue({
        code: 'custom',
        message:
          'capabilities.ai requires capabilities.backend and backend.entry',
        path: ['capabilities', 'ai'],
      });
    }
    if (manifest.capabilities.tasks !== Boolean(manifest.tasks)) {
      ctx.addIssue({
        code: 'custom',
        message: manifest.tasks
          ? 'tasks is declared but capabilities.tasks is false'
          : 'capabilities.tasks is true but tasks is not declared',
        path: ['tasks'],
      });
    }
    if (
      manifest.capabilities.tasks &&
      (!manifest.capabilities.backend || !manifest.backend || !manifest.rpc)
    ) {
      ctx.addIssue({
        code: 'custom',
        message:
          'capabilities.tasks requires capabilities.backend, backend.entry and rpc',
        path: ['capabilities', 'tasks'],
      });
    }
    if (
      manifest.capabilities.tasks &&
      manifest.backendMode === 'long-running'
    ) {
      ctx.addIssue({
        code: 'custom',
        message:
          'tasks require backendMode "serverless": every task run boots its own backend instance, which would duplicate the background work of a long-running backend',
        path: ['backendMode'],
      });
    }
    if (
      manifest.keyboard &&
      manifest.keyboard.reserve.length > 0 &&
      !manifest.capabilities.frontend &&
      !manifest.capabilities.widgets
    ) {
      ctx.addIssue({
        code: 'custom',
        message:
          'keyboard.reserve requires capabilities.frontend or capabilities.widgets: only an App page or widget receives key presses',
        path: ['keyboard', 'reserve'],
      });
    }
    manifest.widgets.forEach((widget, index) => {
      if (widget.runtime !== 'native') return;
      const path = ['widgets', index, 'runtime'];
      if (manifest.app?.runtime !== 'native') {
        ctx.addIssue({
          code: 'custom',
          message:
            `widget "${widget.id}" has runtime "native", but app.runtime is not "native": ` +
            'a native widget renders from the App\'s native package. Set app.runtime to "native", ' +
            `or give widget "${widget.id}" runtime "web"`,
          path,
        });
        return;
      }
      if (!manifest.capabilities.frontend) {
        ctx.addIssue({
          code: 'custom',
          message:
            `widget "${widget.id}" has runtime "native", which needs capabilities.frontend: ` +
            "a native widget is built into the App's native frontend",
          path,
        });
      }
      const entry = canonicalEntry(widget.entry);
      if (
        !entry ||
        !/^app\/.+\.tsx?$/.test(entry) ||
        entry === canonicalEntry(manifest.app.entry) ||
        entry === NATIVE_GENERATED_ENTRY ||
        entry === NATIVE_GENERATED_WIDGETS
      ) {
        ctx.addIssue({
          code: 'custom',
          message:
            `native widget "${widget.id}" entry must be a .tsx or .ts file under app/ ` +
            '(for example app/widgets/counter.tsx) that default-exports the widget, ' +
            'other than the App entry, written with "/" and without ".." segments',
          path: ['widgets', index, 'entry'],
        });
      }
    });
    if (manifest.capabilities.widgets && manifest.widgets.length === 0) {
      ctx.addIssue({
        code: 'custom',
        message: 'capabilities.widgets is true but no widgets are declared',
        path: ['widgets'],
      });
    }
  });

/**
 * An App-root relative source path with its `.` and empty segments dropped
 * (`app/./main.tsx` and `app//main.tsx` are `app/main.tsx`), so two
 * spellings of one file compare equal. Null for a path the generated widget
 * registry cannot import: one with a backslash or a `..` segment.
 */
function canonicalEntry(entry: string): string | null {
  const segments = entry.split('/');
  if (entry.includes('\\') || segments.includes('..')) return null;
  return segments
    .filter((segment) => segment !== '' && segment !== '.')
    .join('/');
}

export type SourceManifest = z.infer<typeof sourceManifestSchema>;
export type AppCapabilitiesShape = z.infer<typeof capabilitiesSchema>;
/** Platform-side inbound-webhook auth mode (see webhookConfigSchema). */
export type WebhookAuth = z.infer<typeof webhookConfigSchema>['auth'];
export type NotificationsConfig = z.infer<typeof notificationsConfigSchema>;
export type AiConfig = z.infer<typeof aiConfigSchema>;
export type AiRole = z.infer<typeof aiRoleSchema>;
export type { AppAccessGrant, AppAccessRequest } from './app-access.js';
export {
  appAccessAllows,
  findAppAccessGrant,
  isCanonicalWebhookPath,
} from './app-access.js';
