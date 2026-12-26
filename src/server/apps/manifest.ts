/** Shared source contract and platform deployment normalization. */
import { type NetworkPolicy } from '~/network-policy';
import {
  sourceManifestSchema,
  type SourceManifest,
  type AppAccessGrant,
  type AppCapabilitiesShape,
  type AppRoute,
  type CronJob,
  type WebhookAuth,
  type BackendRuntime,
  type NotificationsConfig,
  type AiConfig,
} from '../../../packages/hatch-manifest/src/app-schema.js';
import {
  listAppActions,
  type AppAction,
} from '../../../packages/hatch-manifest/src/app-actions.js';
import type { NativeCapabilityEntry } from '../../../packages/hatch-manifest/src/native-capabilities.js';
import type { JsonObject } from '~/db/schema';
import {
  AppManifestValidationError,
  manifestIssuesFromZod,
} from './manifest-validation';
export * from '../../../packages/hatch-manifest/src/app-schema.js';

/** A grid footprint in dashboard column/row units. */
export type GridSize = { w: number; h: number };

export type NormalizedWidget = {
  id: string;
  name: string;
  /** ESM module URL exposing `mount(element, context)`. */
  url: string;
  defaultSize: GridSize;
  /**
   * Discrete footprints the widget supports, de-duplicated in author order.
   * Empty means free-form resizing; non-empty makes the dashboard snap resizes
   * to the nearest entry. `defaultSize` is always one of these when non-empty.
   */
  supportedSizes: GridSize[];
  /**
   * `native`: rendered from the App's native package by the App's player
   * page (`/app/<slug>/embed/?surface=widget:<id>`); `url` serves no script
   * for it. Absent means `web`, as in every deployment made before native
   * widgets existed.
   */
  runtime?: 'native';
};

/** How a deployed widget runs: deployments record only `native`. */
export function widgetRuntime(widget: { runtime?: string }): 'web' | 'native' {
  return widget.runtime === 'native' ? 'native' : 'web';
}

/**
 * Nearest declared size to a target footprint, by Euclidean distance in grid
 * units (first entry wins ties). Returns `undefined` only for an empty list, so
 * callers can fall back to free-form behavior. Shared by manifest normalization
 * (to keep `defaultSize` valid) and the dashboard grid (to snap on resize).
 */
export function snapToSupportedSize<T extends GridSize>(
  sizes: readonly T[],
  target: GridSize,
): T | undefined {
  let best: T | undefined;
  let bestScore = Infinity;
  for (const size of sizes) {
    const dw = size.w - target.w;
    const dh = size.h - target.h;
    const score = dw * dw + dh * dh;
    if (score < bestScore) {
      bestScore = score;
      best = size;
    }
  }
  return best;
}

/** A single RPC method parsed from the app's compiled proto descriptor. */
export type RpcMethodApi = {
  name: string;
  /** Fully-qualified input message type (leading dot stripped). */
  inputType: string;
  /** Fully-qualified output message type (leading dot stripped). */
  outputType: string;
  clientStreaming: boolean;
  serverStreaming: boolean;
  /** Markdown from the method's proto comment. */
  description?: string;
  /** `option deprecated = true`. */
  deprecated?: true;
  /** `option idempotency_level`; absent when unset. */
  idempotency?: RpcIdempotency;
};

/**
 * `NO_SIDE_EFFECTS` and `IDEMPOTENT` from protobuf's `idempotency_level`
 * method option: whether a caller may retry the method after a timeout.
 */
export type RpcIdempotency = 'no_side_effects' | 'idempotent';

/** A service (and its methods) defined in the app's proto. */
export type RpcServiceApi = {
  /** Fully-qualified service name, e.g. `app.v1.CounterService`. */
  name: string;
  /** Markdown from the service's proto comment. */
  description?: string;
  methods: RpcMethodApi[];
};

/** One field of a documented message, in protobuf JSON terms. */
export type ApiField = {
  /** Proto field name. */
  name: string;
  /** Name in the JSON request/response body. */
  jsonName: string;
  /** What `type` names: a scalar, an enum or a message. */
  kind: 'scalar' | 'enum' | 'message';
  /**
   * Scalar name (`string`, `int64`, ...) or fully-qualified enum/message
   * name. For a map field this is the value type.
   */
  type: string;
  /** `optional` is proto3 explicit presence. */
  label: 'single' | 'optional' | 'repeated' | 'map';
  /** Scalar key type of a map field. */
  mapKey?: string;
  /** Oneof group the field belongs to. */
  oneof?: string;
  description?: string;
  deprecated?: true;
};

