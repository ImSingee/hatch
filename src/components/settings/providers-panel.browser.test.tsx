import { MantineProvider } from '@mantine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Suspense } from 'react';
import { expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import type { CatalogStatusView } from '~server/model-catalog/refresh';
import { ProvidersPanel } from './providers-panel';

const fixtures = vi.hoisted(() => ({
  providers: vi.fn<() => Promise<unknown[]>>(),
  status: vi.fn<() => Promise<unknown>>(),
  refresh: vi.fn<() => Promise<unknown>>(),
}));

vi.mock('~server/providers', () => ({ refreshCatalog: fixtures.refresh }));
vi.mock('~queries/agent', () => ({
  providersQueryOptions: {
    queryKey: ['agent', 'providers'],
    queryFn: fixtures.providers,
  },
  catalogStatusQueryOptions: {
    queryKey: ['agent', 'catalog', 'status'],
    queryFn: fixtures.status,
  },
  agentModelChoicesQueryOptions: { queryKey: ['agent', 'model-choices'] },
}));
vi.mock('./app-ai-defaults', () => ({ AppAiDefaults: () => null }));
vi.mock('./model-form-modal', () => ({ ModelFormModal: () => null }));
vi.mock('./model-search-input', () => ({ ModelSearchInput: () => null }));
vi.mock('./provider-form-modal', () => ({ ProviderFormModal: () => null }));

const bundled: CatalogStatusView = {
  source: 'bundled',
  generatedAt: '2026-11-24T00:00:00.000Z',
  providerCount: 1,
  modelCount: 890,
  autoUpdate: true,
  sourceUrl: null,
  effectiveSourceUrl: 'https://models.example.test/models.json',
  lastCheckedAt: null,
  lastUpdatedAt: null,
  lastError: null,
};

test('reads catalog data again when a check of an unchanged file switches to a stored catalog', async () => {
  const stored = { ...bundled, source: 'downloaded', modelCount: 950 };
  fixtures.providers.mockResolvedValue([]);
  fixtures.status.mockResolvedValueOnce(bundled).mockResolvedValue(stored);
  fixtures.refresh.mockResolvedValue({ outcome: 'unchanged', status: stored });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MantineProvider>
        <Suspense fallback={null}>
          <ProvidersPanel onAddProvider={() => undefined} />
        </Suspense>
      </MantineProvider>
    </QueryClientProvider>,
  );
  await expect.element(page.getByText(/890 models/)).toBeVisible();
  const before = fixtures.providers.mock.calls.length;
  await page.getByRole('button', { name: 'Check now' }).click();
  await expect.element(page.getByText(/950 models/)).toBeVisible();
  await expect
    .poll(() => fixtures.providers.mock.calls.length)
    .toBeGreaterThan(before);
});
