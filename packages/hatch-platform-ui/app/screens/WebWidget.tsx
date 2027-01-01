/**
 * A web widget of the Desk in a web view of its own: the view signs in to
 * the instance with a handoff (`core/handoff.ts`), then shows the
 * instance's page of that one widget (`/mobile/widget/<dashboard>/<id>`),
 * which runs the widget's script as the Web Desk does. One view per
 * widget, so web and native widgets share the dashboard's grid; the
 * handoff signs each view in to the user's own session, adding none.
 *
 * The page and this view talk through DOM events of the page's window: the
 * view sends `hatch:widget-refresh` and `hatch:widget-units`, the page
 * reports `hatch:widget-state`, which the script injected here passes on
 * (with the report the page made before the script ran). What the page
 * reports only changes what the card shows. A view that loads anything
 * else (the sign-in page, when the session ended), or whose page says
 * nothing in time, shows the failure with Retry.
 */
import { View, WebView, cleanup, effect, untracked } from 'nsh';
import type { WebViewRef } from 'nsh';
import { t } from 'nsh/i18n';
import { Skeleton, memo, signal } from '@hatch/ui';
import type { DeskWidget } from '../core/desk';
import { isCancelled } from '../core/errors';
import { handoffCompleted, handoffPage } from '../core/handoff';
import type { Handoff } from '../core/handoff';
import { record } from '../core/types';
import type { WidgetUnits } from '../host/contract';
import type { Ctx } from './context';
import { WidgetProblem } from './WidgetProblem';

/** Passes the page's state reports on to the view. Every page the view
 * loads gets it; only the widget page reports. */
const BRIDGE = `(function () {
  if (window.__hatchWidgetBridge) return;
  window.__hatchWidgetBridge = true;
  var post = function (state) {
    try {
      window.nsh.postMessage(JSON.stringify(state));
    } catch (error) {}
  };
  window.addEventListener('hatch:widget-state', function (event) {
    post(event.detail);
  });
  if (window.hatchWidgetState) post(window.hatchWidgetState);
})();
true;`;

/** What the page reports. */
export type WebWidgetState = {
  status: 'loading' | 'ready' | 'error';
  refreshable: boolean;
  refreshing: boolean;
};

/** Reads a report; `null` when it is not one. */
export function readWebWidgetState(data: string): WebWidgetState | null {
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return null;
  }
  if (
    !record(value) ||
    (value.status !== 'loading' &&
      value.status !== 'ready' &&
      value.status !== 'error')
  )
    return null;
  return {
    status: value.status,
    refreshable: value.refreshable === true,
    refreshing: value.refreshing === true,
  };
}

/** A web widget page that has not reported `ready` or `error` by then
 * shows as failed, as a native widget that does not start does. */
export const WEB_WIDGET_START_TIMEOUT_MS = 30_000;

/** The address of the page of one widget, without its units. */
function widgetPagePath(dashboardId: string, widget: DeskWidget): string {
  return `/mobile/widget/${encodeURIComponent(dashboardId)}/${encodeURIComponent(widget.id)}`;
}

/** Whether the view shows the widget's page (and not, say, the sign-in
 * page it was sent to). */
export function isWidgetPage(
  url: string,
  origin: string,
  dashboardId: string,
  widget: DeskWidget,
): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.origin === origin &&
      parsed.pathname === widgetPagePath(dashboardId, widget)
    );
  } catch {
    return false;
  }
}

/** The page of one widget, at its grid units. */
export function widgetPageUrl(
  origin: string,
  dashboardId: string,
  widget: DeskWidget,
  units: WidgetUnits,
): string {
  return `${origin}${widgetPagePath(dashboardId, widget)}#w=${units.w}&h=${units.h}`;
}

/** A script that sends the page a DOM event. `detail` is JSON this UI
 * made, never text from elsewhere. */
const dispatch = (name: string, detail: Record<string, number | string>) =>
  `window.dispatchEvent(new CustomEvent(${JSON.stringify(name)}, { detail: ${JSON.stringify(detail)} })); true;`;

