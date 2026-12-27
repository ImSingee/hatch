/**
 * The instance's Apps (`AppService.ListApps`, as the Mobile app lists
 * them): a searchable list beside the open App on wide panes, before it on
 * narrow ones. Opening one asks the host to run it (`hatch.host.apps.open`);
 * the host shows it in this pane (`apps.attach`) or on its own (a window,
 * the browser). Apps keep running while another one shows, until the user
 * closes them or the host ends them (`apps.closed`).
 */
import {
  View,
  cleanup,
  computed,
  effect,
  locale,
  platform,
  untracked,
} from 'nsh';
import type { JSX } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Button,
  Each,
  EmptyState,
  IconAlertTriangle,
  IconApps,
  IconExternalLink,
  IconInfoCircle,
  IconLayoutSidebar,
  IconLoader2,
  IconPlayerPlay,
  IconPlayerStop,
  IconPlus,
  IconRefresh,
  IconRocket,
  IconButton,
  IconX,
  ListDetailPage,
  NavStack,
  Row,
  Toast,
  createNavStack,
  onScreen,
  signal,
} from '@hatch/ui';
import {
  DetailThemeContext,
  SectionsContext,
  ThemeScope,
  ThemeScopeContext,
  currentPane,
  usePaint,
} from '@hatch/ui/surfaces';
import type { BadgeProps, ListItemProps } from '@hatch/ui';
import { UiError } from '../core/errors';
import { sessionOf } from '../core/app-sessions';
import type { AppSession } from '../core/app-sessions';
import { appPageUrl, appPath, shownApps, targetApp } from '../core/apps';
import type { AppSummary, AppTarget } from '../core/apps';
import { AppDetails } from './AppDetails';
import type { DetailsTarget } from './AppDetails';
import { AttachedSurface } from './surface';
import type { AppThemes } from './app-themes-state';
import type { AppsState } from './apps-state';
import type { Ctx } from './context';
import { errorText, isCancelled } from './context';

function stateBadge(app: AppSummary): BadgeProps | undefined {
  if (app.live) return undefined;
  switch (app.status) {
    case 'building':
      return { label: t('apps.building'), tone: 'accent' };
    case 'failed':
      return { label: t('apps.deployFailed'), tone: 'danger' };
    default:
      return { label: t('apps.notDeployed'), tone: 'neutral' };
  }
}

/** Why the host could not open an App, by its code. */
function openErrorText(code: string, hostApps: AppsState['hostApps']): string {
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
};

/** What there is to show of an App, as `<kind>:<what it is about>`: the App
 * itself (`embedded`), or why it does not show here. */
export function viewOf(state: AppsState, app: AppSummary): string {
  const { hostApps, sessions, ended, unattached } = state;
  if (!app.live) return `undeployed:${app.status}`;
  if (!hostApps) return 'no-runtime';
  const now = sessionOf(sessions(), app.id);
  if (now === null) return `closed:${ended()[app.id] ?? ''}`;
  if (now.kind !== 'running') return now.kind;
  if (now.presentation === 'external' || !hostApps.attach)
    return `external:${now.sessionId}`;
  return unattached().has(now.sessionId)
    ? `unattached:${now.sessionId}`
    : `embedded:${now.sessionId}`;
}

/** What the detail shows of an App, by kind: each kind is built once (a
 * live build would make the host's view again, and attach it again, on
 * every change of any App's session). `bare`: without its own Close row,
 * where the place it shows in has one. `centered`: what it says in the
 * App's place is in the middle, where nothing is above it. */
