import os from 'node:os';
import {
  DEFAULT_INTERNAL_PORT,
  RUNNER_WS_PATH,
} from './agent/runner-constants';
import { WEB_UIS, isWebUi, type WebUi } from './web-ui-name';

const DEFAULT_APP_BACKEND_IDLE_TIMEOUT_SECONDS = 300;
const DEFAULT_APP_BACKEND_DRAIN_TIMEOUT_SECONDS = 300;
const DEFAULT_WEB_UI: WebUi = 'nsh';
const DEV_AGENT_RUNNER_TOKEN = 'hatch-dev-runner-token';
const PRERENDER_ONLY_SECRET =
  'Zp8V4nQ2xR7mL5kC9sT3wH6fD1bG0yE4uA8jN2qP7rX5cM9v';
const PRERENDER_ONLY_TOKEN = 'hatch-spa-shell-prerender';

/** TanStack Start sets this only while its build-time SPA shell server runs. */
export function isSpaShellPrerendering(): boolean {
  return process.env.TSS_PRERENDERING === 'true';
}

/** Immutable startup configuration for the Platform process. */
export type PlatformEnv = Readonly<{
  /** Public application origin without a trailing slash. */
  appUrl: string;
  /**
   * Stable root key used to encrypt and decrypt per-app database credentials and
   * newly written KV secrets. Direct rotation makes values encrypted with the
   * previous key unreadable.
   */
  secret: string;
  /** Better Auth key, falling back to `secret` when not configured separately. */
  betterAuthSecret: string;
  /** Shared Runner bearer token. */
  agentRunnerToken: string;
  /**
   * Shared Builder bearer token; null when no dedicated Builder is deployed,
   * so deployments build locally with the CLI.
   */
  builderToken: string | null;
  agentInternalHost: string;
  agentInternalPort: number;
  runTokenLifetimeSeconds: number;
  /**
   * How long a serverless App backend instance may sit without an in-flight
   * request before the platform stops it.
   */
  appBackendIdleTimeoutSeconds: number;
  /**
   * How long a retired App backend instance (after a deploy, rollback or
   * stop) may keep finishing in-flight requests before it is terminated
   * (SIGTERM, then SIGKILL after a 5-second grace). 0 disables draining and
   * kills retired instances at once.
   */
  appBackendDrainTimeoutSeconds: number;
  /** The web UI of a browser that chose none (`HATCH_WEB_UI`). */
  webUi: WebUi;
}>;

/** Immutable startup configuration for the Agent Runner process. */
export type AgentRunnerEnv = Readonly<{
  /** Public application origin without a trailing slash. */
  appUrl: string;
  /** Platform internal API base URL without a trailing slash. */
  platformUrl: string;
  /** Business API origin reachable from Runner children, distinct from control API. */
  cliUrl: string;
  /** WebSocket control-channel URL derived from `platformUrl`. */
  wsUrl: string;
  /** Shared bearer token sent to the Platform. */
  token: string;
  /** Required stable identity used for run lease ownership. */
  runnerId: string;
  /** Tavily API key, or null to use Tavily's keyless access mode. */
  tavilyApiKey: string | null;
  production: boolean;
  allowUnsandboxed: boolean;
}>;

/** Immutable startup configuration for the Builder process. */
export type BuilderEnv = Readonly<{
  /** Platform internal API base URL without a trailing slash. */
  platformUrl: string;
  /** Shared bearer token sent to the Platform (HATCH_BUILDER_TOKEN). */
  token: string;
  /** Stable identity used for build lease ownership. */
  builderId: string;
  /** Builds this process runs at the same time. */
  concurrency: number;
  production: boolean;
}>;

let platformEnv: PlatformEnv | undefined;
let agentRunnerEnv: AgentRunnerEnv | undefined;
let builderEnv: BuilderEnv | undefined;

