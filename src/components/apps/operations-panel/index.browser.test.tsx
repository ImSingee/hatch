import { MantineProvider } from '@mantine/core';
import { ModalsProvider, modals } from '@mantine/modals';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import type { AppOps } from '~server/apps';
import { OperationsPanel } from './index';

const fixtures = vi.hoisted(() => ({
  ops: null as AppOps | null,
  manifest: null as unknown,
  nativeGrants: vi.fn<() => Promise<unknown>>(),
  deleteDatabase:
    vi.fn<
      (input: {
        data: { id: string; dbName: string; appName: string };
      }) => Promise<{ ok: true }>
    >(),
  deleteDataDatabase:
    vi.fn<
      (input: {
        data: { id: string; dbName: string; appName: string };
      }) => Promise<{ ok: true }>
    >(),
}));

vi.mock('~queries/app-tasks', () => ({
  appTasksQueryOptions: (id: string) => ({
    queryKey: ['test-app-tasks', id],
    queryFn: async () => null,
  }),
}));

vi.mock('~queries/app-ai', () => ({
  appAiQueryOptions: (id: string) => ({
    queryKey: ['test-app-ai', id],
    queryFn: async () => null,
  }),
  appAiUsageQueryOptions: (id: string) => ({
    queryKey: ['test-app-ai-usage', id],
    queryFn: async () => null,
  }),
}));

vi.mock('~queries/app-native-grants', () => ({
  appNativeGrantsQueryPrefix: (id: string) => ['test-app-native-grants', id],
  appNativeGrantsQueryOptions: (id: string) => ({
    queryKey: ['test-app-native-grants', id],
    queryFn: () => fixtures.nativeGrants(),
  }),
}));

vi.mock('~server/app-native-grants', () => ({
  grantNativeCapabilityFn: vi.fn<() => Promise<null>>(),
  revokeNativeCapabilityFn: vi.fn<() => Promise<null>>(),
}));

vi.mock('~server/app-ai', () => ({
  setAppAiRoleModelFn: vi.fn<() => Promise<null>>(),
}));

vi.mock('~queries/apps', () => ({
  appBackendsQueryOptions: {
    queryKey: ['test-app-backends'],
    queryFn: async () => [],
  },
  appDataTablesQueryOptions: (id: string) => ({
    queryKey: ['test-app-data-tables', id],
    queryFn: async () => null,
  }),
  appKvQueryOptions: (id: string) => ({
    queryKey: ['test-app-kv', id],
    queryFn: async () => [],
  }),
  appOpsQueryOptions: (id: string) => ({
    queryKey: ['test-app-ops', id],
    queryFn: async () => fixtures.ops,
  }),
  deploymentsQueryOptions: (id: string) => ({
    queryKey: ['test-app-deployments', id],
    queryFn: async () => [],
  }),
  cronRunsQueryOptions: (id: string) => ({
    queryKey: ['test-cron-runs', id],
    queryFn: async () => [],
  }),
  normalizedManifestQueryOptions: (id: string) => ({
    queryKey: ['test-app-manifest', id],
    queryFn: async () => fixtures.manifest,
  }),
}));

vi.mock('~server/apps', () => {
  const notCalled = () => {
    throw new Error('Unexpected server function call.');
  };

  return {
    deleteAppDataDatabaseFn: fixtures.deleteDataDatabase,
    deleteAppDatabaseFn: fixtures.deleteDatabase,
    deleteAppKvFn: notCalled,
    mutateAppDataTableFn: notCalled,
    queryAppDataTableFn: notCalled,
    restartAppBackendFn: notCalled,
    runCronJobFn: notCalled,
    setAppKvFn: notCalled,
    startAppBackendFn: notCalled,
    stopAppBackendFn: notCalled,
  };
});

function appOps(
  storageEnabled: boolean,
  database: AppOps['database'] = { enabled: false, dbName: null },
  dataTable: AppOps['dataTable'] = {
    enabled: false,
    dbName: null,
    schemaHash: null,
  },
): AppOps {
  return {
    backend: {
      capable: false,
      mode: null,
      network: null,
      extraPermissions: null,
    },
    database,
    cron: { enabled: false, jobs: [] },
    webhook: {
      enabled: false,
      url: null,
      secret: null,
      auth: 'platform',
    },
    storage: { enabled: storageEnabled },
    kv: { enabled: false },
    dataTable,
    appAccess: { outgoing: [], incoming: [] },
  };
}

async function renderPanel(ops: AppOps) {
  fixtures.ops = ops;
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <MantineProvider>
        <ModalsProvider>
          <OperationsPanel appId="app-1" appName="Demo App" />
        </ModalsProvider>
      </MantineProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  fixtures.manifest = null;
  fixtures.nativeGrants.mockResolvedValue(null);
  fixtures.deleteDatabase.mockImplementation(async () => {
    if (fixtures.ops) {
      fixtures.ops = {
        ...fixtures.ops,
        database: { enabled: false, dbName: null },
      };
    }
    return { ok: true };
  });
  fixtures.deleteDataDatabase.mockImplementation(async () => {
    if (fixtures.ops) {
      fixtures.ops = {
        ...fixtures.ops,
        dataTable: { enabled: false, dbName: null, schemaHash: null },
      };
    }
    return { ok: true };
  });
});

