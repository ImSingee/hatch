import { queryOptions } from '@tanstack/react-query';
import { listNativeGrantsFn } from '~server/app-native-grants';

export const appNativeGrantsQueryOptions = (appId: string) =>
  queryOptions({
    queryKey: ['app-native-grants', appId],
    queryFn: () => listNativeGrantsFn({ data: appId }),
  });