function resolveAppUrl(): string {
  const configuredAppUrl = process.env.APP_URL?.trim();
  if (!configuredAppUrl) {
    throw new Error('APP_URL is not set');
  }

  try {
    const appUrl = new URL(configuredAppUrl);
    const isHttpOrigin =
      appUrl.protocol === 'http:' || appUrl.protocol === 'https:';
    const hasOnlyOrigin =
      !appUrl.username &&
      !appUrl.password &&
      appUrl.pathname === '/' &&
      !appUrl.search &&
      !appUrl.hash;
    const hasValidOriginSyntax =
      /^https?:\/\/(?:\[[^\]]+\]|[^:/?#@\\\s]+)(?::\d+)?\/?$/i.test(
        configuredAppUrl,
      );

    if (!isHttpOrigin || !hasOnlyOrigin || !hasValidOriginSyntax) {
      throw new Error();
    }

    return appUrl.origin;
  } catch {
    throw new Error('APP_URL must be a valid HTTP(S) origin');
  }
}

function resolvePlatformEnv(): PlatformEnv {
  if (isSpaShellPrerendering()) {
    // The SPA shell contains no matched route or user data, but TanStack Start
    // starts the built Nitro server to render it. Supply inert configuration so
    // importing Better Auth does not make a production build depend on runtime
    // credentials. The Nitro startup plugin separately skips all side effects.
    return Object.freeze({
      appUrl: 'http://127.0.0.1',
      secret: PRERENDER_ONLY_SECRET,
      betterAuthSecret: PRERENDER_ONLY_SECRET,
      agentRunnerToken: PRERENDER_ONLY_TOKEN,
      builderToken: null,
      agentInternalHost: '127.0.0.1',
      agentInternalPort: DEFAULT_INTERNAL_PORT,
      runTokenLifetimeSeconds: 300,
      appBackendIdleTimeoutSeconds: DEFAULT_APP_BACKEND_IDLE_TIMEOUT_SECONDS,
      appBackendDrainTimeoutSeconds: DEFAULT_APP_BACKEND_DRAIN_TIMEOUT_SECONDS,
      // The shell is React's page. A `dist/platform-ui` of an earlier build
      // must not answer in its place.
      webUi: 'react',
    });
  }

  const secret = process.env.SECRET;
  if (!secret?.trim()) {
    throw new Error('SECRET is not set');
  }

  const appUrl = resolveAppUrl();

  const configuredBetterAuthSecret = process.env.BETTER_AUTH_SECRET;
  const betterAuthSecret = configuredBetterAuthSecret?.trim()
    ? configuredBetterAuthSecret
    : secret;

  const configuredAgentRunnerToken = process.env.AGENT_RUNNER_TOKEN?.trim();
  const production = process.env.NODE_ENV === 'production';
  if (production && !configuredAgentRunnerToken) {
    throw new Error('AGENT_RUNNER_TOKEN is required in production.');
  }
  const agentRunnerToken = configuredAgentRunnerToken || DEV_AGENT_RUNNER_TOKEN;

  const runTokenLifetimeSeconds = Number(
    process.env.HATCH_RUN_TOKEN_TTL_SECONDS ?? 300,
  );
  if (
    !Number.isSafeInteger(runTokenLifetimeSeconds) ||
    runTokenLifetimeSeconds < 5 ||
    runTokenLifetimeSeconds > 300
  )
    throw new Error(
      'HATCH_RUN_TOKEN_TTL_SECONDS must be an integer between 5 and 300.',
    );

  // An empty value (VAR= in a shell or env file) means unset, as in
  // docker-compose.yml, rather than Number('') === 0.
  const appBackendIdleTimeoutSeconds = Number(
    process.env.HATCH_APP_IDLE_TIMEOUT_SECONDS ||
      DEFAULT_APP_BACKEND_IDLE_TIMEOUT_SECONDS,
  );
  if (
    !Number.isSafeInteger(appBackendIdleTimeoutSeconds) ||
    appBackendIdleTimeoutSeconds < 1 ||
    appBackendIdleTimeoutSeconds > 86_400
  )
    throw new Error(
      'HATCH_APP_IDLE_TIMEOUT_SECONDS must be an integer between 1 and 86400.',
    );

  // Empty means unset; only an explicit 0 disables draining.
  const appBackendDrainTimeoutSeconds = Number(
    process.env.HATCH_APP_DRAIN_TIMEOUT_SECONDS ||
      DEFAULT_APP_BACKEND_DRAIN_TIMEOUT_SECONDS,
  );
  if (
    !Number.isSafeInteger(appBackendDrainTimeoutSeconds) ||
    appBackendDrainTimeoutSeconds < 0 ||
    appBackendDrainTimeoutSeconds > 86_400
  )
    throw new Error(
      'HATCH_APP_DRAIN_TIMEOUT_SECONDS must be an integer between 0 and 86400.',
    );

  const webUi = process.env.HATCH_WEB_UI?.trim() || DEFAULT_WEB_UI;
  if (!isWebUi(webUi))
    throw new Error(`HATCH_WEB_UI must be ${WEB_UIS.join(' or ')}.`);

  return Object.freeze({
    webUi,
    runTokenLifetimeSeconds,
    appBackendIdleTimeoutSeconds,
    appBackendDrainTimeoutSeconds,
    appUrl,
    secret,
    betterAuthSecret,
    agentRunnerToken,
    builderToken: process.env.HATCH_BUILDER_TOKEN?.trim() || null,
    agentInternalHost: process.env.AGENT_INTERNAL_HOST || '127.0.0.1',
    agentInternalPort:
      Number(process.env.AGENT_INTERNAL_PORT) || DEFAULT_INTERNAL_PORT,
  });
}

