import {
  Outlet,
  createFileRoute,
  redirect,
  useParams,
  useRouterState,
} from '@tanstack/react-router';
import { useMemo } from 'react';
import {
  AppSessionsProvider,
  WEB_RUNNING_APP_LIMIT,
  useAppSessions,
} from '~components/desk/app-sessions';
import { DeskShell } from '~components/desk/desk-shell';
import type { DockOpenItem } from '~components/desk/dock-item';
import { LivePins } from '~components/desk/use-live-pins';
import { isPageHost } from '~components/page-host/host';
import { PageShell } from '~components/page-host/page-shell';
import { PlatformEventsProvider } from '~components/system/platform-events';
import { hasActiveSession } from '~server/auth';

export const Route = createFileRoute('/_app')({
  beforeLoad: async ({ location }) => {
    const authenticated = await hasActiveSession();
    if (!authenticated) {
      // Carry the attempted URL so /login can return the user to their deep
      // link after authenticating instead of always landing on /dashboard.
      throw redirect({ to: '/login', search: { redirect: location.href } });
    }
    // This guard intentionally receives only a boolean. The Better Auth session
    // token stays in its HttpOnly cookie, while server functions independently
    // enforce authorization through authMiddleware/requireSession. The client
    // reads display-safe user information through authClient.useSession().
  },
  component: AppLayout,
});

/** Inside a Hatch client's page view only the page itself is drawn. */
const PAGE_HOST = isPageHost();

/** Windows that keep the tab bar below 560 wide: the tab destinations. */
const TAB_DESTINATIONS = ['/apps', '/settings'];

function AppLayout() {
  return (
    <PlatformEventsProvider>
      <AppSessionsProvider limit={WEB_RUNNING_APP_LIMIT} besideEnabled>
        {/* A page shows pins too: an App's Manage page. */}
        <LivePins />
        {PAGE_HOST ? (
          <PageShell>
            <Outlet />
          </PageShell>
        ) : (
          <AppLayoutShell />
        )}
      </AppSessionsProvider>
    </PlatformEventsProvider>
  );
}

function AppLayoutShell() {
  // The URL says which window is in front; the session manager says which
  // Apps are running. The shell derives the view and the dock's markers from
  // them and hands them down.
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const { dashboardId } = useParams({ strict: false });
  const { sessions } = useAppSessions();

  // The dock marks every running App.
  const openItems = useMemo<DockOpenItem[]>(
    () =>
      sessions.map((session) => ({
        kind: 'app',
        slug: session.slug,
        route: session.route,
      })),
    [sessions],
  );

  return (
    <DeskShell
      view={dashboardId ? 'home' : 'window'}
      tabDestination={TAB_DESTINATIONS.some(
        (to) => pathname === to || pathname.startsWith(`${to}/`),
      )}
      openItems={openItems}
    >
      <Outlet />
    </DeskShell>
  );
}
