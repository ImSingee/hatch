/**
 * The dev harness's host: what a native host would answer, from the
 * instance and token `scripts/dev-sign-in.ts` wrote to `instance.gen.ts`
 * (gitignored). Only `dev.tsx` imports it, so no credential code reaches
 * the built-in bundle.
 */
import { openUrl, platform } from 'nsh';
import { linkNotOpened } from '../core/errors';
import type { HostApi } from '../host/api';
import { HOST_CONTRACT_MAJOR, readSession } from '../host/contract';
import type { HostSession, PushOpenedEvent, PushState } from '../host/contract';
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

export function mockHost(): HostApi {
  const listeners = new Set<(session: HostSession) => void>();
  let session: HostSession = DEV_INSTANCE ? readSession(DEV_INSTANCE) : null;
  /** The harness runs no App engine: it shows an App on the instance's own
   * App page in the browser (which signs in there on its own), and keeps
   * a session per App so the screens follow one. A session id is never
   * answered again once that session ended (closed, or the harness
   * reloaded), as the contract requires. */
  const appSessions = new Map<string, string>();
  const run = Date.now().toString(36);
  let nextSession = 0;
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
  return {
    hello: {
      contract: { min: HOST_CONTRACT_MAJOR, max: HOST_CONTRACT_MAJOR },
      host: { name: 'Dev harness', version: '0', platform: platform.os },
      capabilities: ['url.open', 'apps.open', 'apps.close', 'push'],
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
      attach: null,
      async close(sessionId) {
        for (const [appId, id] of appSessions)
          if (id === sessionId) appSessions.delete(appId);
      },
      onClosed() {
        return () => undefined;
      },
    },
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
