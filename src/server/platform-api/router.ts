import { listPage } from '~server/list-page';
import {
  type AppTaskRunListItem,
  MAX_TASK_INPUT_BYTES,
  cancelTaskRun,
  getTaskRun,
  listAllTaskRuns,
  listAppTasks,
  listTaskRuns,
  appWebhookSecret,
  rotateAppWebhookSecret,
  startTaskRun,
} from '~server/apps/tasks/service';
import { runMessage, runSummaryMessage, tasksMessage } from './app-tasks';
import {
  appAiCallMessage,
  appAiDefaultsMessage,
  appAiMessage,
  appAiTotalMessage,
} from './app-ai';
import {
  getAppAiDefaults,
  getAppAiSettings,
  listAppAiUsage,
  setAppAiDefaults,
  setAppAiRoleModel,
  summarizeAppAiUsage,
} from '~server/apps/ai/settings';
import { monthStart } from '~server/apps/ai/usage';
import { fromJson, toJson, type JsonValue } from '@bufbuild/protobuf';
import { ValueSchema } from '@bufbuild/protobuf/wkt';
import { EmptyFilter } from 'drizzle-orm/relations';
import { AgentService } from '../../../packages/hatch-platform-api/gen/hatch/platform/v1/agent_pb';
import { getAgentModelCatalog } from '~server/agent-model-catalog';
import { createHandoff } from '~server/handoffs';
import { updateDashboardAutoRefresh } from '~server/dashboard-settings';
import {
  insertAgentSession,
  decodeSessionCursor,
  listSessionPage,
  loadSessionDetail,
} from '~server/agent-session-store';
import {
  deleteAgentSession,
  renameAgentSession,
} from '~server/agent-session-actions';
import { sessionOriginError } from '~server/session-http-auth';
import { getAgentRunnerStatusSnapshot } from '~server/agent-runner/status';
import {
  homepageState,
  listHomepageApps,
  saveHomepage,
} from '~server/homepage-store';
import { sdkPayload } from './sdk';
import {
  ConnectError,
  type HandlerContext,
  type ConnectRouter,
} from '@connectrpc/connect';
import { registerAccountApi } from './account';
import { actingUserId, preferenceUserId } from './acting-user';
import { publicApiContext } from './context';
import { homepageMessage, homepageTarget } from './homepage';
import { registerNotificationApi } from './notifications';
import { AppService } from '../../../packages/hatch-platform-api/gen/hatch/platform/v1/app_pb';
import { AuthService } from '../../../packages/hatch-platform-api/gen/hatch/platform/v1/auth_pb';
import { SdkService } from '../../../packages/hatch-platform-api/gen/hatch/platform/v1/sdk_pb';
import { publicApiError, publicError } from './errors';
import { AppError } from '~server/errors';
import { db } from '~/db';
import { builderConfigured, builderStatus } from '~server/apps/builders';
import { NSH_VERSION } from '~server/apps/native/nsh-toolchain';
import { registerAppDeploymentApi } from './app-deployments';
import { registerAppPackageApi } from './app-packages';
import { getPlatformUiPackage } from './platform-ui-package';
import { registerAppNativeGrantApi } from './app-native-grants';
import { registerAppGlanceApi } from './app-glance';
import { appIdForSlug } from '~server/apps/access';
import {
  deleteApp,
  renameAppSlug,
  rollbackAppToVersion,
  setAppArchived,
} from '~server/apps/manage';
import {
  type AppBackendView,
  getAppBackend,
  listAppBackendsPage,
  restartBackendForApp,
  startBackendForApp,
  stopBackendForApp,
} from '~server/apps/backends';
import { createApp } from '~server/apps/scaffold';
import { createTestApp, setTestAppLifetime } from '~server/apps/test-apps';
import { createPreviewLink, type PreviewPlatform } from '~server/apps/viewer';
import { authenticatePublicApi } from './auth';
import { listAppsForAgent, getAppDetailForAgent } from '~server/apps/inspect';
import { listAppDocs, readAppDoc } from '~server/apps/docs';
import { rpcReference } from '~server/apps/rpc-reference';
import type { PublishedAppDoc } from '~server/apps/manifest';
import { appSummarySchema, appDetailSchema } from '~/platform-api/views';
import {
  queryAppKvRequestSchema,
  queryAppDataTableRequestSchema,
} from '~/platform-api/data-schemas';
import { queryAppKv } from '~server/apps/query-kv';
import { queryAppDataTable } from '~server/apps/query-data-table';
import { queryAppDatabase } from '~server/apps/query-db';
import { deleteAppDatabase } from '~server/apps/database';
import { deleteAppDataDatabase } from '~server/apps/data-table/delete';
import {
  type AppCronRunView,
  listCronRunsPage,
  runCronJob,
} from '~server/apps/scheduler';
import { associateAgentSessionApp } from '~server/agent-session-apps';
import { WorkspaceService } from '../../../packages/hatch-platform-api/gen/hatch/platform/v1/workspace_pb';
import { readWorkspace } from '~server/workspace-read';
import { ImageService } from '../../../packages/hatch-platform-api/gen/hatch/platform/v1/image_pb';
import {
  readDeskPreferences,
  updateDeskPreferences,
} from '~server/desk-preferences';
import { PreferenceService } from '../../../packages/hatch-platform-api/gen/hatch/platform/v1/preference_pb';
import {
  readAgentPreferences,
  updateAgentPreferences,
} from '~server/agent-preferences';
import {
  readInterfacePreferences,
  updateInterfacePreferences,
  type InterfacePreferences,
} from '~server/interface-preferences';
import type { Locale } from '~i18n/locale';
import {
  appIconPath,
  clearAppIcon,
  getAppIcon,
  setAppIcon,
  setAppIconFromCandidate,
  type AppIconView,
  MAX_APP_ICON_BYTES,
} from '~server/apps/icon';
import {
  type AppShortcutView,
  clearAppShortcutIcon,
  disableAppShortcut,
  enableAppShortcut,
  getAppShortcut,
  rotateAppShortcut,
  setAppShortcutIcon,
  setAppShortcutIconFromCandidate,
} from '~server/apps/shortcut';
import { generateImages } from '~server/images/generate';
import {
  createImageModel,
  deleteImageModel,
  listImageModels,
  updateImageModel,
} from '~server/images/model';

