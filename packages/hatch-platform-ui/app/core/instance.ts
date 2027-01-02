/**
 * The instance, as the platform UI reaches it: Connect JSON at `/api/rpc`
 * for chats, and the Agent run routes under `/api/agent` (create, cancel,
 * answer, attachments and the event stream), as the Mobile app does
 * (`docs/platform-api.md`). Every request carries the user's session token
 * as `Authorization: Bearer`; a refused token is reported once through
 * `onUnauthenticated`, so the host can sign in again.
 */
import {
  UiError,
  UnauthenticatedError,
  abortError,
  errorCodeOf,
  throwIfAborted,
} from './errors';
import type { ProviderRefusal } from './errors';
import {
  readAccountUser,
  readAppTheme,
  readLanguage,
  readMessageMode,
  readSavedTheme,
  readServerBuild,
  readThemePage,
  readThemeSettings,
  readThemedApps,
} from './account';
import type {
  AccountUser,
  AppThemeChange,
  AppThemeSettings,
  Language,
  MessageMode,
  ServerBuild,
  ThemeChoice,
  ThemeChange,
  ThemeSettings,
  ThemedApp,
} from './account';
import { readThemeProblems } from './theme-document';
import type { ThemeDocument, ThemeProblem } from './theme-document';
import {
  readBackend,
  readBackends,
  readBuilderOverview,
  readRunnerStatus,
} from './status';
import type { AppBackend, BuilderOverview, RunnerStatus } from './status';
import {
  readAppTasks,
  readStartedRun,
  readAppRuns,
  readTaskRun,
  readTaskRuns,
} from './tasks';
import type { AppRunPage, AppTasks, TaskRunDetail, TaskRunPage } from './tasks';
import { readAppDetail, readAppList } from './apps';
import { envelope, readConnectStream } from './connect-stream';
import {
  deskChange,
  readAvailableWidgets,
  readDashboardDetail,
  readDashboardList,
  readDashboardUpdate,
  readPinned,
  readPins,
} from './desk';
import type {
  AvailableWidget,
  DashboardDetail,
  DashboardSummary,
  DeskChange,
  PinnedApp,
} from './desk';
import type { LayoutRequest } from './dashboard-draft';
import { readHandoff } from './handoff';
import type { Handoff } from './handoff';
import { messageParts } from './mentions';
import type { AppMention, MessageText, PendingFiles } from './mentions';
import type { AppSummary } from './apps';
import {
  answersToJson,
  readAnswer,
  readCurrentDevice,
  readNotificationDetail,
  changesTheme,
  filterSource,
  readNotificationEvent,
  saysAppsChanged,
  readNotificationPage,
  readReadState,
  readSources,
  readVersionsPage,
} from './notifications';
import type {
  NotificationAnswer,
  NotificationDetail,
  NotificationEvent,
  NotificationFilters,
  NotificationPage,
  NotificationReadState,
  NotificationSources,
  NotificationVersionsPage,
  PushDevice,
  ReadFrom,
} from './notifications';
import {
  homepageInput,
  readApiKeys,
  readAppRoutes,
  readAvatarPath,
  readBackgroundMinutes,
  readCreatedApiKey,
  readHomepage,
  readHomepageSettings,
  readLoginSessions,
  readPasskeys,
} from './own-account';
import type {
  ApiKey,
  AppRoute,
  Homepage,
  HomepageSettings,
  HomepageTarget,
  LoginSession,
  OwnPage,
  Passkey,
} from './own-account';
import type { ReplyAnswers } from './shared/reply.gen';
import { readEventStream, streamRunEvents } from './stream';
import type { StreamOptions, StreamResult } from './stream';
import {
  readModelCatalog,
  readPending,
  readSessionDetail,
  readSessionPage,
  record,
} from './types';
import type {
  AskAnswer,
  ModelCatalog,
  ModelSelection,
  PendingMessages,
  SessionDetail,
  SessionPage,
  StoredAttachment,
} from './types';

export type InstanceOptions = {
  origin: string;
  /** The current token: the host may replace it while the UI runs. `null`:
   * the browser sends the session's cookie. */
  token: () => string | null;
  /** The instance refused `token`, the one the request carried (the host
   * may have replaced it meanwhile). */
  onUnauthenticated?: (token: string | null) => void;
  /** Defaults to the global `fetch`. */
  fetch?: typeof fetch;
  /** Sends a file as one body: browsers stream none, or only over HTTP/2. */
  wholeUploads?: boolean;
};

export type RunCreated = {
  runId: string;
  startedAt: string;
  userTurn: number | null;
};

/** The tray after a change to it, and the run that change started. */
export type PendingResult = {
  pending: PendingMessages;
  startedRunId: string | null;
};

/** An environment value the Agent asked for, as the user gives it.
 * `secret` keeps it from the model (the Web's "Keep private"). */
export type EnvEntry = { key: string; value: string; secret: boolean };

/** A photo the model sees, as the run API takes it. */
export type MessageImage = { data: string; mimeType: string };

export type NewMessage = ModelSelection & {
  text: string;
  /** The Apps the text mentions, in its order. */
  mentions: AppMention[];
  attachmentIds: string[];
  images: MessageImage[];
  /** The same for every send of one draft: the instance sends it once. */
  clientMessageId: string;
};

/** The model a request names. A level goes only when one is chosen: an
 * instance from before levels refuses the field. */
const modelFields = ({ providerId, modelId, thinkingLevel }: ModelSelection) =>
  thinkingLevel
    ? { providerId, modelId, thinkingLevel }
    : { providerId, modelId };

const REQUEST_TIMEOUT_MS = 30_000;
/** The instance sends a platform event heartbeat every 20 seconds. */
const EVENTS_IDLE_MS = 50_000;
/** The largest App icon the UI shows: the instance stores them re-encoded
 * at most 256 pixels wide. */
const MAX_ICON_BYTES = 512 * 1024;
/** What the Agent can look at (`MAX_IMAGE_FILE_BYTES` of the platform). */
const MAX_STEP_PICTURE_BYTES = 3_700_000;
/** An upload's deadline: a minute for its answer, plus the time its file
 * takes at a slow connection's rate. The runtime reports no transport
 * progress (a file stream may hand over the whole file as one chunk), so a
 * large file gets longer, and a stalled upload still ends. */
const UPLOAD_ANSWER_MS = 60_000;
const UPLOAD_MIN_BYTES_PER_MS = 16; // 16 KB/s
export function uploadDeadlineMs(size: number): number {
  return (
    UPLOAD_ANSWER_MS + Math.ceil(Math.max(0, size) / UPLOAD_MIN_BYTES_PER_MS)
  );
}

/** A URL's origin as the URL standard writes it; `null` when unreadable. */
function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** The run a start or a retry answered; `null` when unreadable. */
function runCreated(answer: unknown): RunCreated | null {
  if (
    !record(answer) ||
    typeof answer.runId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,256}$/.test(answer.runId) ||
    typeof answer.startedAt !== 'string'
  )
    return null;
  return {
    runId: answer.runId,
    startedAt: answer.startedAt,
    userTurn: typeof answer.userTurn === 'number' ? answer.userTurn : null,
  };
}

function pathId(id: string): string {
  if (!/^[A-Za-z0-9_-]{1,256}$/.test(id))
    throw new UiError('invalid', 'Invalid id.');
  return id;
}

type PublicError = {
  code?: string;
  widgets?: string[];
  refusal?: ProviderRefusal;
};

