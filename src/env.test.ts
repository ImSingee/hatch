import os from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ENV_KEYS = [
  'APP_URL',
  'SECRET',
  'BETTER_AUTH_SECRET',
  'AGENT_RUNNER_TOKEN',
  'AGENT_INTERNAL_HOST',
  'AGENT_INTERNAL_PORT',
  'NODE_ENV',
  'HATCH_PLATFORM_URL',
  'HATCH_RUNNER_CLI_URL',
  'HATCH_RUN_TOKEN_TTL_SECONDS',
  'HATCH_RUNNER_ID',
  'HATCH_ALLOW_UNSANDBOXED',
  'HATCH_APP_IDLE_TIMEOUT_SECONDS',
  'HATCH_APP_DRAIN_TIMEOUT_SECONDS',
  'HATCH_WEB_UI',
  'TAVILY_API_KEY',
  'TSS_PRERENDERING',
] as const;

beforeEach(() => {
  vi.resetModules();
  for (const key of ENV_KEYS) vi.stubEnv(key, undefined);
  vi.stubEnv('APP_URL', 'http://localhost:3700');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('getPlatformEnv', () => {
  it('uses inert configuration for the build-time SPA shell', async () => {
    vi.stubEnv('APP_URL', undefined);
    vi.stubEnv('SECRET', undefined);
    vi.stubEnv('AGENT_RUNNER_TOKEN', undefined);
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('TSS_PRERENDERING', 'true');
    const { getPlatformEnv } = await import('./env');

    const result = getPlatformEnv();

    expect(Object.isFrozen(result)).toBe(true);
    expect(result.appUrl).toBe('http://127.0.0.1');
    expect(result.secret).toBe(result.betterAuthSecret);
    expect(result.secret.length).toBeGreaterThanOrEqual(32);
    expect(result.agentRunnerToken).toBe('hatch-spa-shell-prerender');
    // The shell is React's page, whichever UI is the default.
    expect(result.webUi).toBe('react');
  });

  it.each([
    [undefined, 'nsh'],
    ['', 'nsh'],
    ['nsh', 'nsh'],
    [' react ', 'react'],
  ])('HATCH_WEB_UI=%s serves the %s web UI', async (value, webUi) => {
    vi.stubEnv('SECRET', 'platform-secret');
    vi.stubEnv('HATCH_WEB_UI', value);
    const { getPlatformEnv } = await import('./env');
    expect(getPlatformEnv().webUi).toBe(webUi);
  });

  it('refuses another HATCH_WEB_UI', async () => {
    vi.stubEnv('SECRET', 'platform-secret');
    vi.stubEnv('HATCH_WEB_UI', 'NSH');
    const { getPlatformEnv } = await import('./env');
    expect(() => getPlatformEnv()).toThrow(
      'HATCH_WEB_UI must be react or nsh.',
    );
  });

  it.each([undefined, '   '])(
    'requires APP_URL when it is %s',
    async (appUrl) => {
      vi.stubEnv('SECRET', 'platform-secret');
      vi.stubEnv('APP_URL', appUrl);
      const { getPlatformEnv } = await import('./env');

      expect(() => getPlatformEnv()).toThrow('APP_URL is not set');
    },
  );

  it.each([
    'ftp://app.example.test',
    'https://user@app.example.test',
    'https://app.example.test/path',
    'not a URL',
  ])('rejects non-origin APP_URL %s', async (appUrl) => {
    vi.stubEnv('SECRET', 'platform-secret');
    vi.stubEnv('APP_URL', appUrl);
    const { getPlatformEnv } = await import('./env');

    expect(() => getPlatformEnv()).toThrow(
      'APP_URL must be a valid HTTP(S) origin',
    );
  });

  it.each([
    ['  https://app.example.test:8443/  ', 'https://app.example.test:8443'],
    ['HTTP://APP.EXAMPLE.TEST:80/', 'http://app.example.test'],
    ['http://[::1]:3700/', 'http://[::1]:3700'],
  ])('normalizes APP_URL %s to %s', async (appUrl, expected) => {
    vi.stubEnv('SECRET', 'platform-secret');
    vi.stubEnv('APP_URL', appUrl);
    const { getPlatformEnv } = await import('./env');

    expect(getPlatformEnv().appUrl).toBe(expected);
  });

  it.each([undefined, '   '])(
    'requires SECRET when it is %s',
    async (secret) => {
      vi.stubEnv('SECRET', secret);
      vi.stubEnv('BETTER_AUTH_SECRET', 'auth-only-secret');
      const { getPlatformEnv } = await import('./env');

      expect(() => getPlatformEnv()).toThrow('SECRET is not set');
    },
  );

  it('does not cache a failed resolution', async () => {
    const { getPlatformEnv } = await import('./env');

    expect(() => getPlatformEnv()).toThrow('SECRET is not set');

    vi.stubEnv('SECRET', 'platform-secret');
    expect(getPlatformEnv().secret).toBe('platform-secret');
  });

  it.each([undefined, '   '])(
    'uses SECRET when BETTER_AUTH_SECRET is %s',
    async (authSecret) => {
      vi.stubEnv('SECRET', 'platform-secret');
      vi.stubEnv('BETTER_AUTH_SECRET', authSecret);
      const { getPlatformEnv } = await import('./env');

      expect(getPlatformEnv()).toMatchObject({
        secret: 'platform-secret',
        betterAuthSecret: 'platform-secret',
      });
    },
  );

  it('drains by default, disables draining only for an explicit 0, and treats empty as unset', async () => {
    vi.stubEnv('SECRET', 'platform-secret');
    const read = async (value: string | undefined) => {
      vi.resetModules();
      vi.stubEnv('HATCH_APP_DRAIN_TIMEOUT_SECONDS', value);
      vi.stubEnv('HATCH_APP_IDLE_TIMEOUT_SECONDS', value === '0' ? '' : value);
      const { getPlatformEnv } = await import('./env');
      const env = getPlatformEnv();
      return [
        env.appBackendDrainTimeoutSeconds,
        env.appBackendIdleTimeoutSeconds,
      ];
    };

    expect(await read(undefined)).toEqual([300, 300]);
    expect(await read('')).toEqual([300, 300]);
    expect(await read('0')).toEqual([0, 300]);
    expect(await read('45')).toEqual([45, 45]);
    await expect(read('-1')).rejects.toThrow('HATCH_APP_IDLE_TIMEOUT_SECONDS');
    vi.stubEnv('HATCH_APP_IDLE_TIMEOUT_SECONDS', undefined);
    vi.resetModules();
    vi.stubEnv('HATCH_APP_DRAIN_TIMEOUT_SECONDS', '1.5');
    const { getPlatformEnv } = await import('./env');
    expect(() => getPlatformEnv()).toThrow('HATCH_APP_DRAIN_TIMEOUT_SECONDS');
  });

  it('preserves an explicitly configured Better Auth secret', async () => {
    vi.stubEnv('SECRET', 'platform-secret');
    vi.stubEnv('BETTER_AUTH_SECRET', 'auth-secret');
    const { getPlatformEnv } = await import('./env');

    expect(getPlatformEnv()).toMatchObject({
      secret: 'platform-secret',
      betterAuthSecret: 'auth-secret',
    });
  });

  it('uses the development runner defaults', async () => {
    vi.stubEnv('SECRET', 'platform-secret');
    const { getPlatformEnv } = await import('./env');

    expect(getPlatformEnv()).toMatchObject({
      agentRunnerToken: 'hatch-dev-runner-token',
      agentInternalHost: '127.0.0.1',
      agentInternalPort: 3701,
    });
  });

  it('reads the configured runner token, host, and port', async () => {
    vi.stubEnv('SECRET', 'platform-secret');
    vi.stubEnv('AGENT_RUNNER_TOKEN', '  runner-token  ');
    vi.stubEnv('AGENT_INTERNAL_HOST', '0.0.0.0');
    vi.stubEnv('AGENT_INTERNAL_PORT', '4701');
    const { getPlatformEnv } = await import('./env');

    expect(getPlatformEnv()).toMatchObject({
      agentRunnerToken: 'runner-token',
      agentInternalHost: '0.0.0.0',
      agentInternalPort: 4701,
    });
  });

  it.each([undefined, '   '])(
    'requires AGENT_RUNNER_TOKEN in production when it is %s',
    async (token) => {
      vi.stubEnv('SECRET', 'platform-secret');
      vi.stubEnv('NODE_ENV', 'production');
      vi.stubEnv('AGENT_RUNNER_TOKEN', token);
      const { getPlatformEnv } = await import('./env');

      expect(() => getPlatformEnv()).toThrow(
        'AGENT_RUNNER_TOKEN is required in production.',
      );
    },
  );

  it('accepts an explicitly configured development token in production', async () => {
    vi.stubEnv('SECRET', 'platform-secret');
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('AGENT_RUNNER_TOKEN', 'hatch-dev-runner-token');
    const { getPlatformEnv } = await import('./env');

    expect(getPlatformEnv().agentRunnerToken).toBe('hatch-dev-runner-token');
  });

  it('does not cache a failed production runner token resolution', async () => {
    vi.stubEnv('SECRET', 'platform-secret');
    vi.stubEnv('NODE_ENV', 'production');
    const { getPlatformEnv } = await import('./env');

    expect(() => getPlatformEnv()).toThrow(
      'AGENT_RUNNER_TOKEN is required in production.',
    );

    vi.stubEnv('AGENT_RUNNER_TOKEN', 'runner-token');
    expect(getPlatformEnv().agentRunnerToken).toBe('runner-token');
  });

  it('returns one frozen snapshot and ignores later environment changes', async () => {
    vi.stubEnv('SECRET', 'first-secret');
    vi.stubEnv('APP_URL', 'https://first.example.test/');
    vi.stubEnv('AGENT_INTERNAL_PORT', '4701');
    const { getPlatformEnv } = await import('./env');

    const first = getPlatformEnv();
    vi.stubEnv('SECRET', 'second-secret');
    vi.stubEnv('APP_URL', 'https://second.example.test/');
    vi.stubEnv('AGENT_INTERNAL_PORT', '5701');
    const second = getPlatformEnv();

    expect(Object.isFrozen(first)).toBe(true);
    expect(second).toBe(first);
    expect(second.secret).toBe('first-secret');
    expect(second.appUrl).toBe('https://first.example.test');
    expect(second.agentInternalPort).toBe(4701);
  });
});

describe('getAgentRunnerEnv', () => {
  it('uses development defaults', async () => {
    const { getAgentRunnerEnv } = await import('./env');

    expect(getAgentRunnerEnv()).toEqual({
      appUrl: 'http://localhost:3700',
      cliUrl: 'http://localhost:3700',
      platformUrl: 'http://127.0.0.1:3701',
      wsUrl: 'ws://127.0.0.1:3701/internal/agent/runner/ws',
      token: 'hatch-dev-runner-token',
      runnerId: `runner-${os.hostname()}`,
      tavilyApiKey: null,
      production: false,
      allowUnsandboxed: false,
    });
  });

  it('reads production runner configuration', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('APP_URL', '  https://app.example.test:8443/  ');
    vi.stubEnv('HATCH_PLATFORM_URL', 'https://platform.example.test:4701///');
    vi.stubEnv('AGENT_RUNNER_TOKEN', '  runner-token  ');
    vi.stubEnv('HATCH_RUNNER_ID', '  runner-one  ');
    vi.stubEnv('HATCH_ALLOW_UNSANDBOXED', 'true');
    vi.stubEnv('TAVILY_API_KEY', '  tvly-test-key  ');
    const { getAgentRunnerEnv } = await import('./env');

    expect(getAgentRunnerEnv()).toEqual({
      appUrl: 'https://app.example.test:8443',
      cliUrl: 'https://app.example.test:8443',
      platformUrl: 'https://platform.example.test:4701',
      wsUrl: 'wss://platform.example.test:4701/internal/agent/runner/ws',
      token: 'runner-token',
      runnerId: 'runner-one',
      tavilyApiKey: 'tvly-test-key',
      production: true,
      allowUnsandboxed: true,
    });
  });

  it('uses Tavily keyless mode for a blank API key', async () => {
    vi.stubEnv('TAVILY_API_KEY', '   ');
    const { getAgentRunnerEnv } = await import('./env');

    expect(getAgentRunnerEnv().tavilyApiKey).toBeNull();
  });

  it.each([undefined, '   '])(
    'requires AGENT_RUNNER_TOKEN in production when it is %s',
    async (token) => {
      vi.stubEnv('NODE_ENV', 'production');
      vi.stubEnv('AGENT_RUNNER_TOKEN', token);
      const { getAgentRunnerEnv } = await import('./env');

      expect(() => getAgentRunnerEnv()).toThrow(
        'AGENT_RUNNER_TOKEN is required in production.',
      );
    },
  );

  it.each([undefined, '   '])(
    'requires HATCH_RUNNER_ID in production when it is %s',
    async (runnerId) => {
      vi.stubEnv('NODE_ENV', 'production');
      vi.stubEnv('AGENT_RUNNER_TOKEN', 'runner-token');
      vi.stubEnv('HATCH_RUNNER_ID', runnerId);
      const { getAgentRunnerEnv } = await import('./env');

      expect(() => getAgentRunnerEnv()).toThrow('HATCH_RUNNER_ID is required.');
    },
  );

  it('does not cache a failed production runner resolution', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('AGENT_RUNNER_TOKEN', 'runner-token');
    const { getAgentRunnerEnv } = await import('./env');

    expect(() => getAgentRunnerEnv()).toThrow('HATCH_RUNNER_ID is required.');

    vi.stubEnv('HATCH_RUNNER_ID', 'runner-one');
    expect(getAgentRunnerEnv().runnerId).toBe('runner-one');
  });

  it('returns one frozen snapshot and ignores later environment changes', async () => {
    vi.stubEnv('APP_URL', 'https://first.example.test/');
    vi.stubEnv('AGENT_RUNNER_TOKEN', 'first-token');
    vi.stubEnv('HATCH_RUNNER_ID', 'runner-one');
    vi.stubEnv('TAVILY_API_KEY', 'first-tavily-key');
    const { getAgentRunnerEnv } = await import('./env');

    const first = getAgentRunnerEnv();
    vi.stubEnv('APP_URL', 'https://second.example.test/');
    vi.stubEnv('AGENT_RUNNER_TOKEN', 'second-token');
    vi.stubEnv('HATCH_RUNNER_ID', 'runner-two');
    vi.stubEnv('TAVILY_API_KEY', 'second-tavily-key');
    const second = getAgentRunnerEnv();

    expect(Object.isFrozen(first)).toBe(true);
    expect(second).toBe(first);
    expect(second.appUrl).toBe('https://first.example.test');
    expect(second.token).toBe('first-token');
    expect(second.runnerId).toBe('runner-one');
    expect(second.tavilyApiKey).toBe('first-tavily-key');
  });
});

