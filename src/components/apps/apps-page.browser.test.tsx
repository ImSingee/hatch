import { MantineProvider } from '@mantine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  type AnyRootRoute,
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRouteWithContext,
  createRouter,
} from '@tanstack/react-router';
import { expect, test, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { Route } from '~/routes/_app/apps/index';
import { appCssVariablesResolver, appTheme } from '~/ui/theme';
import { appsQueryOptions } from '~queries/apps';

const listed = vi.hoisted(() => ({ names: ['Budget Buddy', 'Seeds'] }));

vi.mock('~queries/apps', () => ({
  appsQueryOptions: {
    queryKey: ['apps'],
    queryFn: async () => [...listed.names],
  },
}));
// Stand-ins: the page's own part is where its list comes from.
vi.mock('./app-library', () => ({
  AppLibrary: ({ apps }: { apps: string[] }) => <p>{apps.join(', ')}</p>,
}));
vi.mock('~components/desk/window', () => ({
  DeskWindow: ({ children }: { children: React.ReactNode }) => children,
}));

test('All apps shows a list read again while it is open', async () => {
  const queryClient = new QueryClient();
  const root = createRootRouteWithContext<{ queryClient: QueryClient }>()({
    component: () => <Outlet />,
  }) as unknown as AnyRootRoute;
  const router = createRouter({
    routeTree: root.addChildren([
      Route.update({
        id: '/apps',
        path: '/apps',
        getParentRoute: () => root,
      } as never),
    ]),
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: ['/apps'] }),
  });
  const screen = await render(
    <MantineProvider
      theme={appTheme}
      cssVariablesResolver={appCssVariablesResolver}
    >
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>
    </MantineProvider>,
  );
  await expect.element(screen.getByText('Budget Buddy, Seeds')).toBeVisible();

  // What the desk does when an App is deleted somewhere else (`LiveLists`).
  listed.names = ['Budget Buddy'];
  await queryClient.invalidateQueries({ queryKey: appsQueryOptions.queryKey });
  await expect
    .element(screen.getByText('Budget Buddy', { exact: true }))
    .toBeVisible();
});
