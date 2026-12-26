import { useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { authClient } from '~auth/client';
import { appThemeQueries, themeQueries } from '~queries/theme';
import { useEventCallback } from '~hooks/use-latest-committed';
import type { PlatformEvent } from '~server/platform-events';

type PlatformEventType = PlatformEvent['type'];
type PlatformEventFor<TType extends PlatformEventType> = Extract<
  PlatformEvent,
  { type: TType }
>;
type PlatformEventListener = (event: PlatformEvent) => void;
type ResyncListener = () => void;

type PlatformEventsContextValue = {
  subscribe: (listener: PlatformEventListener) => () => void;
  subscribeResync: (listener: ResyncListener) => () => void;
};

const PlatformEventsContext = createContext<PlatformEventsContextValue | null>(
  null,
);

function stringField(value: object, key: string): string | null {
  const field = (value as Record<string, unknown>)[key];
  return typeof field === 'string' ? field : null;
}

function parsePlatformEvent(message: MessageEvent<string>) {
  try {
    const value: unknown = JSON.parse(message.data);
    if (typeof value !== 'object' || value === null) return null;
    const type = stringField(value, 'type');
    if (type === 'app.deployment.activated') {
      const appId = stringField(value, 'appId');
      const deploymentRevision = stringField(value, 'deploymentRevision');
      if (!appId || !deploymentRevision) return null;
      return { type, appId, deploymentRevision } satisfies PlatformEvent;
    }
    if (
      type === 'notification.created' ||
      type === 'notification.updated' ||
      type === 'notification.deleted'
    ) {
      const notificationId = stringField(value, 'notificationId');
      if (!notificationId) return null;
      return { type, notificationId } satisfies PlatformEvent;
    }
    if (type === 'notification.read') {
      const reader = stringField(value, 'reader');
      if (!reader) return null;
      return { type, reader } satisfies PlatformEvent;
    }
    if (type === 'notification.delivery.updated') {
      const notificationId = stringField(value, 'notificationId');
      const deliveryId = stringField(value, 'deliveryId');
      if (!notificationId || !deliveryId) return null;
      return { type, notificationId, deliveryId } satisfies PlatformEvent;
    }
    if (type === 'theme.updated') {
      const userId = stringField(value, 'userId');
      const accent = stringField(value, 'accent');
      if (!userId || !accent) return null;
      return {
        type,
        userId,
        accent,
        appId: stringField(value, 'appId') ?? undefined,
      } satisfies PlatformEvent;
    }
    if (type === 'themes.updated') return { type } satisfies PlatformEvent;
    if (type === 'pins.updated') {
      const userId = stringField(value, 'userId');
      if (!userId) return null;
      return { type, userId } satisfies PlatformEvent;
    }
    if (type === 'dashboards.updated')
      return {
        type,
        dashboardId: stringField(value, 'dashboardId') ?? undefined,
      } satisfies PlatformEvent;
    if (type === 'apps.updated') return { type } satisfies PlatformEvent;
    return null;
  } catch {
    return null;
  }
}

/** Owns the authenticated app shell's single platform-wide SSE connection. */
export function PlatformEventsProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const listeners = useRef(new Set<PlatformEventListener>());
  const resyncListeners = useRef(new Set<ResyncListener>());
  const queryClient = useQueryClient();
  const context = useMemo<PlatformEventsContextValue>(
    () => ({
      subscribe(listener) {
        listeners.current.add(listener);
        return () => listeners.current.delete(listener);
      },
      subscribeResync(listener) {
        resyncListeners.current.add(listener);
        return () => resyncListeners.current.delete(listener);
      },
    }),
    [],
  );

  // The stream is bound to the user who opened it: the server only sends
  // that user their personal events. A sign-out or sign-in in another tab
  // reaches this one through the session (`useSession` re-reads it on a
  // Better Auth broadcast and when the tab becomes visible), so the stream
  // follows the session's user.
  const userId = authClient.useSession().data?.user.id ?? null;
  // The user whose data the query cache may hold. Children render only for
  // that user: when another account signs in, they show nothing until the
  // previous account's data is gone (a blank frame, never their data).
  const [cacheUser, setCacheUser] = useState<string | null>(userId);
  // The first account this provider sees owns whatever is cached: nothing of
  // another account can be there yet. Adopted while rendering, so the first
  // load never blanks.
  if (userId && cacheUser === null) setCacheUser(userId);
  const ready = !userId || cacheUser === userId;

  // Another account signed in: none of the previous user's data may stay,
  // including the pins and dashboards that are not keyed by user. Queries
  // refetch as the new user once the children mount again.
  useEffect(() => {
    if (!userId || cacheUser === null || cacheUser === userId) return;
    let cancelled = false;
    void queryClient.resetQueries().then(() => {
      if (!cancelled) setCacheUser(userId);
    });
    return () => {
      cancelled = true;
    };
  }, [queryClient, userId, cacheUser]);

  useEffect(() => {
    // Signed out, here or in another tab: nothing to stream.
    if (!userId) return;
    const source = new EventSource('/api/events');
    const onPlatformEvent = (rawEvent: Event) => {
      const event = parsePlatformEvent(rawEvent as MessageEvent<string>);
      if (!event) return;
      // The theme is applied above every route, outside this provider, so it
      // is refreshed here instead of through a subscriber. The server only
      // sends the signed-in user their own theme changes; a library change
      // goes to everyone, since their theme may be the one that changed.
      // An App's id says that only the theme of that App changed.
      if (event.type === 'theme.updated' || event.type === 'themes.updated')
        void queryClient.invalidateQueries(
          event.type === 'theme.updated' && event.appId
            ? appThemeQueries
            : themeQueries,
        );
      // A deployment can turn an App from native to web and back, which ends
      // or brings back a theme of its own.
      if (
        event.type === 'app.deployment.activated' ||
        event.type === 'apps.updated'
      )
        void queryClient.invalidateQueries(appThemeQueries);
      for (const listener of listeners.current) listener(event);
    };
    const onResync = () => {
      void queryClient.invalidateQueries(themeQueries);
      for (const listener of resyncListeners.current) listener();
    };

    source.addEventListener('platform', onPlatformEvent);
    source.addEventListener('resync', onResync);

    return () => {
      source.removeEventListener('platform', onPlatformEvent);
      source.removeEventListener('resync', onResync);
      source.close();
    };
  }, [queryClient, userId]);

  return (
    <PlatformEventsContext.Provider value={context}>
      {ready ? children : null}
    </PlatformEventsContext.Provider>
  );
}

function usePlatformEventsContext() {
  const context = useContext(PlatformEventsContext);
  if (!context) {
    throw new Error(
      'Platform event hooks must be used within PlatformEventsProvider.',
    );
  }
  return context;
}

/** Subscribe to one domain event type without re-rendering unrelated consumers. */
export function usePlatformEvent<TType extends PlatformEventType>(
  type: TType,
  listener: (event: PlatformEventFor<TType>) => void,
) {
  const { subscribe } = usePlatformEventsContext();
  const onEvent = useEventCallback(listener);

  useEffect(
    () =>
      subscribe((event) => {
        if (event.type === type) {
          onEvent(event as PlatformEventFor<TType>);
        }
      }),
    [onEvent, subscribe, type],
  );
}

/** Re-read durable state after the SSE stream connects or reconnects. */
export function usePlatformResync(listener: ResyncListener) {
  const { subscribeResync } = usePlatformEventsContext();
  const onResync = useEventCallback(listener);

  useEffect(() => subscribeResync(onResync), [onResync, subscribeResync]);
}
