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
 * reports `hatch:widget-state`, which the script injected here passes on.
 * What the page reports only changes what the card shows.
 */
import { View, WebView, cleanup, effect, untracked } from 'nsh';
import type { WebViewRef } from 'nsh';
import { t } from 'nsh/i18n';
import { EmptyState, IconAlertTriangle, Skeleton, signal } from '@hatch/ui';
import type { DeskWidget } from '../core/desk';
import { isCancelled } from '../core/errors';
import { handoffCompleted, handoffPage } from '../core/handoff';
import type { Handoff } from '../core/handoff';
import { record } from '../core/types';
import type { WidgetUnits } from '../host/contract';
import type { Ctx } from './context';

/** Passes the page's state reports on to the view. Every page the view
 * loads gets it; only the widget page reports. */
const BRIDGE = `(function () {
  if (window.__hatchWidgetBridge) return;
  window.__hatchWidgetBridge = true;
  window.addEventListener('hatch:widget-state', function (event) {
    try {
      window.nsh.postMessage(JSON.stringify(event.detail));
    } catch (error) {}
  });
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

/** The page of one widget, at its grid units. */
export function widgetPageUrl(
  origin: string,
  dashboardId: string,
  widget: DeskWidget,
  units: WidgetUnits,
): string {
  return `${origin}/mobile/widget/${encodeURIComponent(dashboardId)}/${encodeURIComponent(widget.id)}#w=${units.w}&h=${units.h}`;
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

  const src = untracked(() =>
    widgetPageUrl(origin, props.dashboardId, widget, props.units()),
  );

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
  effect(() => {
    const units = props.units();
    if (untracked(phase) === 'page')
      untracked(view)?.injectJavaScript(
        dispatch('hatch:widget-units', { w: units.w, h: units.h }),
      );
  });

  /** What covers the view until the widget shows. */
  const cover = () => {
    const now = phase();
    if (now === 'failed' || (now === 'page' && status() === 'error'))
      return (
        <EmptyState
          compact
          icon={IconAlertTriangle}
          title={t('desk.widget.webFailed')}
          action={{
            label: t('app.retry'),
            onPress: () =>
              now === 'failed' ? start() : untracked(view)?.reload(),
          }}
        />
      );
    return <Skeleton lines={2} />;
  };

  return (
    <View class="flex-1 self-stretch">
      {handoff() && phase() !== 'failed' ? (
        <WebView
          ref={(node) => view.set(node)}
          class="flex-1 self-stretch"
          html={
            phase() === 'signing'
              ? handoffPage(handoff() as Handoff)
              : undefined
          }
          src={phase() === 'page' ? src : undefined}
          baseUrl={origin}
          allowOrigin={origin}
          incognito
          scrollable={false}
          injectedJavaScript={BRIDGE}
          onLoad={(event) => {
            const now = untracked(handoff);
            if (
              untracked(phase) === 'signing' &&
              now &&
              handoffCompleted(event.url, now)
            )
              phase.set('page');
          }}
          onMessage={(event) => {
            const state = readWebWidgetState(event.data);
            if (!state || untracked(phase) !== 'page') return;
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
