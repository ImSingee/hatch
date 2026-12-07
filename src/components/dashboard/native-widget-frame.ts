/**
 * A `native` widget on the Web Desk: its frame loads the App's player page on
 * the widget's surface (`/app/<slug>/embed/?surface=widget:<id>`), which runs
 * the App's package on an NSH engine of its own, and talks to it over the
 * player's surface channel (`sdk-internal/app/src/native-surface.ts`): grid
 * units and refreshes go down, start-up, failures and refresh state come
 * back. The frame runs only while the card is on screen, so a Desk with many
 * widgets runs only the engines it shows.
 */
import { useRouter } from '@tanstack/react-router';
import {
  type RefObject,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from 'react';
import {
  NATIVE_RUNTIME_META,
  NATIVE_SURFACE_PROTOCOL,
  parsePlayerMessage,
  type SurfaceMessage,
} from '../../../sdk-internal/app/src/native-surface';
import { useSurfaceTheme } from '~/ui/theme';
import { isDesktopHost } from '~components/desktop-host/host';
import { appSurfaceSource } from '~components/desk/app-surface-source';
import { useEventCallback } from '~hooks/use-latest-committed';
import type { DashboardItem } from '~server/dashboards';
import type { WidgetFrameState } from './widget-frame-state';

/**
 * How long a card stays running after it leaves the screen, so swiping
 * past a widget or scrolling back does not restart it every time.
 */
export const OFF_SCREEN_STOP_MS = 1_500;

/**
 * How long a player page may take, once loaded, to report that the widget
 * started or failed. A page whose script never ran (it did not download,
 * say) reports neither: the card shows the error and its Try again.
 */
export const NATIVE_WIDGET_START_TIMEOUT_MS = 30_000;

/**
 * The player page a native widget's frame loads. In the macOS app it names
 * the platform, as App surfaces do, so the widget takes the macOS look.
 */
export function nativeWidgetSource(
  appSlug: string,
  widgetId: string,
  macApp = isDesktopHost(),
): string {
  const query = new URLSearchParams({ surface: `widget:${widgetId}` });
  if (macApp) query.set('platform', 'macos');
  return `${appSurfaceSource(appSlug)}?${query.toString()}`;
}

/**
 * While `target` is on screen in a shown page (it intersects the viewport
 * and the document is visible), the number of this stay on screen: each
 * time it comes back after leaving, a new one. `null` while it is off
 * screen. Leaving reports `null` only after `stopDelayMs`, and coming back
 * before then keeps the stay going.
 */
export function useOnScreen(
  target: RefObject<Element | null>,
  stopDelayMs = OFF_SCREEN_STOP_MS,
): number | null {
  const [stay, setStay] = useState<number | null>(null);
  useEffect(() => {
    const element = target.current;
    if (!element) return;
    let intersecting = false;
    let stays = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      const shown = intersecting && document.visibilityState === 'visible';
      clearTimeout(timer);
      if (shown) {
        const next = ++stays;
        setStay((current) => current ?? next);
      } else timer = setTimeout(() => setStay(null), stopDelayMs);
    };
    const observer = new IntersectionObserver((entries) => {
      const entry = entries.at(-1);
      if (!entry) return;
      intersecting = entry.isIntersecting;
      update();
    });
    observer.observe(element);
    document.addEventListener('visibilitychange', update);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      document.removeEventListener('visibilitychange', update);
    };
  }, [target, stopDelayMs]);
  return stay;
}

/** Whether a loaded frame document is a native App's player page. */
function isNativePlayer(frame: HTMLIFrameElement): boolean {
  return (
    frame.contentDocument
      ?.querySelector(`meta[name="${NATIVE_RUNTIME_META}"]`)
      ?.getAttribute('content') === 'native'
  );
}

/** What one frame's run of the widget has reported so far. */
type FrameRun = Pick<
  WidgetFrameState,
  'status' | 'refreshSupported' | 'refreshing'
> & {
  /** The frame this run belongs to; a new frame starts from scratch. */
  frameKey: string;
};

function freshRun(frameKey: string): FrameRun {
  return {
    frameKey,
    status: 'loading',
    refreshSupported: false,
    refreshing: false,
  };
}