afterEach(() => {
  modals.closeAll();
});

test('shows an enabled provisioned database without a delete action', async () => {
  const screen = await renderPanel(
    appOps(false, { enabled: true, dbName: 'app_app_1' }),
  );

  await expect
    .element(screen.getByText('Enabled', { exact: true }))
    .toBeVisible();
  await expect.element(screen.getByText('app_app_1')).toBeVisible();
  await expect
    .element(screen.getByRole('button', { name: /Delete database/ }))
    .not.toBeInTheDocument();
});

test('shows a disabled retained database with a delete action', async () => {
  const screen = await renderPanel(
    appOps(false, { enabled: false, dbName: 'app_app_1' }),
  );

  await expect
    .element(screen.getByText('Disabled', { exact: true }))
    .toBeVisible();
  await expect
    .element(screen.getByRole('button', { name: 'Delete database app_app_1' }))
    .toBeVisible();
});

test('requires the exact App name and supports click-to-fill before permanent deletion', async () => {
  const screen = await renderPanel(
    appOps(false, { enabled: false, dbName: 'app_app_1' }),
  );
  await screen
    .getByRole('button', { name: 'Delete database app_app_1' })
    .click();

  const input = screen.getByRole('textbox', {
    name: 'Type Demo App to confirm',
  });
  const submit = screen.getByRole('button', {
    name: 'Delete database',
    exact: true,
  });
  await expect.element(submit).toBeDisabled();
  await input.fill('demo app');
  await expect.element(submit).toBeDisabled();
  await screen.getByRole('button', { name: 'Fill app name Demo App' }).click();
  await expect.element(input).toHaveValue('Demo App');
  await expect.element(submit).toBeEnabled();
});

test('deletes a retained database and hides the row', async () => {
  const screen = await renderPanel(
    appOps(false, { enabled: false, dbName: 'app_app_1' }),
  );
  await screen
    .getByRole('button', { name: 'Delete database app_app_1' })
    .click();
  await screen
    .getByRole('textbox', { name: 'Type Demo App to confirm' })
    .fill('Demo App');
  await screen
    .getByRole('button', { name: 'Delete database', exact: true })
    .click();

  await vi.waitFor(() =>
    expect(fixtures.deleteDatabase).toHaveBeenCalledWith({
      data: { id: 'app-1', dbName: 'app_app_1', appName: 'Demo App' },
    }),
  );
  await expect
    .element(screen.getByText('Database', { exact: true }))
    .not.toBeInTheDocument();
});

test('keeps a failed deletion open and allows retrying', async () => {
  fixtures.deleteDatabase
    .mockRejectedValueOnce(new Error('Database is busy'))
    .mockImplementationOnce(async () => {
      if (fixtures.ops) {
        fixtures.ops = {
          ...fixtures.ops,
          database: { enabled: false, dbName: null },
        };
      }
      return { ok: true };
    });
  const screen = await renderPanel(
    appOps(false, { enabled: false, dbName: 'app_app_1' }),
  );
  await screen
    .getByRole('button', { name: 'Delete database app_app_1' })
    .click();
  await screen
    .getByRole('textbox', { name: 'Type Demo App to confirm' })
    .fill('Demo App');
  const submit = screen.getByRole('button', {
    name: 'Delete database',
    exact: true,
  });
  await submit.click();

  await expect
    .element(screen.getByRole('alert'))
    .toHaveTextContent('Database is busy');
  await submit.click();
  await vi.waitFor(() =>
    expect(fixtures.deleteDatabase).toHaveBeenCalledTimes(2),
  );
  await expect
    .element(screen.getByText('Database', { exact: true }))
    .not.toBeInTheDocument();
});

test('shows an enabled Data Table without a database delete action', async () => {
  const screen = await renderPanel(
    appOps(false, undefined, {
      enabled: true,
      dbName: 'hatch_data_app_1',
      schemaHash: 'schema-hash',
    }),
  );

  await expect
    .element(screen.getByText('Data Tables', { exact: true }))
    .toBeVisible();
  await expect
    .element(
      screen.getByRole('button', {
        name: 'Delete Data Table database hatch_data_app_1',
      }),
    )
    .not.toBeInTheDocument();
});

test('shows retained Data Table metadata while access is disabled', async () => {
  const screen = await renderPanel(
    appOps(false, undefined, {
      enabled: false,
      dbName: 'hatch_data_app_1',
      schemaHash: 'schema-hash',
    }),
  );

  await expect
    .element(screen.getByText('Disabled', { exact: true }))
    .toBeVisible();
  await expect.element(screen.getByText('hatch_data_app_1')).toBeVisible();
  await expect.element(screen.getByText('schema-has')).toBeVisible();
  await expect
    .element(screen.getByText(/App, Agent, and Realtime access is unavailable/))
    .toBeVisible();
  await expect
    .element(
      screen.getByRole('button', {
        name: 'Delete Data Table database hatch_data_app_1',
      }),
    )
    .toBeVisible();
});

