/**
 * What the status pages of the settings read of the instance, as the web's
 * show it: the Apps' backends (`AppService.ListAppBackends`), the Builders
 * and the deployments that wait for them (`ServerService.GetServerInfo`,
 * `AppService.ListDeploymentQueue`) and the Agent Runners
 * (`ServerService.GetAgentRunnerStatus`). Pure readers of the Connect JSON
 * answers, which leave out a false, a zero and an empty text.
 */
import { UiError } from './errors';
import { record } from './types';

export type AppBackend = {
  id: string;
  slug: string;
  name: string;
  /** Runs on request, or all the time. */
  mode: 'serverless' | 'long-running';
  /** `false`: its deployment cannot run on this version of the platform;
   * it can only be stopped. */
  supported: boolean;
  state: 'running' | 'starting' | 'stopped';
  pid: number | null;
  port: number | null;
  startedAt: string | null;
  stoppedAt: string | null;
  lastExitCode: number | null;
  lastExitSignal: string | null;
  lastError: string | null;
  /** Restarts by the platform since it started. */
  restarts: number;
  /** The platform starts it again after it ends. */
  keepAlive: boolean;
  /** Earlier instances that still finish the requests they hold. */
  draining: number;
};

export type Builder = {
  id: string;
  /** Builds it runs at once, and holds now. */
  concurrency: number;
  running: number;
  lastSeenAt: string;
  online: boolean;
};

/** A deployment that has not finished. */
export type QueuedDeployment = {
  id: string;
  appId: string;
  appSlug: string;
  appName: string;
  commit: string;
  message: string;
  /** Where it builds: on a Builder, or where the CLI runs. */
  build: 'builder' | 'local';
  status: string;
  createdAt: string;
  /** Its place among those that wait for a Builder. */
  position: number | null;
  builderId: string | null;
};

export type BuilderOverview = {
  /** The instance takes builds for Builders. */
  configured: boolean;
  builders: readonly Builder[];
  /** Oldest first. */
  queue: readonly QueuedDeployment[];
  /** More deployments wait than `queue` holds. */
  more: boolean;
};

export type AgentRunner = {
  id: string;
  protocol: number;
  activeRuns: number;
  connectedAt: string;
  lastSeenAt: string;
};

/** An Agent run that has not ended. */
export type ActiveRun = {
  id: string;
  chatId: string;
  chatTitle: string;
  /** `blocked`: it waits for an answer. */
  status: 'running' | 'blocked';
  /** `null` while it waits for a Runner. */
  runnerId: string | null;
  runnerConnected: boolean;
  lease: 'live' | 'expired' | 'missing';
  startedAt: string;
};

export type RunnerStatus = {
  readAt: string;
  state: 'connected' | 'offline' | 'attention';
  blockedRuns: number;
  staleLeases: number;
  heartbeatMs: number;
  leaseMs: number;
  runners: readonly AgentRunner[];
  runs: readonly ActiveRun[];
};

type Fields = Record<string, unknown>;

function invalid(what: string): UiError {
  return new UiError('invalid_response', `The instance sent no ${what}.`);
}

const text = (value: unknown): string =>
  typeof value === 'string' ? value : '';
const textOrNull = (value: unknown): string | null => text(value) || null;
const count = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;
const countOrNull = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;
const oneOf = <T extends string>(
  value: unknown,
  known: readonly T[],
  other: T,
): T => known.find((one) => one === value) ?? other;

/** The entries of a list that name themselves: `[]` for a list left out. */
function entries(value: unknown, id = 'id'): Fields[] {
  return Array.isArray(value)
    ? value.filter((entry) => record(entry) && text(entry[id]) !== '')
    : [];
}

function readBackendFields(value: Fields): AppBackend {
  const runtime = record(value.runtime) ? value.runtime : {};
  return {
    id: text(value.id),
    slug: text(value.slug),
    name: text(value.name) || text(value.slug),
    mode: oneOf(value.mode, ['serverless', 'long-running'], 'serverless'),
    supported: value.runtimeSupported === true,
    state: oneOf(runtime.state, ['running', 'starting', 'stopped'], 'stopped'),
    pid: countOrNull(runtime.pid),
    port: countOrNull(runtime.port),
    startedAt: textOrNull(runtime.startedAt),
    stoppedAt: textOrNull(runtime.stoppedAt),
    lastExitCode: countOrNull(runtime.lastExitCode),
    lastExitSignal: textOrNull(runtime.lastExitSignal),
    lastError: textOrNull(runtime.lastError),
    restarts: count(runtime.restartCount),
    keepAlive: runtime.keepAlive === true,
    draining: count(runtime.drainingInstances),
  };
}

