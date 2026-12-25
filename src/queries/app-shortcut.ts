import { queryOptions } from '@tanstack/react-query';
import { getAppShortcutFn } from '~server/app-shortcuts';

/** The App's home-screen page: on or off, its address and picture. */
export const appShortcutQueryOptions = (appId: string) =>
  queryOptions({
    queryKey: ['app-shortcut', appId] as const,
    queryFn: () => getAppShortcutFn({ data: appId }),
  });
