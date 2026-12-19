/**
 * The dev harness's host: what a native host would answer, from the
 * instance and token `scripts/dev-sign-in.ts` wrote to `instance.gen.ts`
 * (gitignored). Only `dev.tsx` imports it, so no credential code reaches
 * the built-in bundle.
 */
import { View, openUrl, platform } from 'nsh';
import { Stack, Text, signal } from '@hatch/ui';
import { applyHostTheme } from '@hatch/ui/surfaces';
import { linkNotOpened } from '../core/errors';
import type { HostApi, HostWidgets } from '../host/api';
import { HOST_CONTRACT_MAJOR, readSession } from '../host/contract';
import type {
  AppsClosedEvent,
  HostSession,
  PushOpenedEvent,
  PushState,
  WidgetRefreshableEvent,
  WidgetRefreshedEvent,
  WidgetStartedEvent,
  WidgetUnits,
} from '../host/contract';
import { pickFiles, pickPhotos } from '../host/picker';
import { DEV_INSTANCE } from './instance.gen';
import { DEV_PUSH_OPENED } from './push-opened.gen';

/** How long after `pnpm platform-ui:push-opened` a harness that starts
 * takes it as the push that launched it: later reloads do not open it
 * again. */
const PUSH_OPENED_FRESH_MS = 60_000;

/** The push `pnpm platform-ui:push-opened` named, if it was just now. */
function launchedFromPush(): PushOpenedEvent | null {
  const value = DEV_PUSH_OPENED as {
    notificationId?: unknown;
    at?: unknown;
  } | null;
  if (
    !value ||
    typeof value.notificationId !== 'string' ||
    typeof value.at !== 'number' ||
    Date.now() - value.at > PUSH_OPENED_FRESH_MS
  )
    return null;
  return { notificationId: value.notificationId };
}

/** How long the harness waits for the instance to revoke the token: less
 * than the UI waits for `session.signOut` (`SIGN_OUT_TIMEOUT_MS`). */
const SIGN_OUT_DEADLINE_MS = 20_000;

/** How long the stand-in widget takes to start, and to refresh. */
const WIDGET_START_MS = 400;
const WIDGET_REFRESH_MS = 700;

/** A widget session the harness runs: no App engine, a stand-in that
 * shows what the host knows of it. */
type StandIn = {
  sessionId: string;
  label: string;
  units: WidgetUnits;
  refreshes: number;
  running: boolean;
};

