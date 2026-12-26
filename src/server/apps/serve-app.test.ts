import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';
import { LATEST_APP_COMPATIBILITY_VERSION } from '~/app-compatibility';

const mocks = vi.hoisted(() => ({
  liveAppDeployment:
    vi.fn<(id: string, capability: string) => Promise<unknown>>(),
  readLiveBuildFile:
    vi.fn<
      (id: string, deploymentId: string, rel: string) => Promise<unknown>
    >(),
  drawnTheme:
    vi.fn<(userId: string | null, appId?: string | null) => Promise<unknown>>(),
  artifacts: '',
}));

vi.mock('~agent/paths', () => ({
  appBuildDir: (id: string) => `/workspace/build/${id}`,
  deploymentArtifactDir: (id: string, deploymentId: string) =>
    `${mocks.artifacts}/${id}/${deploymentId}`,
}));
vi.mock('./access', () => ({
  liveAppDeployment: mocks.liveAppDeployment,
}));
vi.mock('./build-identity', () => ({
  readLiveBuildFile: mocks.readLiveBuildFile,
}));

vi.mock('~server/theme-settings', () => ({ drawnTheme: mocks.drawnTheme }));

import { resolvePreset } from '../../../packages/hatch-design-tokens/src';
import { NATIVE_PLAYER_CSP, serveAppAppFile } from './serve-app';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.drawnTheme.mockResolvedValue({
    theme: { appearance: 'light' },
    resolved: resolvePreset('desk', null),
  });
});

it('returns a newer-platform 503 before reading frontend files', async () => {
  mocks.liveAppDeployment.mockResolvedValue({
    state: 'unsupported',
    compatibility: {
      version: LATEST_APP_COMPATIBILITY_VERSION + 1,
      latestVersion: LATEST_APP_COMPATIBILITY_VERSION,
      minimumSupportedVersion: 1,
      isSupported: false,
      isLatest: false,
    },
  });

  const response = await serveAppAppFile('example', 'index.html', 'viewer');

  expect(response.status).toBe(503);
  await expect(response.text()).resolves.toMatch(
    /newer than this platform's latest supported.*Update the platform/,
  );
  expect(mocks.readLiveBuildFile).not.toHaveBeenCalled();
});

it('sets the native player CSP only on native App frames', async () => {
  mocks.readLiveBuildFile.mockResolvedValue({
    ok: true,
    data: Buffer.from('<!doctype html>'),
  });
  const serve = async (app: Record<string, unknown>) => {
    mocks.liveAppDeployment.mockResolvedValue({
      state: 'live',
      deploymentId: 'deployment-1',
      manifest: { app },
    });
    return serveAppAppFile('example', '', 'viewer');
  };

  const native = await serve({ url: '/app/example', runtime: 'native' });
  expect(native.headers.get('content-security-policy')).toBe(NATIVE_PLAYER_CSP);
  expect(NATIVE_PLAYER_CSP).toContain("connect-src 'self'");
  expect(NATIVE_PLAYER_CSP).toContain("script-src 'self' 'wasm-unsafe-eval'");

  const web = await serve({ url: '/app/example' });
  expect(web.headers.get('content-security-policy')).toBeNull();
});

it('serves the player in the theme the viewer gave the App, also one deployed before that', async () => {
  const dark = resolvePreset('desk-dark', null);
  mocks.drawnTheme.mockResolvedValue({
    theme: { appearance: 'dark' },
    resolved: dark,
  });
  mocks.liveAppDeployment.mockResolvedValue({
    state: 'live',
    deploymentId: 'deployment-1',
    manifest: { app: { url: '/app/example', runtime: 'native' } },
  });
  const files: Record<string, string> = {
    // An older deployment: a theme per accent, none for the viewer.
    'app/index.html':
      '<script type="application/json" id="hatch-player">' +
      '{"name":"$& \\u003c/script>","themes":{"indigo":1,"teal":2}}</script>' +
      '<script type="module" src="./player.js"></script>',
    'app/player.css':
      'html { background: var(--hatch-player-background, #ffffff); }',
    'app/player.js': 'start();',
  };
  mocks.readLiveBuildFile.mockImplementation(async (_id, _live, rel) => ({
    ok: true,
    data: Buffer.from(files[rel]),
  }));

  const page = await serveAppAppFile('example', '', 'viewer');
  expect(mocks.drawnTheme).toHaveBeenLastCalledWith('viewer', 'example');
  const html = await page.text();
  const config = JSON.parse(
    /id="hatch-player">(.*?)<\/script>/.exec(html)![1],
  ) as {
    name: string;
    theme: { theme: { cssVars: { light: Record<string, string> } } };
    themes: Record<string, unknown>;
  };
  expect(config.name).toBe('$& </script>');
  expect(config.theme.theme.cssVars.light.background).toBe(
    dark.colors.background,
  );
  // What an older player starts from, whatever accent it is told.
  expect(config.themes).toEqual({
    indigo: config.theme.theme,
    teal: config.theme.theme,
  });
  expect(html).toContain('src="./player.js"');
  // One viewer's page is never another's.
  expect(page.headers.get('cache-control')).toBe('private, no-cache');
  // The older player asks for a theme without naming its App.
  expect(page.headers.get('referrer-policy')).toBe('same-origin');

  const css = await serveAppAppFile('example', 'player.css', 'viewer');
  expect(css.headers.get('cache-control')).toBe('private, no-cache');
  await expect(css.text()).resolves.toContain(
    `--hatch-player-background: ${dark.colors.background};`,
  );
  const script = await serveAppAppFile('example', 'player.js', 'viewer');
  expect(script.headers.get('cache-control')).toBe('no-cache');
  await expect(script.text()).resolves.toBe('start();');
});

afterAll(async () => {
  if (mocks.artifacts) {
    await fs.rm(mocks.artifacts, { recursive: true, force: true });
  }
});

it('serves a native player its own deployment by id, immutable', async () => {
  mocks.artifacts = await fs.mkdtemp(path.join(os.tmpdir(), 'hatch-pinned-'));
  const web = path.join(mocks.artifacts, 'example', 'd1', 'app', 'web');
  await fs.mkdir(web, { recursive: true });
  await fs.writeFile(path.join(web, 'app.abc.js'), 'export {};');
  await fs.writeFile(path.join(mocks.artifacts, 'secret.txt'), 'no');
  // The live deployment has moved on; the old player still gets its module.
  mocks.liveAppDeployment.mockResolvedValue({
    state: 'live',
    deploymentId: 'd2',
    manifest: { app: { url: '/app/example' } },
  });

  const pinned = await serveAppAppFile(
    'example',
    '_deployments/d1/web/app.abc.js',
    'viewer',
  );
  expect(pinned.status).toBe(200);
  await expect(pinned.text()).resolves.toBe('export {};');
  expect(pinned.headers.get('cache-control')).toContain('immutable');
  expect(pinned.headers.get('content-security-policy')).toBe(NATIVE_PLAYER_CSP);
  expect(mocks.readLiveBuildFile).not.toHaveBeenCalled();

  for (const rel of [
    '_deployments/d1/../../../secret.txt',
    '_deployments/d9/web/app.abc.js',
    '_deployments/d1/web/missing.js',
  ]) {
    const refused = await serveAppAppFile('example', rel, 'viewer');
    expect([403, 404]).toContain(refused.status);
  }
});
