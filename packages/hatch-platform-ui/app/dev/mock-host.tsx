/**
 * The dev harness's host for one engine: what a native host would answer,
 * with the instances and sessions the harness keeps (`harness.ts`). A
 * signed-in engine gets the session of its instance; the picker engine
 * gets `instances` and no session. Only `dev.tsx` imports it, so no
 * credential code reaches the built-in bundle.
 */
import { View, openUrl, platform } from 'nsh';
import { Stack, Text, signal } from '@hatch/ui';
import { applyHostTheme } from '@hatch/ui/surfaces';
import { linkNotOpened } from '../core/errors';
import type { HostApi, HostWidgets } from '../host/api';
import {
  HOST_CONTRACT_MAJOR,
  readAnnouncementsChanged,
  readWindowChanged,
} from '../host/contract';
import type {
  AnnouncementsChangedEvent,
  AppsClosedEvent,
  HostConsent,
  HostSession,
  LinkOpenEvent,
  PushOpenedEvent,
  PushState,
  WidgetRefreshableEvent,
  WidgetRefreshedEvent,
  WidgetStartedEvent,
  WidgetUnits,
  WindowChangedEvent,
} from '../host/contract';
import { browser } from '../host/browser';
import { pickFiles, pickPhotos } from '../host/picker';
import type { DevEngine, Harness } from './harness';
import { REVOKE_DEADLINE_MS } from './harness';
import { revokeSession } from './instance-host';
import { DEV_ANNOUNCEMENTS } from './announcements.gen';
import { DEV_FOLD } from './fold.gen';
import { DEV_LINK_OPEN } from './link-open.gen';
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

/** The link `pnpm platform-ui:link-open` named, if it was just now: as
 * fresh as a launching push. */
function launchedFromLink(): LinkOpenEvent | null {
  const value = DEV_LINK_OPEN as { path?: unknown; at?: unknown } | null;
  if (
    !value ||
    typeof value.path !== 'string' ||
    typeof value.at !== 'number' ||
    Date.now() - value.at > PUSH_OPENED_FRESH_MS
  )
    return null;
  return { path: value.path };
}

/** The fold `pnpm platform-ui:fold` named, for as long as it names one;
 * none on a display that does not fold. */
function devFold(): WindowChangedEvent {
  if (DEV_FOLD === null) return { folds: [] };
  try {
    return readWindowChanged(DEV_FOLD);
  } catch {
    console.warn('dev harness: fold.gen.ts names no fold the contract takes');
    return { folds: [] };
  }
}

/** The announcements `pnpm platform-ui:announcements` wrote, for as long as
 * there are any. */
function devAnnouncements(): AnnouncementsChangedEvent {
  if (DEV_ANNOUNCEMENTS === null) return { announcements: [] };
  try {
    return readAnnouncementsChanged(DEV_ANNOUNCEMENTS);
  } catch {
    console.warn(
      'dev harness: announcements.gen.ts holds none the contract takes',
    );
    return { announcements: [] };
  }
}

/** The engines the announcements were sent to: once each, as the folds. */
const announcementsSent = new WeakSet<DevEngine>();

/** The engines the folds were reported to: once each, however many times
 * the UI connects (a mock host is made for each `connect`). */
const foldsReported = new WeakSet<DevEngine>();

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

