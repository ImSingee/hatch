/**
 * A `web` widget: the instance's page for one widget (`/mobile/widget/…`)
 * runs it in a frame of its own and talks through events of its window
 * (`src/components/dashboard/mobile-widget.tsx`).
 */
import type { WidgetUnits } from '../../../../sdk-internal/app/src/native-surface';
import type { AppLink, AppReports } from './link';

type WidgetState = {
  status: 'loading' | 'ready' | 'error';
  refreshable: boolean;
  refreshing: boolean;
};

/** The page's address for a placement at its grid units. */
export function widgetPage(
  dashboardId: string,
  instanceId: string,
  units: WidgetUnits,
): string {
  return `/mobile/widget/${encodeURIComponent(dashboardId)}/${encodeURIComponent(instanceId)}#w=${units.w}&h=${units.h}`;
}

export function linkWidget(
  win: Window,
  /** The widget's size now, which may have changed since its address. */
  size: WidgetUnits | undefined,
  reports: AppReports,
): AppLink {
  const page = win as Window & {
    hatchWidgetState?: WidgetState;
    CustomEvent: typeof CustomEvent;
  };
  let units = size;
  let started = false;
  let refreshable: boolean | null = null;
  /** The refresh asked for, and whether the page began it. */
  let refresh: { requestId: string; begun: boolean } | null = null;
  const read = (state: WidgetState | undefined) => {
    if (!state) return;
    if (state.status === 'error') return reports.ended('The widget failed.');
    if (state.status !== 'ready') return;
    if (!started) {
      started = true;
      // It listens only now, and the UI says each size once.
      if (units) send('hatch:widget-units', units);
      reports.started();
    }
    if (state.refreshable !== refreshable) {
      refreshable = state.refreshable;
      reports.refreshable(refreshable);
    }
    if (!refresh) return;
    if (state.refreshing) refresh.begun = true;
    else if (refresh.begun) {
      const { requestId } = refresh;
      refresh = null;
      reports.refreshed(requestId, true);
    }
  };
  const changed = (event: Event) =>
    read((event as CustomEvent<WidgetState>).detail);
  const send = (type: string, detail?: unknown) => {
    try {
      win.dispatchEvent(new page.CustomEvent(type, { detail }));
    } catch {
      // Another origin's page is there now.
    }
  };
  // A signal, as in `page.ts`: the window may show another origin by then.
  const listening = new AbortController();
  win.addEventListener('hatch:widget-state', changed, {
    signal: listening.signal,
  });
  // What the page said before anyone listened.
  read(page.hatchWidgetState);
  return {
    units(next) {
      units = next;
      send('hatch:widget-units', next);
    },
    theme: () => send('hatch:widget-theme'),
    refresh(requestId) {
      refresh = { requestId, begun: false };
      send('hatch:widget-refresh');
    },
    close: () => listening.abort(),
  };
}
