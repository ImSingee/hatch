/**
 * One web widget of a dashboard, alone on the page: the platform UI shows
 * each web widget of its Desk in a web view of its own, beside the native
 * widgets the host draws in the same grid.
 *
 * The web view and this page talk through DOM events of the page's window
 * (the web view sends its events by injected script):
 * - `hatch:widget-units` `{w, h}`: the widget's new grid units;
 * - `hatch:widget-refresh`: refresh the widget, as the Web Desk's refresh
 *   does;
 * - `hatch:widget-theme`: the user's theme changed; the page, which hears
 *   none of the platform's events, reads it again;
 * - the page sends `hatch:widget-state` `{status, refreshable, refreshing}`
 *   whenever it changes, and keeps the latest in `window.hatchWidgetState`
 *   for a listener that comes after it was sent (the web view's script may
 *   run after the page reported `ready`).
 *
 * The events carry no credentials or code.
 */
import { useEffect, useRef, useState } from 'react';
import { useI18n } from '~i18n';
import type { DashboardItem } from '~server/dashboards';
import { useWebWidgetFrame } from './web-widget-frame';
import classes from './mobile-widget.module.css';

export type WidgetUnits = { w: number; h: number };

export type MobileWidgetState = {
  status: 'loading' | 'ready' | 'error';
  refreshable: boolean;
  refreshing: boolean;
};

const unit = (value: unknown, max: number): number | null => {
  const number = typeof value === 'string' ? Number(value) : value;
  return typeof number === 'number' &&
    Number.isInteger(number) &&
    number >= 1 &&
    number <= max
    ? number
    : null;
};

/** Grid units as `w` and `h` (a hash's or an event's), else `fallback`. */
export function readUnits(
  value: { w?: unknown; h?: unknown },
  fallback: WidgetUnits,
): WidgetUnits {
  const w = unit(value.w, 12);
  const h = unit(value.h, 100);
  return w === null || h === null ? fallback : { w, h };
}

/** Units from the page's hash (`w=4&h=2`). */
export function unitsFromHash(hash: string): WidgetUnits | null {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const read = readUnits(
    { w: params.get('w') ?? undefined, h: params.get('h') ?? undefined },
    { w: 0, h: 0 },
  );
  return read.w === 0 ? null : read;
}

declare global {
  interface Window {
    hatchWidgetState?: MobileWidgetState;
  }
}

function reportState(state: MobileWidgetState) {
  window.hatchWidgetState = state;
  window.dispatchEvent(
    new CustomEvent('hatch:widget-state', { detail: { ...state } }),
  );
}

/** Reports `state` to the web view whenever one of its fields changes. */
export function useReportedState(state: MobileWidgetState) {
  const { status, refreshable, refreshing } = state;
  useEffect(() => {
    reportState({ status, refreshable, refreshing });
  }, [status, refreshable, refreshing]);
}

/** Calls `onChange` when the web view says that the user's theme changed. For
 * the whole life of the page, which may not run its widget yet. */
export function useThemeChange(onChange: () => void) {
  useEffect(() => {
    window.addEventListener('hatch:widget-theme', onChange);
    return () => window.removeEventListener('hatch:widget-theme', onChange);
  }, [onChange]);
}

/** Runs a web widget in a frame filling the page. */
export function MobileWidgetFrame({
  item,
  units: initialUnits,
}: {
  item: DashboardItem;
  units: WidgetUnits;
}) {
  const { t } = useI18n();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [units, setUnits] = useState(initialUnits);
  const frame = useWebWidgetFrame({
    item,
    geometry: { id: item.id, x: 0, y: 0, ...units },
    frameRef,
  });
  const { requestRefresh } = frame;

  useEffect(() => {
    const onUnits = (event: Event) => {
      const detail: unknown = (event as CustomEvent).detail;
      if (!detail || typeof detail !== 'object') return;
      setUnits((current) => {
        const next = readUnits(detail, current);
        return next.w === current.w && next.h === current.h ? current : next;
      });
    };
    const onRefresh = () => requestRefresh();
    window.addEventListener('hatch:widget-units', onUnits);
    window.addEventListener('hatch:widget-refresh', onRefresh);
    return () => {
      window.removeEventListener('hatch:widget-units', onUnits);
      window.removeEventListener('hatch:widget-refresh', onRefresh);
    };
  }, [requestRefresh]);

  useReportedState({
    status: frame.status,
    refreshable: frame.status === 'ready' && frame.refreshSupported,
    refreshing: frame.refreshing,
  });

  return (
    <main className={classes.page}>
      <iframe
        key={frame.frameKey}
        ref={frameRef}
        src={frame.src}
        // Several Apps can offer a widget of the same name.
        title={t('dashboard.widget.frameTitle', {
          name: item.name,
          app: item.appName,
        })}
        // As on the Web Desk (widget-card.tsx): a robustness boundary, not
        // a security one.
        sandbox="allow-scripts allow-same-origin"
        className={classes.frame}
        style={{ visibility: frame.status === 'ready' ? 'visible' : 'hidden' }}
      />
    </main>
  );
}
