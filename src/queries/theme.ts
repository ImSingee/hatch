import { AccountChangedError, retryUnlessAccountChanged } from './account';
import { queryOptions, type QueryFilters } from '@tanstack/react-query';
import { getAppThemesFn, getThemeFn, listThemesFn } from '~server/theme';

/**
 * The signed-in user's theme: their active theme, accent and dock labels
 * are their own.
 */
export const themeQueryOptions = (userId: string) =>
  queryOptions({
    queryKey: ['account', userId, 'theme'],
    retry: retryUnlessAccountChanged,
    queryFn: async () => {
      const theme = await getThemeFn();
      if (theme.userId !== userId) throw new AccountChangedError();
      return theme;
    },
  });

/** The Apps the user gave a theme or an accent of their own, as drawn. */
export const appThemesQueryOptions = (userId: string) =>
  queryOptions({
    queryKey: ['account', userId, 'theme', 'apps'],
    retry: retryUnlessAccountChanged,
    queryFn: async () => {
      const themes = await getAppThemesFn();
      if (themes.userId !== userId) throw new AccountChangedError();
      return themes;
    },
  });

/** The shared theme library: presets, then custom themes. */
export const themesQueryOptions = queryOptions({
  queryKey: ['theme', 'library'],
  queryFn: () => listThemesFn(),
});

/**
 * Every cached theme and the library, to re-read after a change elsewhere
 * or a reconnect.
 */
export const themeQueries: QueryFilters = {
  predicate: ({ queryKey }) =>
    (queryKey[0] === 'account' && queryKey[2] === 'theme') ||
    queryKey[0] === 'theme',
};

/** Only the themes of single Apps: another part of the user's theme stays. */
export const appThemeQueries: QueryFilters = {
  predicate: ({ queryKey }) =>
    queryKey[0] === 'account' &&
    queryKey[2] === 'theme' &&
    queryKey[3] === 'apps',
};