export function Detail(props: {
  app: () => AppSummary;
  actions: AppActions;
  bare?: boolean;
  centered?: boolean;
  /** The App's own theme, which all of this is drawn in, its ground too. */
  theme?: () => string | null;
}) {
  const { app } = props;
  const { state, open, close, showAgain, inBrowser } = props.actions;
  const { hostApps, sessions } = state;
  const name = () => app().name;
  const session = () => sessionOf(sessions(), app().id);
  const view = computed(() => viewOf(state, app()));
  const build = (key: string) => {
    const current = untracked(app);
    const [kind, rest] = [
      key.slice(0, key.indexOf(':') < 0 ? key.length : key.indexOf(':')),
      key.slice(key.indexOf(':') + 1),
    ];
    switch (kind) {
      case 'undeployed':
        return (
          <EmptyState
            icon={IconRocket}
            title={
              rest === 'building'
                ? t('apps.buildingTitle', { name: name() })
                : rest === 'failed'
                  ? t('apps.deployFailedTitle', { name: name() })
                  : t('apps.notDeployedTitle', { name: name() })
            }
            description={t('apps.notDeployedDescription')}
          />
        );
      case 'no-runtime':
        return (
          <EmptyState
            icon={IconExternalLink}
            title={t('apps.noRuntimeTitle')}
            description={t('apps.noRuntimeDescription')}
            action={{
              label: t('apps.openInBrowser'),
              onPress: () => inBrowser(untracked(app)),
            }}
          />
        );
      case 'closed':
        return (
          <EmptyState
            icon={IconPlayerPlay}
            title={
              rest === 'crashed'
                ? t('apps.crashedTitle', { name: name() })
                : rest === 'evicted'
                  ? t('apps.evictedTitle', { name: name() })
                  : t('apps.closedTitle', { name: name() })
            }
            action={{
              label: t('apps.open'),
              onPress: () => open(untracked(app)),
            }}
          />
        );
      case 'opening':
        // The host may take a while (it downloads and checks a package
        // first), and an open waits for the App's earlier requests: the
        // user may give up on it.
        return (
          <EmptyState
            icon={IconLoader2}
            tone="accent"
            title={t('apps.opening', { name: name() })}
            action={{
              label: t('apps.cancelOpening'),
              onPress: () => close(untracked(app)),
            }}
          />
        );
      case 'failed': {
        const failure = () => {
          const now = session();
          return now?.kind === 'failed' ? now : null;
        };
        return (
          <EmptyState
            icon={IconAlertTriangle}
            title={t('apps.openFailedTitle', { name: name() })}
            description={openErrorText(failure()?.code ?? '', hostApps)}
            action={{
              label: t('app.retry'),
              onPress: () => open(untracked(app)),
            }}
            secondaryAction={{
              label: t('apps.openInBrowser'),
              onPress: () => inBrowser(untracked(app)),
            }}
          />
        );
      }
      case 'external':
        return (
          <EmptyState
            icon={IconExternalLink}
            title={t('apps.openElsewhereTitle', { name: name() })}
            description={t('apps.openElsewhereDescription')}
            action={{
              label: t('apps.showAgain'),
              onPress: () => showAgain(untracked(app)),
            }}
            secondaryAction={{
              label: t('apps.close'),
              onPress: () => close(untracked(app)),
            }}
          />
        );
      case 'unattached':
        return (
          <EmptyState
            icon={IconAlertTriangle}
            title={t('apps.attachFailedTitle', { name: name() })}
            description={t('apps.attachFailedDescription')}
            action={{
              label: t('app.retry'),
              onPress: () => state.retryAttach(rest),
            }}
            secondaryAction={{
              label: t('apps.close'),
              onPress: () => close(untracked(app)),
            }}
          />
        );
      default:
        return hostApps?.attach ? (
          <>
            {props.bare ? null : (
              <View class="flex-row justify-end px-2 pb-1">
                <Button
                  label={t('apps.close')}
                  kind="subtle"
                  size="sm"
                  icon={IconX}
                  onPress={() => void close(current)}
                />
              </View>
            )}
            <AttachedSurface
              sessionId={rest}
              Surface={hostApps.Surface}
              attach={hostApps.attach}
              onGone={state.gone}
              onFailed={state.attachFailed}
            />
          </>
        ) : undefined;
    }
  };
  return (
    <ThemeScope theme={() => props.theme?.() ?? null}>
      <Ground themed={() => (props.theme?.() ?? null) !== null}>
        <View
          class={`flex-1 self-stretch ${props.centered && !view().startsWith('embedded:') ? 'justify-center' : ''}`}
        >
          <Each of={[view()]}>{(key) => untracked(() => build(key()))}</Each>
        </View>
      </Ground>
    </ThemeScope>
  );
}

