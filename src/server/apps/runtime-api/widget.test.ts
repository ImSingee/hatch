import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getSession: vi.fn<(options: unknown) => Promise<unknown>>(),
  liveAppDeployment:
    vi.fn<(id: string, capability: string) => Promise<unknown>>(),
  readLiveBuildFile:
    vi.fn<
      (
        id: string,
        expectedDeploymentId: string,
        relativePath: string,
      ) => Promise<unknown>
    >(),
}));

vi.mock('~auth/server', () => ({
  auth: { api: { getSession: mocks.getSession } },
}));
vi.mock('~/db', () => ({ db: {} }));
vi.mock('~server/apps/access', () => ({
  liveAppDeployment: mocks.liveAppDeployment,
}));
vi.mock('~server/apps/build-identity', () => ({
  readLiveBuildFile: mocks.readLiveBuildFile,
}));

import { handleWidgetRequest } from './widget';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: 'user-1' } });
});

it('returns 503 instead of serving an unsupported widget bundle', async () => {
  mocks.liveAppDeployment.mockResolvedValue({
    state: 'unsupported',
    compatibility: {
      version: 0,
      latestVersion: 2,
      minimumSupportedVersion: 1,
      isSupported: false,
      isLatest: false,
    },
  });

  const response = await handleWidgetRequest({
    request: new Request(
      'https://hatch.test/api/app/example/widget/summary.js',
    ),
  });

  expect(response.status).toBe(503);
  await expect(response.text()).resolves.toContain('cannot run');
});

it('serves no script for a native widget, which the player page renders', async () => {
  mocks.liveAppDeployment.mockResolvedValue({
    state: 'live',
    deploymentId: 'deployment-1',
    manifest: {
      app: { url: '/app/garden' },
      widgets: [{ id: 'beds', name: 'Beds', runtime: 'native' }],
    },
  });

  const response = await handleWidgetRequest({
    request: new Request('https://hatch.test/api/app/example/widget/beds.js'),
  });

  expect(response.status).toBe(409);
  await expect(response.text()).resolves.toContain(
    "the App's player page (/app/garden/embed/?surface=widget:beds).",
  );
  expect(mocks.readLiveBuildFile).not.toHaveBeenCalled();
});
