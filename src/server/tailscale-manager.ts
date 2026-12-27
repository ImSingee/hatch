import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { constants } from 'node:fs';
import { access, chmod, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { z } from 'zod';
import { WORKSPACE_ROOT } from '../agent/paths';
import { resolveTailscalePort } from '../platform-port';
import {
  tailscaleConfigSchema,
  tailscaleConfigureSchema,
  tailscaleDnsStatusSchema,
  tailscaleHttpsStatusSchema,
  tailscaleLoginUrlSchema,
  tailscaleOriginSchema,
  tailscaleStatusCodeSchema,
  type TailscaleConfig,
  type TailscaleConfigureInput,
  type TailscaleStatus,
  type TailscaleStatusCode,
} from '../tailscale';
import { AppError } from './errors';
import { getPlatformConfig, setPlatformConfig } from './platform-config';

const helperStatusSchema = z.object({
  state: z.enum([
    'starting',
    'preparing-https',
    'needs-login',
    'needs-approval',
    'connected',
    'error',
  ]),
  loginUrl: z.string().max(2048),
  origin: z.string().max(253),
  message: z.string().max(1000),
  // A code this version does not know must not hide the message.
  code: tailscaleStatusCodeSchema.nullish().catch(null),
  dns: tailscaleDnsStatusSchema.nullish(),
  https: tailscaleHttpsStatusSchema.nullish(),
});

type Dependencies = {
  load: () => Promise<TailscaleConfig>;
  save: (config: TailscaleConfig) => Promise<void>;
  binary: string;
  stateDir: string;
  port: number;
};

/** One serialized lifecycle owns both the node and its trusted HTTPS origin. */
export class TailscaleManager {
  private child: ChildProcessWithoutNullStreams | null = null;
  private initialized: Promise<void> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private lastStatus = 0;
  private status: TailscaleStatus = {
    enabled: false,
    hostname: 'hatch',
    available: false,
    state: 'disconnected',
    loginUrl: null,
    origin: null,
    message: null,
    code: null,
    dns: null,
    https: null,
  };

  constructor(private readonly deps: Dependencies) {}

  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.queue.then(fn, fn);
    this.queue = result.catch(() => {});
    return result;
  }

  async initialize() {
    this.initialized ??= this.serialize(async () => {
      const config = tailscaleConfigSchema.parse(await this.deps.load());
      this.status = { ...this.status, ...config };
      if (config.enabled) await this.start();
    }).catch((error: unknown) => {
      this.initialized = null;
      throw error;
    });
    await this.initialized;
  }

  private async isAvailable() {
    try {
      await access(this.deps.binary, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }

  private clear(
    state: TailscaleStatus['state'],
    problem: { code: TailscaleStatusCode; message: string } | null = null,
  ) {
    this.status = {
      ...this.status,
      state,
      origin: null,
      loginUrl: null,
      message: problem?.message ?? null,
      code: problem?.code ?? null,
      dns: null,
      https: null,
    };
  }

  snapshot(): TailscaleStatus {
    if (
      this.child &&
      this.lastStatus &&
      Date.now() - this.lastStatus > 40_000
    ) {
      this.clear('error', {
        code: 'tailscale.status.notResponding',
        message: 'The connection stopped responding. Reconnect to try again.',
      });
    }
    return { ...this.status };
  }

  trustedOrigin(): string | null {
    const status = this.snapshot();
    return status.enabled && status.state === 'connected'
      ? status.origin
      : null;
  }

  async getStatus() {
    await this.initialize();
    this.status.available = await this.isAvailable();
    return this.snapshot();
  }

  async configure(input: TailscaleConfigureInput) {
    const request = tailscaleConfigureSchema.parse(input);
    const config = tailscaleConfigSchema.parse(request);
    await this.initialize();
    return this.serialize(async () => {
      if (config.enabled && !(await this.isAvailable())) {
        throw new Error(
          'Tailscale is not included in this installation. See the setup instructions.',
        );
      }
      // Persist first: a restart after disconnect must never re-enable ingress.
      await this.deps.save(config);
      this.status = { ...this.status, ...config };
      await this.stop();
      if (config.enabled) await this.start(request.authKey);
      return this.snapshot();
    });
  }

  private async start(authKey?: string) {
    this.status.available = await this.isAvailable();
    if (!this.status.available) {
      this.clear('error', {
        code: 'tailscale.unavailable',
        message: 'Tailscale is not included in this installation.',
      });
      return;
    }
    await mkdir(this.deps.stateDir, { recursive: true, mode: 0o700 });
    await chmod(this.deps.stateDir, 0o700);
    this.clear('starting');
    this.lastStatus = Date.now();
    // Do not pass platform secrets, database URLs, or ambient TS_AUTHKEY to
    // the helper. Explicit enrollment credentials use its private stdin pipe.
    const env: NodeJS.ProcessEnv = {};
    for (const key of [
      'PATH',
      'HOME',
      'TMPDIR',
      'SYSTEMROOT',
      'HTTPS_PROXY',
      'HTTP_PROXY',
      'NO_PROXY',
      'SSL_CERT_FILE',
      'SSL_CERT_DIR',
    ]) {
      if (process.env[key]) env[key] = process.env[key];
    }
    const child = spawn(
      this.deps.binary,
      [
        '--hostname',
        this.status.hostname,
        '--state-dir',
        this.deps.stateDir,
        '--port',
        String(this.deps.port),
        ...(authKey ? ['--auth-key-stdin'] : []),
      ],
      { env, stdio: 'pipe' },
    );
    this.child = child;
    const authKeyMode = Boolean(authKey);
    child.stdin.on('error', () => {
      if (this.child !== child) return;
      this.clear('error', {
        code: 'tailscale.status.settingsNotSent',
        message: 'Unable to send connection settings. Reconnect to try again.',
      });
      child.kill('SIGTERM');
    });
    if (authKey) child.stdin.write(`${JSON.stringify({ authKey })}\n`);
    authKey = undefined;
    const lines = createInterface({ input: child.stdout });
    lines.on('line', (line) => {
      if (this.child !== child) return;
      try {
        const next = helperStatusSchema.parse(JSON.parse(line));
        const origin =
          next.state === 'connected'
            ? tailscaleOriginSchema.parse(next.origin)
            : null;
        const loginUrl =
          !authKeyMode && next.state === 'needs-login' && next.loginUrl
            ? tailscaleLoginUrlSchema.parse(next.loginUrl)
            : null;
        this.lastStatus = Date.now();
        this.status = {
          ...this.status,
          state:
            authKeyMode && next.state === 'needs-login'
              ? 'starting'
              : next.state,
          origin,
          loginUrl,
          message: next.message || null,
          code: next.code ?? null,
          dns: next.dns ?? null,
          https: next.https ?? null,
        };
      } catch {
        this.clear('error', {
          code: 'tailscale.status.invalidStatus',
          message:
            'Received an invalid connection status. Reconnect to try again.',
        });
      }
    });
    // Drain diagnostics without publishing sensitive tsnet logs or auth URLs.
    child.stderr.resume();
    child.on('error', () => {
      if (this.child === child)
        this.clear('error', {
          code: 'tailscale.status.helperNotStarted',
          message: 'Unable to start the Tailscale connection.',
        });
    });
    child.on('close', () => {
      lines.close();
      if (this.child !== child) return;
      this.child = null;
      if (this.status.state === 'error') return;
      this.clear('error', {
        code: 'tailscale.status.stopped',
        message: 'The Tailscale connection stopped. Reconnect to try again.',
      });
    });
  }

  private async stop() {
    const child = this.child;
    this.clear('disconnected');
    if (!child) return;
    this.child = null;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      child.once('close', () => {
        clearTimeout(timer);
        resolve();
      });
      child.stdin.end();
      child.kill('SIGTERM');
    });
  }

  /** Preserve the enabled preference while closing all listeners at shutdown. */
  async shutdown() {
    await this.serialize(() => this.stop());
  }
}