export function WebWidget(props: {
  ctx: Ctx;
  dashboardId: string;
  widget: DeskWidget;
  units: () => WidgetUnits;
  /** Each new value asks the widget to refresh. */
  refreshTick: () => number;
  onState: (state: { refreshable: boolean; refreshing: boolean }) => void;
  /** Whether it is still on its way. */
  onLoading?: (loading: boolean) => void;
}) {
  const { ctx, widget } = props;
  const origin = ctx.instance.origin;
  /** `signing`: the handoff page; `page`: the widget's page. */
  const phase = signal<'handoff' | 'signing' | 'page' | 'failed'>('handoff');
  const handoff = signal<Handoff | null>(null);
  const status = signal<WebWidgetState['status']>('loading');
  const view = signal<WebViewRef | null>(null);
  let current = true;
  cleanup(() => {
    current = false;
  });

  const start = () => {
    handoff.set(null);
    phase.set('handoff');
    status.set('loading');
    ctx.instance
      .createHandoff()
      .then((next) => {
        if (!current) return;
        handoff.set(next);
        phase.set('signing');
      })
      .catch((error) => {
        if (!current || isCancelled(error)) return;
        console.warn(
          `platform-ui: web widget handoff failed: ${String(error)}`,
        );
        phase.set('failed');
      });
  };
  start();

  // A refresh on every new value (not the first); new units as they come.
  let lastTick = untracked(props.refreshTick);
  effect(() => {
    const tick = props.refreshTick();
    if (tick === lastTick) return;
    lastTick = tick;
    if (untracked(phase) === 'page')
      untracked(view)?.injectJavaScript(
        dispatch('hatch:widget-refresh', { tick }),
      );
  });
  const sendUnits = () => {
    const units = untracked(props.units);
    untracked(view)?.injectJavaScript(
      dispatch('hatch:widget-units', { w: units.w, h: units.h }),
    );
  };
  effect(() => {
    props.units();
    if (untracked(phase) === 'page' && untracked(status) === 'ready')
      sendUnits();
  });

  effect(() =>
    props.onLoading?.(phase() !== 'failed' && status() === 'loading'),
  );

  // A page that says nothing in time failed.
  effect(() => {
    const now = phase();
    if (now === 'failed' || status() !== 'loading') return;
    const timer = setTimeout(() => {
      console.warn('platform-ui: web widget did not load in time');
      phase.set('failed');
    }, WEB_WIDGET_START_TIMEOUT_MS);
    cleanup(() => clearTimeout(timer));
  });

  /** The view is made once per sign-in and kept through its phases: a new
   * view starts with no website data (`incognito`), so it would lose the
   * cookie the handoff set. For the same reason every view is made after a
   * handoff of its own: `start` clears the last one first, and a widget made
   * again (another dashboard, then this one) starts with none. */
  const shown = memo(() => handoff() !== null && phase() !== 'failed');
  /** The widget's page, at the units it had when the sign-in finished. */
  const page = signal<string | null>(null);

  /** What covers the view until the widget shows. */
  const cover = () => {
    const now = phase();
    if (now === 'failed' || (now === 'page' && status() === 'error'))
      return (
        <WidgetProblem
          title={t('desk.widget.webFailed')}
          app={widget.appName}
          // A fresh sign-in too: the session may be what failed.
          onRetry={start}
        />
      );
    return <Skeleton lines={2} />;
  };

  return (
    <View class="flex-1 self-stretch">
      {shown() ? (
        <WebView
          ref={(node) => view.set(node)}
          class="flex-1 self-stretch"
          html={
            phase() === 'signing' && handoff()
              ? handoffPage(handoff() as Handoff)
              : undefined
          }
          src={phase() === 'page' ? (page() ?? undefined) : undefined}
          baseUrl={origin}
          allowOrigin={origin}
          incognito
          scrollable={false}
          injectedJavaScript={BRIDGE}
          onLoad={(event) => {
            const now = untracked(handoff);
            const at = untracked(phase);
            if (at === 'signing' && now && handoffCompleted(event.url, now)) {
              page.set(
                widgetPageUrl(
                  origin,
                  props.dashboardId,
                  widget,
                  untracked(props.units),
                ),
              );
              phase.set('page');
            } else if (
              at === 'page' &&
              !isWidgetPage(event.url, origin, props.dashboardId, widget)
            ) {
              console.warn('platform-ui: web widget page did not open');
              phase.set('failed');
            }
          }}
          onMessage={(event) => {
            const state = readWebWidgetState(event.data);
            if (!state || untracked(phase) !== 'page') return;
            // Ready: it takes the units that changed while it loaded.
            if (state.status === 'ready' && untracked(status) !== 'ready')
              sendUnits();
            status.set(state.status);
            props.onState({
              refreshable: state.status === 'ready' && state.refreshable,
              refreshing: state.refreshing,
            });
          }}
          onError={(event) => {
            console.warn(
              `platform-ui: web widget failed to load: ${event.code ?? ''} ${event.message}`,
            );
            phase.set('failed');
          }}
        />
      ) : null}
      {phase() === 'page' && status() === 'ready' ? null : (
        <View class="absolute inset-0 bg-card">{cover()}</View>
      )}
    </View>
  );
}