/** What the platform says of its own in a Connect error, in the `debug` of
 * its details: its code, where that says more than Connect's
 * (`PublicError`), the widgets a dashboard was refused for and what an AI
 * provider answered. */
function publicErrorOf(body: unknown): PublicError {
  const said: PublicError = {};
  if (!record(body) || !Array.isArray(body.details)) return said;
  for (const detail of body.details) {
    if (!record(detail) || !record(detail.debug)) continue;
    const { code, details, status, widgetIds } = detail.debug;
    if (detail.type === 'hatch.platform.v1.PublicError') {
      if (typeof code === 'string') said.code = code;
    } else if (
      detail.type === 'hatch.platform.v1.DashboardWidgetsUnavailable' &&
      Array.isArray(widgetIds)
    )
      said.widgets = widgetIds.filter((id) => typeof id === 'string');
    else if (detail.type === 'hatch.platform.v1.ProviderListRefused')
      said.refusal = {
        status: typeof status === 'number' ? status : 0,
        details: typeof details === 'string' ? details : '',
      };
  }
  return said;
}

export class Instance {
  readonly origin: string;
  private readonly token: () => string | null;
  private readonly fetcher: typeof fetch;
  private readonly onUnauthenticated?: (token: string | null) => void;
  private readonly wholeUploads: boolean;

  constructor(options: InstanceOptions) {
    this.origin = options.origin;
    this.token = options.token;
    this.fetcher = options.fetch ?? ((input, init) => fetch(input, init));
    this.onUnauthenticated = options.onUnauthenticated;
    this.wholeUploads = options.wholeUploads ?? false;
  }

  /** Requests that have not finished, so `dispose` can end them. */
  private readonly pending = new Set<AbortController>();
  private disposed = false;

  /** Ends every request in flight and refuses new ones: the user signed
   * out or the host switched user or instance. */
  dispose(): void {
    this.disposed = true;
    for (const controller of this.pending) controller.abort();
    this.pending.clear();
  }

  /**
   * One request, read by `read` while its deadline and cancellation still
   * hold, so a server that sends headers and then stalls cannot leave it
   * pending. A 401 is reported and thrown as `unauthenticated`; a transport
   * failure, before or after the headers, is `network`, and an abort by the
   * caller (or `dispose`) is `cancelled`.
   */
  private async request<T>(
    path: string,
    init: RequestInit & {
      timeoutMs?: number;
      /** The body, where it takes time to make: within the deadline, and
       * until `signal` stops it. */
      prepare?: (signal: AbortSignal) => Promise<Blob>;
    },
    read: (response: Response) => Promise<T>,
  ): Promise<T> {
    if (this.disposed) throw abortError();
    const controller = new AbortController();
    const outer = init.signal;
    const abort = () => controller.abort();
    outer?.addEventListener('abort', abort, { once: true });
    this.pending.add(controller);
    const timer =
      init.timeoutMs === 0
        ? undefined
        : setTimeout(abort, init.timeoutMs ?? REQUEST_TIMEOUT_MS);
    const stopped = () => this.disposed || Boolean(outer?.aborted);
    // Read once: a 401 reports the token this request carried.
    const token = this.token();
    try {
      throwIfAborted(outer ?? undefined);
      let response: Response;
      try {
        response = await this.fetcher(`${this.origin}${path}`, {
          ...init,
          ...(init.prepare
            ? { body: await init.prepare(controller.signal) }
            : {}),
          signal: controller.signal,
          headers: {
            ...(init.headers as Record<string, string> | undefined),
            ...(token === null ? {} : { authorization: `Bearer ${token}` }),
          },
          // The session goes to the instance only: never through a redirect
          // or a cache, and either as the token or as the cookie.
          redirect: 'error',
          credentials: token === null ? 'same-origin' : 'omit',
          cache: 'no-store',
        });
      } catch (error) {
        if (stopped()) throw abortError();
        throw new UiError(
          'network',
          `The instance did not answer: ${String((error as Error)?.message ?? error)}`,
        );
      }
      // For a runtime that follows redirects anyway.
      if (
        response.redirected ||
        (response.url !== '' &&
          response.url !== undefined &&
          originOf(response.url) !== originOf(this.origin)) ||
        (response.status >= 300 && response.status < 400)
      ) {
        void response.body?.cancel().catch(() => undefined);
        throw new UiError(
          'redirect_blocked',
          'The instance tried to redirect a request.',
          response.status,
        );
      }
      if (response.status === 401) {
        void response.body?.cancel().catch(() => undefined);
        if (!stopped()) this.onUnauthenticated?.(token);
        throw new UnauthenticatedError(token);
      }
      try {
        return await read(response);
      } catch (error) {
        if (stopped()) throw abortError();
        if (error instanceof UiError) throw error;
        throw new UiError(
          'network',
          `The answer broke off: ${String((error as Error)?.message ?? error)}`,
          response.status,
        );
      }
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      outer?.removeEventListener('abort', abort);
      this.pending.delete(controller);
    }
  }

