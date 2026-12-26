/** Events broadcast by the Platform process to connected browser clients. */
export type PlatformEvent =
  | {
      type: 'app.deployment.activated';
      appId: string;
      deploymentRevision: string;
    }
  | { type: 'notification.created'; notificationId: string }
  /** The source edited or recalled the notification. */
  | { type: 'notification.updated'; notificationId: string }
  /** A member deleted the notification from history. */
  | { type: 'notification.deleted'; notificationId: string }
  /** A reader (`user:<id>` or `agent`) moved their timeline read position. */
  | { type: 'notification.read'; reader: string }
  | {
      type: 'notification.delivery.updated';
      notificationId: string;
      deliveryId: string;
    }
  /**
   * A user's theme changed; only that user's clients receive it. With
   * `appId` only the theme they gave that App did; without it their platform
   * theme, and so every App that follows any part of it. `accent` is always
   * the platform theme's.
   */
  | { type: 'theme.updated'; userId: string; accent: string; appId?: string }
  /**
   * The shared theme library changed (a custom theme was created, edited or
   * deleted); every client re-reads it and its own theme, which may be one
   * of them.
   */
  | { type: 'themes.updated' }
  /**
   * A user's App pins, dashboard pins or dashboard order changed; only that
   * user's clients receive it.
   */
  | { type: 'pins.updated'; userId: string }
  /**
   * A dashboard, its settings or its widgets changed; clients re-read it.
   * Without an id, every dashboard may have changed.
   */
  | { type: 'dashboards.updated'; dashboardId?: string }
  /**
   * The Apps changed without a new deployment: one was archived, restored,
   * deleted or renamed, or a native capability was granted or revoked.
   * Clients re-read what they show of the App list, and hosts what they show
   * for each App.
   */
  | { type: 'apps.updated' }
  /** An App's backend stored or removed its menu bar item. */
  | { type: 'menu-bar.updated'; appId: string };

export type PlatformEventSubscriber = (event: PlatformEvent) => void;

type PlatformEventsGlobal = typeof globalThis & {
  __hatchPlatformEventSubscribers__?: Set<PlatformEventSubscriber>;
};

function subscribers(): Set<PlatformEventSubscriber> {
  const global = globalThis as PlatformEventsGlobal;
  global.__hatchPlatformEventSubscribers__ ??=
    new Set<PlatformEventSubscriber>();
  return global.__hatchPlatformEventSubscribers__;
}

/**
 * Publish a transient Platform event to every subscriber in this process.
 *
 * Subscriber failures are isolated so a disconnected stream (or a future
 * faulty subscriber) can never turn a successful domain operation into a
 * failure. Events are deliberately not persisted; clients resync from the
 * database whenever their SSE connection is established.
 */
export function publishPlatformEvent(event: PlatformEvent): void {
  for (const subscriber of subscribers()) {
    try {
      subscriber(event);
    } catch (error) {
      console.error('Platform event subscriber failed.', error);
    }
  }
}

/** Subscribe to Platform events until the returned function is called. */
export function subscribePlatformEvents(
  subscriber: PlatformEventSubscriber,
): () => void {
  const currentSubscribers = subscribers();
  currentSubscribers.add(subscriber);
  return () => {
    currentSubscribers.delete(subscriber);
  };
}
