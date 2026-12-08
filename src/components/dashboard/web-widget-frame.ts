import { useQuery } from '@tanstack/react-query';
import { type RefObject, useEffect, useRef, useState } from 'react';
import { useEventCallback } from '~hooks/use-latest-committed';
import type { DashboardLayoutItem } from '~/lib/dashboard-layout';
import type { DashboardItem } from '~server/dashboards';
import {
  WIDGET_CHANNEL,
  toModuleDataUrl,
  widgetFrameHtml,
} from './widget-frame';
import type { WidgetFrameState } from './widget-frame-state';

/**
 * A web widget: its bundle, fetched by the card, runs in a frame document
 * the card writes (`widgetFrameHtml`).
 */
export function useWebWidgetFrame({
  item,
  geometry,
  frameRef,
}: {
  item: DashboardItem;
  geometry: DashboardLayoutItem;
  frameRef: RefObject<HTMLIFrameElement | null>;
}): WidgetFrameState {
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>(
    'loading',
  );
  const [refreshSupported, setRefreshSupported] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const refreshSupportedRef = useRef(false);
  const refreshingRef = useRef(false);
  const activeRefreshRequestRef = useRef<string | null>(null);
  const refreshSequenceRef = useRef(0);
  const frameGenerationRef = useRef<string | null>(null);
  // Bumped by "Try again" so the frame loads the bundle afresh.
  const [attempt, setAttempt] = useState(0);

  // Read the latest grid units inside the (url-keyed) load effect without
  // rebuilding the frame when only the size changes — those go down as `units`
  // messages instead, so a resize never reloads the widget.
  const getUnits = useEventCallback(() => ({ w: geometry.w, h: geometry.h }));

  // Fetch the (authenticated, same-origin) bundle in the host, then hand it to
  // the iframe as an inlined `data:` module. Fetching here keeps the request
  // out of the dev module pipeline (which intercepts a direct import of the
  // served URL); the widget still executes inside its own iframe document.
  // useQuery dedupes concurrent mounts of the same widget and paints instantly
  // from cache, while the default staleTime (0) still revalidates on every
  // mount — the URL is stable across redeploys, so a longer staleTime would
  // serve a stale bundle right after a deploy. The reload effect below keys on
  // the code string itself, so a revalidation that returns unchanged code
  // never reloads the frame (string deps compare by value); only a genuinely
  // new bundle does. Focus refetches stay off so a mounted widget is not
  // reloaded just by switching windows.
  const bundle = useQuery({
    queryKey: ['widget-bundle', item.url],
    queryFn: async () => {
      const res = await fetch(item.url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.text();
    },
    refetchOnWindowFocus: false,
  });
  const code = bundle.data;

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const generation = crypto.randomUUID();
    frameGenerationRef.current = generation;
    setStatus('loading');
    refreshSupportedRef.current = false;
    refreshingRef.current = false;
    activeRefreshRequestRef.current = null;
    setRefreshSupported(false);
    setRefreshing(false);
    if (code === undefined) {
      return () => {
        if (frameGenerationRef.current === generation) {
          frameGenerationRef.current = null;
        }
      };
    }

    let cancelled = false;

    // Only accept lifecycle messages from this frame's current srcdoc load.
    const onMessage = (event: MessageEvent) => {
      if (cancelled || event.source !== frame.contentWindow) return;
      const data = event.data as {
        [WIDGET_CHANNEL]?: string;
        generation?: string;
        requestId?: string;
        supported?: boolean;
      } | null;
      if (!data || typeof data !== 'object' || data.generation !== generation) {
        return;
      }
      if (data[WIDGET_CHANNEL] === 'ready') {
        setStatus('ready');
        // Re-sync grid units after every mount. This also covers a bundle
        // replacement that remounts the iframe after the placement was resized.
        frame.contentWindow?.postMessage(
          {
            [WIDGET_CHANNEL]: 'units',
            generation,
            ...getUnits(),
          },
          '*',
        );
      } else if (data[WIDGET_CHANNEL] === 'refresh-capability') {
        const supported = data.supported === true;
        refreshSupportedRef.current = supported;
        setRefreshSupported(supported);
      } else if (
        data[WIDGET_CHANNEL] === 'refresh-complete' &&
        data.requestId === activeRefreshRequestRef.current
      ) {
        activeRefreshRequestRef.current = null;
        refreshingRef.current = false;
        setRefreshing(false);
      } else if (data[WIDGET_CHANNEL] === 'error') {
        activeRefreshRequestRef.current = null;
        refreshingRef.current = false;
        setRefreshing(false);
        setStatus('error');
      }
    };
    window.addEventListener('message', onMessage);
    frame.srcdoc = widgetFrameHtml(
      toModuleDataUrl(code),
      getUnits(),
      generation,
    );

    return () => {
      cancelled = true;
      if (frameGenerationRef.current === generation) {
        frameGenerationRef.current = null;
      }
      refreshSupportedRef.current = false;
      refreshingRef.current = false;
      activeRefreshRequestRef.current = null;
      window.removeEventListener('message', onMessage);
      frame.srcdoc = '';
    };
  }, [attempt, code, frameRef, getUnits]);

  // Push grid-unit changes (a resize that lands new w/h) to the running widget
  // without reloading it. Pixel size is measured inside the frame, so it needs
  // no host message. Re-sends on ready too, in case w/h changed mid-load.
  useEffect(() => {
    if (status !== 'ready') return;
    const generation = frameGenerationRef.current;
    if (!generation) return;
    frameRef.current?.contentWindow?.postMessage(
      {
        [WIDGET_CHANNEL]: 'units',
        generation,
        w: geometry.w,
        h: geometry.h,
      },
      '*',
    );
  }, [frameRef, geometry.h, geometry.w, status]);

  // Ask a refresh-capable widget to refetch in place. The request id ties the
  // loading state to this exact refresh, and the ref prevents manual, global,
  // and automatic triggers from overlapping for the same widget.
  const requestRefresh = useEventCallback(() => {
    if (
      status !== 'ready' ||
      !refreshSupportedRef.current ||
      refreshingRef.current
    ) {
      return;
    }

    const target = frameRef.current?.contentWindow;
    const generation = frameGenerationRef.current;
    if (!target || !generation) return;

    refreshSequenceRef.current += 1;
    const requestId = `${item.id}:${refreshSequenceRef.current}`;
    activeRefreshRequestRef.current = requestId;
    refreshingRef.current = true;
    setRefreshing(true);
    target.postMessage(
      { [WIDGET_CHANNEL]: 'refresh', generation, requestId },
      '*',
    );
  });

  return {
    status: bundle.isError ? 'error' : status,
    refreshSupported,
    refreshing,
    requestRefresh,
    retry: () => {
      if (bundle.isError) void bundle.refetch();
      else setAttempt((value) => value + 1);
    },
    frameKey: 'web',
  };
}
