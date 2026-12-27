/** What the screens do with an App: Apps, the App beside the sections, and
 * an application of one App. Apart from `Apps.tsx`, which a browser loads when
 * Apps first shows. */
import { platform, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import { Toast } from '@hatch/ui';
import { appPageUrl } from '../core/apps';
import type { AppSummary } from '../core/apps';
import type { AppsState } from './apps-state';
import { errorText, isCancelled } from './context';
import type { Ctx } from './context';

/** Why the host could not open an App, by its code. */
export function openErrorText(
  code: string,
  hostApps: AppsState['hostApps'],
): string {
  switch (code) {
    case 'not_found':
      return t('apps.error.notFound');
    case 'not_deployed':
      return t('apps.error.notDeployed');
    case 'unsupported_runtime':
      // A host that opens pages of the instance shows the web: then the App
      // has a frontend that no WebView2 brings.
      return platform.os === 'windows' && !hostApps?.openPage
        ? t('apps.error.noWebView')
        : t('apps.error.unsupportedRuntime');
    case 'package_unavailable':
      return t('apps.error.packageUnavailable');
    case 'page_refused':
      return t('apps.error.pageRefused');
    case 'untrusted_package':
      return t('apps.error.untrustedPackage');
    case 'incompatible_package':
      return t('apps.error.incompatiblePackage');
    case 'too_many':
      return t('apps.error.tooMany');
    case 'instance_outdated':
      return t('apps.error.instanceOutdated');
    case 'no_frontend':
      return t('apps.error.noFrontend');
    default:
      return t('apps.error.generic');
  }
}

/** What the screen does with an App, beside its state. */
export type AppActions = {
  state: AppsState;
  open: (app: AppSummary) => void;
  /** Resolves whether the App closed: when the host could not close it,
   * it runs as before, and the user was told. Not `byUser`: it is about to
   * start again. */
  close: (app: AppSummary, byUser?: boolean) => Promise<boolean>;
  /** Starts the App afresh at `route` (`''` its home), as its live build:
   * closed, then opened. One the host could not close runs as before. */
  reload: (app: AppSummary, route?: string) => Promise<void>;
  /** Brings the App to the front, and to `route` (`''` its home) where the
   * host can. */
  showAgain: (app: AppSummary, route?: string) => void;
  inBrowser: (app: Pick<AppSummary, 'slug'>) => void;
  /** Shows a page about the App: its details, or its tasks. */
  about: (app: Pick<AppSummary, 'slug'>, page: 'manage' | 'tasks') => void;
};

/** What the screens do with an App, on `state`: Apps, and the App beside
 * the sections. */
export function appActions(
  ctx: Pick<Ctx, 'host' | 'instance'>,
  state: AppsState,
  /** Shows a page of the instance; default in the browser. */
  goTo: (path: string) => void = (path) => {
    ctx.host
      .openUrl(ctx.instance.origin + path)
      .catch((error) => Toast.error(t('apps.openFailed'), errorText(error)));
  },
): AppActions {
  const close = (app: AppSummary, byUser?: boolean) =>
    state.close(app, byUser).then(
      () => true,
      (error) => {
        if (!isCancelled(error))
          Toast.error(t('apps.closeFailed'), errorText(error));
        return false;
      },
    );
  return {
    state,
    open: (app) => state.open(app),
    close,
    reload: async (app, route = '') => {
      const closed = close(app, false);
      // At once, so the App shows as opening. It waits for the close, and
      // gives way when the host could not close the App.
      state.open(app, route, async () => {
        await state.refresh();
        const live = untracked(state.apps).find((one) => one.id === app.id);
        return { app: live ?? app, route };
      });
      await closed;
    },
    showAgain: (app, route) => {
      state
        .showAgain(app, route)
        .then((answer) => {
          if (answer && 'error' in answer)
            Toast.error(
              t('apps.openFailedTitle', { name: app.name }),
              openErrorText(answer.error.code, state.hostApps),
            );
        })
        .catch((error) =>
          Toast.error(
            t('apps.openFailedTitle', { name: app.name }),
            errorText(error),
          ),
        );
    },
    inBrowser: (app) => {
      ctx.host
        .openUrl(appPageUrl(ctx.instance.origin, app))
        .catch((error) => Toast.error(t('apps.openFailed'), errorText(error)));
    },
    about: (app, page) => goTo(`/app/${encodeURIComponent(app.slug)}/${page}`),
  };
}

/** The App beside the sections (`BesideLayout`), as Apps uses it. */
export type BesideControl = {
  /** The App shown beside, by id. */
  appId: () => string | null;
  /** Puts `app` beside the sections, in place of any App there. */
  open: (app: AppSummary) => void;
  /** No App beside: the one there keeps running. */
  clear: () => void;
  /** Whether the window has room for an App beside the sections now. */
  room: () => boolean;
  /** Whether one is there now: chosen, and with room for it. */
  shown: () => boolean;
};
