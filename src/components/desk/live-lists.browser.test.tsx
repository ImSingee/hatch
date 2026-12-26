import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, test, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { PlatformEventsProvider } from '~components/system/platform-events';
import { LiveLists } from './live-lists';

// Server Functions cannot load in the browser project.
vi.mock('~auth/client', () => ({
  authClient: { useSession: () => ({ data: { user: { id: 'owner' } } }) },
}));
vi.mock('~queries/theme', () => ({
  themeQueries: { queryKey: ['theme'] },
  appThemeQueries: { queryKey: ['theme', 'apps'] },
}));
vi.mock('~queries/apps', () => ({ appsQueryOptions: { queryKey: ['apps'] } }));
vi.mock('~queries/app-native-grants', () => ({
  appNativeGrantsQueryRoot: ['app-native-grants'],
}));
vi.mock('~queries/dashboards', () => ({
  dashboardsQueryOptions: { queryKey: ['dashboards'] },
}));
vi.mock('~queries/sidebar', () => ({
  sidebarItemsQueryOptions: { queryKey: ['sidebar'] },
}));

const sources: EventTarget[] = [];
class FakeEventSource extends EventTarget {
  constructor() {
    super();
    sources.push(this);
  }
  close() {}
}

afterEach(() => vi.unstubAllGlobals());

test('re-reads the Apps on show when one changes somewhere else', async () => {
  vi.stubGlobal('EventSource', FakeEventSource);
  const queryClient = new QueryClient();
  const shown = [
    ['apps'],
    ['sidebar'],
    ['dashboards'],
    ['app-native-grants', 'app-1', '[]'],
    // An App's own page keeps what it loaded.
    ['apps', 'app-1', 'manifest'],
  ];
  const stale = () =>
    shown
      .filter((key) => queryClient.getQueryState(key)?.isInvalidated)
      .map((key) => key.join('/'));
  const event = (data: object) => {
    for (const key of shown) queryClient.setQueryData(key, []);
    sources[0].dispatchEvent(
      new MessageEvent('platform', { data: JSON.stringify(data) }),
    );
    return stale();
  };
  await render(
    <QueryClientProvider client={queryClient}>
      <PlatformEventsProvider>
        <LiveLists />
      </PlatformEventsProvider>
    </QueryClientProvider>,
  );
  await vi.waitFor(() => expect(sources).toHaveLength(1));

  expect(event({ type: 'apps.updated' })).toEqual([
    'apps',
    'sidebar',
    'app-native-grants/app-1/[]',
  ]);
  expect(event({ type: 'pins.updated', userId: 'owner' })).toEqual([
    'sidebar',
    'dashboards',
  ]);
  // A host's matter, not this desk's.
  expect(event({ type: 'menu-bar.updated', appId: 'app-1' })).toEqual([]);
});
