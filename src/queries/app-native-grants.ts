import { queryOptions } from '@tanstack/react-query';
import { listNativeGrantsFn } from '~server/app-native-grants';

/** Every App's native grants queries. */
export const appNativeGrantsQueryRoot = ['app-native-grants'] as const;

/** Every native grants query of `appId`, whatever deployment it was for. */
export const appNativeGrantsQueryPrefix = (appId: string) =>
  [...appNativeGrantsQueryRoot, appId] as const;

/**
 * The App's native capabilities. `declared` is the live deployment's
 * `app.native` from its normalized manifest: a deploy or rollback that
 * changes it refetches the grants with the manifest.
 */
export const appNativeGrantsQueryOptions = (appId: string, declared: unknown) =>
  queryOptions({
    queryKey: [
      ...appNativeGrantsQueryPrefix(appId),
      JSON.stringify(declared ?? []),
    ],
    queryFn: () => listNativeGrantsFn({ data: appId }),
  });