/** A message used by the App's RPC methods. */
export type ApiMessage = {
  /** Fully-qualified name. */
  name: string;
  description?: string;
  deprecated?: true;
  fields: ApiField[];
};

/** An enum used by the App's RPC methods. */
export type ApiEnum = {
  /** Fully-qualified name. */
  name: string;
  description?: string;
  deprecated?: true;
  values: {
    name: string;
    number: number;
    description?: string;
    deprecated?: true;
  }[];
};

/**
 * The App messages and enums reachable from its services' methods.
 * Well-known types (`google.protobuf.*`) are referenced by name only.
 */
export type ApiTypes = {
  messages: ApiMessage[];
  enums: ApiEnum[];
};

/** A raw proto source file uploaded to the platform on deploy. */
export type ProtoFile = {
  /** Source-relative path, e.g. `proto/service.proto`. */
  path: string;
  content: string;
};

/**
 * The app's declared API, captured at deploy time from its proto: every service
 * + method (so the platform knows what the app exposes) and the raw proto
 * sources (uploaded for reference / future regeneration). Populated by the build
 * after `buf generate`; absent for apps without an RPC service.
 */
export type AppApi = {
  services: RpcServiceApi[];
  /**
   * Types the methods use, with their proto comments. Absent on deployments
   * built before the API reference existed; their comments survive only in
   * `protoFiles`.
   */
  types?: ApiTypes;
  protoFiles: ProtoFile[];
};

/**
 * An external doc published with a deployment. The Markdown body is stored in
 * the deployment artifact at `appDocArtifactPath(id)`; the manifest keeps only
 * this index so manifest reads never carry document bodies.
 */
export type PublishedAppDoc = {
  id: string;
  title: string;
  description?: string;
  /** Source-relative path, e.g. `docs/webhook.md`. */
  path: string;
  /** UTF-8 byte length of the body. */
  bytes: number;
  /** Lowercase hex SHA-256 of the body. */
  sha256: string;
};

/** Artifact-relative directory holding published external docs. */
export const APP_DOCS_ARTIFACT_DIR = 'published-docs';

/** Artifact-relative path of one published doc body. */
export function appDocArtifactPath(docId: string): string {
  return `${APP_DOCS_ARTIFACT_DIR}/${docId}.md`;
}

/** JSON Schema of a task's input, generated from its RPC request message. */
export type TaskInputSchema = JsonObject;

/** A schedule that starts a task with a fixed, validated input. */
export type NormalizedTaskCronJob = {
  name: string;
  schedule: string;
  input: JsonObject;
};

/** A deployed task: its method, triggers and generated input schema. */
export type NormalizedTask = {
  name: string;
  method: string;
  title?: string;
  description?: string;
  /** Own cap on simultaneous runs; absent means only the App cap applies. */
  concurrency?: number;
  cron: NormalizedTaskCronJob[];
  webhook: boolean;
  /** Filled by the build from the compiled proto descriptor. */
  inputSchema: TaskInputSchema;
  /** Fully-qualified request message type, for diagnostics. */
  inputType: string;
};

export type NormalizedTasks = {
  concurrency: number;
  definitions: NormalizedTask[];
};