export function mockHost(harness: Harness, engine: DevEngine): HostApi {
  const listeners = new Set<(session: HostSession) => void>();
  let session: ReturnType<Harness['session']> =
    engine.kind === 'signed' ? harness.session(engine.origin) : null;
  const picker = engine.kind === 'picker';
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
  /** One consent, of an App the instance does not have: the harness runs
   * none that could ask. */
  let consents: HostConsent[] = [
    { appId: 'dev-harness', capability: 'alarm', at: new Date().toISOString() },
  ];
  const pushListeners = new Set<(state: PushState) => void>();
  /** A push opened before the UI listened waits, as a host keeps an event
   * until the UI listens (`host.on`). */
  const opened: PushOpenedEvent[] = [];
  const launched = picker ? null : launchedFromPush();
  if (launched) opened.push(launched);
  const openedListeners = new Set<(event: PushOpenedEvent) => void>();
  /** A link opened before the UI listened waits the same way. */
  const links: LinkOpenEvent[] = [];
  const launchedLink = picker ? null : launchedFromLink();
  if (launchedLink) links.push(launchedLink);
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

  // Stopping this engine ends its App sessions (`signed_out`: the host
  // switched instance or signed out).
  harness.onStop(() => closeEverySession());

  const widgets: HostWidgets = {
    web: false,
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
      // The picker gets the instance calls and no session; a signed-in
      // engine gets the rest, and the way back to the picker.
      capabilities: picker
        ? ['url.open', 'instances', 'window', 'announcements']
        : [
            'url.open',
            'apps.open',
            'apps.attach',
            'apps.close',
            'widgets',
            'push',
            'session.signOut',
            'theme',
            'appThemes',
            'language',
            'licenses',
            'consents',
            'actions',
            'instances.choose',
            'links',
            'window',
            'downloads',
            'announcements',
          ],
    },
    window: {
      onChanged(listener) {
        // Once per engine, as a host reports the folds after the first
        // `hello` and NSH keeps the event for the first listener: one after
        // that hears only changes. `nsh run` reloads the harness, a new
        // engine, when `pnpm platform-ui:fold` changes the fold.
        if (foldsReported.has(engine)) return () => undefined;
        foldsReported.add(engine);
        const event = devFold();
        void Promise.resolve().then(() => listener(event));
        return () => undefined;
      },
    },
    announcements: {
      onChanged(listener) {
        if (announcementsSent.has(engine)) return () => undefined;
        announcementsSent.add(engine);
        const event = devAnnouncements();
        void Promise.resolve().then(() => listener(event));
        return () => undefined;
      },
    },
    instances: picker ? harness.instances : null,
    chooseInstance: picker
      ? null
      : async () => {
          harness.start({ kind: 'picker' });
          return true;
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
    commands: null,
    standalone: null,
    menuBar: null,
    servers: null,
    covered: () => false,
    // Nor needs a chat's text, as no native host does.
    ChatText: null,
    links: picker
      ? null
      : {
          onOpen(listener) {
            const waiting = links.splice(0);
            // Sent after the listener returns, as `host.on` delivers.
            if (waiting.length > 0)
              void Promise.resolve().then(() => {
                for (const event of waiting) listener(event);
              });
            return () => undefined;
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
      // Pages of the instance open in the browser too.
      openPage: null,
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
      onRoute: null,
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
    sessionExpired(expired) {
      // The host forgets the session and shows the picker, which asks to
      // sign in again.
      if (!session || expired.token !== session.token) return;
      console.warn('platform-ui dev: the instance refused the token.');
      session = null;
      for (const listener of listeners) listener(null);
      harness.expire(expired.origin, expired.token);
    },
    async signOut() {
      const now = session;
      if (!now) return { signedOut: true };
      // In a host's order: every session first (the harness keeps no App
      // data to delete), then this device's push (the harness has no
      // registration of its own, so turning push off stands for it), then
      // the token on the instance, then the sign-in.
      closeEverySession();
      push = { enabled: false, permission: push.permission };
      for (const listener of pushListeners) listener(push);
      // Revokes the token, as a host does before it forgets it, within
      // the UI's wait for the answer; past it the harness forgets the
      // session anyway, as a host does offline.
      if (!(await revokeSession(now.origin, now.token, REVOKE_DEADLINE_MS)))
        console.warn('platform-ui dev: the instance did not revoke the token');
      session = null;
      harness.forget(now.origin);
      for (const listener of listeners) listener(null);
      // A host then shows the picker, in an engine of its own.
      harness.start({ kind: 'picker' });
      return { signedOut: true };
    },
    themeChanged() {
      void followTheme();
    },
    themeShown(appId) {
      console.info(`platform-ui dev: the bars take ${appId ?? 'no App'}'s`);
    },
    notificationsDeleted(ids) {
      console.info(`platform-ui dev: notifications deleted: ${ids.join(', ')}`);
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
    copy: browser?.copy ?? null,
    consents: picker
      ? null
      : {
          async list() {
            return consents;
          },
          async withdraw({ appId, capability }) {
            consents = consents.filter(
              (entry) =>
                entry.appId !== appId || entry.capability !== capability,
            );
            return true;
          },
        },
    actions: picker
      ? null
      : {
          async list() {
            return [
              { name: 'log-water', title: 'Log water' },
              { name: 'next-watering', title: 'When do I water next?' },
            ];
          },
          async pin({ appId, name }) {
            console.info(
              `platform-ui dev: ${appId}'s ${name} on the home screen`,
            );
            return true;
          },
        },
    async openUrl(url) {
      if (!(await openUrl(url)).opened) throw linkNotOpened();
    },
    // The browser saves it, with a session of its own.
    download: picker
      ? null
      : async (url) => {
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
