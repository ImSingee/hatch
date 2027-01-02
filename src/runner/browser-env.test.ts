import { describe, expect, it } from 'vitest';
import { agentBrowserEnv } from './browser-env';

describe('browser settings of a Run', () => {
  it('opens a plain HTTP platform under a name browsers do not upgrade', () => {
    expect(agentBrowserEnv('http://app:3700')).toMatchObject({
      HATCH_CLI_BROWSER_URL: 'http://hatch.localhost:3700',
      AGENT_BROWSER_ALLOWED_DOMAINS: 'hatch.localhost',
      AGENT_BROWSER_PROXY_BYPASS: '<-loopback>;hatch.localhost:3700',
      AGENT_BROWSER_ARGS: '--host-resolver-rules=MAP hatch.localhost app',
    });
  });

  it('keeps the name an HTTPS certificate is for', () => {
    const env = agentBrowserEnv('https://hatch.example.test');
    expect(env).toMatchObject({
      HATCH_CLI_BROWSER_URL: 'https://hatch.example.test',
      AGENT_BROWSER_PROXY_BYPASS: '<-loopback>;hatch.example.test:443',
    });
    expect(env).not.toHaveProperty('AGENT_BROWSER_ARGS');
  });
});