export type NormalizedManifest = {
  id: string;
  name: string;
  description: string;
  capabilities: AppCapabilitiesShape;
  backendMode: 'serverless' | 'long-running';
  /** Backend artifact entry the platform runs, when a backend is present. */
  backend?: {
    entry: string;
    /** Absent on historical deployments, which use deno run. */
    runtime?: BackendRuntime;
    /** Absent on legacy source artifacts; set by the bundle build path. */
    format?: 'bundle-v1';
    /** Absent when no policy was declared, which runs unrestricted. */
    network?: NetworkPolicy;
    extraPermissions?: string[];
  };
  /**
   * Full-App URL and discoverable routes, when present. Stored deployment
   * manifests use the stable id-based asset URL; projected read models expose
   * the canonical user-facing `/app/<slug>` URL.
   */
  app?: {
    url: string;
    /** Optional only for normalized manifests persisted before route metadata. */
    routes?: AppRoute[];
    /** Present only for `native` frontends; absent means `web`. */
    runtime?: 'native';
    /** The pinned NSH version a `native` frontend was built with. */
    nshVersion?: string;
    /**
     * Native capabilities a `native` frontend declares (`app.native`).
     * Absent when it declares none and on historical deployments.
     */
    native?: NativeCapabilityEntry[];
    /** The App's actions (`app.actions`), in the author's order. */
    actions?: AppAction[];
  };
  widgets: NormalizedWidget[];
  /** Connect RPC base URL + fully-qualified service name, when a backend is present. */
  rpc?: { url: string; service: string };
  /** Scheduled jobs the platform triggers against the backend. */
  cron: CronJob[];
  /**
   * Inbound webhook URL + platform-side auth mode, when the webhook capability
   * is enabled. `platform` = secret-verified + HMAC-signed forward; `none` =
   * unauthenticated passthrough (app self-secures). See webhookConfigSchema.
   */
  webhook?: { url: string; auth: WebhookAuth };
  /** Runnable backend RPC methods, when the tasks capability is enabled. */
  tasks?: NormalizedTasks;
  /**
   * Canonical chords (`mod+shift+k`) the App's page and widgets handle instead
   * of the platform. Absent when none are reserved and on historical
   * deployments, where every platform shortcut stays active.
   */
  keyboard?: { reserve: string[] };
  /** KV REST base URL, when the kv capability is enabled. */
  kv?: { url: string };
  /** Managed Data Table REST/SSE base URL. */
  dataTable?: { url: string };
  /**
   * Declared notification kinds plus the push URL the backend posts to, and
   * whether the App accepts routed notifications on `/__notification`. Absent
   * on historical deployments, which neither push nor accept notifications.
   */
  notifications?: {
    url: string;
    kinds: NotificationsConfig['kinds'];
    destination?: NotificationsConfig['destination'];
  };
  /**
   * Declared AI model roles plus the base URL the backend calls, when the ai
   * capability is enabled. Absent on historical deployments.
   */
  ai?: { url: string; roles: AiConfig['roles'] };
  /**
   * The app's declared RPC API, captured from its proto at build time. Absent
   * for apps without an RPC service. Lets the platform (and the manage UI) know
   * exactly which services + methods an app exposes.
   */
  api?: AppApi;
  /**
   * External docs published with this deployment, in manifest order. Set by
   * the build; absent on deployments without docs and on historical ones.
   */
  docs?: PublishedAppDoc[];
  /**
   * What this App's backend may reach in other Apps through the platform
   * relay. Absent when nothing is granted and on historical deployments.
   */
  appAccess?: AppAccessGrant[];
};

/** Root path the platform serves an app's runtime APIs and assets under. */
export function appBasePath(id: string): string {
  return `/api/app/${id}`;
}

/** Stable id-based asset URL persisted in deployment manifests. */
export function appAssetUrl(id: string): string {
  return `${appBasePath(id)}/app/`;
}

/**
 * Project every app-owned URL from authoritative app identity at read time.
 * Deployment manifests are immutable, may contain legacy `/api/apps/...`
 * values, and are keyed by id while slugs may change without a rebuild. Every
 * outward-facing manifest view therefore derives fresh canonical URLs rather
 * than trusting or rewriting the stored JSONB artifact.
 */
export function projectAppManifestUrls(
  manifest: NormalizedManifest,
  appId: string,
  slug: string,
): NormalizedManifest {
  return {
    ...manifest,
    ...(manifest.app
      ? {
          app: {
            ...manifest.app,
            url: `/app/${slug}`,
          },
        }
      : {}),
    ...(manifest.widgets
      ? {
          widgets: manifest.widgets.map((widget) => ({
            ...widget,
            url: widgetUrl(appId, widget.id),
          })),
        }
      : {}),
    ...(manifest.rpc ? { rpc: { ...manifest.rpc, url: rpcUrl(appId) } } : {}),
    ...(manifest.kv ? { kv: { url: kvUrl(appId) } } : {}),
    ...(manifest.dataTable ? { dataTable: { url: dataTableUrl(appId) } } : {}),
    ...(manifest.notifications
      ? {
          notifications: {
            ...manifest.notifications,
            url: notificationsUrl(appId),
          },
        }
      : {}),
    ...(manifest.ai ? { ai: { ...manifest.ai, url: aiUrl(appId) } } : {}),
    ...(manifest.capabilities?.webhook || manifest.webhook
      ? {
          webhook: {
            url: webhookUrl(appId),
            auth: manifest.webhook?.auth ?? 'platform',
          },
        }
      : {}),
  };
}