test('requires the exact App name for retained Data Table deletion', async () => {
  const screen = await renderPanel(
    appOps(false, undefined, {
      enabled: false,
      dbName: 'hatch_data_app_1',
      schemaHash: 'schema-hash',
    }),
  );
  await screen
    .getByRole('button', {
      name: 'Delete Data Table database hatch_data_app_1',
    })
    .click();

  const input = screen.getByRole('textbox', {
    name: 'Type Demo App to confirm',
  });
  const submit = screen.getByRole('button', {
    name: 'Delete Data Table data',
    exact: true,
  });
  await expect.element(submit).toBeDisabled();
  await input.fill('demo app');
  await expect.element(submit).toBeDisabled();
  await screen.getByRole('button', { name: 'Fill app name Demo App' }).click();
  await expect.element(input).toHaveValue('Demo App');
  await expect.element(submit).toBeEnabled();
});

test('deletes retained Data Table data and hides its section', async () => {
  const screen = await renderPanel(
    appOps(false, undefined, {
      enabled: false,
      dbName: 'hatch_data_app_1',
      schemaHash: 'schema-hash',
    }),
  );
  await screen
    .getByRole('button', {
      name: 'Delete Data Table database hatch_data_app_1',
    })
    .click();
  await screen
    .getByRole('textbox', { name: 'Type Demo App to confirm' })
    .fill('Demo App');
  await screen
    .getByRole('button', { name: 'Delete Data Table data', exact: true })
    .click();

  await vi.waitFor(() =>
    expect(fixtures.deleteDataDatabase).toHaveBeenCalledWith({
      data: { id: 'app-1', dbName: 'hatch_data_app_1', appName: 'Demo App' },
    }),
  );
  await expect
    .element(screen.getByText('Data Tables', { exact: true }))
    .not.toBeInTheDocument();
});

test('keeps a failed Data Table deletion open for retry', async () => {
  fixtures.deleteDataDatabase.mockRejectedValueOnce(
    new Error('Data Table cleanup failed'),
  );
  const screen = await renderPanel(
    appOps(false, undefined, {
      enabled: false,
      dbName: 'hatch_data_app_1',
      schemaHash: 'schema-hash',
    }),
  );
  await screen
    .getByRole('button', {
      name: 'Delete Data Table database hatch_data_app_1',
    })
    .click();
  await screen
    .getByRole('textbox', { name: 'Type Demo App to confirm' })
    .fill('Demo App');
  await screen
    .getByRole('button', { name: 'Delete Data Table data', exact: true })
    .click();

  await expect
    .element(screen.getByRole('alert'))
    .toHaveTextContent('Data Table cleanup failed');
  await expect
    .element(screen.getByText('Data Tables', { exact: true }))
    .toBeVisible();
});

test('shows a failed native capabilities read with a retry', async () => {
  fixtures.manifest = {
    app: { runtime: 'native', native: [{ id: 'widget' }] },
  };
  fixtures.nativeGrants
    .mockRejectedValueOnce(new Error('instance unreachable'))
    .mockResolvedValue({
      appId: 'app-1',
      catalogVersion: 1,
      native: true,
      capabilities: [
        {
          capability: 'widget',
          state: 'ungranted',
          declared: true,
          declaredParams: {},
          sensitive: false,
          grant: null,
        },
      ],
    });
  const screen = await renderPanel(appOps(false));

  await expect
    .element(screen.getByRole('alert'))
    .toHaveTextContent(
      'Native capabilities could not be loaded: instance unreachable',
    );
  await screen.getByRole('button', { name: 'Retry' }).click();
  await expect
    .element(screen.getByRole('button', { name: 'Grant Home widgets' }))
    .toBeVisible();
});

test('shows no native capabilities error for an App that never declared any', async () => {
  fixtures.nativeGrants.mockRejectedValue(new Error('instance unreachable'));
  const screen = await renderPanel(appOps(true));

  await expect
    .element(screen.getByText('Persistent storage', { exact: true }))
    .toBeVisible();
  await expect.poll(() => fixtures.nativeGrants.mock.calls.length).toBe(1);
  // Let the failed read settle and render.
  await fixtures.nativeGrants.mock.results[0]?.value.catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(screen.getByRole('alert').query()).toBeNull();
});

test('keeps the native capabilities list when a later read fails', async () => {
  fixtures.nativeGrants
    .mockResolvedValueOnce({
      appId: 'app-1',
      catalogVersion: 1,
      native: true,
      capabilities: [
        {
          capability: 'widget',
          state: 'ungranted',
          declared: true,
          declaredParams: {},
          sensitive: false,
          grant: null,
        },
      ],
    })
    .mockRejectedValue(new Error('instance unreachable'));
  const screen = await renderPanel(appOps(false));

  // Granting refetches the list; that read fails.
  await screen.getByRole('button', { name: 'Grant Home widgets' }).click();
  await expect
    .element(
      screen.getByText(
        'Native capabilities could not be loaded: instance unreachable',
      ),
    )
    .toBeVisible();
  await expect
    .element(screen.getByRole('button', { name: 'Grant Home widgets' }))
    .toBeVisible();
});
