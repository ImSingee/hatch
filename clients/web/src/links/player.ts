/** A `native` App or widget: its frame is the NSH player page, which talks
 * over a port (`sdk-internal/app/src/native-surface.ts`). */
import {
  NATIVE_RUNTIME_META,
  NATIVE_SURFACE_PROTOCOL,
  parsePlayerMessage,
  type SurfaceMessage,
  type WidgetUnits,
} from '../../../../sdk-internal/app/src/native-surface';
import type { AppLink, AppReports, SurfaceTheme } from './link';

export function isPlayerPage(doc: Document): boolean {
  return (
    doc
      .querySelector(`meta[name="${NATIVE_RUNTIME_META}"]`)
      ?.getAttribute('content') === 'native'
  );
}

export function linkPlayer(
  win: Window,
  start: {
    route: string;
    theme: SurfaceTheme;
    visible: boolean;
    mayOpen: boolean;
    units?: WidgetUnits;
  },
  reports: AppReports,
): AppLink {
  const { port1, port2 } = new MessageChannel();
  let started = false;
  const send = (message: SurfaceMessage) => port1.postMessage(message);
  port1.onmessage = ({ data }) => {
    const message = parsePlayerMessage(data);
    switch (message?.type) {
      case 'route':
        return reports.route(message.route);
      case 'title':
        return reports.title(message.title);
      case 'open':
        return reports.open(message.slug, message.route);
      case 'started':
        started = true;
        return reports.started();
      case 'failed':
        // Apps built with an earlier player say this of any error they did
        // not catch: a running one goes on.
        return started ? undefined : reports.ended(message.message);
      case 'stopped':
        return reports.ended(message.message);
      case 'widget-refreshable':
        return reports.refreshable(message.supported);
      case 'widget-refreshed':
        return reports.refreshed(message.requestId, message.ok);
    }
  };
  win.postMessage(
    { protocol: NATIVE_SURFACE_PROTOCOL, type: 'connect' },
    location.origin,
    [port2],
  );
  const { theme, mayOpen, ...rest } = start;
  send({ type: 'init', ...rest, ...theme });
  send({ type: 'may-open', allowed: mayOpen });
  return {
    navigate: (route) => send({ type: 'navigate', route }),
    theme: (next) => send({ type: 'theme', ...next }),
    visible: (visible) => send({ type: 'visibility', visible }),
    mayOpen: (allowed) => send({ type: 'may-open', allowed }),
    units: (units) => send({ type: 'widget-units', ...units }),
    refresh: (requestId) => send({ type: 'widget-refresh', requestId }),
    close: () => port1.close(),
  };
}
