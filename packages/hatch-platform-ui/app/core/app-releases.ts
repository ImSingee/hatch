/**
 * How an App got where it is: the versions it has had, the deployments asked
 * for, and what can be done with each (`AppService`).
 */
import { UiError } from './errors';
import type { Instance } from './instance';
import { record } from './types';

const string = (value: unknown): string =>
  typeof value === 'string' ? value : '';
const text = (value: unknown): string | null => string(value) || null;
const number = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;
const wrong = (what: string) =>
  new UiError('invalid_response', `The instance sent no ${what}.`);

const BLOCKED = ['database', 'dataTable', 'databases'] as const;

/** A version of an App. */
export type Release = {
  id: string;
  version: number;
  status: 'building' | 'deployed' | 'failed';
  message: string | null;
  error: string | null;
  createdAt: string;
  isCurrent: boolean;
  /** It can be made live again. */
  canRestore: boolean;
  /** What of it was deleted, so that it cannot. */
  blocked: (typeof BLOCKED)[number] | null;
  /** The App's tables have changed since: they would stay as they are now. */
  tablesDiffer: boolean;
  commit: string | null;
  tag: string | null;
  /** The commit can be built again; `null` when the instance could not tell. */
  canRebuild: boolean | null;
  hasFiles: boolean;
  hasLog: boolean;
  /** The platform's contract it was built for; `runs`: against today's. */
  contract: { version: number; runs: 'latest' | 'yes' | 'tooOld' | 'tooNew' };
};

function readRelease(value: Record<string, unknown>): Release {
  const contract = record(value.compatibility) ? value.compatibility : {};
  const version = number(contract.version);
  return {
    id: string(value.id),
    version: number(value.version),
    status:
      value.status === 'building' || value.status === 'failed'
        ? value.status
        : 'deployed',
    message: text(value.message),
    error: text(value.error),
    createdAt: string(value.createdAt),
    isCurrent: value.isCurrent === true,
    canRestore: value.canRollback === true,
    blocked: BLOCKED.find((one) => one === value.rollbackBlockedCode) ?? null,
    tablesDiffer: value.dataSchemaMismatch === true,
    commit: text(value.sourceCommit),
    tag: text(value.sourceTag),
    canRebuild:
      typeof value.sourceOnMaster === 'boolean' ? value.sourceOnMaster : null,
    hasFiles: value.hasArtifact === true,
    hasLog: value.hasBuildLog === true,
    contract: {
      version,
      runs:
        contract.isLatest === true
          ? 'latest'
          : contract.isSupported === true
            ? 'yes'
            : version > number(contract.latestVersion)
              ? 'tooNew'
              : 'tooOld',
    },
  };
}

/** Newest first. `view`: the inspection of the App. */
export const readReleases = (view: Record<string, unknown>): Release[] =>
  (Array.isArray(view.deployments) ? view.deployments : [])
    .filter(record)
    .map(readRelease);

export const DEPLOYMENT_STATES = [
  'queued',
  'awaiting_artifact',
  'building',
  'verifying',
  'releasing',
  'ready',
  'failed',
  'canceled',
  'superseded',
] as const;
export type DeploymentState = (typeof DEPLOYMENT_STATES)[number];

/** A deployment someone asked for. Once `ready` it is a version. */
export type Deployment = {
  id: string;
  state: DeploymentState;
  finished: boolean;
  message: string;
  commit: string;
  /** Where it is built. */
  build: 'builder' | 'local';
  error: string | null;
  createdAt: string;
  /** The version it became. */
  release: { id: string; version: number } | null;
  /** The number of the last line of its log. */
  lines: number;
};

export function readDeployment(value: unknown): Deployment {
  if (!record(value) || !string(value.id)) throw wrong('deployment');
  const release = record(value.deployment) ? value.deployment : null;
  return {
    id: string(value.id),
    state: DEPLOYMENT_STATES.find((one) => one === value.status) ?? 'failed',
    finished: value.finished === true,
    message: string(value.message),
    commit: string(value.commit),
    build: value.build === 'local' ? 'local' : 'builder',
    error: text(value.errorMessage),
    createdAt: string(value.createdAt),
    release: release && {
      id: string(release.deploymentId),
      version: number(release.version),
    },
    lines: number(value.logSeq),
  };
}

/** What a stored log and one that grows tell of a deployment. */
export type LogLine = { seq: number; text: string };

/** How many of the App's deployments its page shows. */
const RECENT = 10;
/** The instance says something of a deployment it follows every 15 s. */
const QUIET_MS = 40_000;

/** Everything by the App's id: its slug may change meanwhile. */
export function releaseRequests(
  instance: Pick<Instance, 'rpc' | 'streamRpc'>,
  id: string,
) {
  const call = (
    method: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ) => instance.rpc('AppService', method, { id, ...body }, signal);
  const deployment = (answer: unknown) =>
    readDeployment(record(answer) ? answer.deployment : null);
  return {
    /** The newest first. */
    async deployments(signal?: AbortSignal): Promise<Deployment[]> {
      const answer = await call(
        'ListAppDeployments',
        { limit: RECENT },
        signal,
      );
      const list = record(answer) ? answer.deployments : null;
      return (Array.isArray(list) ? list : []).map(readDeployment);
    },
    async deployment(
      deploymentId: string,
      signal?: AbortSignal,
    ): Promise<Deployment> {
      return deployment(
        await call('GetAppDeployment', { deploymentId }, signal),
      );
    },
    /** Tells of a deployment and of the lines of its log after `after`, until
     * it has finished and all of them came. */
    follow(
      deploymentId: string,
      after: number,
      heard: (deployment: Deployment | null, lines: LogLine[]) => void,
      signal: AbortSignal,
    ): Promise<void> {
      return instance.streamRpc(
        'AppService',
        'WatchAppDeploymentLogs',
        { id, deploymentId, afterSeq: after },
        {
          signal,
          idleTimeoutMs: QUIET_MS,
          onMessage(message) {
            if (!record(message)) throw wrong('log');
            heard(
              message.deployment ? readDeployment(message.deployment) : null,
              (Array.isArray(message.lines) ? message.lines : [])
                .filter(record)
                .map((line) => ({
                  seq: number(line.seq),
                  text: string(line.text),
                })),
            );
          },
        },
      );
    },
    async cancel(deploymentId: string): Promise<Deployment> {
      return deployment(await call('CancelAppDeployment', { deploymentId }));
    },
    /** The log stored with a version. */
    async log(releaseId: string, signal?: AbortSignal): Promise<string | null> {
      const answer = await call(
        'GetAppReleaseBuildLog',
        { deploymentId: releaseId },
        signal,
      );
      return record(answer) ? text(answer.log) : null;
    },
    /** `tablesDiffer`: the App's tables stay as they are now. */
    async restore(version: number): Promise<{ tablesDiffer: boolean }> {
      const answer = await call('RollbackApp', { version });
      const restored = record(answer) ? answer.restored : null;
      return {
        tablesDiffer: record(restored) && restored.dataSchemaMismatch === true,
      };
    },
    /** Has a Builder build a commit again, and tells by a notification how it
     * ended. `generation`: when the App was made. */
    async rebuild(commit: string, message: string, generation: string) {
      return deployment(
        await call('CreateAppDeployment', {
          commit,
          message,
          generation,
          build: 'builder',
          notify: true,
        }),
      );
    },
  };
}

/** Where a browser gets the files of a version, on the instance. */
export const releaseFiles = (appId: string, releaseId: string): string =>
  `/api/app/${encodeURIComponent(appId)}/download?mode=artifact&deployment=${encodeURIComponent(releaseId)}`;
