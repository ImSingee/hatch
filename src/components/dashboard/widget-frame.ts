/**
 * Shared contract between the dashboard host (`widget-card.tsx`) and the
 * sandboxed bootstrap that runs inside each widget iframe. Kept in its own
 * module (no React/DOM-host imports) so the protocol can be unit-tested against
 * a real iframe without rendering the whole dashboard.
 */
import { inlineJson } from '~lib/inline-script';

/** postMessage tag for every host<->widget-frame message. */
export const WIDGET_CHANNEL = '__hatchWidget';

/** The size handed to a widget: grid units (w/h) plus live pixel dimensions. */
export type WidgetSize = {
  /** Dashboard grid column span the widget was placed at. */
  w: number;
  /** Dashboard grid row span the widget was placed at. */
  h: number;
  /** Rendered content width in CSS pixels. */
  width: number;
  /** Rendered content height in CSS pixels. */
  height: number;
};

/** Encode a widget bundle as a `data:` module URL (UTF-8 safe). */
export function toModuleDataUrl(code: string): string {
  const bytes = new TextEncoder().encode(code);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `data:text/javascript;base64,${btoa(binary)}`;
}

/**
 * Build the sandboxed document that mounts a widget bundle inside the iframe.
 *
 * The bootstrap calls `mount(element, context)` where `context` exposes the
 * widget's current {@link WidgetSize}, an `onResize` subscription, and an
 * `onRefresh` subscription:
 * - grid units (`w`/`h`) are inlined here and refreshed by `units` messages
 *   the host posts when the placement changes;
 * - pixel dimensions are measured in-frame with a ResizeObserver, so they stay
 *   accurate across responsive reflows without the host measuring anything;
 * - `onRefresh` callbacks may return `void` or a Promise and run when the host
 *   posts a `refresh` message (a per-widget or dashboard-wide refresh), letting
 *   a widget refetch its data in place without a remount; registering the first
 *   callback declares refresh support to the host, and removing the last one
 *   withdraws it.
 * - `generation` binds both directions of the postMessage protocol to this
 *   exact document load, so delayed messages from an older load are ignored.
 *
 * Every value goes into the bootstrap script as {@link inlineJson}, so none
 * can end the script or change meaning.
 */
export function widgetFrameHtml(
  moduleUrl: string,
  initialUnits: { w: number; h: number },
  generation: string,
): string {
  const units = inlineJson({
    w: Math.round(initialUnits.w),
    h: Math.round(initialUnits.h),
  });
  const channel = inlineJson(WIDGET_CHANNEL);
  const frameGeneration = inlineJson(generation);
  // Run the widget in its own iframe document/realm instead of the dashboard
  // page: a crashing or DOM-mutating widget can no longer corrupt the dashboard,
  // and top-navigation/popups stay blocked (sandbox omits those tokens). The
  // frame stays same-origin (allow-same-origin) because widgets use the
  // documented Connect clients, which need the signed-in user's same-origin
  // session to reach `/api/app/<id>/rpc`.
  // NOTE: same-origin means this is a robustness/blast-radius boundary, not a
  // hard security sandbox against malicious widget code — that needs per-app
  // origins or a scoped postMessage proxy (a platform-level change, same
  // limitation as cross-app runtime isolation).
  return `<!doctype html><html><head><meta charset="utf-8"><style>
*,*::before,*::after{box-sizing:border-box}
html,body{margin:0;padding:0;height:100%}
body{font:14px/1.5 system-ui,-apple-system,sans-serif}
#hatch-widget-root{height:100%;overflow:auto}
</style></head><body><div id="hatch-widget-root"></div>
<script type="module">
(async () => {
  const channel = ${channel};
  const generation = ${frameGeneration};
  try {
    const el = document.getElementById('hatch-widget-root');
    let units = ${units};
    let px = { width: Math.round(el.clientWidth), height: Math.round(el.clientHeight) };
    let size = { w: units.w, h: units.h, width: px.width, height: px.height };
    const listeners = new Set();
    const refreshListeners = new Set();
    const same = (a, b) =>
      a.w === b.w && a.h === b.h && a.width === b.width && a.height === b.height;
    const recompute = () => {
      const next = { w: units.w, h: units.h, width: px.width, height: px.height };
      if (same(size, next)) return;
      size = next;
      for (const cb of listeners) {
        try { cb(size); } catch (e) {}
      }
    };
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0] && entries[0].contentRect;
      if (!rect) return;
      px = { width: Math.round(rect.width), height: Math.round(rect.height) };
      recompute();
    });
    ro.observe(el);
    window.addEventListener('message', async (event) => {
      if (event.source !== parent) return;
      const data = event.data;
      if (!data || data.generation !== generation) return;
      if (data[channel] === 'units') {
        units = { w: Number(data.w), h: Number(data.h) };
        recompute();
      } else if (data[channel] === 'refresh') {
        const callbacks = Array.from(refreshListeners);
        const results = await Promise.allSettled(
          callbacks.map((cb) => Promise.resolve().then(() => cb())),
        );
        parent.postMessage({
          [channel]: 'refresh-complete',
          generation,
          requestId: data.requestId,
          success:
            callbacks.length > 0 &&
            results.every((result) => result.status === 'fulfilled'),
        }, '*');
      }
    });
    const context = {
      get size() { return size; },
      onResize(cb) {
        if (typeof cb !== 'function') return () => {};
        listeners.add(cb);
        try { cb(size); } catch (e) {}
        return () => { listeners.delete(cb); };
      },
      onRefresh(cb) {
        if (typeof cb !== 'function') return () => {};
        const wasEmpty = refreshListeners.size === 0;
        refreshListeners.add(cb);
        if (wasEmpty && refreshListeners.size === 1) {
          parent.postMessage({
            [channel]: 'refresh-capability',
            generation,
            supported: true,
          }, '*');
        }
        return () => {
          if (!refreshListeners.delete(cb)) return;
          if (refreshListeners.size === 0) {
            parent.postMessage({
              [channel]: 'refresh-capability',
              generation,
              supported: false,
            }, '*');
          }
        };
      },
    };
    const m = await import(${inlineJson(moduleUrl)});
    if (typeof m.mount !== 'function') throw new Error('widget does not export mount()');
    m.mount(el, context);
    parent.postMessage({ [channel]: 'ready', generation }, '*');
  } catch (e) {
    parent.postMessage({
      [channel]: 'error',
      generation,
      message: String((e && e.message) || e),
    }, '*');
  }
})();
</script></body></html>`;
}