/** The ground of an App in a theme of its own, as a page's: what shows
 * until the App draws, and behind what the UI says in its place. */
function Ground(props: { themed: () => boolean; children?: JSX.Element }) {
  const paint = usePaint();
  const ground = platform.desktop ? 'bg-surface-window' : 'bg-background';
  return (
    <View class={`flex-1 self-stretch ${props.themed() ? paint(ground) : ''}`}>
      {props.children}
    </View>
  );
}

/** An App in the Apps list: its page is in the App's theme where nothing of
 * Hatch is beside it (`DetailThemeContext`). The host then draws the window's
 * own bars in that theme too, as long as they lie on the page: not on the
 * sections' tabs above it, nor on an announcement. */
function ListedApp(props: {
  app: () => AppSummary;
  actions: AppActions;
  themes: AppThemes;
}) {
  const page = ThemeScopeContext();
  const seen = onScreen();
  const pane = currentPane();
  const sections = SectionsContext();
  const top = () => sections() !== 'above' && !pane.belowTop();
  cleanup(
    props.themes.fills(() =>
      seen() && page() !== null && top() ? props.app().id : null,
    ),
  );
  return (
    <Detail
      app={props.app}
      actions={props.actions}
      theme={() => props.themes.of(props.app().id)}
    />
  );
}

/** What the screens do with an App, on `state`: Apps, and the App beside
 * the sections. */