  /** A JSON answer, or the error a failed one names. */
  private async json(response: Response): Promise<unknown> {
    const text = await response.text();
    let body: unknown = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        if (response.ok)
          throw new UiError(
            'invalid_response',
            'The instance sent an unreadable answer.',
            response.status,
          );
      }
    }
    if (!response.ok) {
      // Connect errors name their code in the body, the run routes in a
      // header.
      const code =
        (record(body) ? body.code : undefined) ??
        response.headers.get('hatch-error-code') ??
        undefined;
      const message =
        record(body) && typeof body.message === 'string'
          ? body.message
          : record(body) && typeof body.error === 'string'
            ? body.error
            : `HTTP ${response.status}`;
      const said = publicErrorOf(body);
      throw new UiError(
        errorCodeOf(response.status, code, said.code),
        message,
        response.status,
        said.widgets,
        said.refusal,
        typeof code === 'string',
      );
    }
    return body;
  }

  /** A Connect unary call in JSON. */
  async rpc(
    service: string,
    method: string,
    input: Record<string, unknown>,
    signal?: AbortSignal,
    timeoutMs?: number,
  ): Promise<unknown> {
    return this.request(
      `/api/rpc/hatch.platform.v1.${service}/${method}`,
      {
        timeoutMs,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'connect-protocol-version': '1',
        },
        body: JSON.stringify(input),
        signal,
      },
      (response) => this.json(response),
    );
  }

  /** A Connect call the instance answers with messages until it has no more,
   * over one connection. It says something at least every `idleTimeoutMs`. */
  async streamRpc(
    service: string,
    method: string,
    input: Record<string, unknown>,
    options: {
      signal?: AbortSignal;
      idleTimeoutMs: number;
      onMessage: (message: unknown) => void;
    },
  ): Promise<void> {
    // The deadline covers the headers; the stream has its own.
    const body = await this.request(
      `/api/rpc/hatch.platform.v1.${service}/${method}`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/connect+json',
          'connect-protocol-version': '1',
        },
        body: envelope(input),
        signal: options.signal,
      },
      async (response) => {
        if (!response.ok) await this.json(response);
        if (
          response.body &&
          response.headers
            .get('content-type')
            ?.toLowerCase()
            .startsWith('application/connect+json')
        )
          return response.body;
        void response.body?.cancel().catch(() => undefined);
        throw new UiError(
          'invalid_response',
          'The instance did not return a stream.',
          response.status,
        );
      },
    );
    await readConnectStream(
      body,
      {
        signal: options.signal,
        idleTimeoutMs: options.idleTimeoutMs,
        idleMessage: 'The stream stopped responding.',
        brokenMessage: 'The stream was interrupted.',
      },
      options.onMessage,
      (error) =>
        new UiError(
          errorCodeOf(0, error.code, publicErrorOf(error).code),
          typeof error.message === 'string' ? error.message : 'It failed.',
        ),
    );
  }

  private async post(
    path: string,
    body: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> {
    return this.request(
      path,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      },
      (response) => this.json(response),
    );
  }

  async listSessions(
    page: { limit: number; cursor?: string | null },
    signal?: AbortSignal,
  ): Promise<SessionPage> {
    return readSessionPage(
      await this.rpc(
        'AgentService',
        'ListSessions',
        { limit: page.limit, ...(page.cursor ? { cursor: page.cursor } : {}) },
        signal,
      ),
    );
  }

  async session(id: string, signal?: AbortSignal): Promise<SessionDetail> {
    return readSessionDetail(
      await this.rpc('AgentService', 'GetSession', { id }, signal),
    );
  }

  /** A new, empty chat with the model it starts with; its id. */
  async createSession(
    model: ModelSelection,
    signal?: AbortSignal,
  ): Promise<string> {
    const answer = await this.rpc(
      'AgentService',
      'CreateSession',
      modelFields(model),
      signal,
    );
    const id = record(answer) ? answer.id : undefined;
    if (typeof id !== 'string' || !id)
      throw new UiError('invalid_response', 'The instance sent no chat.');
    return id;
  }

  async renameSession(
    id: string,
    title: string,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.rpc('AgentService', 'RenameSession', { id, title }, signal);
  }

  async deleteSession(id: string, signal?: AbortSignal): Promise<void> {
    await this.rpc('AgentService', 'DeleteSession', { id }, signal);
  }

  /** Every App the instance lists (`AppService.ListApps`, unpaged). */
  async listApps(signal?: AbortSignal): Promise<AppSummary[]> {
    return readAppList(await this.rpc('AppService', 'ListApps', {}, signal));
  }

  /** One App, with its frontend runtime (`GetApp`), by its id or slug, also
   * a slug it had before a rename: a link may still name that one. */
  async app(id: string, signal?: AbortSignal): Promise<AppSummary> {
    return readAppDetail(
      await this.rpc('AppService', 'GetApp', { id, byAddress: true }, signal),
    );
  }

  /** The tasks the App `id` runs now, and how busy they are. */
  async appTasks(id: string, signal?: AbortSignal): Promise<AppTasks> {
    return readAppTasks(
      await this.rpc('AppService', 'ListAppTasks', { id }, signal),
    );
  }

  /** Starts `task` with `input`: it waits its turn, or failed at once when
   * the instance did not take the input. */
  async runTask(
    id: string,
    task: string,
    input: Record<string, unknown>,
  ): Promise<{ runId: string; rejected: boolean }> {
    return readStartedRun(
      await this.rpc('AppService', 'RunAppTask', { id, task, input }),
    );
  }

  /** A page of the runs of the App `id`, or of one `task` of it. */
  async taskRuns(
    id: string,
    page: { task?: string; limit: number; cursor?: string | null },
    signal?: AbortSignal,
  ): Promise<TaskRunPage> {
    return readTaskRuns(
      await this.rpc(
        'AppService',
        'ListAppTaskRuns',
        {
          id,
          limit: page.limit,
          ...(page.task ? { task: page.task } : {}),
          ...(page.cursor ? { cursor: page.cursor } : {}),
        },
        signal,
      ),
    );
  }

  /** A page of the runs of every App. */
  async allTaskRuns(
    page: { limit: number; cursor?: string | null },
    signal?: AbortSignal,
  ): Promise<AppRunPage> {
    return readAppRuns(
      await this.rpc(
        'AppService',
        'ListTaskRuns',
        {
          limit: page.limit,
          ...(page.cursor ? { cursor: page.cursor } : {}),
        },
        signal,
      ),
    );
  }

  async taskRun(
    id: string,
    runId: string,
    signal?: AbortSignal,
  ): Promise<TaskRunDetail> {
    return readTaskRun(
      await this.rpc('AppService', 'GetAppTaskRun', { id, runId }, signal),
    );
  }

  /** Answers whether it stopped: `false` when it had ended before. */
  async cancelTaskRun(id: string, runId: string): Promise<boolean> {
    const answer = await this.rpc('AppService', 'CancelAppTaskRun', {
      id,
      runId,
    });
    return record(answer) && answer.canceled === true;
  }

  /** The secret the webhooks of the App `id` take now; `null` where none of
   * them asks for one, or the App has none yet. */
  async webhookSecret(
    id: string,
    signal?: AbortSignal,
  ): Promise<string | null> {
    const answer = await this.rpc(
      'AppService',
      'GetAppWebhookSecret',
      { id },
      signal,
    );
    if (record(answer)) {
      if (typeof answer.secret === 'string' && answer.secret)
        return answer.secret;
      if (answer.state === 'missing' || answer.state === 'unused') return null;
    }
    throw new UiError('invalid_response', 'The instance sent no secret.');
  }

  /** Replaces the secret of every webhook of the App `id`. */
  async newWebhookSecret(id: string): Promise<void> {
    await this.rpc('AppService', 'RotateAppWebhookSecret', { id });
  }

  /** The user's dashboards in their order (`ListDashboards`, unpaged). */
  async listDashboards(signal?: AbortSignal): Promise<DashboardSummary[]> {
    return readDashboardList(
      await this.rpc('DashboardService', 'ListDashboards', {}, signal),
    );
  }

  /** One dashboard's widgets and layouts (`GetDashboard`). */
  async dashboard(id: string, signal?: AbortSignal): Promise<DashboardDetail> {
    return readDashboardDetail(
      await this.rpc('DashboardService', 'GetDashboard', { id }, signal),
    );
  }

  /** Sets how often the dashboard refreshes its widgets; 0 turns it off
   * (`UpdateDashboard`'s `autoRefreshSeconds`, as the Web and the CLI's
   * `hatch dashboard update --auto-refresh` set it). */
  async setDashboardRefresh(
    id: string,
    seconds: number,
    signal?: AbortSignal,
  ): Promise<DashboardSummary> {
    return readDashboardUpdate(
      await this.rpc(
        'DashboardService',
        'UpdateDashboard',
        { id, autoRefreshSeconds: seconds },
        signal,
      ),
    );
  }

  /** Makes a dashboard without widgets, pinned and last in the user's
   * order (`CreateDashboard`). */
  async createDashboard(
    name: string,
    signal?: AbortSignal,
  ): Promise<DashboardSummary> {
    return readDashboardUpdate(
      await this.rpc('DashboardService', 'CreateDashboard', { name }, signal),
    );
  }

  /** Changes a dashboard's name or description; an empty description
   * clears it (`UpdateDashboard`). */
  async updateDashboard(
    id: string,
    changes: { name?: string; description?: string },
    signal?: AbortSignal,
  ): Promise<DashboardSummary> {
    return readDashboardUpdate(
      await this.rpc(
        'DashboardService',
        'UpdateDashboard',
        { id, ...changes },
        signal,
      ),
    );
  }

  /** Deletes a dashboard with its layout; the last one stays
   * (`DeleteDashboard`). */
  async deleteDashboard(id: string, signal?: AbortSignal): Promise<void> {
    await this.rpc('DashboardService', 'DeleteDashboard', { id }, signal);
  }

  /** The widgets the Apps offer (`ListAvailableWidgets`, unpaged). */
  async availableWidgets(signal?: AbortSignal): Promise<AvailableWidget[]> {
    return readAvailableWidgets(
      await this.rpc('DashboardService', 'ListAvailableWidgets', {}, signal),
    );
  }

  /** Saves a dashboard's widgets and its layouts as one change; answers the
   * dashboard as saved (`SaveDashboardLayout`, the CLI's `hatch dashboard
   * save`). A `conflict` when it changed since the request's revision, or a
   * widget is no longer offered: nothing is saved. */
  async saveDashboardLayout(
    request: LayoutRequest,
    signal?: AbortSignal,
  ): Promise<DashboardDetail> {
    return readDashboardDetail(
      await this.rpc(
        'DashboardService',
        'SaveDashboardLayout',
        request,
        signal,
      ),
    );
  }

  /** Pins or unpins a dashboard for the user (`SetDashboardPinned`). */
  async setDashboardPinned(
    dashboardId: string,
    pinned: boolean,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.rpc(
      'PinService',
      'SetDashboardPinned',
      { dashboardId, pinned },
      signal,
    );
  }

  /** Puts a dashboard just before or after another in the order the user has
   * by then (`MoveDashboard`). */
  async moveDashboard(
    dashboardId: string,
    side: 'before' | 'after',
    other: string,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.rpc(
      'PinService',
      'MoveDashboard',
      {
        dashboardId,
        ...(side === 'before' ? { beforeId: other } : { afterId: other }),
      },
      signal,
    );
  }

  /** The pinned Apps in the user's order (`ListPins`, unpaged). */
  async listPins(signal?: AbortSignal): Promise<PinnedApp[]> {
    return readPins(await this.rpc('PinService', 'ListPins', {}, signal));
  }

  /** Pins the App at its home, or finds its pin (`PinApp` `ifAbsent`);
   * `again` makes one more in any case. */
  async pinApp(
    appId: string,
    { again }: { again: boolean },
    signal?: AbortSignal,
  ): Promise<PinnedApp> {
    return readPinned(
      await this.rpc(
        'PinService',
        'PinApp',
        { app: appId, ...(again ? {} : { ifAbsent: true }) },
        signal,
      ),
    );
  }

  /** Changes a pin's name, the page it opens (`''` its App's home), or both
   * (`UpdateAppPin`). */
  async updatePin(
    id: string,
    { label, route }: { label?: string; route?: string },
    signal?: AbortSignal,
  ): Promise<PinnedApp> {
    return readPinned(
      await this.rpc(
        'PinService',
        'UpdateAppPin',
        {
          id,
          ...(label === undefined ? {} : { label }),
          ...(route === undefined ? {} : { entryHash: route }),
        },
        signal,
      ),
    );
  }

  /** Puts the pins in this order (`ReorderAppPins`). */
  async reorderPins(pinIds: string[], signal?: AbortSignal): Promise<void> {
    await this.rpc('PinService', 'ReorderAppPins', { pinIds }, signal);
  }

  /** Removes one pin (`UnpinApp` `pinId`). */
  async unpin(pinId: string, signal?: AbortSignal): Promise<void> {
    await this.rpc('PinService', 'UnpinApp', { pinId }, signal);
  }

  /** Removes every pin of the App (`UnpinApp` `app`). */
  async unpinApp(appId: string, signal?: AbortSignal): Promise<void> {
    await this.rpc('PinService', 'UnpinApp', { app: appId }, signal);
  }

  /** A one-use ticket that signs a web view in to the instance as this
   * session (`AuthService.CreateHandoff`): the ticket is POSTed, never put
   * in an address. */
  async createHandoff(signal?: AbortSignal): Promise<Handoff> {
    return readHandoff(
      await this.rpc('AuthService', 'CreateHandoff', {}, signal),
      this.origin,
    );
  }

  /** An App's icon (`AppSummary.iconPath`) at `size` pixels, as a `data:`
   * URL an `Avatar` shows: the address needs the token, which an image
   * URL cannot carry. `null` when it is not a PNG, JPEG or WebP image. */
  async appIcon(
    iconPath: string,
    size: 64 | 128 | 256,
    signal?: AbortSignal,
  ): Promise<string | null> {
    if (!/^\/api\/app\/[^/?#]+\/icon\?v=[A-Za-z0-9_-]+$/.test(iconPath))
      return null;
    return this.image(`${iconPath}&size=${size}`, signal);
  }

  /** The user's picture at 128 pixels, as `appIcon` reads one; `null`
   * while they have none. */
  async avatar(signal?: AbortSignal): Promise<string | null> {
    const path = readAvatarPath(
      await this.rpc('AccountService', 'GetAvatar', {}, signal),
    );
    return path
      ? this.image(`${path}&size=128`, signal, { missing: null })
      : null;
  }

  /** A picture the Agent looked at (`toolPicture`), the same way. */
  async stepPicture(id: string, signal?: AbortSignal): Promise<string | null> {
    return this.image(`/api/agent/attachments/${pathId(id)}`, signal, {
      missing: null,
      maxBytes: MAX_STEP_PICTURE_BYTES,
    });
  }

  /** Another user's picture (`Person.picture`) at 64 pixels, the same way. An
   * address outside the instance is none of ours to show. */
  async userPicture(
    path: string,
    signal?: AbortSignal,
  ): Promise<string | null> {
    return /^\/api\/users\/[^/?#]+\/avatar\?v=[A-Za-z0-9_-]+$/.test(path)
      ? this.image(`${path}&size=64`, signal, { missing: null })
      : null;
  }

  /** `base64`: a PNG, JPEG or WebP image of `MAX_AVATAR_BYTES` at most, which
   * the instance crops to a square. */
  async setAvatar(base64: string): Promise<void> {
    await this.rpc(
      'AccountService',
      'SetAvatar',
      { image: base64 },
      undefined,
      uploadDeadlineMs(base64.length),
    );
  }

  async clearAvatar(): Promise<void> {
    await this.rpc('AccountService', 'ClearAvatar', {});
  }

  /** A stored image as a `data:` URL; `null` when it is not a PNG, JPEG,
   * GIF or WebP image, or (with `missing`) when the instance has none. */
  async image(
    path: string,
    signal?: AbortSignal,
    options: { missing?: null; maxBytes?: number } = {},
  ): Promise<string | null> {
    return this.request(path, { method: 'GET', signal }, async (response) => {
      if (response.status === 404 && 'missing' in options) {
        void response.body?.cancel().catch(() => undefined);
        return null;
      }
      if (!response.ok) {
        await this.json(response);
        return null;
      }
      const type = (response.headers.get('content-type') ?? '')
        .split(';')[0]
        .trim()
        .toLowerCase();
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (
        !['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(
          type,
        ) ||
        bytes.byteLength === 0 ||
        bytes.byteLength > (options.maxBytes ?? MAX_ICON_BYTES)
      )
        return null;
      let binary = '';
      for (let index = 0; index < bytes.length; index += 0x8000)
        binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
      return `data:${type};base64,${btoa(binary)}`;
    });
  }

  /** Who the token belongs to, as the instance names them now. */
  async account(signal?: AbortSignal): Promise<AccountUser> {
    return readAccountUser(
      await this.rpc('AuthService', 'GetStatus', {}, signal),
    );
  }

  async setName(name: string): Promise<void> {
    await this.rpc('AccountService', 'SetName', { name });
  }

  /** Signs every other session of the user out. */
  async changePassword(current: string, next: string): Promise<void> {
    await this.rpc('AccountService', 'ChangePassword', {
      currentPassword: current,
      newPassword: next,
    });
  }

  /** All of a list about the user, page after page. */
  private async ownList<T>(
    method: string,
    read: (value: unknown) => OwnPage<T>,
    signal?: AbortSignal,
  ): Promise<T[]> {
    const all: T[] = [];
    let cursor: string | null = null;
    do {
      const page: OwnPage<T> = read(
        await this.rpc(
          'AccountService',
          method,
          { limit: 100, ...(cursor ? { cursor } : {}) },
          signal,
        ),
      );
      all.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor);
    return all;
  }

  loginSessions(signal?: AbortSignal): Promise<LoginSession[]> {
    return this.ownList('ListLoginSessions', readLoginSessions, signal);
  }

  async revokeLoginSession(sessionId: string): Promise<void> {
    await this.rpc('AccountService', 'RevokeLoginSession', { sessionId });
  }

  apiKeys(signal?: AbortSignal): Promise<ApiKey[]> {
    return this.ownList('ListApiKeys', readApiKeys, signal);
  }

  /** `expiresInSeconds: null`: never. The answer is the only one that holds
   * the key itself. */
  async createApiKey(
    name: string,
    expiresInSeconds: number | null,
  ): Promise<{ apiKey: ApiKey; key: string }> {
    return readCreatedApiKey(
      await this.rpc('AccountService', 'CreateApiKey', {
        name,
        ...(expiresInSeconds === null ? {} : { expiresInSeconds }),
      }),
    );
  }

  async revokeApiKey(apiKeyId: string): Promise<void> {
    await this.rpc('AccountService', 'RevokeApiKey', { apiKeyId });
  }

  passkeys(signal?: AbortSignal): Promise<Passkey[]> {
    return this.ownList('ListPasskeys', readPasskeys, signal);
  }

  async renamePasskey(passkeyId: string, name: string): Promise<void> {
    await this.rpc('AccountService', 'RenamePasskey', { passkeyId, name });
  }

  async deletePasskey(passkeyId: string): Promise<void> {
    await this.rpc('AccountService', 'DeletePasskey', { passkeyId });
  }

  /** The page Hatch opens on for the user. */
  async homepage(signal?: AbortSignal): Promise<HomepageSettings> {
    return readHomepageSettings(
      await this.rpc('PreferenceService', 'GetHomepage', {}, signal),
    );
  }

  async setHomepage(target: HomepageTarget): Promise<Homepage> {
    return readHomepage(
      await this.rpc('PreferenceService', 'SetHomepage', {
        target: homepageInput(target),
      }),
    );
  }

  /** The pages an App says it has. */
  async appRoutes(id: string, signal?: AbortSignal): Promise<AppRoute[]> {
    return readAppRoutes(
      await this.rpc('AppService', 'GetApp', { id }, signal),
    );
  }

  /** How long an App left in the background keeps running. */
  async backgroundMinutes(signal?: AbortSignal): Promise<number> {
    return readBackgroundMinutes(
      await this.rpc('PreferenceService', 'GetDeskPreferences', {}, signal),
    );
  }

  async setBackgroundMinutes(minutes: number): Promise<number> {
    return readBackgroundMinutes(
      await this.rpc('PreferenceService', 'UpdateDeskPreferences', {
        backgroundAppMinutes: minutes,
      }),
    );
  }

  /** The commit the instance runs. */
  async serverBuild(signal?: AbortSignal): Promise<ServerBuild> {
    return readServerBuild(
      await this.rpc('ServerService', 'GetServerInfo', {}, signal),
    );
  }

  /** The backend of every deployed App that has one, by App id. */
  async backends(signal?: AbortSignal): Promise<AppBackend[]> {
    const all: AppBackend[] = [];
    let cursor: string | null = null;
    do {
      const page = readBackends(
        await this.rpc(
          'AppService',
          'ListAppBackends',
          { limit: 100, ...(cursor ? { cursor } : {}) },
          signal,
        ),
      );
      all.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor);
    return all;
  }

  /** The backend of one App. One that is archived, was never deployed or has
   * no backend is refused. */
  async backend(appId: string, signal?: AbortSignal): Promise<AppBackend> {
    return readBackend(
      await this.rpc('AppService', 'GetAppBackend', { id: appId }, signal),
    );
  }

  async startBackend(appId: string, signal?: AbortSignal): Promise<AppBackend> {
    return readBackend(
      await this.rpc('AppService', 'StartAppBackend', { id: appId }, signal),
    );
  }

  /** Stops it once its requests are done; `force` ends those too. */
  async stopBackend(
    appId: string,
    force: boolean,
    signal?: AbortSignal,
  ): Promise<AppBackend> {
    return readBackend(
      await this.rpc(
        'AppService',
        'StopAppBackend',
        { id: appId, force },
        signal,
      ),
    );
  }

  async restartBackend(
    appId: string,
    signal?: AbortSignal,
  ): Promise<AppBackend> {
    return readBackend(
      await this.rpc('AppService', 'RestartAppBackend', { id: appId }, signal),
    );
  }

  /** The Builders, and the oldest deployments that have not finished. */
  async builderOverview(signal?: AbortSignal): Promise<BuilderOverview> {
    const [info, queue] = await Promise.all([
      this.rpc('ServerService', 'GetServerInfo', {}, signal),
      this.rpc('AppService', 'ListDeploymentQueue', { limit: 100 }, signal),
    ]);
    return readBuilderOverview(info, queue);
  }

  async cancelDeployment(
    appId: string,
    deploymentId: string,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.rpc(
      'AppService',
      'CancelAppDeployment',
      { id: appId, deploymentId },
      signal,
    );
  }

  /** The Agent Runners and the runs they carry. */
  async runnerStatus(signal?: AbortSignal): Promise<RunnerStatus> {
    return readRunnerStatus(
      await this.rpc('ServerService', 'GetAgentRunnerStatus', {}, signal),
    );
  }

  /** Hears how messages are delivered whenever the instance says it, on
   * whichever screen that was asked or changed. */
  onMessageMode: ((mode: MessageMode) => void) | null = null;

  private messageModeSaid(answer: unknown): MessageMode {
    const mode = readMessageMode(answer);
    this.onMessageMode?.(mode);
    return mode;
  }

  /** How a message sent while the Agent works is delivered. */
  async messageMode(signal?: AbortSignal): Promise<MessageMode> {
    return this.messageModeSaid(
      await this.rpc('PreferenceService', 'GetAgentPreferences', {}, signal),
    );
  }

  async setMessageMode(
    messageMode: MessageMode,
    signal?: AbortSignal,
  ): Promise<MessageMode> {
    return this.messageModeSaid(
      await this.rpc(
        'PreferenceService',
        'UpdateAgentPreferences',
        { messageMode },
        signal,
      ),
    );
  }

  /** A call about the user's own settings, which every user has: an
   * instance that finds nothing has no such call yet (it answers both with
   * `not_found`). */
  private async ownRpc(
    service: string,
    method: string,
    input: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    try {
      return await this.rpc(service, method, input, signal);
    } catch (error) {
      if (error instanceof UiError && error.code === 'not_found')
        throw new UiError('outdated', error.message, error.status);
      throw error;
    }
  }

  /** The language the user picked; `null` while they picked none. */
  async language(signal?: AbortSignal): Promise<Language | null> {
    return readLanguage(
      await this.ownRpc(
        'PreferenceService',
        'GetInterfacePreferences',
        {},
        signal,
      ),
    );
  }

  /** `null` picks none: each client follows its device again. */
  async setLanguage(
    language: Language | null,
    signal?: AbortSignal,
  ): Promise<Language | null> {
    const saved = readLanguage(
      await this.ownRpc(
        'PreferenceService',
        'UpdateInterfacePreferences',
        language === null ? { clearLanguage: true } : { language },
        signal,
      ),
    );
    // An instance that does not know the field yet changes nothing.
    if (language === null && saved !== null)
      throw new UiError('outdated', 'The instance cannot forget a language.');
    return saved;
  }

  /** The user's theme and accent. */
  async themeSettings(signal?: AbortSignal): Promise<ThemeSettings> {
    return readThemeSettings(
      await this.rpc('ThemeService', 'GetTheme', {}, signal),
    );
  }

  /** Every theme of the library, presets first. */
  async themes(signal?: AbortSignal): Promise<ThemeChoice[]> {
    const all: ThemeChoice[] = [];
    let cursor: string | null = null;
    // The library is small; a cursor that never ends stops here.
    for (let page = 0; page < 20; page++) {
      const answer = readThemePage(
        await this.rpc(
          'ThemeService',
          'ListThemes',
          cursor ? { limit: 200, cursor } : { limit: 200 },
          signal,
        ),
      );
      all.push(...answer.themes);
      cursor = answer.nextCursor;
      if (!cursor) break;
    }
    return all;
  }

  /** Makes `theme` the user's, or picks an accent (`''` for none). */
  async setTheme(
    change: ThemeChange,
    signal?: AbortSignal,
  ): Promise<ThemeSettings> {
    const input = !('accent' in change)
      ? change
      : change.accent
        ? { accent: change.accent }
        : { clearAccent: true };
    return readThemeSettings(
      await this.rpc('ThemeService', 'SetTheme', input, signal),
    );
  }

  /** What is wrong with a theme; none when it can be saved.
   * `withCurrentAccent`: with the user's accent over it too, as the instance
   * checks the theme they use. */
  async checkTheme(
    document: ThemeDocument,
    withCurrentAccent: boolean,
  ): Promise<ThemeProblem[]> {
    return readThemeProblems(
      await this.rpc('ThemeService', 'ValidateTheme', {
        document,
        withCurrentAccent,
      }),
    );
  }

  /** Adds a theme to the library everyone shares; the user's stays. */
  async createTheme(document: ThemeDocument): Promise<ThemeChoice> {
    return readSavedTheme(
      await this.rpc('ThemeService', 'CreateTheme', { document }),
    );
  }

  /** Replaces a custom theme, for everyone who uses it. */
  async updateTheme(id: string, document: ThemeDocument): Promise<ThemeChoice> {
    return readSavedTheme(
      await this.rpc('ThemeService', 'UpdateTheme', { id, document }),
    );
  }

  async deleteTheme(id: string): Promise<void> {
    await this.rpc('ThemeService', 'DeleteTheme', { id });
  }

  /** What the user gave one App. */
  async appTheme(
    appId: string,
    signal?: AbortSignal,
  ): Promise<AppThemeSettings> {
    return readAppTheme(
      await this.rpc('ThemeService', 'GetAppTheme', { app: appId }, signal),
    );
  }

  async setAppTheme(
    appId: string,
    change: AppThemeChange,
    signal?: AbortSignal,
  ): Promise<AppThemeSettings> {
    const app = { app: appId };
    if (change === 'reset')
      return readAppTheme(
        await this.rpc('ThemeService', 'ResetAppTheme', app, signal),
      );
    const input =
      'theme' in change
        ? change.theme === null
          ? { clearTheme: true }
          : change
        : change.accent === null
          ? { clearAccent: true }
          : change;
    return readAppTheme(
      await this.rpc(
        'ThemeService',
        'SetAppTheme',
        { ...app, ...input },
        signal,
      ),
    );
  }

  /** The Apps the user gave a theme or an accent; none on an instance older
   * than those. */
  async themedApps(signal?: AbortSignal): Promise<ThemedApp[]> {
    const all: ThemedApp[] = [];
    let cursor: string | null = null;
    do {
      const answer = readThemedApps(
        await this.rpc(
          'ThemeService',
          'ListAppThemes',
          cursor ? { limit: 200, cursor } : { limit: 200 },
          signal,
        ).catch((error: unknown) => {
          if (error instanceof UiError && error.code === 'not_found') return {};
          throw error;
        }),
      );
      all.push(...answer.apps);
      cursor = answer.nextCursor === cursor ? null : answer.nextCursor;
    } while (cursor);
    return all;
  }

  /** An App's theme as the hosts read it, to draw. */
  async nativeTheme(appId: string, signal?: AbortSignal): Promise<unknown> {
    return this.request(
      `/api/theme/native?app=${encodeURIComponent(appId)}`,
      { method: 'GET', signal },
      (response) => this.json(response),
    );
  }

  /** The models messages can use and the instance's default. */
  async modelCatalog(signal?: AbortSignal): Promise<ModelCatalog> {
    return readModelCatalog(
      await this.rpc('AgentService', 'GetModelCatalog', {}, signal),
    );
  }

  /**
   * Starts a run with a message. A request whose answer is lost may have
   * started it: that is `ambiguous_run`, and the caller reads the chat
   * before sending again. `null`: an earlier send of the same message
   * (`clientMessageId`) is waiting in the chat's queue; nothing started.
   */
  async createRun(
    sessionId: string,
    message: NewMessage,
    signal?: AbortSignal,
  ): Promise<RunCreated | null> {
    let answer: unknown;
    try {
      answer = await this.post(
        '/api/agent/runs',
        { sessionId, ...this.messageBody(message) },
        signal,
      );
    } catch (error) {
      if (
        error instanceof UiError &&
        (error.code === 'network' || error.code === 'invalid_response')
      )
        throw new UiError(
          'ambiguous_run',
          'The run may have started. Read the chat before sending again.',
        );
      throw error;
    }
    if (record(answer) && answer.queued === true) return null;
    const run = runCreated(answer);
    if (!run)
      throw new UiError(
        'ambiguous_run',
        'The instance sent an invalid run. Read the chat before sending again.',
      );
    return run;
  }

  /** The body of a new message, as the run and tray routes take it. */
  private messageBody(message: NewMessage) {
    return {
      ...modelFields(message),
      clientMessageId: message.clientMessageId,
      content: messageParts(message),
      attachmentIds: message.attachmentIds,
      ...(message.images.length ? { images: message.images } : {}),
    };
  }

  /** The tray after a change, as the instance answers it. */
  private pendingResult(answer: unknown): PendingResult {
    const started = record(answer) ? answer.startedRunId : undefined;
    if (
      !record(answer) ||
      !record(answer.pending) ||
      (started !== undefined &&
        started !== null &&
        (typeof started !== 'string' ||
          !/^[A-Za-z0-9_-]{1,256}$/.test(started)))
    )
      throw new UiError(
        'invalid_response',
        'The instance sent an invalid message list.',
      );
    return {
      pending: readPending(answer.pending),
      startedRunId: typeof started === 'string' ? started : null,
    };
  }

  /**
   * Sends a message while the chat's run works: it waits in the chat's
   * tray and is delivered in `mode`, else as the user prefers it (an idle
   * chat takes it at once: `startedRunId`). A request whose answer is lost may
   * have queued it: that is `ambiguous_run`, as for `createRun`.
   */
  async enqueueMessage(
    sessionId: string,
    message: NewMessage,
    mode?: MessageMode,
  ): Promise<PendingResult> {
    let answer: unknown;
    try {
      answer = await this.post(
        `/api/agent/sessions/${pathId(sessionId)}/pending`,
        { ...this.messageBody(message), ...(mode ? { mode } : {}) },
      );
    } catch (error) {
      if (
        error instanceof UiError &&
        (error.code === 'network' || error.code === 'invalid_response')
      )
        throw new UiError(
          'ambiguous_run',
          'The message may have been queued. Read the chat before sending again.',
        );
      throw error;
    }
    try {
      return this.pendingResult(answer);
    } catch {
      throw new UiError(
        'ambiguous_run',
        'The instance sent an invalid message list. Read the chat before sending again.',
      );
    }
  }

  /** Changes a waiting message: its text (its photos and files stay) or
   * how it is delivered. */
  async updatePendingMessage(
    sessionId: string,
    messageId: string,
    change: (MessageText & PendingFiles) | { mode: MessageMode },
    signal?: AbortSignal,
  ): Promise<PendingResult> {
    return this.pendingResult(
      await this.request(
        `/api/agent/sessions/${pathId(sessionId)}/pending/${pathId(messageId)}`,
        {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(
            'text' in change
              ? // As a new message: no text is no text part, so a message
                // of files only stays one.
                {
                  content: messageParts(change),
                  ...(change.images ? { images: change.images } : {}),
                  ...(change.attachmentIds
                    ? { attachmentIds: change.attachmentIds }
                    : {}),
                }
              : { mode: change.mode },
          ),
          signal,
        },
        (response) => this.json(response),
      ),
    );
  }

  async cancelPendingMessage(
    sessionId: string,
    messageId: string,
    signal?: AbortSignal,
  ): Promise<PendingResult> {
    return this.pendingResult(
      await this.request(
        `/api/agent/sessions/${pathId(sessionId)}/pending/${pathId(messageId)}`,
        { method: 'DELETE', signal },
        (response) => this.json(response),
      ),
    );
  }

  /** Stops the running reply and starts a run with this message. */
  async sendPendingNow(
    sessionId: string,
    messageId: string,
    signal?: AbortSignal,
  ): Promise<PendingResult> {
    return this.pendingResult(
      await this.post(
        `/api/agent/sessions/${pathId(sessionId)}/pending/${pathId(messageId)}/send-now`,
        {},
        signal,
      ),
    );
  }

  /** Delivers a paused tray again. */
  async resumePending(
    sessionId: string,
    signal?: AbortSignal,
  ): Promise<PendingResult> {
    return this.pendingResult(
      await this.post(
        `/api/agent/sessions/${pathId(sessionId)}/pending/resume`,
        {},
        signal,
      ),
    );
  }

  /**
   * Replays the chat's failed turn (`GetSession`'s `retry`) with `model`.
   * `revision` is the chat's `updatedAt` the retry was offered on: a
   * chat that changed since answers `conflict`. A lost answer is
   * `ambiguous_run`.
   */
  async retryRun(
    sessionId: string,
    revision: string,
    model: ModelSelection,
    signal?: AbortSignal,
  ): Promise<RunCreated> {
    let answer: unknown;
    try {
      answer = await this.post(
        '/api/agent/runs',
        {
          sessionId,
          retry: true,
          expectedSessionUpdatedAt: revision,
          ...modelFields(model),
        },
        signal,
      );
    } catch (error) {
      if (
        error instanceof UiError &&
        (error.code === 'network' || error.code === 'invalid_response')
      )
        throw new UiError(
          'ambiguous_run',
          'The run may have started. Read the chat before retrying.',
        );
      throw error;
    }
    const run = runCreated(answer);
    if (!run)
      throw new UiError(
        'ambiguous_run',
        'The instance sent an invalid run. Read the chat before retrying.',
      );
    return run;
  }

  /** Stops the chat's scheduled automatic retry. */
  async stopAutoRetry(sessionId: string, signal?: AbortSignal): Promise<void> {
    await this.request(
      `/api/agent/sessions/${pathId(sessionId)}/auto-retry`,
      { method: 'DELETE', signal },
      (response) => this.json(response),
    );
  }

  /**
   * Gives the run the environment values it asked for. They go to this
   * route only, in this request's body, and nothing keeps or logs them:
   * the instance's answers carry no value either.
   */
  async submitEnvironment(
    runId: string,
    requestId: string,
    entries: readonly EnvEntry[],
    signal?: AbortSignal,
  ): Promise<void> {
    await this.post(
      `/api/agent/runs/${pathId(runId)}/env`,
      {
        requestId,
        entries: entries.map((entry) => ({
          key: entry.key,
          value: entry.value,
          secret: entry.secret,
        })),
      },
      signal,
    );
  }

  async cancelRun(runId: string, signal?: AbortSignal): Promise<void> {
    await this.post(`/api/agent/runs/${pathId(runId)}/cancel`, {}, signal);
  }

  async answerRun(
    runId: string,
    askId: string,
    answers: AskAnswer[],
    signal?: AbortSignal,
  ): Promise<void> {
    await this.post(
      `/api/agent/runs/${pathId(runId)}/answer`,
      { askId, answers },
      signal,
    );
  }

  /**
   * Uploads a file for the next message of a chat. Retrying the same file
   * uses the same `attachmentId`. `onProgress` gets the bytes sent so far.
   */
  async uploadAttachment(
    sessionId: string,
    attachmentId: string,
    file: {
      name: string;
      type: string;
      size: number;
      stream: () => ReadableStream<Uint8Array>;
    },
    onProgress?: (sent: number) => void,
    signal?: AbortSignal,
  ): Promise<StoredAttachment> {
    let sent = 0;
    const source = file.stream().getReader();
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const { done, value } = await source.read();
        if (done) {
          controller.close();
          return;
        }
        sent += value.byteLength;
        onProgress?.(sent);
        controller.enqueue(value);
      },
      cancel(reason) {
        return source.cancel(reason);
      },
    });
    const answer = await this.request(
      `/api/agent/sessions/${pathId(sessionId)}/attachments/${pathId(attachmentId)}`,
      {
        method: 'PUT',
        ...(this.wholeUploads
          ? {
              prepare: async (stop) => {
                const cancel = () =>
                  void source.cancel().catch(() => undefined);
                stop.addEventListener('abort', cancel, { once: true });
                try {
                  const whole = await new Response(body).blob();
                  // What a stopped read leaves is a part of the file.
                  throwIfAborted(stop);
                  return whole;
                } finally {
                  stop.removeEventListener('abort', cancel);
                }
              },
            }
          : // A streamed body (NSH needs it said).
            ({ body, duplex: 'half' } as RequestInit)),
        headers: {
          'content-type': file.type || 'application/octet-stream',
          'x-attachment-name': encodeURIComponent(file.name),
        },
        signal,
        timeoutMs: uploadDeadlineMs(file.size),
      },
      (response) => this.json(response),
    );
    const stored = record(answer) ? answer.attachment : undefined;
    if (
      !record(stored) ||
      typeof stored.id !== 'string' ||
      typeof stored.name !== 'string'
    )
      throw new UiError('invalid_response', 'The instance sent no attachment.');
    return {
      id: stored.id,
      name: stored.name,
      mimeType: typeof stored.mimeType === 'string' ? stored.mimeType : '',
      size: typeof stored.size === 'number' ? stored.size : file.size,
    };
  }

  /** The stream, most recently sent or edited first, a page at a time
   * (`ListNotifications`, `order: activity`). */
  async listNotifications(
    page: { limit: number; cursor?: string | null },
    signal?: AbortSignal,
  ): Promise<NotificationPage> {
    return readNotificationPage(
      await this.rpc(
        'NotificationService',
        'ListNotifications',
        {
          limit: page.limit,
          order: 'activity',
          ...(page.cursor ? { cursor: page.cursor } : {}),
        },
        signal,
      ),
    );
  }

  /** The delivery log, last received first, a page at a time
   * (`ListNotifications`, `order: created`). */
  async notificationLog(
    filters: NotificationFilters,
    page: { limit: number; cursor: string | null },
    signal?: AbortSignal,
  ): Promise<NotificationPage> {
    const source = filters.source ? filterSource(filters.source) : null;
    return readNotificationPage(
      await this.rpc(
        'NotificationService',
        'ListNotifications',
        {
          limit: page.limit,
          order: 'created',
          ...(page.cursor ? { cursor: page.cursor } : {}),
          ...(source ? { sourceType: source.type } : {}),
          ...(source?.id ? { sourceId: source.id } : {}),
          ...(filters.kind ? { kind: filters.kind } : {}),
          ...(filters.status ? { status: filters.status } : {}),
          ...(filters.replyState ? { replyState: filters.replyState } : {}),
        },
        signal,
      ),
    );
  }

  /** Who sends notifications, and the kinds of each. */
  async notificationSources(
    signal?: AbortSignal,
  ): Promise<NotificationSources> {
    return readSources(
      await this.rpc(
        'NotificationService',
        'ListNotificationSources',
        {},
        signal,
      ),
    );
  }

  /** Queues a failed delivery again, of a notification or of an answer. */
  async retryDelivery(id: string, signal?: AbortSignal): Promise<void> {
    await this.rpc(
      'NotificationService',
      'RetryDelivery',
      { deliveryId: id },
      signal,
    );
  }

  async notification(
    id: string,
    signal?: AbortSignal,
  ): Promise<NotificationDetail> {
    return readNotificationDetail(
      await this.rpc('NotificationService', 'GetNotification', { id }, signal),
    );
  }

  /**
   * Answers a notification's question as asked in `round`: an edit that
   * asked a new one since fails as `conflict`, as does a round already
   * answered. `via` names where: `mobile` on a phone or tablet, `desktop`
   * on a desktop.
   */
  async respondToNotification(
    id: string,
    answer: {
      round: number;
      answers: ReplyAnswers;
      via: 'mobile' | 'desktop' | 'web';
    },
    signal?: AbortSignal,
  ): Promise<NotificationAnswer | null> {
    const result = await this.rpc(
      'NotificationService',
      'RespondToNotification',
      {
        id,
        round: answer.round,
        answers: answersToJson(answer.answers),
        via: answer.via,
      },
      signal,
    );
    return record(result) ? readAnswer(result.response) : null;
  }

  async deleteNotification(id: string, signal?: AbortSignal): Promise<void> {
    await this.rpc('NotificationService', 'DeleteNotification', { id }, signal);
  }

  /** The versions an edit replaced, newest first, a page at a time. */
  async notificationVersions(
    id: string,
    cursor: string | null,
    signal?: AbortSignal,
  ): Promise<NotificationVersionsPage> {
    return readVersionsPage(
      await this.rpc(
        'NotificationService',
        'ListNotificationRevisions',
        { id, ...(cursor ? { cursor } : {}) },
        signal,
      ),
    );
  }

  /** The reader's read state; with `from`, what is unread counts from
   * that read position instead of the reader's own. */
  async notificationReadState(
    from?: ReadFrom,
    signal?: AbortSignal,
  ): Promise<NotificationReadState> {
    return readReadState(
      await this.rpc(
        'NotificationService',
        'GetNotificationReadState',
        from ?? {},
        signal,
      ),
    );
  }

  /** Marks the stream read through one notification, as of the activity
   * time it was shown with: an edit on its way stays unread. */
  async markNotificationsRead(
    through: { id: string; activityAt: string },
    signal?: AbortSignal,
  ): Promise<NotificationReadState> {
    return readReadState(
      await this.rpc(
        'NotificationService',
        'MarkNotificationsRead',
        { notificationId: through.id, activityAt: through.activityAt },
        signal,
      ),
    );
  }

  /** This device's push destination, by the native session the token is:
   * `null` while the host has not registered it. */
  async currentDevice(signal?: AbortSignal): Promise<PushDevice | null> {
    return readCurrentDevice(
      await this.rpc('NotificationService', 'GetCurrentDevice', {}, signal),
    );
  }

  async renameDevice(
    id: string,
    name: string,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.rpc(
      'NotificationService',
      'UpdateDestination',
      { id, name },
      signal,
    );
  }

  /**
   * Follows the platform events (`/api/events`) over one connection,
   * passing on the Notifications section's (first a `resync`, then each
   * change), those that may change the user's theme, and saying when the Apps
   * may have changed: a `resync` too. It ends when the connection does; the
   * caller reconnects.
   */
  async followEvents(options: {
    signal?: AbortSignal;
    onEvent: (event: NotificationEvent) => void;
    onThemeChanged?: () => void;
    onAppsChanged?: () => void;
    onDeskChanged?: (what: DeskChange) => void;
  }): Promise<void> {
    const response = await this.request(
      '/api/events',
      {
        headers: { accept: 'text/event-stream' },
        signal: options.signal,
      },
      async (response) => {
        if (!response.ok) await this.json(response);
        return response;
      },
    );
    await readEventStream(response, {
      signal: options.signal,
      idleTimeoutMs: EVENTS_IDLE_MS,
      idleMessage: 'The event stream stopped responding.',
      brokenMessage: 'The event stream was interrupted.',
      onData: (data) => {
        const event = readNotificationEvent(data);
        if (event) options.onEvent(event);
        if (changesTheme(data)) options.onThemeChanged?.();
        if (saysAppsChanged(data)) options.onAppsChanged?.();
        const desk = deskChange(data);
        if (desk) options.onDeskChanged?.(desk);
      },
    });
  }

  /** Follows a run's events from `after` over one connection. */
  async streamRun(
    runId: string,
    options: StreamOptions,
  ): Promise<StreamResult> {
    const after = options.after ?? 0;
    // The deadline covers the headers; the stream has its own idle
    // watchdog. A refused stream (a deleted run: 404) is read as the error
    // it names, so the caller can tell it from a broken connection.
    const response = await this.request(
      `/api/agent/runs/${pathId(runId)}/events?after=${after}`,
      {
        headers: { accept: 'text/event-stream' },
        signal: options.signal,
        timeoutMs: options.headerTimeoutMs ?? REQUEST_TIMEOUT_MS,
      },
      async (response) => {
        if (!response.ok) await this.json(response);
        return response;
      },
    );
    return streamRunEvents(response, options);
  }
}
