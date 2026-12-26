import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { authClient } from '~auth/client';
import { appThemesQueryOptions } from '~queries/theme';
import type { WebThemeState } from '~ui/theme';

/**
 * The theme the signed-in user gave an App (null: it follows theirs), and
 * whether that is known yet. Draw nothing of the App until `ready`: it would
 * show the platform's theme first. A read that fails or cannot start does
 * not hold the App back. Once ready it stays so.
 */
export function useAppTheme(appId: string): {
  ready: boolean;
  state: WebThemeState | null;
} {
  const session = authClient.useSession();
  const userId = session.data?.user.id;
  const themes = useQuery({
    ...appThemesQueryOptions(userId ?? ''),
    enabled: Boolean(userId),
  });
  const settled = userId
    ? Boolean(themes.data) ||
      themes.failureCount > 0 ||
      themes.isError ||
      themes.fetchStatus === 'paused'
    : !session.isPending;
  const [ready, setReady] = useState(settled);
  if (settled && !ready) setReady(true);
  const own = themes.data?.apps.find((entry) => entry.app.id === appId);
  const state = useMemo(
    () => (own ? { accent: own.accent, theme: own.resolved } : null),
    [own],
  );
  return { ready: ready || settled, state };
}