import { ThemeService } from '../../../packages/hatch-platform-api/gen/hatch/platform/v1/theme_pb';
import { ServerService } from '../../../packages/hatch-platform-api/gen/hatch/platform/v1/server_pb';
import { TailscaleService } from '../../../packages/hatch-platform-api/gen/hatch/platform/v1/tailscale_pb';
import { UserService } from '../../../packages/hatch-platform-api/gen/hatch/platform/v1/user_pb';
import { getPlatformConfig, setPlatformConfig } from '~server/platform-config';
import { listPlatformUsers, removePlatformUser } from '~server/users-store';
import { tailscaleHandlers } from './tailscale';
import { buildInfo } from '~/build-info';
import { registerModelServices } from './model-rpc';
import {
  createTheme,
  deleteTheme,
  getAppTheme,
  getTheme,
  listAppThemes,
  listThemes,
  resetAppTheme,
  resetTheme,
  resolveEntry,
  setAppTheme,
  updateCustomTheme,
  updateTheme,
  validateTheme,
} from '~server/theme-settings';
import {
  appThemeMessage,
  resolvedThemeMessage,
  themeEntryMessage,
  themeProblemMessage,
  themeStateMessage,
} from '~server/platform-api/theme';
import { PinService } from '../../../packages/hatch-platform-api/gen/hatch/platform/v1/pin_pb';
import {
  listPins,
  moveDashboard,
  pinApp,
  reorderAppPins,
  reorderDashboards,
  setDashboardPinned,
  unpinApp,
  updateAppPin,
} from '~server/pins';
import type { SidebarItem } from '~server/workspace-read';
import { DashboardService } from '../../../packages/hatch-platform-api/gen/hatch/platform/v1/dashboard_pb';
import {
  addDashboardWidget,
  createDashboard,
  deleteDashboard,
  getDashboardData,
  listAvailableWidgets,
  listDashboards,
  removeDashboardWidget,
  saveDashboardDraft,
  setDashboardWidgetLayout,
  updateDashboard,
  type Dashboard,
  type DashboardData,
} from '~server/dashboard-service';
import type { DashboardBreakpoint } from '~/lib/dashboard-layout';
import { dashboardDraftSchema } from '~server/dashboard-draft';

export { publicApiContext };
const dashboardMessage = (dashboard: Dashboard) => ({
  id: dashboard.id,
  name: dashboard.name,
  description: dashboard.description ?? undefined,
  pinned: dashboard.pinned,
  autoRefreshSeconds: dashboard.autoRefreshSeconds,
});

async function dashboardDetail(
  viewerId: string | null,
  id: string,
  data?: DashboardData,
) {
  const [dashboards, current] = await Promise.all([
    listDashboards(viewerId),
    data ?? getDashboardData(id),
  ]);
  const dashboard = dashboards.find((item) => item.id === id);
  if (!dashboard) throw publicApiError('NOT_FOUND', 'Dashboard not found.');
  return {
    dashboard: dashboardMessage(dashboard),
    widgets: current.widgets.map((widget) => ({
      id: widget.id,
      appId: widget.appId,
      appSlug: widget.appSlug,
      appName: widget.appName,
      widgetId: widget.widgetId,
      name: widget.name,
      defaultSize: widget.defaultSize,
      supportedSizes: widget.supportedSizes,
      runtime: widget.runtime,
      reservedShortcuts: widget.reservedShortcuts,
    })),
    layouts: current.layouts,
    revision: current.revision,
  };
}

const widgetPosition = (position: {
  breakpoint: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
}) => ({
  ...position,
  // Protovalidate has already limited this to the three breakpoints.
  breakpoint: position.breakpoint as DashboardBreakpoint,
});

const columns = {
  id: true,
  slug: true,
  name: true,
  description: true,
  status: true,
  createdAt: true,
  updatedAt: true,
} as const;
const ORDINARY_FRAMING_BYTES = 16 * 1024;
// A saved layout names every widget once and places it at three breakpoints.
const DASHBOARD_BODY_LIMIT = 1024 * 1024;