declare global {
  var hatchTailscaleManager: TailscaleManager | undefined;
}

export function getTailscaleManager() {
  const port = resolveTailscalePort();
  globalThis.hatchTailscaleManager ??= new TailscaleManager({
    binary:
      process.env.HATCH_TAILSCALE_BINARY ?? path.resolve('bin/hatch-tailscale'),
    stateDir: path.join(WORKSPACE_ROOT, '.tailscale'),
    port,
    load: async () => {
      return getPlatformConfig('network.tailscale');
    },
    save: async (config) => {
      await setPlatformConfig('network.tailscale', config);
    },
  });
  return globalThis.hatchTailscaleManager;
}

/**
 * Apply connection settings, for the Web UI and the public RPC.
 *
 * What a caller has to recognize is thrown here, not by the manager: the
 * production build has two copies of this module, and the manager can belong
 * to the other one, whose `AppError` is not this copy's class.
 */
export async function configureTailscaleConnection(
  input: TailscaleConfigureInput,
): Promise<TailscaleStatus> {
  const manager = getTailscaleManager();
  if (input.enabled && !(await manager.getStatus()).available)
    throw new AppError(
      'Tailscale is not included in this installation. See the setup instructions.',
      409,
      { code: 'tailscale.unavailable' },
    );
  return manager.configure(input);
}
