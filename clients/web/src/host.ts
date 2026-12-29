/**
 * The host of the platform UI (`packages/hatch-platform-ui`) in a browser
 * page: it answers the UI's `hatch.host.*` calls (`docs/platform-ui-host.md`)
 * with what the page has. `README.md` says what differs from the native
 * hosts.
 */
import {
  HOST_CALLS,
  APP_SURFACE_COMPONENT,
  CHAT_TEXT_COMPONENT,
  HOST_EVENTS,
  type AppsAttachRequest,
  type AppsCloseRequest,
  type AppsOpenRequest,
  type HelloResponse,
  type HostCapability,
  type LanguageChangedPost,
  type PageOpenRequest,
  type ThemeShownPost,
  type UrlOpenRequest,
  type WidgetsRefreshPost,
  type WidgetsUnitsPost,
} from '../../../packages/hatch-platform-ui/app/host/contract';
import { createApps } from './apps';
import { createChatText } from './chat/text';
import { storeLanguage, storedLanguage } from './language';
import { openUrl } from './open-url';
import type { PageHost, Player } from './player';
import { pressBehind } from './press';
import { createSessions } from './session';
import { createTheme } from './theme';
import { createTitle } from './title';

/** The product version, set by the build (`scripts/build.ts`). */
declare const __HATCH_VERSION__: string | undefined;

export const CAPABILITIES: readonly HostCapability[] = [
  'url.open',
  'downloads',
  'apps.open',
  'apps.attach',
  'apps.close',
  'widgets',
  'widgets.web',
  'apps.route',
  'links',
  'theme',
  'appThemes',
  'language',
  'session.signOut',
  'chat.text',
];

export type WebHost = PageHost & {
  /** Every call this host answers. */
  calls: readonly string[];
  /** Stops listening to the browser. */
  dispose(): void;
};

/** NSH's page calls it before the UI runs. */
export function createHost(
  player: Player,
  /** Leaves the page for `address`; `null` loads it again. */
  leave: (address: string | null) => void = (address) =>
    address === null ? location.reload() : location.replace(address),
): WebHost {
  const event = (name: string, payload: unknown) =>
    player.hostEvent(name, payload);
  const loadedFrom = location.href;
  const title = createTitle();
  const sessions = createSessions({
    onEnded() {
      apps.endAll();
      event(HOST_EVENTS.sessionChanged, null);
    },
    leave,
  });
  const theme = createTheme({
    send: (next) => event('hatch.theme', next),
    onSurface: (surface) => apps.theme(surface),
  });
  const apps = createApps({
    event,
    theme: theme.surface,
    onTitle: title.app,
    onPress: pressBehind,
    onRefused: sessions.check,
  });
  player.registerComponent(APP_SURFACE_COMPONENT, apps.view);
  player.registerComponent(CHAT_TEXT_COMPONENT, createChatText);

  const calls: Record<string, (args: never) => unknown> = {
    [HOST_CALLS.hello]: (): HelloResponse => ({
      contract: { min: 1, max: 1 },
      host: {
        name: 'Hatch for the web',
        version:
          typeof __HATCH_VERSION__ === 'string' ? __HATCH_VERSION__ : '0.0.0',
        platform: 'web',
      },
      capabilities: [...CAPABILITIES],
      language: storedLanguage(),
    }),
    [HOST_CALLS.sessionGet]: sessions.get,
    [HOST_CALLS.sessionExpired]: sessions.check,
    [HOST_CALLS.sessionSignOut]: sessions.signOut,
    [HOST_CALLS.urlOpen]: (request: UrlOpenRequest) =>
      openUrl(request, loadedFrom),
    [HOST_CALLS.appsOpen]: (request: AppsOpenRequest | PageOpenRequest) =>
      apps.open(request),
    [HOST_CALLS.appsAttach]: ({
      sessionId,
      viewId,
      beside,
    }: AppsAttachRequest) => apps.attach(sessionId, viewId, beside),
    [HOST_CALLS.appsClose]: ({ sessionId }: AppsCloseRequest) =>
      apps.close(sessionId),
    [HOST_CALLS.widgetsUnits]: ({ sessionId, units }: WidgetsUnitsPost) =>
      apps.units(sessionId, units),
    [HOST_CALLS.widgetsRefresh]: ({
      sessionId,
      requestId,
    }: WidgetsRefreshPost) => apps.refresh(sessionId, requestId),
    [HOST_CALLS.themeChanged]: theme.changed,
    [HOST_CALLS.themeShown]: ({ appId }: ThemeShownPost) => theme.shown(appId),
    [HOST_CALLS.languageChanged]: ({ language }: LanguageChangedPost) =>
      storeLanguage(language),
    'hatch.theme.get': theme.get,
    'hatch.nav.setTitle': (args: { title?: string } | null) => {
      title.screen(args?.title ?? '');
      return {};
    },
    // The page's address follows the UI's screens, not the library's routes.
    'hatch.nav.setRoute': () => ({}),
    'hatch.nav.open': ({ slug, route }: { slug: string; route?: string }) => {
      event(HOST_EVENTS.linkOpen, {
        path: `/app/${encodeURIComponent(slug)}${route ? `#${route}` : ''}`,
      });
      return {};
    },
  };

  return {
    calls: Object.keys(calls),
    call(name, args) {
      const answer = Object.hasOwn(calls, name) ? calls[name] : undefined;
      if (!answer) throw new Error(`This host has no call ${name}.`);
      return answer(args as never);
    },
    dispose() {
      sessions.dispose();
      apps.dispose();
    },
  };
}
