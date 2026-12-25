import { type QueryKey, useQueryClient } from '@tanstack/react-query';
import {
  usePlatformEvent,
  usePlatformResync,
} from '~components/system/platform-events';
import { appNativeGrantsQueryRoot } from '~queries/app-native-grants';
import { appsQueryOptions } from '~queries/apps';
import { dashboardsQueryOptions } from '~queries/dashboards';
import { sidebarItemsQueryOptions } from '~queries/sidebar';

const PINS = [
  sidebarItemsQueryOptions.queryKey,
  dashboardsQueryOptions.queryKey,
];
// The dock's pins name their Apps, and lose a deleted App's.
const APPS = [appsQueryOptions.queryKey, sidebarItemsQueryOptions.queryKey];

/**
 * Keeps the lists the desk shows everywhere current when they change
 * somewhere else (another browser, the CLI, the Agent), and after the event
 * stream reconnects: the pins and the dashboard switcher on `pins.updated`,
 * the Apps on `apps.updated` and after a deployment. Mounted inside the
 * platform events provider.
 */
export function LiveLists() {
  const queryClient = useQueryClient();
  const refresh = (keys: readonly QueryKey[]) => {
    for (const queryKey of keys)
      void queryClient.invalidateQueries({ queryKey, exact: true });
  };
  // Of the App the grants are on show for, if any.
  const refreshGrants = () =>
    void queryClient.invalidateQueries({ queryKey: appNativeGrantsQueryRoot });
  usePlatformEvent('pins.updated', () => refresh(PINS));
  usePlatformEvent('app.deployment.activated', () => refresh(APPS));
  usePlatformEvent('apps.updated', () => {
    refresh(APPS);
    refreshGrants();
  });
  usePlatformResync(() => {
    refresh([...PINS, appsQueryOptions.queryKey]);
    refreshGrants();
  });
  return null;
}