export function widgetUrl(id: string, widgetId: string): string {
  return `${appBasePath(id)}/widget/${widgetId}`;
}

export function rpcUrl(id: string): string {
  return `${appBasePath(id)}/rpc`;
}

/** Per-app KV REST base. The backend calls it with an HMAC signature. */
export function kvUrl(id: string): string {
  return `${appBasePath(id)}/kv`;
}

/** Managed Data Table API base used by browsers and app backends. */
export function dataTableUrl(id: string): string {
  return `${appBasePath(id)}/data`;
}

/** Per-app notification push endpoint, called by the backend with HMAC. */
export function notificationsUrl(id: string): string {
  return `${appBasePath(id)}/notifications`;
}

/** Per-app AI endpoint base, called by the backend with HMAC. */
export function aiUrl(id: string): string {
  return `${appBasePath(id)}/ai`;
}

/**
 * Per-app glance endpoint base (widgets, Live Activities and the menu bar
 * item), called by the backend with HMAC.
 */
export function glanceUrl(id: string): string {
  return `${appBasePath(id)}/glance`;
}

/** Public inbound webhook URL (token appended at call time as `?secret=`). */
export function webhookUrl(id: string): string {
  return `${appBasePath(id)}/hook`;
}

/** Public URL that starts a run of one task (webhook trigger). */
export function taskRunUrl(id: string, taskName: string): string {
  return `${appBasePath(id)}/tasks/${taskName}/run`;
}

/** Signed endpoint an App backend calls to enqueue one of its own tasks. */
export function taskEnqueueUrl(id: string): string {
  return `${appBasePath(id)}/tasks/enqueue`;
}

/** Base of the relay an App backend uses to reach other Apps. */
export function appAccessUrl(id: string): string {
  return `${appBasePath(id)}/access`;
}

/** Parse + validate raw manifest JSON authored by the Agent. */
export function parseSourceManifest(raw: unknown): SourceManifest {
  const parsed = sourceManifestSchema.safeParse(raw);
  if (!parsed.success)
    throw new AppManifestValidationError(manifestIssuesFromZod(parsed.error));
  return parsed.data;
}

/** Resolve a source widget into its deploy-time shape (URL + sized footprints). */
function normalizeWidget(
  appId: string,
  widget: SourceManifest['widgets'][number],
): NormalizedWidget {
  const seen = new Set<string>();
  const supportedSizes: GridSize[] = [];
  for (const size of widget.supportedSizes) {
    const key = `${size.w}x${size.h}`;
    if (seen.has(key)) continue;
    seen.add(key);
    supportedSizes.push({ w: size.w, h: size.h });
  }
  // Keep the opening size inside the supported set so a freshly placed widget
  // never starts at a footprint its own resize rules would immediately snap away.
  let defaultSize: GridSize = {
    w: widget.defaultSize.w,
    h: widget.defaultSize.h,
  };
  if (
    supportedSizes.length > 0 &&
    !seen.has(`${defaultSize.w}x${defaultSize.h}`)
  ) {
    defaultSize =
      snapToSupportedSize(supportedSizes, defaultSize) ?? defaultSize;
  }
  return {
    id: widget.id,
    name: widget.name,
    url: widgetUrl(appId, widget.id),
    defaultSize,
    supportedSizes,
    ...(widget.runtime === 'native' ? { runtime: 'native' as const } : {}),
  };
}

/** What a deployment may do but its author hardly meant: the platform says
 * it in the deployment's log and goes on. */
export function manifestWarnings({ app }: NormalizedManifest): string[] {
  return app?.native?.some(({ id }) => id === 'actions') && !app.actions
    ? [
        'the App declares the native capability "actions", but app.actions ' +
          'declares no action, so there is nothing to offer.',
      ]
    : [];
}