async function list() {
  const rows = await db.query.apps.findMany({ columns });
  const summaries = await listAppsForAgent();
  const byId = new Map(summaries.map((summary) => [summary.id, summary]));
  const icons = await appIconPaths();
  return rows.flatMap((row) => {
    const summary = byId.get(row.id);
    if (!summary) return [];
    const view = {
      ...row,
      ...summary,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
    return [
      {
        ...project(row),
        iconPath: icons.get(row.id),
        view: jsonValue(appSummarySchema.parse(view)),
      },
    ];
  });
}
/** Icon path per App id, for Apps that have a stored icon. */
/** One App as `list` shows it. */
async function summary(id: string) {
  const found = (await list()).find((resource) => resource.id === id);
  if (!found) throw publicApiError('NOT_FOUND');
  return found;
}

async function appIconPaths(id?: string): Promise<Map<string, string>> {
  const rows = await db.query.apps.findMany({
    where: { id: id ?? EmptyFilter },
    columns: { id: true, icon: true },
  });
  return new Map(
    rows.flatMap((row) =>
      row.icon ? [[row.id, appIconPath(row.id, row.icon)] as const] : [],
    ),
  );
}
const appDocMessage = (doc: PublishedAppDoc) => ({
  id: doc.id,
  title: doc.title,
  description: doc.description,
  path: doc.path,
  bytes: doc.bytes,
  sha256: doc.sha256,
});
const iconMessage = (icon: AppIconView) => ({
  icon: {
    key: icon.key ?? undefined,
    path: icon.path ?? undefined,
    sizes: icon.sizes,
  },
});
// Room for the largest accepted image plus message framing. Connect's JSON
// encoding carries `bytes` as base64, four characters per three bytes; the
// decoded image is still capped by the domain service.
const ICON_UPLOAD = {
  readMaxBytes: Math.ceil(MAX_APP_ICON_BYTES / 3) * 4 + ORDINARY_FRAMING_BYTES,
};
const shortcutMessage = (shortcut: AppShortcutView) => ({
  shortcut: {
    enabled: shortcut.enabled,
    url: shortcut.url ?? undefined,
    iconSource: shortcut.iconSource,
    iconPath: shortcut.iconPath ?? undefined,
  },
});
const pinMessage = (pin: SidebarItem) => ({
  id: pin.id,
  appId: pin.appId,
  appSlug: pin.appSlug,
  label: pin.label,
  entryHash: pin.entryHash ?? undefined,
  appStatus: pin.status,
});
const jsonValue = (value: unknown) => fromJson(ValueSchema, value as JsonValue);
function interfacePreferencesMessage({ language }: InterfacePreferences) {
  return { preferences: { language: language ?? undefined } };
}

async function associate(id: string, context: HandlerContext) {
  const run = context.values.get(publicApiContext).run;
  if (!run) return { appId: id, association: 'not-applicable' };
  await associateAgentSessionApp(run.sessionId, id);
  return { appId: id, association: 'associated' };
}
function dataInput(
  value: Parameters<typeof toJson<typeof ValueSchema>>[1] | undefined,
) {
  if (!value) throw publicApiError('BAD_REQUEST');
  return toJson(ValueSchema, value);
}
function backendView(view: AppBackendView) {
  const { runtime } = view;
  return {
    id: view.id,
    slug: view.slug,
    name: view.name,
    mode: view.mode,
    runtimeSupported: view.compatibility?.isSupported ?? false,
    runtime: {
      state: runtime.state,
      pid: runtime.pid ?? undefined,
      port: runtime.port ?? undefined,
      startedAt: runtime.startedAt ?? undefined,
      stoppedAt: runtime.stoppedAt ?? undefined,
      lastExitCode: runtime.lastExitCode ?? undefined,
      lastExitSignal: runtime.lastExitSignal ?? undefined,
      lastError: runtime.lastError ?? undefined,
      restartCount: runtime.restartCount,
      keepAlive: runtime.keepAlive,
      drainingInstances: runtime.drainingInstances,
    },
  };
}
/** Run one backend control, then answer with the backend's resulting view. */
async function backendOperation(
  id: string,
  operation?: (appId: string) => Promise<unknown>,
) {
  try {
    const row = await find(id);
    try {
      await operation?.(row.id);
    } catch (error) {
      if (error instanceof AppError || error instanceof ConnectError) {
        throw error;
      }
      // A boot failure carries the process log tail. Keep it out of the
      // error; the backend view exposes it as lastError.
      throw publicApiError(
        'CONFLICT',
        'The backend did not start. Read lastError with hatch app backend status.',
      );
    }
    return { backend: backendView(await getAppBackend(row.id)) };
  } catch (error) {
    throw publicError(error);
  }
}
/** Database text can quote stored values, so it stays out of the answer.
 * `declared`: the operation's own errors name tables, fields and rules only. */
async function dataOperation<T>(
  operation: () => Promise<T>,
  declared: () => boolean = () => false,
) {
  try {
    return await operation();
  } catch (error) {
    throw publicError(error, !declared());
  }
}
function project(row: {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  status: 'draft' | 'building' | 'deployed' | 'failed' | 'archived';
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    ...row,
    description: row.description ?? undefined,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
async function find(id: string) {
  const lookup = (where: { id: string } | { slug: string }) =>
    db.query.apps.findFirst({ where, columns });
  const row = (await lookup({ id })) ?? (await lookup({ slug: id }));
  if (!row) throw publicApiError('NOT_FOUND');
  return row;
}

/** As `find`, and by a slug the App left on a rename: what an address
 * `/app/<slug>` reaches. */
async function findByAddress(id: string) {
  const row = await db.query.apps.findFirst({ where: { id }, columns });
  return row ?? find((await appIdForSlug(id)) ?? id);
}

function files(value: { files: { path: string; contentBase64: string }[] }) {
  return value.files.map((file) => ({
    path: file.path,
    content: Buffer.from(file.contentBase64, 'base64'),
  }));
}
function cronRunMessage(run: AppCronRunView) {
  return {
    id: run.id ?? undefined,
    job: run.jobName,
    trigger: run.trigger,
    ok: run.ok,
    status: run.status ?? undefined,
    target: run.target ?? undefined,
    detail: run.detail ?? undefined,
    durationMs: run.durationMs === null ? undefined : BigInt(run.durationMs),
    createdAt: run.createdAt,
  };
}

const apps = {
  list: async () => ({ resources: await list() }),
  create: async (
    input: {
      slug: string;
      name: string;
      description?: string;
      pin?: boolean;
    },
    context: HandlerContext,
  ) => {
    const { run } = context.values.get(publicApiContext);
    const creatorId = await actingUserId(context);
    const created = await createApp(input, {
      ...(run ? { sessionId: run.sessionId } : {}),
      ...(creatorId ? { creatorId } : {}),
    });
    return { ...created, files: files(created) };
  },
  get: async (input: { id: string; byAddress: boolean }) => {
    const row = await (input.byAddress ? findByAddress : find)(input.id);
    const detail = await getAppDetailForAgent(row.id);
    if (!detail) throw publicApiError('NOT_FOUND');
    const view = appDetailSchema.parse({
      ...detail,
      updatedAt: row.updatedAt.toISOString(),
    });
    return {
      resource: {
        ...project(row),
        iconPath: (await appIconPaths(row.id)).get(row.id),
        view: jsonValue(view),
      },
    };
  },
  createTest: async (
    input: { sourceId: string; slug?: string; ttlSeconds?: number },
    context: HandlerContext,
  ) => {
    const source = await find(input.sourceId);
    const { run } = context.values.get(publicApiContext);
    try {
      const { id } = await createTestApp(source.id, {
        slug: input.slug,
        ttlMs: input.ttlSeconds && input.ttlSeconds * 1000,
        sessionId: run?.sessionId,
      });
      return { resource: await summary(id) };
    } catch (error) {
      throw publicError(error);
    }
  },
  setTestLifetime: async (input: { id: string; ttlSeconds: number }) => {
    const row = await find(input.id);
    try {
      await setTestAppLifetime(row.id, input.ttlSeconds * 1000);
      return { resource: await summary(row.id) };
    } catch (error) {
      throw publicError(error);
    }
  },
  createTestLink: async (
    input: { id: string; platform?: string },
    context: HandlerContext,
  ) => {
    const row = await find(input.id);
    try {
      const link = await createPreviewLink(row.id, {
        userId: await actingUserId(context),
        platform: input.platform as PreviewPlatform | undefined,
      });
      return { path: link.path, expiresAt: link.expiresAt.toISOString() };
    } catch (error) {
      throw publicError(error);
    }
  },
  rollback: async (
    input: { id: string; version: number },
    context: HandlerContext,
  ) => {
    const row = await find(input.id);
    await associate(row.id, context);
    return { restored: await rollbackAppToVersion(row.id, input.version) };
  },
  // The same domain service as the Web UI's rename: validation, conflicts
  // with another App's slug, the old slug's history and the desk event.
  rename: async (input: { id: string; slug: string }) => {
    const row = await find(input.id);
    try {
      const { slug, previousSlug } = await renameAppSlug(row.id, input.slug);
      return { id: row.id, slug, previousSlug, changed: slug !== previousSlug };
    } catch (error) {
      throw publicError(error);
    }
  },
  // The same domain service as the manage page's menu.
  setArchived: async (input: { id: string }, archived: boolean) => {
    const row = await find(input.id);
    try {
      return {
        id: row.id,
        slug: row.slug,
        ...(await setAppArchived(row.id, archived)),
      };
    } catch (error) {
      throw publicError(error);
    }
  },
  deleteDatabase: async (
    input: { id: string },
    run: typeof deleteAppDatabase | typeof deleteAppDataDatabase,
  ) => {
    const row = await find(input.id);
    try {
      const { dbName, contents } = await run(row.id);
      return {
        id: row.id,
        slug: row.slug,
        database: dbName,
        contents: contents
          ? {
              sizeBytes: BigInt(contents.sizeBytes),
              tables: contents.tables.map(({ name, sizeBytes }) => ({
                name,
                sizeBytes: BigInt(sizeBytes),
              })),
            }
          : undefined,
      };
    } catch (error) {
      throw publicError(error);
    }
  },
  runCronJob: async (input: { id: string; job: string }) => {
    const row = await find(input.id);
    try {
      return { run: cronRunMessage((await runCronJob(row.id, input.job)).run) };
    } catch (error) {
      throw publicError(error);
    }
  },
  listCronRuns: async (input: {
    id: string;
    job?: string;
    limit?: number;
    cursor?: string;
  }) => {
    const row = await find(input.id);
    try {
      const page = await listCronRunsPage(row.id, {
        jobName: input.job,
        limit: input.limit,
        cursor: input.cursor,
      });
      return {
        runs: page.runs.map(cronRunMessage),
        nextCursor: page.nextCursor ?? undefined,
      };
    } catch (error) {
      throw publicError(error);
    }
  },
  delete: async (input: { id: string }) => {
    const row = await find(input.id);
    try {
      await deleteApp(row.id);
    } catch (error) {
      throw publicError(error);
    }
    return { id: row.id, slug: row.slug, name: row.name };
  },
};

export function registerPlatformApi(
  router: ConnectRouter,
  deployBodyLimit: number,
) {
  // Override only the interactive methods' gate. They keep the session origin
  // policy (canonical APP_URL or the trusted Tailscale origin, and never a
  // cross-site request even with an explicit token), which stays stricter than
  // the platform-authority lifecycle RPCs.
  const interactiveGate = (requireSession: boolean) => ({
    grpc: false,
    grpcWeb: false,
    requestGate: async (context: HandlerContext) => {
      try {
        const request = new Request(context.url, {
          headers: context.requestHeader,
        });
        if (sessionOriginError(request)) throw publicApiError('FORBIDDEN');
        const auth = await authenticatePublicApi(request);
        if (
          requireSession &&
          (auth.status?.credentialType !== 'session' || !auth.session)
        )
          throw publicApiError('SESSION_REQUIRED');
        context.values.set(publicApiContext, auth);
      } catch (error) {
        throw publicError(error);
      }
    },
  });
  const sessionOnly = interactiveGate(true);
  // Interactive methods that also accept API keys and Run credentials.
  const everyCredential = interactiveGate(false);
  router.service(
    WorkspaceService,
    {
      getWorkspace: async (_input, context) => {
        const { status } = context.values.get(publicApiContext);
        if (status?.credentialType !== 'session')
          throw publicApiError('SESSION_REQUIRED');
        return readWorkspace(status.user.id);
      },
      setDashboardAutoRefresh: (input) =>
        updateDashboardAutoRefresh(input.id, input.seconds),
    },
    sessionOnly,
  );
  // Chat listing and the row actions accept every credential (CLI parity);
  // reading a transcript, starting chats and the model catalog stay
  // session-only.
  router.rpc(
    AgentService.method.getModelCatalog,
    async () => {
      const catalog = await getAgentModelCatalog();
      return {
        providers: catalog.providers.map((provider) => ({
          ...provider,
          catalogProviderId: provider.catalogProviderId ?? undefined,
        })),
        defaultModel: catalog.defaultModel ?? undefined,
      };
    },
    sessionOnly,
  );
  router.rpc(
    AgentService.method.listSessions,
    async (input) => {
      const cursor =
        input.cursor === undefined ? null : decodeSessionCursor(input.cursor);
      if (input.cursor !== undefined && !cursor)
        throw publicApiError(
          'BAD_REQUEST',
          'cursor is not the next_cursor of a previous page.',
        );
      // The App by id or current slug, like every RPC that names an App.
      const appId =
        input.appId === undefined ? undefined : (await find(input.appId)).id;
      const page = await listSessionPage({
        appId,
        limit: input.limit,
        cursor,
      });
      return {
        sessions: page.sessions.map((session) => ({
          ...session,
          providerId: session.providerId ?? undefined,
          modelId: session.modelId ?? undefined,
        })),
        nextCursor: page.nextCursor ?? undefined,
      };
    },
    everyCredential,
  );
  router.rpc(
    AgentService.method.createSession,
    (input) => insertAgentSession(input),
    sessionOnly,
  );
  router.rpc(
    AgentService.method.getSession,
    async (input) => {
      const session = await loadSessionDetail(input.id);
      if (!session) throw publicApiError('NOT_FOUND');
      const active = session.activeRun;
      return {
        session: {
          ...session,
          providerId: session.providerId ?? undefined,
          modelId: session.modelId ?? undefined,
          thinkingLevel: session.thinkingLevel ?? undefined,
          runnerId: session.runnerId ?? undefined,
          messages: session.messages.map((message) =>
            fromJson(ValueSchema, message),
          ),
          activeRun: active
            ? {
                ...active,
                userTurn: active.userTurn ?? undefined,
                pendingAsk: active.pendingAsk ?? undefined,
                answeredAskId: active.answeredAskId ?? undefined,
                pendingEnvRequest: active.pendingEnvRequest ?? undefined,
              }
            : undefined,
          runs: session.runs.map((run) => ({
            ...run,
            completedAt: run.completedAt ?? undefined,
            error: run.error ?? undefined,
          })),
          retry: session.retry
            ? {
                ...session.retry,
                nextRetryAt: session.retry.nextRetryAt ?? undefined,
              }
            : undefined,
          pending: {
            paused: session.pending.paused,
            messages: session.pending.messages.map((message) => ({
              ...message,
              content: message.content.map((part) =>
                fromJson(ValueSchema, part),
              ),
            })),
          },
        },
      };
    },
    sessionOnly,
  );
  router.rpc(
    AgentService.method.renameSession,
    async (input) => {
      if (!(await renameAgentSession(input.id, input.title)))
        throw publicApiError('NOT_FOUND');
      return {};
    },
    everyCredential,
  );
  router.rpc(
    AgentService.method.deleteSession,
    async (input, context) => {
      // Deleting the chat would cancel the run and remove its own workspace.
      if (context.values.get(publicApiContext).run?.sessionId === input.id)
        throw publicApiError(
          'CONFLICT',
          'A Run cannot delete the chat it runs in.',
        );
      if (!(await deleteAgentSession(input.id)))
        throw publicApiError('NOT_FOUND');
      return {};
    },
    everyCredential,
  );
  router.rpc(
    AuthService.method.createHandoff,
    (_input, context) => {
      return createHandoff(
        new Request(context.url, { headers: context.requestHeader }),
        context.values.get(publicApiContext).session!,
      );
    },
    { ...sessionOnly, jsonOptions: { ignoreUnknownFields: false } },
  );
  router.rpc(
    AppService.method.associateAppSession,
    async (input, context) => associate((await find(input.id)).id, context),
    { jsonOptions: { ignoreUnknownFields: false } },
  );
  router.rpc(
    AppService.method.queryAppKv,
    async (input) =>
      dataOperation(
        async () => {
          const parsed = queryAppKvRequestSchema.safeParse(
            dataInput(input.input),
          );
          if (!parsed.success) throw publicApiError('BAD_REQUEST');
          return {
            result: jsonValue(
              await queryAppKv((await find(input.id)).id, parsed.data),
            ),
          };
        },
        // Its errors name limits, never a key's value.
        () => true,
      ),
    { readMaxBytes: deployBodyLimit },
  );
  router.rpc(
    AppService.method.queryAppDataTable,
    async (input, context) => {
      let structured = false;
      return dataOperation(
        async () => {
          context.signal.throwIfAborted();
          const parsed = queryAppDataTableRequestSchema.safeParse(
            dataInput(input.input),
          );
          if (!parsed.success) throw publicApiError('BAD_REQUEST');
          structured = parsed.data.action !== 'raw_sql';
          const row = await find(input.id);
          context.signal.throwIfAborted();
          return {
            result: jsonValue(
              await queryAppDataTable(row.id, parsed.data, context.signal),
            ),
          };
        },
        () => structured,
      );
    },
    { readMaxBytes: deployBodyLimit },
  );
  router.rpc(
    AppService.method.queryAppDb,
    async (input, context) =>
      dataOperation(async () => {
        context.signal.throwIfAborted();
        const row = await find(input.id);
        context.signal.throwIfAborted();
        return queryAppDatabase(row.id, input.sql, context.signal);
      }),
    { readMaxBytes: deployBodyLimit },
  );
  router.rpc(AppService.method.listAppBackends, async (input) => {
    try {
      const page = await listAppBackendsPage({
        limit: input.limit,
        cursor: input.cursor,
      });
      return {
        backends: page.backends.map(backendView),
        nextCursor: page.nextCursor ?? undefined,
      };
    } catch (error) {
      throw publicError(error);
    }
  });
  router.rpc(AppService.method.getAppBackend, (input) =>
    backendOperation(input.id),
  );
  router.rpc(AppService.method.startAppBackend, (input) =>
    backendOperation(input.id, startBackendForApp),
  );
  router.rpc(AppService.method.stopAppBackend, (input) =>
    backendOperation(input.id, (appId) =>
      stopBackendForApp(appId, { force: input.force }),
    ),
  );
  router.rpc(AppService.method.restartAppBackend, (input) =>
    backendOperation(input.id, (appId) =>
      restartBackendForApp(appId, { force: input.force }),
    ),
  );
  router.rpc(AppService.method.getAppIcon, async (input) =>
    iconMessage(await getAppIcon((await find(input.id)).id)),
  );
  router.rpc(
    AppService.method.setAppIcon,
    async (input) => {
      const { id } = await find(input.id);
      if (input.source.case === 'image')
        return iconMessage(
          await setAppIcon(id, Buffer.from(input.source.value)),
        );
      if (input.source.case === 'candidateId')
        return iconMessage(
          await setAppIconFromCandidate(id, input.source.value),
        );
      throw publicApiError('BAD_REQUEST');
    },
    ICON_UPLOAD,
  );
  router.rpc(AppService.method.clearAppIcon, async (input) =>
    iconMessage(await clearAppIcon((await find(input.id)).id)),
  );
  router.rpc(AppService.method.getAppShortcut, async (input) =>
    shortcutMessage(await getAppShortcut((await find(input.id)).id)),
  );
  router.rpc(AppService.method.enableAppShortcut, async (input) =>
    shortcutMessage(await enableAppShortcut((await find(input.id)).id)),
  );
  router.rpc(AppService.method.rotateAppShortcut, async (input) =>
    shortcutMessage(await rotateAppShortcut((await find(input.id)).id)),
  );
  router.rpc(AppService.method.disableAppShortcut, async (input) =>
    shortcutMessage(await disableAppShortcut((await find(input.id)).id)),
  );
  router.rpc(
    AppService.method.setAppShortcutIcon,
    async (input) => {
      const { id } = await find(input.id);
      if (input.source.case === 'image')
        return shortcutMessage(
          await setAppShortcutIcon(id, Buffer.from(input.source.value)),
        );
      if (input.source.case === 'candidateId')
        return shortcutMessage(
          await setAppShortcutIconFromCandidate(id, input.source.value),
        );
      throw publicApiError('BAD_REQUEST');
    },
    ICON_UPLOAD,
  );
  router.rpc(AppService.method.clearAppShortcutIcon, async (input) =>
    shortcutMessage(await clearAppShortcutIcon((await find(input.id)).id)),
  );
  router.rpc(AppService.method.listAppTasks, async (input) => {
    try {
      const { id } = await find(input.id);
      return tasksMessage(id, await listAppTasks(id));
    } catch (error) {
      throw publicError(error);
    }
  });
  router.rpc(
    AppService.method.runAppTask,
    async (input, context) => {
      try {
        const { id } = await find(input.id);
        // The same input cap as the Web UI and the task webhook, measured as
        // JSON text.
        if (
          Buffer.byteLength(JSON.stringify(input.input ?? {})) >
          MAX_TASK_INPUT_BYTES
        ) {
          throw new AppError('Task input exceeds 1 MB.', 413);
        }
        const { status, run } = context.values.get(publicApiContext);
        const user = (status as { user?: { id?: string } } | undefined)?.user;
        const result = await startTaskRun(id, input.task, {
          trigger: 'manual',
          input: input.input ?? {},
          // Every credential has the same authority; a Run acts as the Agent.
          actor: run ? 'agent' : (user?.id ?? null),
        });
        return { runId: result.runId, status: result.status };
      } catch (error) {
        throw publicError(error);
      }
    },
    // A 1 MB JSON input encodes as a Struct of up to a few times its size
    // (each number is a tagged 8-byte double), plus message framing.
    { readMaxBytes: MAX_TASK_INPUT_BYTES * 4 + ORDINARY_FRAMING_BYTES },
  );
  router.rpc(AppService.method.listAppTaskRuns, async (input) => {
    try {
      const { id } = await find(input.id);
      const page = await listTaskRuns(id, {
        taskName: input.task,
        status: input.status as
          | 'queued'
          | 'running'
          | 'succeeded'
          | 'failed'
          | 'canceled'
          | undefined,
        limit: input.limit,
        cursor: input.cursor,
      });
      return {
        runs: page.runs.map(runSummaryMessage),
        nextCursor: page.nextCursor ?? undefined,
      };
    } catch (error) {
      throw publicError(error);
    }
  });
  router.rpc(AppService.method.listTaskRuns, async (input) => {
    try {
      const page = await listAllTaskRuns({
        // Protovalidate has already limited this to the run statuses.
        status: input.status as AppTaskRunListItem['status'] | undefined,
        limit: input.limit,
        cursor: input.cursor,
      });
      return {
        runs: page.runs.map((run) => ({
          appId: run.appId,
          appSlug: run.appSlug,
          appName: run.appName,
          run: runSummaryMessage(run),
        })),
        nextCursor: page.nextCursor ?? undefined,
      };
    } catch (error) {
      throw publicError(error);
    }
  });
  router.rpc(AppService.method.getAppTaskRun, async (input) => {
    try {
      const { id } = await find(input.id);
      const run = await getTaskRun(id, input.runId);
      if (!run) throw publicApiError('NOT_FOUND', 'Task run not found.');
      return { run: runMessage(run) };
    } catch (error) {
      throw publicError(error);
    }
  });
  router.rpc(AppService.method.cancelAppTaskRun, async (input) => {
    try {
      const { id } = await find(input.id);
      return await cancelTaskRun(id, input.runId);
    } catch (error) {
      throw publicError(error);
    }
  });
  router.rpc(AppService.method.getAppWebhookSecret, async (input) => {
    try {
      const { id } = await find(input.id);
      return { appId: id, ...(await appWebhookSecret(id)) };
    } catch (error) {
      throw publicError(error);
    }
  });
  router.rpc(AppService.method.rotateAppWebhookSecret, async (input) => {
    try {
      const { id } = await find(input.id);
      return { secret: await rotateAppWebhookSecret(id), appId: id };
    } catch (error) {
      throw publicError(error);
    }
  });
  router.rpc(AppService.method.listAppDocs, async (input) => {
    const index = await listAppDocs((await find(input.id)).id);
    const start = input.cursor === undefined ? 0 : Number(input.cursor);
    const end =
      input.limit === undefined ? index.docs.length : start + input.limit;
    return {
      appId: index.appId,
      version: index.version,
      deploymentId: index.deploymentId,
      docs: index.docs.slice(start, end).map(appDocMessage),
      endpoints: index.endpoints,
      nextCursor: end < index.docs.length ? String(end) : undefined,
    };
  });
  router.rpc(AppService.method.getAppDoc, async (input) => {
    const doc = await readAppDoc((await find(input.id)).id, input.docId);
    return { ...doc, doc: appDocMessage(doc.doc) };
  });
  router.rpc(AppService.method.getAppRpcReference, async (input) =>
    rpcReference((await find(input.id)).id),
  );
  router.rpc(AppService.method.getAppAi, async (input) => {
    try {
      return {
        ai: appAiMessage(await getAppAiSettings((await find(input.id)).id)),
      };
    } catch (error) {
      throw publicError(error);
    }
  });
  router.rpc(AppService.method.setAppAiRoleModel, async (input) => {
    try {
      const { id } = await find(input.id);
      return {
        ai: appAiMessage(
          await setAppAiRoleModel(id, input.role, input.model ?? null),
        ),
      };
    } catch (error) {
      throw publicError(error);
    }
  });
  router.rpc(AppService.method.getAppAiDefaults, async () => {
    try {
      return { defaults: appAiDefaultsMessage(await getAppAiDefaults()) };
    } catch (error) {
      throw publicError(error);
    }
  });
  router.rpc(AppService.method.setAppAiDefaults, async (input) => {
    try {
      for (const [kind, value, clear] of [
        ['chat', input.chatModel, input.clearChatModel],
        ['image', input.imageModel, input.clearImageModel],
      ] as const)
        if (value !== undefined && clear)
          throw new AppError(
            `Set the ${kind} model or clear it, not both.`,
            400,
          );
      return {
        defaults: appAiDefaultsMessage(
          await setAppAiDefaults({
            chat: input.clearChatModel ? null : input.chatModel,
            image: input.clearImageModel ? null : input.imageModel,
          }),
        ),
      };
    } catch (error) {
      throw publicError(error);
    }
  });
  router.rpc(AppService.method.listAppAiUsage, async (input) => {
    try {
      const { id } = await find(input.id);
      const [page, totals] = await Promise.all([
        listAppAiUsage(id, { limit: input.limit, cursor: input.cursor }),
        summarizeAppAiUsage(id),
      ]);
      return {
        appId: id,
        calls: page.calls.map(appAiCallMessage),
        nextCursor: page.nextCursor ?? undefined,
        monthTotals: totals.map(appAiTotalMessage),
        monthStart: monthStart().toISOString(),
      };
    } catch (error) {
      throw publicError(error);
    }
  });
  router.service(PreferenceService, {
    getAgentPreferences: async (_input, context) => ({
      preferences: await readAgentPreferences(await preferenceUserId(context)),
    }),
    updateAgentPreferences: async (input, context) => ({
      preferences: await updateAgentPreferences(
        await preferenceUserId(context),
        input.messageMode === undefined
          ? {}
          : { messageMode: input.messageMode as 'queue' | 'steer' },
      ),
    }),
    getInterfacePreferences: async (_input, context) =>
      interfacePreferencesMessage(
        await readInterfacePreferences(await preferenceUserId(context)),
      ),
    updateInterfacePreferences: async (input, context) =>
      interfacePreferencesMessage(
        await updateInterfacePreferences(
          await preferenceUserId(context),
          // Protovalidate limits the value to a shipped language.
          {
            language: input.clearLanguage
              ? null
              : (input.language as Locale | undefined),
          },
        ),
      ),
    getDeskPreferences: async (_input, context) => ({
      preferences: await readDeskPreferences(await preferenceUserId(context)),
    }),
    updateDeskPreferences: async (input, context) => ({
      preferences: await updateDeskPreferences(
        await preferenceUserId(context),
        input.backgroundAppMinutes === undefined
          ? {}
          : { backgroundAppMinutes: input.backgroundAppMinutes },
      ),
    }),
    getHomepage: async (_input, context) => {
      const [state, apps] = await Promise.all([
        homepageState(await preferenceUserId(context)),
        listHomepageApps(),
      ]);
      return {
        homepage: homepageMessage(state),
        apps: apps.map(({ id, name }) => ({ id, name })),
      };
    },
    setHomepage: async (input, context) => {
      const userId = await preferenceUserId(context);
      const target = await homepageTarget(
        input.target,
        async (idOrSlug) => (await find(idOrSlug)).id,
      );
      return { homepage: homepageMessage(await saveHomepage(userId, target)) };
    },
  });
  router.service(ImageService, {
    listImageModels: async (input) => {
      const list = await listImageModels();
      const page = listPage(list.models, input);
      return {
        models: page.items,
        defaultModelId: list.defaultModelId ?? undefined,
        providers: list.providers,
        nextCursor: page.nextCursor,
      };
    },
    createImageModel: async (input) => ({
      model: await createImageModel({
        providerId: input.providerId,
        modelId: input.modelId,
        name: input.name,
        description: input.description,
      }),
    }),
    updateImageModel: async (input) => ({
      model: await updateImageModel({
        id: input.id,
        modelId: input.modelId,
        name: input.name,
        description: input.description,
      }),
    }),
    deleteImageModel: async (input) => {
      await deleteImageModel(input.id);
      return {};
    },
    generateImages: async (input, context) => {
      const result = await generateImages(
        {
          prompt: input.prompt,
          count: input.count,
          quality: input.quality as 'low' | 'medium' | 'high' | undefined,
          glyphTile: input.glyphTile,
          subjectTile: input.subjectTile,
          imageModelId: input.imageModelId,
        },
        context.signal,
      );
      return {
        imageModelId: result.imageModelId,
        modelId: result.model,
        candidates: result.images,
      };
    },
  });
  registerModelServices(router);
  router.service(ThemeService, {
    // The active theme, accent and dock labels are the caller's own (409 for
    // a Run no user prompted); the library operations are shared.
    getTheme: async (input, context) => {
      const { theme, resolved } = await getTheme(
        await preferenceUserId(context),
        { resolve: input.resolve },
      );
      return {
        theme: themeStateMessage(theme),
        resolved: resolved ? resolvedThemeMessage(resolved) : undefined,
      };
    },
    setTheme: async (input, context) => ({
      theme: themeStateMessage(
        await updateTheme(await preferenceUserId(context), {
          accent: input.clearAccent ? null : input.accent,
          dockLabels: input.dockLabels,
          theme: input.theme,
        }),
      ),
    }),
    resetTheme: async (_input, context) => ({
      theme: themeStateMessage(
        await resetTheme(await preferenceUserId(context)),
      ),
    }),
    listThemes: async (input) => {
      const page = listPage(await listThemes(), input);
      return {
        themes: page.items.map(themeEntryMessage),
        nextCursor: page.nextCursor,
      };
    },
    createTheme: async (input) => ({
      theme: themeEntryMessage(await createTheme(input.document)),
    }),
    updateTheme: async (input, context) => ({
      theme: themeEntryMessage(
        await updateCustomTheme(
          await actingUserId(context),
          input.id,
          input.document,
        ),
      ),
    }),
    deleteTheme: async (input, context) => {
      await deleteTheme(await actingUserId(context), input.id);
      return {};
    },
    validateTheme: async (input, context) => {
      // A Run no user prompted has no accent, so it checks without one.
      const result = await validateTheme(input.document, {
        withCurrentAccent: input.withCurrentAccent,
        accentOf: input.withCurrentAccent ? await actingUserId(context) : null,
      });
      return {
        ok: result.ok,
        problems: result.problems.map(themeProblemMessage),
        resolved: result.resolved
          ? resolvedThemeMessage(result.resolved)
          : undefined,
      };
    },
    // What an App draws for the caller; their own, as the theme above.
    getAppTheme: async (input, context) => {
      const userId = await preferenceUserId(context);
      const app = await find(input.app);
      const state = await getAppTheme(userId, app.id);
      return {
        theme: appThemeMessage(app, state),
        resolved: input.resolve
          ? resolvedThemeMessage(resolveEntry(state.theme, state.accent))
          : undefined,
      };
    },
    setAppTheme: async (input, context) => {
      const userId = await preferenceUserId(context);
      const app = await find(input.app);
      const state = await setAppTheme(userId, app.id, {
        theme: input.clearTheme ? null : input.theme,
        accent: input.clearAccent ? null : input.accent,
      });
      return { theme: appThemeMessage(app, state) };
    },
    resetAppTheme: async (input, context) => {
      const userId = await preferenceUserId(context);
      const app = await find(input.app);
      const state = await resetAppTheme(userId, app.id);
      return { theme: state ? appThemeMessage(app, state) : undefined };
    },
    listAppThemes: async (input, context) => {
      const page = listPage(
        await listAppThemes(await preferenceUserId(context)),
        input,
      );
      return {
        themes: page.items.map((state) => appThemeMessage(state.app, state)),
        nextCursor: page.nextCursor,
      };
    },
  });
  router.service(ServerService, {
    getServerInfo: async () => ({
      server: {
        commit: buildInfo.commit ?? undefined,
        commitTime: buildInfo.commitTime ?? undefined,
      },
      builder: await builderStatus(),
    }),
    getAgentRunnerStatus: async () => {
      const status = await getAgentRunnerStatusSnapshot();
      return {
        generatedAt: status.generatedAt,
        state: status.state,
        blockedRuns: status.summary.blockedRuns,
        staleLeases: status.summary.staleLeases,
        heartbeatIntervalMs: status.summary.heartbeatIntervalMs,
        leaseTtlMs: status.summary.leaseTtlMs,
        runners: status.runners.map((runner) => ({
          id: runner.runnerId,
          protocolVersion: runner.protocolVersion,
          activeRuns: runner.activeRunCount,
          connectedAt: runner.connectedAt,
          lastSeenAt: runner.lastSeenAt,
        })),
        activeRuns: status.activeRuns.map((run) => ({
          runId: run.runId,
          sessionId: run.sessionId,
          sessionTitle: run.sessionTitle,
          status: run.status,
          runnerId: run.runnerId ?? undefined,
          runnerConnected: run.runnerConnected,
          lease: run.lease,
          startedAt: run.startedAt,
        })),
      };
    },
    getPlatformUiPackage,
  });
  registerAccountApi(router, ORDINARY_FRAMING_BYTES);
  router.service(TailscaleService, tailscaleHandlers);
  router.service(UserService, {
    listUsers: async (input, context) => {
      const page = listPage(await listPlatformUsers(), input);
      return {
        users: page.items.map((entry) => ({
          ...entry,
          image: entry.image ?? undefined,
        })),
        nextCursor: page.nextCursor,
        currentUserId: (await actingUserId(context)) ?? undefined,
      };
    },
    deleteUser: async (input, context) => {
      await removePlatformUser(input.id, await actingUserId(context));
      return {};
    },
    getSignupSettings: async () => ({
      settings: { allowSignup: await getPlatformConfig('auth.allowSignup') },
    }),
    updateSignupSettings: async ({ allowSignup = false }) => {
      await setPlatformConfig('auth.allowSignup', allowSignup);
      return { settings: { allowSignup } };
    },
  });
  router.service(PinService, {
    listPins: async (input, context) => {
      const pins = await listPins(await preferenceUserId(context));
      // One sequence across both lists, in the documented order.
      const entries = [
        ...pins.appPins.map((pin) => ({ kind: 'app' as const, pin })),
        ...pins.dashboards.map((pin) => ({ kind: 'dashboard' as const, pin })),
      ];
      const page = listPage(entries, input);
      return {
        appPins: page.items.flatMap((entry) =>
          entry.kind === 'app' ? [pinMessage(entry.pin)] : [],
        ),
        dashboards: page.items.flatMap((entry) =>
          entry.kind === 'dashboard' ? [entry.pin] : [],
        ),
        nextCursor: page.nextCursor,
      };
    },
    pinApp: async (input, context) => {
      const result = await pinApp(await preferenceUserId(context), input);
      return { pin: pinMessage(result.pin), created: result.created };
    },
    updateAppPin: async (input, context) => ({
      pin: pinMessage(
        await updateAppPin(await preferenceUserId(context), input.id, {
          label: input.label,
          // Present but empty clears the entry point.
          entryHash:
            input.entryHash === undefined ? undefined : input.entryHash || null,
        }),
      ),
    }),
    unpinApp: async (input, context) => {
      const { target } = input;
      if (target.case !== 'pinId' && target.case !== 'app')
        throw publicApiError('BAD_REQUEST');
      const userId = await preferenceUserId(context);
      return {
        removedPinIds: await unpinApp(
          userId,
          target.case === 'pinId'
            ? { pinId: target.value }
            : { app: target.value },
        ),
      };
    },
    reorderAppPins: async (input, context) => ({
      appPins: (
        await reorderAppPins(await preferenceUserId(context), input.pinIds)
      ).map(pinMessage),
    }),
    reorderDashboards: async (input, context) => ({
      dashboardIds: await reorderDashboards(
        await preferenceUserId(context),
        input.dashboardIds,
      ),
    }),
    moveDashboard: async (input, context) => {
      const { dashboardId, place } = input;
      if (place.case === undefined) throw publicApiError('BAD_REQUEST');
      return {
        dashboardIds: await moveDashboard(
          await preferenceUserId(context),
          dashboardId,
          place.case === 'beforeId' ? 'before' : 'after',
          place.value,
        ),
      };
    },
    setDashboardPinned: async (input, context) =>
      setDashboardPinned(
        await preferenceUserId(context),
        input.dashboardId,
        input.pinned,
      ),
  });
  router.service(
    DashboardService,
    {
      listDashboards: async (input, context) => {
        const page = listPage(
          await listDashboards(await actingUserId(context)),
          input,
        );
        return {
          dashboards: page.items.map(dashboardMessage),
          nextCursor: page.nextCursor,
        };
      },
      getDashboard: async (input, context) => ({
        detail: await dashboardDetail(await actingUserId(context), input.id),
      }),
      createDashboard: async (input, context) => ({
        dashboard: dashboardMessage(
          await createDashboard(await actingUserId(context), input),
        ),
      }),
      updateDashboard: async (input, context) => ({
        dashboard: dashboardMessage(
          await updateDashboard(await actingUserId(context), input.id, {
            name: input.name,
            description: input.description,
            autoRefreshSeconds: input.autoRefreshSeconds,
          }),
        ),
      }),
      deleteDashboard: async (input) => {
        await deleteDashboard(input.id);
        return { id: input.id };
      },
      listAvailableWidgets: async (input) => {
        const page = listPage(await listAvailableWidgets(), input);
        return {
          widgets: page.items.map((widget) => ({
            appId: widget.appId,
            appSlug: widget.appSlug,
            appName: widget.appName,
            widgetId: widget.widgetId,
            name: widget.name,
            defaultSize: widget.defaultSize,
            supportedSizes: widget.supportedSizes,
            runtime: widget.runtime,
            reservedShortcuts: widget.reservedShortcuts,
          })),
          nextCursor: page.nextCursor,
        };
      },
      addDashboardWidget: async (input, context) => {
        const result = await addDashboardWidget(input.dashboardId, {
          app: input.app,
          widgetId: input.widgetId,
          position: input.position && widgetPosition(input.position),
        });
        return {
          detail: await dashboardDetail(
            await actingUserId(context),
            input.dashboardId,
            result.data,
          ),
          placementId: result.placementId,
        };
      },
      setDashboardWidgetLayout: async (input, context) => {
        if (!input.position) throw publicApiError('BAD_REQUEST');
        return {
          detail: await dashboardDetail(
            await actingUserId(context),
            input.dashboardId,
            await setDashboardWidgetLayout(
              input.dashboardId,
              input.placementId,
              widgetPosition(input.position),
            ),
          ),
        };
      },
      removeDashboardWidget: async (input, context) => ({
        detail: await dashboardDetail(
          await actingUserId(context),
          input.dashboardId,
          await removeDashboardWidget(input.dashboardId, input.placementId),
        ),
      }),
      saveDashboardLayout: async (input, context) => {
        const draft = dashboardDraftSchema.safeParse({
          dashboardId: input.dashboardId,
          expectedRevision: input.expectedRevision,
          removedWidgetIds: input.removedPlacementIds,
          widgets: input.widgets,
          layouts: input.layouts,
        });
        if (!draft.success)
          throw publicApiError('BAD_REQUEST', draft.error.issues[0]?.message);
        const saved = await saveDashboardDraft({
          ...draft.data,
          exact: input.exact,
        });
        if (saved.status === 'conflict')
          throw publicApiError('DASHBOARD_CHANGED');
        return {
          detail: await dashboardDetail(
            await actingUserId(context),
            input.dashboardId,
            saved.data,
          ),
        };
      },
    },
    { readMaxBytes: DASHBOARD_BODY_LIMIT },
  );
  router.rpc(AppService.method.listApps, apps.list);
  router.rpc(AppService.method.createApp, apps.create);
  router.rpc(AppService.method.getApp, apps.get);
  router.rpc(AppService.method.createTestApp, apps.createTest);
  router.rpc(AppService.method.setTestAppLifetime, apps.setTestLifetime);
  router.rpc(AppService.method.createTestAppLink, apps.createTestLink);
  router.rpc(AppService.method.rollbackApp, apps.rollback);
  router.rpc(AppService.method.renameApp, apps.rename);
  router.rpc(AppService.method.archiveApp, (input) =>
    apps.setArchived(input, true),
  );
  router.rpc(AppService.method.unarchiveApp, (input) =>
    apps.setArchived(input, false),
  );
  router.rpc(AppService.method.deleteApp, apps.delete);
  router.rpc(AppService.method.deleteAppSqlDatabase, (input) =>
    apps.deleteDatabase(input, deleteAppDatabase),
  );
  router.rpc(AppService.method.deleteAppDataTableDatabase, (input) =>
    apps.deleteDatabase(input, deleteAppDataDatabase),
  );
  router.rpc(AppService.method.runAppCronJob, apps.runCronJob);
  router.rpc(AppService.method.listAppCronRuns, apps.listCronRuns);
  registerAppDeploymentApi(router, deployBodyLimit);
  registerAppPackageApi(router);
  registerAppNativeGrantApi(router);
  registerAppGlanceApi(router);
  router.rpc(AuthService.method.getStatus, (_input, context) => {
    const status = context.values.get(publicApiContext).status;
    if (!status) throw publicApiError('UNAUTHORIZED');
    const expiresAt = status.expiresAt ?? undefined;
    if (status.credentialType === 'session')
      return {
        expiresAt,
        credential: { case: 'session', value: { user: status.user } },
      };
    if (status.credentialType === 'api-key')
      return {
        expiresAt,
        credential: {
          case: 'apiKey',
          value: {
            user: status.user,
            id: status.key.id,
            name: status.key.name ?? undefined,
          },
        },
      };
    return { expiresAt, credential: { case: 'run', value: status.context } };
  });
  registerNotificationApi(router);
  router.service(SdkService, {
    getSdk: async () => {
      // The interceptor validates the closed set before any domain access.
      const result = await sdkPayload();
      return {
        files: files(result),
        tooling: {
          ...result.tooling,
          nshVersion: NSH_VERSION,
          builderEnabled: builderConfigured(),
        },
      };
    },
  });
}