function resolveAgentRunnerEnv(): AgentRunnerEnv {
  const production = process.env.NODE_ENV === 'production';
  const appUrl = resolveAppUrl();
  const platformUrl = (
    process.env.HATCH_PLATFORM_URL ?? 'http://127.0.0.1:3701'
  ).replace(/\/+$/, '');

  let token = process.env.AGENT_RUNNER_TOKEN?.trim() ?? '';
  if (!token) {
    if (production) {
      throw new Error('AGENT_RUNNER_TOKEN is required in production.');
    }
    token = DEV_AGENT_RUNNER_TOKEN;
  }

  const configuredRunnerId = process.env.HATCH_RUNNER_ID?.trim();
  if (production && !configuredRunnerId) {
    throw new Error('HATCH_RUNNER_ID is required.');
  }

  return Object.freeze({
    appUrl,
    platformUrl,
    cliUrl: resolveHttpOrigin(
      process.env.HATCH_RUNNER_CLI_URL?.trim() || appUrl,
    ),
    wsUrl: platformUrl.replace(/^http/, 'ws') + RUNNER_WS_PATH,
    token,
    runnerId: configuredRunnerId || `runner-${os.hostname()}`,
    tavilyApiKey: process.env.TAVILY_API_KEY?.trim() || null,
    production,
    allowUnsandboxed: process.env.HATCH_ALLOW_UNSANDBOXED === 'true',
  });
}

/** Resolve once per Platform process, then return the frozen snapshot. */
export function getPlatformEnv(): PlatformEnv {
  platformEnv ??= resolvePlatformEnv();
  return platformEnv;
}

/** Resolve once per Agent Runner process, then return the frozen snapshot. */
export function getAgentRunnerEnv(): AgentRunnerEnv {
  agentRunnerEnv ??= resolveAgentRunnerEnv();
  return agentRunnerEnv;
}

function resolveBuilderEnv(): BuilderEnv {
  const token = process.env.HATCH_BUILDER_TOKEN?.trim();
  if (!token) throw new Error('HATCH_BUILDER_TOKEN is required.');
  const concurrency = Number(process.env.BUILDER_CONCURRENCY || 1);
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 16)
    throw new Error('BUILDER_CONCURRENCY must be an integer between 1 and 16.');
  return Object.freeze({
    platformUrl: (
      process.env.HATCH_PLATFORM_URL ?? 'http://127.0.0.1:3701'
    ).replace(/\/+$/, ''),
    token,
    builderId:
      process.env.HATCH_BUILDER_ID?.trim() || `builder-${os.hostname()}`,
    concurrency,
    production: process.env.NODE_ENV === 'production',
  });
}

/** Resolve once per Builder process, then return the frozen snapshot. */
export function getBuilderEnv(): BuilderEnv {
  builderEnv ??= resolveBuilderEnv();
  return builderEnv;
}

/** Runner business endpoint may use HTTP on the trusted deployment network. */
function resolveHttpOrigin(value: string): string {
  try {
    const url = new URL(value);
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash
    )
      throw new Error();
    return url.origin;
  } catch {
    throw new Error('HATCH_RUNNER_CLI_URL must be a valid HTTP(S) origin');
  }
}