/** Produce the deploy-time manifest with concrete platform URLs. */
export function normalizeManifest(src: SourceManifest): NormalizedManifest {
  const out: NormalizedManifest = {
    id: src.id,
    name: src.name,
    description: src.description,
    capabilities: src.capabilities,
    backendMode: src.backendMode,
    widgets: src.capabilities.widgets
      ? src.widgets.map((w) => normalizeWidget(src.id, w))
      : [],
    cron: src.capabilities.cron ? src.cron : [],
  };
  if (src.capabilities.backend && src.backend) {
    out.backend = {
      entry: src.backend.entry,
      ...(src.backend.runtime === undefined
        ? {}
        : { runtime: src.backend.runtime }),
      ...(src.backend.extraPermissions === undefined
        ? {}
        : { extraPermissions: src.backend.extraPermissions }),
      ...(src.backend.network === undefined
        ? {}
        : { network: src.backend.network }),
    };
  }
  if (src.capabilities.frontend && src.app) {
    out.app = {
      url: appAssetUrl(src.id),
      routes: src.app.routes,
      ...(src.app.runtime === 'native' ? { runtime: 'native' as const } : {}),
      ...(src.app.runtime === 'native' && src.app.native?.length
        ? { native: src.app.native }
        : {}),
      ...(src.app.actions && Object.keys(src.app.actions).length > 0
        ? { actions: listAppActions(src.app.actions) }
        : {}),
    };
  }
  if (
    (src.capabilities.frontend || src.capabilities.widgets) &&
    src.keyboard &&
    src.keyboard.reserve.length > 0
  ) {
    out.keyboard = { reserve: src.keyboard.reserve };
  }
  if (src.capabilities.backend && src.rpc) {
    out.rpc = { url: rpcUrl(src.id), service: src.rpc.service };
  }
  if (src.capabilities.webhook) {
    out.webhook = {
      url: webhookUrl(src.id),
      auth: src.webhook?.auth ?? 'platform',
    };
  }
  // KV is reachable only from the app's own backend over the HMAC-signed route
  // (a signing secret is minted only for backend apps), so like rpc it's
  // meaningful only when a backend is actually staged. Without this
  // gate a backendless app would advertise a KV URL that always 404s.
  if (src.capabilities.kv && src.capabilities.backend && src.backend) {
    out.kv = { url: kvUrl(src.id) };
  }
  if (src.capabilities.dataTable) {
    out.dataTable = { url: dataTableUrl(src.id) };
  }
  // Pushing and receiving both run in the backend (HMAC with the signing
  // secret), so the declaration is meaningful only when a backend is staged.
  if (
    src.capabilities.notifications &&
    src.capabilities.backend &&
    src.backend &&
    src.notifications
  ) {
    out.notifications = {
      url: notificationsUrl(src.id),
      kinds: src.notifications.kinds,
      ...(src.notifications.destination
        ? { destination: src.notifications.destination }
        : {}),
    };
  }
  // AI calls are signed with the backend's signing secret, so roles are
  // meaningful only when a backend is staged.
  if (
    src.capabilities.ai &&
    src.capabilities.backend &&
    src.backend &&
    src.ai
  ) {
    out.ai = {
      url: aiUrl(src.id),
      roles: src.ai.roles.map((role) => ({
        name: role.name,
        kind: role.kind,
        description: role.description,
        ...(role.needs?.length ? { needs: role.needs } : {}),
      })),
    };
  }
  // Tasks run the backend's own RPC methods, so they need a staged backend
  // and an RPC service. The build fills each input schema from the proto.
  if (
    src.capabilities.tasks &&
    src.capabilities.backend &&
    src.backend &&
    src.rpc &&
    src.tasks
  ) {
    out.tasks = {
      concurrency: src.tasks.concurrency,
      definitions: src.tasks.definitions.map((task) => ({
        name: task.name,
        method: task.method,
        ...(task.title === undefined ? {} : { title: task.title }),
        ...(task.description === undefined
          ? {}
          : { description: task.description }),
        ...(task.concurrency === undefined
          ? {}
          : { concurrency: task.concurrency }),
        cron: task.cron.map((job) => ({
          name: job.name,
          schedule: job.schedule,
          input: job.input as JsonObject,
        })),
        webhook: task.webhook,
        inputSchema: {},
        inputType: '',
      })),
    };
  }
  // Only the backend holds the signing secret the relay authenticates.
  if (
    src.capabilities.backend &&
    src.backend &&
    src.appAccess &&
    src.appAccess.length > 0
  ) {
    out.appAccess = src.appAccess;
  }
  return out;
}

/**
 * Chords the live deployment reserves for the App itself. Historical
 * deployments recorded none, so every platform shortcut stays active there.
 */
export function reservedShortcuts(
  manifest: Pick<NormalizedManifest, 'keyboard'> | null | undefined,
): string[] {
  return manifest?.keyboard?.reserve ?? [];
}