export function mockHost(): HostApi {
  const listeners = new Set<(session: HostSession) => void>();
  let session: HostSession = DEV_INSTANCE ? readSession(DEV_INSTANCE) : null;
  /** The harness runs no App engine: it shows an App on the instance's own
   * App page in the browser (which signs in there on its own), and keeps
   * a session per App so the screens follow one. A session id is never
   * answered again once that session ended (closed, or the harness
   * reloaded), as the contract requires. */
  const appSessions = new Map<string, string>();
  /** Widget sessions by App, surface and placement (`apps.open` is
   * idempotent on those), and what each stand-in shows. */
  const widgetSessions = new Map<string, string>();
  const standIns = signal<Record<string, StandIn>>({});
  /** Which session each laid-out view shows. */
  const attached = signal<Record<string, string>>({});
  const run = Date.now().toString(36);
  let nextSession = 0;
  const started = new Set<(event: WidgetStartedEvent) => void>();
  const refreshable = new Set<(event: WidgetRefreshableEvent) => void>();
  const refreshed = new Set<(event: WidgetRefreshedEvent) => void>();
  const update = (sessionId: string, change: Partial<StandIn>) => {
    const now = standIns()[sessionId];
    if (now)
      standIns.set({ ...standIns(), [sessionId]: { ...now, ...change } });
  };
  const live = (sessionId: string) => standIns()[sessionId]?.running === true;
  /** Push as a host would keep it, in memory: the harness registers no
   * device (a seed script may, with the same token), so the settings show
   * what a host whose registration has not reached the instance shows. */
  let push: PushState = { enabled: false, permission: 'prompt' };
  const pushListeners = new Set<(state: PushState) => void>();
  /** A push opened before the UI listened waits, as a host keeps an event
   * until the UI listens (`host.on`). */
  const opened: PushOpenedEvent[] = [];
  const launched = launchedFromPush();
  if (launched) opened.push(launched);
  const openedListeners = new Set<(event: PushOpenedEvent) => void>();
  const closedListeners = new Set<(event: AppsClosedEvent) => void>();

  /** Reads of the theme so far: only the newest one is drawn. */
  let themeReads = 0;
  /** Draws the user's theme as a native host does: the instance's
   * `/api/theme/native`, read with the session's token. */
  async function followTheme(): Promise<void> {
    const now = session;
    if (!now) return;
    const read = ++themeReads;
    try {
      const response = await fetch(`${now.origin}/api/theme/native`, {
        headers: { authorization: `Bearer ${now.token}` },
      });
      if (!response.ok) return;
      const theme = await response.json();
      // A save after this read began asked for a newer one.
      if (read === themeReads) applyHostTheme(theme);
    } catch (error) {
      console.warn(`platform-ui dev: no theme: ${String(error)}`);
    }
  }
  void followTheme();

  /** Ends every App and widget session, as a host does on sign-out. */
  function closeEverySession(): void {
    const ended = [...appSessions.values(), ...widgetSessions.values()];
    appSessions.clear();
    widgetSessions.clear();
    for (const sessionId of ended) {
      update(sessionId, { running: false });
      for (const listener of closedListeners)
        listener({ sessionId, reason: 'signed_out' });
    }
  }

  const widgets: HostWidgets = {
    units(sessionId, units) {
      update(sessionId, { units });
    },
    refresh(sessionId, requestId) {
      setTimeout(() => {
        if (!live(sessionId)) return;
        update(sessionId, {
          refreshes: (standIns()[sessionId]?.refreshes ?? 0) + 1,
        });
        for (const listener of refreshed)
          listener({ sessionId, requestId, ok: true });
      }, WIDGET_REFRESH_MS);
    },
    onStarted(listener) {
      started.add(listener);
      return () => started.delete(listener);
    },
    onRefreshable(listener) {
      refreshable.add(listener);
      return () => refreshable.delete(listener);
    },
    onRefreshed(listener) {
      refreshed.add(listener);
      return () => refreshed.delete(listener);
    },
  };

  /** What a laid-out view shows: the stand-in of the widget session
   * attached to it. */
  function Surface(props: { viewId: string; onLayout: () => void }) {
    const shown = () => standIns()[attached()[props.viewId] ?? ''];
    return (
      <View class="flex-1 self-stretch" onLayout={props.onLayout}>
        {shown() ? (
          <Stack gap="xs">
            <Text weight="strong">{shown()?.label}</Text>
            <Text size="sm" tone="muted" mono>
              {`${shown()?.sessionId} · ${shown()?.units.w}×${shown()?.units.h} · ↻${shown()?.refreshes}`}
            </Text>
          </Stack>
        ) : null}
      </View>
    );
  }

  return {
    hello: {
      contract: { min: HOST_CONTRACT_MAJOR, max: HOST_CONTRACT_MAJOR },
      host: { name: 'Dev harness', version: '0', platform: platform.os },
      capabilities: [
        'url.open',
        'apps.open',
        'apps.attach',
        'apps.close',
        'widgets',
        'push',
        'session.signOut',
        'theme',
        'language',
        'licenses',
      ],
    },
    push: {
      async get() {
        return push;
      },
      async set(enabled) {
        push = { enabled, permission: 'granted' };
        for (const listener of pushListeners) listener(push);
        return push;
      },
      async openSettings() {
        return false;
      },
      onChanged(listener) {
        pushListeners.add(listener);
        return () => {
          pushListeners.delete(listener);
        };
      },
      onOpened(listener) {
        openedListeners.add(listener);
        const waiting = opened.splice(0);
        // Sent after the listener returns, as `host.on` delivers.
        if (waiting.length > 0)
          void Promise.resolve().then(() => {
            for (const event of waiting) listener(event);
          });
        return () => {
          openedListeners.delete(listener);
        };
      },
    },
    apps: {
      async open(request) {
        const origin = session?.origin;
        if (!origin)
          return { error: { code: 'not_found', message: 'Signed out.' } };
        if (request.widget) {
          const key = `${request.appId}\n${request.surface}\n${request.widget.instanceId}`;
          let id = widgetSessions.get(key);
          if (!id) {
            id = `dev-${run}-w${++nextSession}`;
            widgetSessions.set(key, id);
            const sessionId = id;
            standIns.set({
              ...standIns(),
              [sessionId]: {
                sessionId,
                label: `${request.slug} · ${request.surface}`,
                units: request.widget.units,
                refreshes: 0,
                running: true,
              },
            });
            console.info(`platform-ui dev: widget ${sessionId} started`);
            setTimeout(() => {
              if (!live(sessionId)) return;
              for (const listener of started) listener({ sessionId });
              for (const listener of refreshable)
                listener({ sessionId, supported: true });
            }, WIDGET_START_MS);
          }
          return { sessionId: id, presentation: 'embedded' };
        }
        const url = `${origin}/app/${encodeURIComponent(request.slug)}/${
          request.route ? `#${request.route.replace(/^#/, '')}` : ''
        }`;
        if (!(await openUrl(url)).opened)
          return {
            error: {
              code: 'unsupported_runtime',
              message: 'No browser opened the App.',
            },
          };
        let id = appSessions.get(request.appId);
        if (!id) {
          id = `dev-${run}-${++nextSession}`;
          appSessions.set(request.appId, id);
        }
        return { sessionId: id, presentation: 'external' };
      },
      // Only widget sessions are embedded: an App opens in the browser.
      async attach(sessionId, viewId) {
        if (!live(sessionId)) return false;
        attached.set({ ...attached(), [viewId]: sessionId });
        return true;
      },
      async close(sessionId) {
        for (const [appId, id] of appSessions)
          if (id === sessionId) appSessions.delete(appId);
        for (const [key, id] of widgetSessions)
          if (id === sessionId) {
            widgetSessions.delete(key);
            update(sessionId, { running: false });
            console.info(`platform-ui dev: widget ${sessionId} stopped`);
          }
      },
      onClosed(listener) {
        closedListeners.add(listener);
        return () => {
          closedListeners.delete(listener);
        };
      },
      onNavigate() {
        return () => undefined;
      },
      Surface,
    },
    widgets,
    async session() {
      return session;
    },
    onSessionChanged(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    sessionExpired() {
      // A native host would sign in again; the harness signs out, and
      // `pnpm platform-ui:sign-in` gets a new token.
      console.warn(
        'platform-ui dev: the instance refused the token; run the dev sign-in again.',
      );
      session = null;
      for (const listener of listeners) listener(null);
    },
    async signOut() {
      const now = session;
      if (!now) return { signedOut: true };
      // In a host's order: this device's push first (the harness has no
      // registration of its own, so turning push off stands for it), then
      // the token on the instance, then every session, then the sign-in.
      push = { enabled: false, permission: push.permission };
      for (const listener of pushListeners) listener(push);
      // Revokes the token, as a host does before it forgets it; the
      // harness takes no new one until `pnpm platform-ui:sign-in`.
      // Within the UI's wait for the answer; past it the harness forgets
      // the session anyway, as a host does offline.
      const deadline = new AbortController();
      const timer = setTimeout(() => deadline.abort(), SIGN_OUT_DEADLINE_MS);
      try {
        await fetch(`${now.origin}/api/auth/sign-out`, {
          method: 'POST',
          signal: deadline.signal,
          headers: {
            authorization: `Bearer ${now.token}`,
            'content-type': 'application/json',
            origin: now.origin,
          },
          body: '{}',
        });
      } catch (error) {
        console.warn(`platform-ui dev: sign-out failed: ${String(error)}`);
      } finally {
        clearTimeout(timer);
      }
      closeEverySession();
      session = null;
      for (const listener of listeners) listener(null);
      console.info(
        'platform-ui dev: signed out; run the dev sign-in again to come back.',
      );
      return { signedOut: true };
    },
    themeChanged() {
      void followTheme();
    },
    languageChanged(language) {
      console.info(`platform-ui dev: language ${language ?? 'of the device'}`);
    },
    async showLicenses() {
      // A host shows the notices of what it bundles; the harness bundles
      // nothing of its own, so it only says where they would show.
      console.info('platform-ui dev: the host shows its open source notices');
      return true;
    },
    async openUrl(url) {
      if (!(await openUrl(url)).opened) throw linkNotOpened();
    },
    sources() {
      return ['photos', 'files'];
    },
    pick(source) {
      return source === 'photos' ? pickPhotos() : pickFiles();
    },
  };
}