/** The frame state of a native widget; see the module comment. */
export function useNativeWidgetFrame({
  item,
  units,
  frameRef,
  cardRef,
  nativeHost,
}: {
  item: DashboardItem;
  units: { w: number; h: number };
  frameRef: RefObject<HTMLIFrameElement | null>;
  /** The card, whose being on screen decides whether the widget runs. */
  cardRef: RefObject<Element | null>;
  nativeHost: boolean;
}): WidgetFrameState {
  const router = useRouter({ warn: false });
  const surfaceTheme = useSurfaceTheme();
  const stay = useOnScreen(cardRef);
  // Bumped by "Try again": a fresh frame starts the widget anew.
  const [attempt, setAttempt] = useState(0);
  const channelRef = useRef<{
    send: (message: SurfaceMessage) => void;
  } | null>(null);
  const activeRefreshRef = useRef<string | null>(null);
  const refreshSequenceRef = useRef(0);
  const refreshSupportedRef = useRef(false);

  const src =
    stay === null ? undefined : nativeWidgetSource(item.appSlug, item.widgetId);
  // Each stay on screen starts a new frame, which reports from scratch; so
  // does a new player page (the App's slug changed).
  const frameKey = `${attempt}:${stay ?? 'stopped'}:${src ?? ''}`;
  const [storedRun, setRun] = useState(() => freshRun(frameKey));
  // A run reported by an earlier frame does not describe the current one.
  const run = storedRun.frameKey === frameKey ? storedRun : freshRun(frameKey);
  const { status, refreshSupported, refreshing } = run;
  /** Records what the frame `key` reported, dropping an older frame's run. */
  const report = useEffectEvent(
    (key: string, change: Partial<Omit<FrameRun, 'frameKey'>>) =>
      setRun((previous) => ({
        ...(previous.frameKey === key ? previous : freshRun(key)),
        ...change,
      })),
  );

  const currentUnits = useEffectEvent(() => units);
  const currentTheme = useEffectEvent(() => surfaceTheme);
  const openApp = useEffectEvent((slug: string, route: string) => {
    if (nativeHost || !router) {
      // The native host intercepts document navigations to App pages.
      window.location.assign(
        `/app/${encodeURIComponent(slug)}${route ? `#${route}` : ''}`,
      );
      return;
    }
    void router.navigate({
      to: '/app/$appSlug',
      params: { appSlug: slug },
      hash: route,
    });
  });

  useEffect(() => {
    const frame = frameRef.current;
    const key = frameKey;
    refreshSupportedRef.current = false;
    activeRefreshRef.current = null;
    channelRef.current = null;
    if (!frame || !src) return;

    let port: MessagePort | null = null;
    let startTimer: ReturnType<typeof setTimeout> | undefined;
    // The player document this run connected. A document that had loaded
    // before the effect ran can still have its `load` event queued, so both
    // ways in can reach the same document; the player takes one `connect`.
    let connected: Document | null = null;
    const close = () => {
      clearTimeout(startTimer);
      if (port) {
        port.onmessage = null;
        port.close();
        port = null;
      }
      channelRef.current = null;
    };
    const onLoad = () => {
      const win = frame.contentWindow;
      if (!win) return;
      try {
        // The frame's initial `about:blank` document is not the player.
        if (win.location.href === 'about:blank') return;
        if (frame.contentDocument === connected) return;
        connected = frame.contentDocument;
        close();
        if (!isNativePlayer(frame)) {
          // The App is no longer native, or its page did not load.
          report(key, { status: 'error' });
          return;
        }
      } catch {
        report(key, { status: 'error' });
        return;
      }
      // A new player document (the first, or one that replaced it) starts
      // the widget from scratch: a refresh the previous one was running
      // never finishes.
      refreshSupportedRef.current = false;
      activeRefreshRef.current = null;
      report(key, {
        status: 'loading',
        refreshSupported: false,
        refreshing: false,
      });
      const { port1, port2 } = new MessageChannel();
      port = port1;
      const channel = {
        send: (message: SurfaceMessage) => port1.postMessage(message),
      };
      channelRef.current = channel;
      // A document that failed stays failed until the card tries again.
      let failed = false;
      port1.onmessage = (event) => {
        const message = parsePlayerMessage(event.data);
        if (!message || channelRef.current !== channel) return;
        switch (message.type) {
          case 'started':
            clearTimeout(startTimer);
            if (!failed) report(key, { status: 'ready' });
            break;
          case 'failed':
            failed = true;
            clearTimeout(startTimer);
            activeRefreshRef.current = null;
            report(key, { status: 'error', refreshing: false });
            break;
          case 'widget-refreshable':
            refreshSupportedRef.current = message.supported;
            report(key, { refreshSupported: message.supported });
            break;
          case 'widget-refreshed':
            if (message.requestId === activeRefreshRef.current) {
              activeRefreshRef.current = null;
              report(key, { refreshing: false });
            }
            break;
          case 'open':
            openApp(message.slug, message.route);
            break;
          // The App's route and title belong to its own window.
          case 'hello':
          case 'route':
          case 'title':
            break;
        }
      };
      win.postMessage(
        { protocol: NATIVE_SURFACE_PROTOCOL, type: 'connect' },
        window.location.origin,
        [port2],
      );
      channel.send({
        type: 'init',
        route: '',
        ...currentTheme(),
        visible: true,
        units: currentUnits(),
      });
      startTimer = setTimeout(() => {
        close();
        report(key, { status: 'error' });
      }, NATIVE_WIDGET_START_TIMEOUT_MS);
    };
    frame.addEventListener('load', onLoad);
    // A document that finished loading before this effect ran fires no
    // `load` of its own.
    if (frame.contentDocument?.readyState === 'complete') onLoad();
    return () => {
      frame.removeEventListener('load', onLoad);
      close();
    };
  }, [frameKey, frameRef, src]);

  // Grid units go down without restarting the widget.
  useEffect(() => {
    channelRef.current?.send({ type: 'widget-units', w: units.w, h: units.h });
  }, [units.w, units.h]);

  useEffect(() => {
    channelRef.current?.send({ type: 'theme', ...surfaceTheme });
  }, [surfaceTheme]);

  const requestRefresh = useEventCallback(() => {
    const channel = channelRef.current;
    if (
      !channel ||
      status !== 'ready' ||
      !refreshSupportedRef.current ||
      activeRefreshRef.current
    ) {
      return;
    }
    refreshSequenceRef.current += 1;
    const requestId = `${item.id}:${refreshSequenceRef.current}`;
    activeRefreshRef.current = requestId;
    report(frameKey, { refreshing: true });
    channel.send({ type: 'widget-refresh', requestId });
  });

  return {
    status,
    refreshSupported,
    refreshing,
    requestRefresh,
    retry: () => setAttempt((value) => value + 1),
    frameKey,
    src,
  };
}