export function appActions(
  ctx: Pick<Ctx, 'host' | 'instance'>,
  state: AppsState,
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

type Route = { name: 'apps' } | ({ name: 'app' } & DetailsTarget);

export function Apps(props: {
  ctx: Ctx;
  /** The Apps' state and what the screen does with them, shared with the
   * App beside the sections; made when Apps first shows. */
  apps: () => { state: AppsState; actions: AppActions };
  beside: BesideControl;
  /** Whether an App itself, not a page about it, is what the section shows. */
  onAppShown?: (shown: boolean) => void;
  /** An App another screen asked to open, newest first; `at` tells one
   * request from the next, and orders it with `details`. */
  request?: () => (AppTarget & { at: number }) | null;
  /** An App's details to show, from a link (its id or slug, as `GetApp`
   * takes either): kept until Apps takes it; `at` as `request`'s. */
  details?: () => { appId: string | null; at: number } | null;
  onDetails?: () => void;
  /** Starts a chat with the Agent, which builds Apps. */
  newApp: () => void;
}) {
  const shared = props.apps();
  const nav = createNavStack<Route>([{ name: 'apps' }]);
  /** The list shows an App, under an App's details perhaps. */
  const appShown = signal(false);
  effect(() => props.onAppShown?.(appShown() && nav.routes().length === 1));
  cleanup(() => props.onAppShown?.(false));
  /** A link to the section asked for the list itself, with no App shown
   * beside or instead of it; its sessions keep running. */
  const home = signal(0);
  /** The App to open on the list: one another screen asked for, or one
   * opened from its details. */
  const wanted = signal<(AppTarget & { at: number }) | null>(null);
  /** Counts every request, also past one a link dropped. */
  const asked = signal(0);
  const ask = (target: AppTarget) => {
    // A new `at` each time, so the same App asked for again opens again.
    const at = untracked(asked) + 1;
    asked.set(at);
    wanted.set({ ...target, at });
    // The list shows the App, beside or instead of the list.
    nav.popToRoot();
  };
  /** When the newest App request was made (its `at`, ordered with the
   * links'). */
  let requestedAt = 0;
  effect(() => {
    const request = props.request?.();
    if (!request) return;
    untracked(() => {
      requestedAt = request.at;
      ask(request);
    });
  });
  effect(() => {
    const request = props.details?.();
    if (!request) return;
    untracked(() => {
      // Both taken at once (Apps made after them): an App asked for after
      // this link wins over it.
      if (requestedAt > request.at) {
        props.onDetails?.();
        return;
      }
      // A newer link: an App asked for while the list was still read does
      // not open once it is.
      wanted.set(null);
      nav.popToRoot();
      if (request.appId !== null)
        nav.push({ name: 'app', appId: request.appId, slug: request.appId });
      else home.set(request.at);
      props.onDetails?.();
    });
  });
  return (
    <NavStack stack={nav}>
      {(route) =>
        route.name === 'app' ? (
          <AppDetails
            ctx={props.ctx}
            appId={route.appId}
            slug={route.slug}
            onOpen={(app) => ask({ appId: app.id, slug: app.slug, route: '' })}
          />
        ) : (
          <AppList
            ctx={props.ctx}
            state={shared.state}
            actions={shared.actions}
            beside={props.beside}
            request={wanted}
            home={home}
            onAppShown={(shown) => appShown.set(shown)}
            details={(app) => nav.push({ name: 'app', ...app })}
            newApp={props.newApp}
          />
        )
      }
    </NavStack>
  );
}

function AppList(props: {
  ctx: Ctx;
  state: AppsState;
  actions: AppActions;
  beside: BesideControl;
  request: () => (AppTarget & { at: number }) | null;
  /** Changes when a link asks for the list: the selected App is shown no
   * more (its session keeps running). */
  home: () => number;
  onAppShown: (shown: boolean) => void;
  details: (app: DetailsTarget) => void;
  newApp: () => void;
}) {
  const { state, actions, beside } = props;
  const { apps, departed, loading, loadFailed, sessions, icons, refresh } =
    state;
  const query = signal('');
  const selected = signal<string | null>(null);
  effect(() => {
    if (props.home() > 0) untracked(() => selected.set(null));
  });
  // An App has one view: shown here, it is no longer beside the sections
  // (it keeps running).
  effect(() => {
    const id = selected();
    if (id !== null && id === beside.appId()) untracked(beside.clear);
  });
  const openBeside = (app: AppSummary) => {
    if (untracked(selected) === app.id) selected.set(null);
    beside.open(app);
  };

  /** The last App another screen or a link asked for (its `at`) that was
   * looked for, and the last that the user no longer waits for. */
  const handled = signal(0);
  const settled = signal(0);
  const looking = signal(false);
  /** The instance could not be asked for the App: it is looked for again
   * once the list can be read. */
  const unreached = signal(false);
  /** Whether what shows may still become the App asked for. */
  const pending = () => {
    const at = props.request()?.at ?? 0;
    return at > handled() || (at > settled() && (looking() || unreached()));
  };

  const select = (id: string | null) => {
    settled.set(untracked(props.request)?.at ?? 0);
    selected.set(id);
    const app = id
      ? [...untracked(apps), ...untracked(departed)].find(
          (entry) => entry.id === id,
        )
      : null;
    if (app) state.open(app);
  };

  // Once the list is read, an App another screen asked for opens here.
  let gone = false;
  cleanup(() => {
    gone = true;
  });
  /** Whether the App asked for shows now. One that is not in the list, or
   * not live in it, does only once the list was `read` for it: it may have
   * been deployed since. */
  const openWanted = (wanted: AppTarget, read: boolean): boolean => {
    const app = targetApp([...untracked(apps), ...untracked(departed)], wanted);
    if (!app || !(app.live || read)) return false;
    // A search that leaves it out would hide it.
    query.set('');
    selected.set(app.id);
    settled.set(untracked(props.request)?.at ?? 0);
    // An App that runs goes to a page where the host takes it there
    // (`onRoute`), which also knows when the App left for another site, and
    // on other hosts starts again on a page it is not on. Asked for the
    // page it is on, or for none, one that runs in a window of its own comes
    // to the front, as Show again brings it, and one that runs here is shown
    // where it is, with what the user typed.
    const now = sessionOf(untracked(sessions), app.id);
    const { route, home } = wanted;
    if (now?.kind === 'running' && state.hostApps?.onRoute && (route || home))
      actions.showAgain(app, route);
    else if (state.elsewhere(app.id, route, home))
      void actions.reload(app, route);
    else if (
      now?.kind === 'running' &&
      (now.presentation === 'external' || !state.hostApps?.attach)
    )
      actions.showAgain(app);
    else state.open(app, route);
    return true;
  };
  effect(() => {
    const wanted = props.request();
    state.reads();
    if (!wanted || loading()) return;
    const again = wanted.at === untracked(handled);
    if (
      again &&
      (untracked(looking) ||
        !untracked(unreached) ||
        wanted.at <= untracked(settled))
    )
      return;
    handled.set(wanted.at);
    if (untracked(() => openWanted(wanted, false))) return;
    // Deployed or renamed since the list was read: once more, unless
    // something else is asked for or picked meanwhile.
    const before = untracked(selected);
    const passed = () =>
      gone ||
      untracked(props.request)?.at !== wanted.at ||
      untracked(selected) !== before;
    looking.set(true);
    const look = async () => {
      await refresh();
      if (passed()) return;
      let failure = untracked(loadFailed);
      if (openWanted(wanted, failure === null)) return;
      // An old link names the slug the App had before it was renamed.
      if (wanted.appId === null) {
        const renamed = await props.ctx.instance
          .app(wanted.slug)
          .catch((error: unknown) => {
            // The instance knows no such App, whatever the list would say.
            failure =
              error instanceof UiError && error.code === 'not_found'
                ? null
                : error;
            return null;
          });
        if (passed()) return;
        if (
          renamed &&
          openWanted({ ...wanted, appId: renamed.id }, failure === null)
        )
          return;
      }
      unreached.set(failure !== null);
      // Said once, not at each read that fails.
      if (failure !== null && again) return;
      Toast.error(
        t('apps.openFailedTitle', { name: wanted.slug }),
        failure === null ? t('apps.error.notFound') : errorText(failure),
      );
    };
    void look().finally(() => {
      if (!gone && untracked(handled) === wanted.at) looking.set(false);
    });
  });

  effect(() => {
    state.adopt(props.ctx.host.servers?.running() ?? []);
  });
  /** The server the App has on this device. */
  const serverOf = (session: AppSession | null) =>
    session?.kind === 'running'
      ? props.ctx.host.servers
          ?.running()
          .find((server) => server.sessionId === session.sessionId)
      : undefined;
  const stopServer = (sessionId: string) => {
    props.ctx.host.servers
      ?.stop(sessionId)
      .catch((error) =>
        Toast.error(t('apps.stopServerFailed'), errorText(error)),
      );
  };
  const status = (session: AppSession | null): ListItemProps['status'] => {
    switch (session?.kind) {
      case 'running':
        return {
          tone: serverOf(session)?.reachable ? 'warning' : 'success',
          label: t('apps.running'),
        };
      case 'opening':
        return { tone: 'accent', label: t('apps.openingShort') };
      case 'failed':
        return { tone: 'danger', label: t('apps.failedShort') };
      default:
        return undefined;
    }
  };
  /** That other devices reach the App here, or why not, in words. */
  const serverText = (session: AppSession | null) => {
    const server = serverOf(session);
    if (!server) return undefined;
    if (server.reachable) return t('apps.reachable');
    switch (server.reason) {
      case 'no-network':
        return t('apps.serverWaitsNetwork');
      case 'network-changed':
      case 'no-port':
        return t('apps.serverWaitsUser');
      default:
        return t('apps.serverWaits');
    }
  };

  const rowActions = (
    app: AppSummary,
    session: AppSession | null,
  ): Pick<ListItemProps, 'menu' | 'swipeActions'> => {
    const running = session?.kind === 'running';
    const opening = session?.kind === 'opening';
    const server = serverOf(session);
    return {
      swipeActions: running
        ? [
            {
              label: t('apps.close'),
              icon: IconX,
              destructive: true,
              onPress: () => void actions.close(app),
            },
          ]
        : [],
      menu: [
        {
          label: t('apps.open'),
          icon: IconPlayerPlay,
          disabled: !app.live,
          onSelect: () => select(app.id),
        },
        // Not for an App the host shows outside the UI: there is no view
        // of it to show beside.
        ...(beside.room() &&
        state.hostApps?.attach &&
        !(running && session.presentation === 'external')
          ? [
              {
                label: t('apps.openBeside'),
                icon: IconLayoutSidebar,
                disabled: !app.live || beside.appId() === app.id,
                onSelect: () => openBeside(app),
              },
            ]
          : []),
        {
          label: t('apps.openInBrowser'),
          icon: IconExternalLink,
          disabled: !app.live,
          onSelect: () => actions.inBrowser(app),
        },
        {
          label: t('apps.details'),
          icon: IconInfoCircle,
          onSelect: () => props.details({ appId: app.id, slug: app.slug }),
        },
        ...(running || opening
          ? [
              'separator' as const,
              ...(running
                ? [
                    {
                      label: t('apps.reload'),
                      icon: IconRefresh,
                      onSelect: () => {
                        if (untracked(beside.appId) !== app.id)
                          selected.set(app.id);
                        void actions.reload(app);
                      },
                    },
                  ]
                : []),
              ...(server
                ? [
                    {
                      label: t('apps.stopServer'),
                      icon: IconPlayerStop,
                      onSelect: () => stopServer(server.sessionId),
                    },
                  ]
                : []),
              {
                label: running ? t('apps.close') : t('apps.cancelOpening'),
                icon: IconX,
                destructive: running,
                onSelect: () => void actions.close(app),
              },
            ]
          : []),
      ],
    };
  };

  const shown = () =>
    shownApps(apps(), query(), locale(), state.held(), departed());
  const selectedApp = () => shown().find((one) => one.id === selected());
  effect(() => {
    const app = selectedApp();
    props.onAppShown(!!app && viewOf(state, app).startsWith('embedded:'));
  });
  props.ctx.showsAt(() => {
    if (pending()) return undefined;
    const app = selectedApp();
    if (!app) return null;
    const route = sessionOf(sessions(), app.id)?.route ?? '';
    return { path: appPath(app.slug, route), of: `app:${app.id}` };
  });

  const { appThemes } = props.ctx;
  return (
    <DetailThemeContext.Provider
      // With an App beside the sections, no App has the whole window.
      value={(id) => (beside.shown() ? null : appThemes.of(id))}
    >
      <ListDetailPage
        title={t('apps.title')}
        actions={
          <Row gap="xs">
            <IconButton
              icon={IconRefresh}
              label={t('apps.refresh')}
              onPress={() => void refresh()}
            />
            <IconButton
              icon={IconPlus}
              label={t('apps.newApp')}
              onPress={props.newApp}
            />
          </Row>
        }
        search={{
          value: query(),
          onChange: (value) => query.set(value),
          label: t('apps.search'),
        }}
        items={shown()}
        getKey={(app) => app.id}
        loading={loading()}
        notice={
          // Whenever rows show: an App kept while it runs is one too.
          loadFailed() && (apps().length > 0 || shown().length > 0)
            ? {
                title: t('apps.refreshFailed'),
                description: errorText(loadFailed()),
                action: {
                  label: t('app.retry'),
                  onPress: () => void refresh(),
                },
              }
            : undefined
        }
        selectedKey={selected()}
        onSelect={select}
        empty={
          loadFailed() && apps().length === 0
            ? {
                icon: IconAlertTriangle,
                title: t('apps.loadFailed'),
                description: errorText(loadFailed()),
                action: {
                  label: t('app.retry'),
                  onPress: () => void refresh(),
                },
              }
            : query().trim()
              ? {
                  icon: IconApps,
                  title: t('apps.noMatchTitle'),
                  description: t('apps.noMatchDescription'),
                  compact: true,
                }
              : {
                  icon: IconApps,
                  title: t('apps.emptyTitle'),
                  description: t('apps.emptyDescription'),
                  action: { label: t('apps.newApp'), onPress: props.newApp },
                }
        }
        renderItem={(app) => {
          const session = sessionOf(sessions(), app.id);
          return {
            title: app.name,
            description: serverText(session),
            avatar: {
              name: app.name,
              src: (app.iconPath && icons()[app.iconPath]) || undefined,
              shape: 'tile',
              colorKey: app.id,
            },
            status: status(session),
            badge: stateBadge(app),
            ...rowActions(app, session),
          };
        }}
        detailTitle={(app) => app.name}
        detailScroll={false}
        renderDetail={(app) => (
          <ListedApp app={app} actions={actions} themes={appThemes} />
        )}
      />
    </DetailThemeContext.Provider>
  );
}
