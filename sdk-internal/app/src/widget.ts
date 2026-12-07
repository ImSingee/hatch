// @ts-self-types="./widget.d.ts"
/**
 * @hatch/app/widget — hooks of a native widget (`widgets[].runtime:
 * "native"`). A host shows a widget by starting the App's bundle on the
 * widget's surface (`host.params.surface` is `widget:<id>`), one engine per
 * widget, and `@hatch/ui`'s `mount` renders that widget alone. Call the
 * hooks in the widget's component:
 *
 * - `useWidgetSize()`: the widget's size in points, from its root's layout;
 * - `useWidgetUnits()`: its size in Desk grid units, as the host sends them;
 * - `useWidgetRefresh(handler)`: runs `handler` when the user refreshes the
 *   widget (or the whole Desk); a returned promise keeps the refresh going
 *   until it settles.
 *
 * Outside a widget surface (the App's own window) they report nothing and
 * the refresh handler never runs, so a component may use them anywhere.
 */
import { cleanup, host, signal } from 'nsh';

/** The widget's laid-out size, in points. */
export type WidgetSize = { width: number; height: number };

/** The widget's footprint on the Desk grid: columns and rows. */
export type WidgetUnits = { w: number; h: number };

/** What `useWidgetRefresh` runs: it may return a promise of the refetch. */
export type WidgetRefreshHandler = () => void | Promise<unknown>;

/** A widget's root's size, set by `widgetHost.layout`. */
const size = signal<WidgetSize | null>(null);
/** The grid units: the launch parameters', then the host's events. */
const units = signal<WidgetUnits | null>(null);
/**
 * Each handler, with how many `useWidgetRefresh` calls registered it: a
 * handler shared by several components runs once per refresh and stays until
 * the last of them ends.
 */
const refreshHandlers = new Map<WidgetRefreshHandler, number>();
let started = false;

function unitsIn(value: unknown): WidgetUnits | null {
  if (typeof value !== 'object' || value === null) return null;
  const { w, h } = value as { w?: unknown; h?: unknown };
  return typeof w === 'number' &&
    typeof h === 'number' &&
    Number.isInteger(w) &&
    Number.isInteger(h) &&
    w > 0 &&
    h > 0
    ? { w, h }
    : null;
}

/**
 * Reports to the host, from a widget engine only: the App's own surface
 * never posts widget calls, which a shell without widgets does not grant.
 */
function post(name: string, data: unknown): void {
  if (!started) return;
  try {
    host.post(name, data);
  } catch {
    // A host that does not take widget reports keeps its own state.
  }
}

async function refresh(requestId: string): Promise<void> {
  const handlers = [...refreshHandlers.keys()];
  const results = await Promise.allSettled(
    handlers.map((handler) => Promise.resolve().then(handler)),
  );
  post('hatch.widget.refreshed', {
    requestId,
    ok:
      handlers.length > 0 &&
      results.every((result) => result.status === 'fulfilled'),
  });
}

/**
 * The widget engine's side of `@hatch/ui`'s widget surface. Not for App
 * source: the build-generated widget registry hands it to `@hatch/ui`.
 */
export const widgetHost = {
  /** The widget's root rendered: hear the host's widget events from now. */
  start(): void {
    if (started || !host.available()) return;
    started = true;
    // Handlers registered before the widget's root rendered were not
    // reported yet.
    if (refreshHandlers.size > 0) {
      post('hatch.widget.refreshable', { supported: true });
    }
    units.set(unitsIn(host.params.units));
    host.on('hatch.widget.units', (payload) => {
      const next = unitsIn(payload);
      if (next) units.set(next);
    });
    host.on('hatch.widget.refresh', (payload) => {
      const requestId = (payload as { requestId?: unknown } | null)?.requestId;
      if (typeof requestId === 'string') void refresh(requestId);
    });
  },
  /** The widget's root laid out at `next`. */
  layout(next: WidgetSize): void {
    const current = size();
    if (current?.width === next.width && current.height === next.height) {
      return;
    }
    size.set({ width: next.width, height: next.height });
  },
};

/** The widget's size in points; null until its root has been laid out. */
export function useWidgetSize(): () => WidgetSize | null {
  return size;
}

/** The widget's Desk grid footprint; null where no host gives one. */
export function useWidgetUnits(): () => WidgetUnits | null {
  return units;
}

/**
 * Runs `handler` on every refresh of the widget, for as long as the calling
 * component lives. The host offers a refresh only while a widget has a
 * handler, and shows it running until every handler's promise settles.
 */
export function useWidgetRefresh(handler: WidgetRefreshHandler): void {
  const wasEmpty = refreshHandlers.size === 0;
  refreshHandlers.set(handler, (refreshHandlers.get(handler) ?? 0) + 1);
  if (wasEmpty) post('hatch.widget.refreshable', { supported: true });
  cleanup(() => {
    const registered = refreshHandlers.get(handler);
    if (!registered) return;
    if (registered > 1) {
      refreshHandlers.set(handler, registered - 1);
      return;
    }
    refreshHandlers.delete(handler);
    if (refreshHandlers.size === 0) {
      post('hatch.widget.refreshable', { supported: false });
    }
  });
}