it('caches platform and Agent Runner environments independently', async () => {
  vi.stubEnv('SECRET', 'platform-secret');
  vi.stubEnv('AGENT_RUNNER_TOKEN', 'platform-token');
  const { getAgentRunnerEnv, getPlatformEnv } = await import('./env');

  const platform = getPlatformEnv();
  vi.stubEnv('AGENT_RUNNER_TOKEN', 'runner-token');
  const runner = getAgentRunnerEnv();

  expect(platform.agentRunnerToken).toBe('platform-token');
  expect(runner.token).toBe('runner-token');
  expect(getPlatformEnv()).toBe(platform);
  expect(getAgentRunnerEnv()).toBe(runner);
});

it('uses a Runner-reachable business origin independently of the control and public origins', async () => {
  vi.stubEnv('HATCH_RUNNER_CLI_URL', 'http://platform:3700/');
  const { getAgentRunnerEnv } = await import('./env');
  expect(getAgentRunnerEnv()).toMatchObject({
    appUrl: 'http://localhost:3700',
    cliUrl: 'http://platform:3700',
    platformUrl: 'http://127.0.0.1:3701',
  });
});

it.each([
  'file:///tmp/hatch',
  'http://user:secret@platform',
  'https://platform/path',
])('rejects invalid Runner business origin %s', async (value) => {
  vi.stubEnv('HATCH_RUNNER_CLI_URL', value);
  const { getAgentRunnerEnv } = await import('./env');
  expect(() => getAgentRunnerEnv()).toThrow('HATCH_RUNNER_CLI_URL must be');
});

it.each(['0', '4', '301', 'NaN', '5.5'])(
  'rejects unsafe Run credential lifetimes %s',
  async (value) => {
    vi.stubEnv('SECRET', 'platform-secret');
    vi.stubEnv('HATCH_RUN_TOKEN_TTL_SECONDS', value);
    const { getPlatformEnv } = await import('./env');
    expect(() => getPlatformEnv()).toThrow(
      'HATCH_RUN_TOKEN_TTL_SECONDS must be',
    );
  },
);
