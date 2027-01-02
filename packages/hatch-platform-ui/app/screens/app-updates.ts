/**
 * What happens to an App that runs when another version of it goes live. A
 * toast offers the version, once, and the user loads it when they like. But
 * an App whose Data Tables changed cannot read or save anything any more: it
 * loads again by itself, after a notice where the user sees it.
 */
import { cleanup, effect, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import { Toast } from '@hatch/ui';
import { sessionOf } from '../core/app-sessions';
import type { AppSummary } from '../core/apps';
import type { AppsState } from './apps-state';

/** How long the notice shows before the App loads again. */
const NOTICE_SECONDS = 8;
/** Later there is Reload in the App's menu. */
const OFFER_SECONDS = 30;

export function followUpdates(options: {
  state: AppsState;
  /** Whether the user sees the App. */
  shown: (appId: string) => boolean;
  /** Whether a toast offers a new version: not where a button does. */
  offers?: () => boolean;
  /** Whether the session has a server on this device. It ends with the
   * session, and an App may start one only while the user sees it: out of
   * sight such an App keeps running until it shows. */
  serves?: (sessionId: string) => boolean;
  /** Loads the App again at `route`; `asked`: the user pressed Reload. */
  reload: (app: AppSummary, route: string, asked: boolean) => void;
}): void {
  const {
    state,
    shown,
    offers = () => true,
    serves = () => false,
    reload,
  } = options;
  /** What was said of a session, by its id: one that loaded again is
   * another session. */
  const told = new Map<
    string,
    { update: string; toast: string | null; timer?: number }
  >();
  const forget = (sessionId: string) => {
    const said = told.get(sessionId);
    if (said?.toast) Toast.dismiss(said.toast);
    clearTimeout(said?.timer);
    told.delete(sessionId);
  };

  effect(() => {
    const running = new Map(
      state.apps().flatMap((app) => {
        const session = sessionOf(state.sessions(), app.id);
        return session?.kind === 'running'
          ? [[session.sessionId, app] as const]
          : [];
      }),
    );
    for (const sessionId of told.keys())
      if (!running.has(sessionId)) forget(sessionId);
    for (const [sessionId, app] of running) {
      const kind = state.update(app.id);
      if (kind === null) {
        // What runs is live again: rolled back.
        forget(sessionId);
        continue;
      }
      const visible = shown(app.id);
      // An App out of sight says nothing until it shows.
      if (kind === 'version' && (!visible || !offers())) continue;
      if (kind === 'data' && !visible && serves(sessionId)) {
        // Left during the notice: it comes again when the App shows.
        forget(sessionId);
        continue;
      }
      const update = `${kind} ${app.version}`;
      const before = told.get(sessionId);
      // One that is about to load again loads whatever is live then.
      if (before?.update === update || before?.timer !== undefined) continue;
      untracked(() => {
        forget(sessionId);
        const load = (asked: boolean) => {
          clearTimeout(told.get(sessionId)?.timer);
          const session = sessionOf(untracked(state.sessions), app.id);
          if (session?.kind !== 'running' || session.sessionId !== sessionId)
            return;
          reload(app, session.route, asked);
        };
        const action = {
          label: t('standalone.reload'),
          onPress: () => load(true),
        };
        if (kind === 'version') {
          const toast = Toast.show({
            title: t('standalone.newVersion', { name: app.name }),
            action,
            duration: OFFER_SECONDS,
          });
          told.set(sessionId, { update, toast });
          return;
        }
        const toast = visible
          ? Toast.show({
              title: t('apps.dataChanged', { name: app.name }),
              description: t('apps.dataChangedBody'),
              action,
              duration: NOTICE_SECONDS,
            })
          : null;
        told.set(sessionId, {
          update,
          toast,
          timer: setTimeout(
            () => load(false),
            visible ? NOTICE_SECONDS * 1000 : 0,
          ),
        });
      });
    }
  });
  cleanup(() => {
    for (const sessionId of told.keys()) forget(sessionId);
  });
}
