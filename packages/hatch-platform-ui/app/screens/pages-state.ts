/**
 * The instance's web page that shows inside the app (contract 1.10,
 * capability `pages`): one at a time, over the sections. Each open is a
 * session of its own, which ends as the page is left. Every web address a
 * screen opens goes through `openUrl`, which knows the pages from the rest.
 */
import { signal, untracked } from 'nsh';
import { UiError, isCancelled } from '../core/errors';
import type { Instance } from '../core/instance';
import { pagePath } from '../core/pages';
import type { HostApi } from '../host/api';
import type { AppsClosedReason, AppsOpenErrorCode } from '../host/contract';

export type WebPage =
  | { kind: 'opening' }
  | { kind: 'shown'; sessionId: string }
  /** It did not open: `apps.open`'s code, or `failed`. */
  | { kind: 'failed'; code: AppsOpenErrorCode | 'failed' }
  /** The host ended it; `signed_out`: the user's session on the instance
   * ended too, and the host is about to lead to the sign-in. */
  | { kind: 'closed'; reason: AppsClosedReason };

export type PagesState = ReturnType<typeof createPages>;

export function createPages(host: HostApi, instance: Instance) {
  const { apps } = host;
  const openPage = apps?.openPage ?? null;
  const page = signal<WebPage | null>(null);
  /** The page's path, to open it again and for its address. */
  let path = '';
  /** Counts the opens: an answer to an earlier one only closes its session. */
  let attempt = 0;
  /** Opens still out, and the sessions that ended meanwhile: one may end
   * before the answer names it. */
  let out = 0;
  const early = new Map<string, AppsClosedReason>();
  /** Told once a page that showed is gone and the user is still signed in. */
  const listeners = new Set<() => void>();

  const close = (sessionId: string) =>
    void apps?.close(sessionId).catch(() => undefined);
  /** Any read as the user: a password changed on a page signs this app out
   * too, and the instance's refusal (401) leads to the sign-in at once, not
   * at the next read. Any other failure says nothing about the session. */
  const checkSignedIn = () =>
    instance.account().then(
      () => true,
      (error) =>
        !(error instanceof UiError && error.code === 'unauthenticated'),
    );

  /** The page may have changed what the UI shows: the theme, the account. */
  const afterPage = async () => {
    const signedIn = await checkSignedIn();
    if (signedIn) for (const listener of listeners) listener();
    return signedIn;
  };

  const ended = (reason: AppsClosedReason) => {
    const at = ++attempt;
    // The host has signed out: the sign-in takes the screen.
    if (reason === 'signed_out') {
      page.set(null);
      return;
    }
    // Its sign-in ended, or the page crashed: which one, the instance knows.
    page.set({ kind: 'opening' });
    void afterPage().then((signedIn) => {
      if (attempt === at)
        page.set({ kind: 'closed', reason: signedIn ? reason : 'signed_out' });
    });
  };

  const show = async (next: string): Promise<void> => {
    if (!openPage) return;
    leaveSession();
    path = next;
    const at = ++attempt;
    page.set({ kind: 'opening' });
    out++;
    try {
      const answer = await openPage(next);
      if (at !== attempt) {
        if (!('error' in answer)) close(answer.sessionId);
        return;
      }
      if ('error' in answer) {
        // This device cannot show it: the browser can.
        if (answer.error.code === 'unsupported_runtime') {
          await host.openUrl(instance.origin + next);
          if (at === attempt) page.set(null);
          return;
        }
        page.set({ kind: 'failed', code: answer.error.code });
        return;
      }
      const { sessionId } = answer;
      const reason = early.get(sessionId);
      if (reason) ended(reason);
      else page.set({ kind: 'shown', sessionId });
    } catch (error) {
      if (at !== attempt) return;
      if (isCancelled(error)) page.set(null);
      else {
        console.warn(`platform-ui: a page did not open: ${String(error)}`);
        page.set({ kind: 'failed', code: 'failed' });
      }
    } finally {
      if (--out === 0) early.clear();
    }
  };

  /** Ends the session of the page that shows, if one does. */
  const leaveSession = () => {
    const current = untracked(page);
    if (current?.kind === 'shown') close(current.sessionId);
    return current?.kind === 'shown';
  };

  const isShown = (sessionId: string) => {
    const current = untracked(page);
    return current?.kind === 'shown' && current.sessionId === sessionId;
  };

  const unlisten =
    (openPage &&
      apps?.onClosed((event) => {
        if (isShown(event.sessionId)) ended(event.reason);
        else if (out > 0) early.set(event.sessionId, event.reason);
      })) ??
    (() => undefined);

  return {
    /** What shows over the sections; `null`: nothing. */
    page,

    /** Opens a web address: a page only the web has shows here, signed in,
     * where the host shows pages; anything else opens outside. Rejects when
     * nothing opened outside. */
    openUrl(url: string): Promise<void> {
      const own = openPage ? pagePath(url, instance.origin) : null;
      if (own === null) return host.openUrl(url);
      void show(own);
      return Promise.resolve();
    },

    /** Calls `listener` each time a page that showed is gone, unless it left
     * the user signed out; answers how to stop. */
    onLeft(listener: () => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    /** The page's address, as it was opened: only the host knows where the
     * user went from there. */
    address: () => instance.origin + path,

    /** Opens the page again after it failed or closed. */
    retry: () => void show(path),

    /** Opens the page in the browser instead. */
    async inBrowser(): Promise<void> {
      const at = attempt;
      await host.openUrl(instance.origin + path);
      // Opened again meanwhile: that page stays.
      if (at === attempt) page.set(null);
    },

    /** The user leaves the page, or something else takes the screen. */
    leave() {
      if (untracked(page) === null) return;
      attempt++;
      const shown = leaveSession();
      page.set(null);
      if (shown) void afterPage();
    },

    /** `apps.attach` found the session gone. */
    gone(sessionId: string) {
      if (isShown(sessionId)) ended('closed');
    },

    /** `apps.attach` failed: nothing shows the session. */
    attachFailed(sessionId: string) {
      if (!isShown(sessionId)) return;
      close(sessionId);
      page.set({ kind: 'failed', code: 'failed' });
    },

    dispose() {
      unlisten();
      listeners.clear();
      attempt++;
      leaveSession();
    },
  };
}