/** Reads `Start`-, `Stop`- and `RestartAppBackend`'s answers. */
export function readBackend(value: unknown): AppBackend {
  const backend = record(value) ? value.backend : null;
  if (!record(backend) || !text(backend.id)) throw invalid('backend');
  return readBackendFields(backend);
}

/** Reads one page of `ListAppBackends`. */
export function readBackends(value: unknown): {
  items: AppBackend[];
  nextCursor: string | null;
} {
  if (!record(value)) throw invalid('backends');
  return {
    items: entries(value.backends).map(readBackendFields),
    nextCursor: textOrNull(value.nextCursor),
  };
}

/** Reads the Builders of `GetServerInfo` and the first page of
 * `ListDeploymentQueue`. */
export function readBuilderOverview(
  info: unknown,
  queue: unknown,
): BuilderOverview {
  if (!record(info) || !record(queue)) throw invalid('builders');
  const builder = record(info.builder) ? info.builder : {};
  return {
    configured: builder.configured === true,
    builders: entries(builder.builders).map((one) => ({
      id: text(one.id),
      concurrency: count(one.concurrency),
      running: count(one.running),
      lastSeenAt: text(one.lastSeenAt),
      online: one.online === true,
    })),
    queue: (Array.isArray(queue.entries) ? queue.entries : []).flatMap(
      (entry: unknown): QueuedDeployment[] => {
        if (!record(entry) || !record(entry.deployment)) return [];
        const { deployment } = entry;
        if (!text(deployment.id)) return [];
        return [
          {
            id: text(deployment.id),
            appId: text(deployment.appId),
            appSlug: text(entry.appSlug),
            appName: text(entry.appName) || text(entry.appSlug),
            commit: text(deployment.commit),
            message: text(deployment.message),
            build: oneOf(deployment.build, ['builder', 'local'], 'builder'),
            status: text(deployment.status),
            createdAt: text(deployment.createdAt),
            position: countOrNull(entry.queuePosition),
            builderId: textOrNull(entry.builderId),
          },
        ];
      },
    ),
    more: text(queue.nextCursor) !== '',
  };
}

/** Whether a deployment can still be canceled: not once it is checked and
 * released. */
export const canCancel = (status: string): boolean =>
  status === 'queued' ||
  status === 'awaiting_artifact' ||
  status === 'building';

/** Reads `GetAgentRunnerStatus`' answer. */
export function readRunnerStatus(value: unknown): RunnerStatus {
  if (!record(value) || !text(value.state)) throw invalid('runner status');
  return {
    readAt: text(value.generatedAt),
    // One this UI does not know is worth a look.
    state: oneOf(
      value.state,
      ['connected', 'offline', 'attention'],
      'attention',
    ),
    blockedRuns: count(value.blockedRuns),
    staleLeases: count(value.staleLeases),
    heartbeatMs: count(value.heartbeatIntervalMs),
    leaseMs: count(value.leaseTtlMs),
    runners: entries(value.runners).map((runner) => ({
      id: text(runner.id),
      protocol: count(runner.protocolVersion),
      activeRuns: count(runner.activeRuns),
      connectedAt: text(runner.connectedAt),
      lastSeenAt: text(runner.lastSeenAt),
    })),
    runs: entries(value.activeRuns, 'runId').map((run) => ({
      id: text(run.runId),
      chatId: text(run.sessionId),
      chatTitle: text(run.sessionTitle),
      status: oneOf(run.status, ['running', 'blocked'], 'running'),
      runnerId: textOrNull(run.runnerId),
      runnerConnected: run.runnerConnected === true,
      lease: oneOf(run.lease, ['live', 'expired', 'missing'], 'missing'),
      startedAt: text(run.startedAt),
    })),
  };
}
