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
import type { JSX, Signal } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Button,
  Each,
  EmptyState,
  IconActivity,
  IconAlertTriangle,
  IconApps,
  IconArchive,
  IconBolt,
  IconButton,
  IconDots,
  IconExternalLink,
  IconInfoCircle,
  IconLayoutGrid,
  IconLayoutSidebar,
  IconListCheck,
  IconLoader2,
  IconPin,
  IconPlayerPlay,
  IconPlayerStop,
  IconPlus,
  IconRefresh,
  IconRocket,
  IconSettings,
  IconSortDescending,
  IconSparkles,
  IconTileGrid,
  IconX,
  If,
  ListDetailPage,
  Menu,
  NavStack,
  Page,
  Row,
  Skeleton,
  Stack,
  Tabs,
  Toast,
  createNavStack,
  onScreen,
  signal,
} from '@hatch/ui';
import { IconServerBolt } from './desk/icons';
import {
  CountedLabel,
  DetailOriginContext,
  PageNavContext,
  DetailThemeContext,
  ListBodyContext,
  SectionsContext,
  StackOriginContext,
  StillPagesContext,
  ThemeScope,
  ThemeScopeContext,
  currentPane,
  deskPhone,
  usePaint,
  StatusTile,
} from '@hatch/ui/surfaces';
import type { DetailOrigin } from '@hatch/ui/surfaces';
import type {
  BadgeProps,
  IconData,
  EmptyStateProps,
  ListItemProps,
  MenuEntry,
  Tone,
} from '@hatch/ui';
import { UiError, isCancelled } from '../core/errors';
import { sessionOf } from '../core/app-sessions';
import type { AppSession } from '../core/app-sessions';
import { appPath, canOpen, shownApps, targetApp } from '../core/apps';
import type { AppOrder, AppSummary, AppTarget } from '../core/apps';
import { periodOf } from '../core/days';
import type { DeskChange } from '../core/desk';
import { managePlace, tasksPlace } from '../core/links';
import type { AppPartPlace, ManageSection, TasksPage } from '../core/links';
import { AppDetails } from './AppDetails';
import { OnDesk } from './OnDesk';
import type { ManagePlace } from './OnDesk';
import type { DetailsTarget, PartTarget } from './AppDetails';
import { PartRoute } from './PartRoute';
import { AttachedSurface } from './surface';
import { openErrorText } from './app-actions';
import type { AppActions, BesideControl } from './app-actions';
import type { AppThemes } from './app-themes-state';
import type { AppsState } from './apps-state';
import type { Ctx } from './context';
import type { Screens } from './screens';
import { titleSearch } from './Search';
import { errorText } from './context';
import { DeskModeContext } from './desk-mode';
import { Empty } from './desk/kit';
import { AllApps } from './desk/AllApps';
import { createRead } from './read';

/** The dot on an App's icon while it runs, by tone. */
const DOT: Record<Tone, string> = {
  neutral: 'bg-neutral-strong',
  accent: 'bg-primary',
  info: 'bg-info',
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-danger',
};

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

/** What there is to show of an App, as `<kind>:<what it is about>`: the App
 * itself (`embedded`), or why it does not show here. */
export function viewOf(state: AppsState, app: AppSummary): string {
  const { hostApps, sessions, ended, unattached } = state;
  const now = sessionOf(sessions(), app.id);
  if (now === null && app.status === 'archived') return 'archived';
  if (!app.live) return `undeployed:${app.status}`;
  if (now === null && app.pageless) return `pageless:${app.pageless}`;
  if (!hostApps) return 'no-runtime';
  if (now === null) return `closed:${ended()[app.id] ?? ''}`;
  if (now.kind !== 'running') return now.kind;
  if (now.presentation === 'external' || !hostApps.attach)
    return `external:${now.sessionId}`;
  return unattached().has(now.sessionId)
    ? `unattached:${now.sessionId}`
    : `embedded:${now.sessionId}`;
}

/** Why an App has no page to show on the desk, and the way to its settings. */
function Unopened(props: {
  icon: IconData;
  title: string;
  text: string;
  manage: () => void;
}) {
  return (
    <Empty
      icon={props.icon}
      title={props.title}
      text={props.text}
      actions={
        <Button
          icon={IconSettings}
          label={t('web.deployment.manageApp')}
          onPress={props.manage}
        />
      }
    />
  );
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
  /** Shown next to a screen, which goes on naming the window. */
  beside?: boolean;
  centered?: boolean;
  /** The App's own theme, which all of this is drawn in, its ground too. */
  theme?: () => string | null;
}) {
  const windows = DeskModeContext();
  const { app } = props;
  const { state, open, close, showAgain, inBrowser, about } = props.actions;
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
        return windows() && rest !== 'building' && rest !== 'failed' ? (
          <Unopened
            icon={IconRocket}
            title={t('web.appDetail.notDeployed.title')}
            text={t('web.appDetail.notDeployed.body')}
            manage={() => about(untracked(app), 'manage')}
          />
        ) : (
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
      case 'archived':
        return (
          <EmptyState
            icon={IconArchive}
            title={t('apps.archivedTitle', { name: name() })}
            description={t('apps.archivedDescription')}
            action={{
              label: t('apps.details'),
              onPress: () => about(untracked(app), 'manage'),
            }}
          />
        );
      case 'pageless': {
        const details = {
          label: t('apps.details'),
          onPress: () => about(untracked(app), 'manage'),
        };
        if (windows())
          return (
            <Unopened
              icon={IconServerBolt}
              title={t('web.appDetail.backendOnly.title')}
              text={t('web.appDetail.backendOnly.body')}
              manage={() => about(untracked(app), 'manage')}
            />
          );
        return rest === 'tasks' ? (
          <EmptyState
            icon={IconListCheck}
            title={t('apps.pagelessTitle', { name: name() })}
            description={t('apps.tasksDescription')}
            action={{
              label: t('apps.openTasks'),
              onPress: () => about(untracked(app), 'tasks'),
            }}
            secondaryAction={details}
          />
        ) : (
          <EmptyState
            icon={rest === 'widgets' ? IconLayoutGrid : IconBolt}
            title={t('apps.pagelessTitle', { name: name() })}
            description={
              rest === 'widgets'
                ? t('apps.widgetsDescription')
                : t('apps.backendDescription')
            }
            action={details}
          />
        );
      }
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
              attach={(sessionId, viewId) =>
                hostApps.attach?.(sessionId, viewId, props.beside) ??
                Promise.resolve(false)
              }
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
  /** In a window of its own, whose title bar closes it. */
  framed?: boolean;
  /** The page's bar closes it. */
  bare?: boolean;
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
      bare={props.framed || props.bare}
      centered={props.framed}
      theme={() => props.themes.of(props.app().id)}
    />
  );
}

type Route =
  | { name: 'apps' }
  | { name: 'executions' }
  | ({ name: 'app' } & DetailsTarget & ManagePlace)
  | ({ name: 'appPart' } & PartTarget)
  | ({ name: 'tasks'; page: TasksPage } & DetailsTarget);

const targetOf = ({ appId, slug }: DetailsTarget): DetailsTarget => ({
  appId,
  slug,
});

export function Apps(props: {
  ctx: Ctx;
  AppMarkdown: Screens['AppMarkdown'];
  AppPart: Screens['AppPart'];
  /** All of an App's details in a window on a desk. */
  ManageApp: Screens['ManageApp'];
  /** The Apps' state and what the screen does with them, shared with the
   * App beside the sections; made when Apps first shows. */
  apps: () => { state: AppsState; actions: AppActions };
  beside: BesideControl;
  /** The pages about an App's tasks. */
  Tasks: Screens['Tasks'];
  Executions: Screens['Executions'];
  /** The App the list shows, by id, which the title bar of its window on a
   * desk names. */
  selected: Signal<string | null>;
  /** Whether nothing lies over the list, or the App in its place. */
  onRoot?: (root: boolean) => void;
  /** Whether an App itself, not a page about it, is what the section shows. */
  onAppShown?: (shown: boolean) => void;
  /** The page the App that shows was opened from, unless that is the list. */
  origin: () => DetailOrigin | null;
  /** The same of the pages over the list. */
  pagesOrigin: () => DetailOrigin | null;
  /** The user picked an App in the list or on a page of Apps, or left the one
   * that shows, or asked for the list. */
  onPicked: () => void;
  /** An App another screen asked to open, newest first; `at` tells one
   * request from the next, and orders it with `details`. */
  request?: () => (AppTarget & { at: number }) | null;
  /** Apps looks for the App asked for from now on. */
  onRequest?: () => void;
  /** An App's details to show, and the page of a part over them, or a page
   * about its tasks, from a link (its id or slug, as `GetApp` takes either),
   * or the runs of all Apps (`executions`): kept until Apps takes it; `at` as
   * `request`'s. */
  details?: () => {
    appId: string | null;
    place?: AppPartPlace;
    section?: ManageSection;
    tasks?: TasksPage;
    executions?: true;
    at: number;
  } | null;
  onDetails?: () => void;
  /** Starts a chat with the Agent, which builds Apps: about the App
   * `appId`, or for a new one. */
  askAgent: (appId?: string) => void;
  /** Calls the listener when something of the Desk changed elsewhere, its
   * pins too; answers how to stop. */
  onChanged: (listener: (what: DeskChange) => void) => () => void;
}) {
  const shared = props.apps();
  const desk = DeskModeContext();
  const nav = createNavStack<Route>([{ name: 'apps' }]);
  /** The list shows an App, under an App's details perhaps. */
  const appShown = signal(false);
  effect(() => props.onAppShown?.(appShown() && nav.routes().length === 1));
  cleanup(() => props.onAppShown?.(false));
  effect(() => props.onRoot?.(nav.routes().length === 1));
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
  /** Shows an App's details over what is there, or a page about its tasks. */
  const show = (app: DetailsTarget, page?: TasksPage) =>
    nav.push(page ? { name: 'tasks', page, ...app } : { name: 'app', ...app });
  const executions = () => nav.push({ name: 'executions' });
  /** When the newest App request was made (its `at`, ordered with the
   * links'). */
  let requestedAt = 0;
  effect(() => {
    const request = props.request?.();
    if (!request) return;
    untracked(() => {
      requestedAt = request.at;
      under.set(null);
      ask(request);
      props.onRequest?.();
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
      under.set(null);
      replaced.set([]);
      nav.popToRoot();
      if (request.appId !== null) {
        const app = { appId: request.appId, slug: request.appId };
        if (!request.tasks && untracked(desk))
          nav.push({
            name: 'app',
            ...app,
            section: request.place?.part ?? request.section,
            item: request.place?.item,
          });
        else show(app, request.tasks);
        if (request.place && !untracked(desk)) {
          const { part, item } = request.place;
          if (item !== undefined) nav.push({ name: 'appPart', ...app, part });
          nav.push({ name: 'appPart', ...app, ...request.place });
        }
      } else if (request.executions) executions();
      else home.set(request.at);
      props.onDetails?.();
    });
  });
  /** The pages about an App that one was opened from, on a phone: Back leads
   * to them, over the list again. */
  const under = signal<{ title: string; pages: Route[] } | null>(null);
  /** Pages put back: they show at once. */
  const putBack = new WeakSet<Route>();
  /** The pages an App takes the place of: they go at once. */
  const replaced = signal<readonly Route[]>([]);
  /** An App's details once more, under the App opened from them: what a swipe
   * back uncovers until the page itself is there again. */
  const pageBehind = (route: Route | undefined) =>
    route?.name === 'app' ? (
      <PageNavContext.Provider
        value={{ canGoBack: () => true, back: () => undefined }}
      >
        {details(route)}
      </PageNavContext.Provider>
    ) : null;
  const origin = (): DetailOrigin | null => {
    const from = under();
    return from
      ? {
          title: from.title,
          page: () => pageBehind(from.pages.at(-1)),
          back: () => {
            under.set(null);
            replaced.set([]);
            for (const route of from.pages) putBack.add(route);
            nav.setRoutes([
              ...untracked(nav.routes).slice(0, 1),
              ...from.pages,
            ]);
          },
        }
      : props.origin();
  };
  const onPicked = () => {
    under.set(null);
    props.onPicked();
  };
  const open = (app: AppSummary) => {
    const pages = deskPhone ? untracked(nav.routes).slice(1) : [];
    onPicked();
    const target = { appId: app.id, slug: app.slug, route: '' };
    if (pages.length === 0) return ask(target);
    const from = { title: app.name, pages };
    under.set(from);
    replaced.set(pages);
    // Once the pages know that they do not slide, unless a link or another
    // App came in between.
    setTimeout(() => {
      if (untracked(under) === from) ask(target);
    }, 0);
  };
  const details = (route: Extract<Route, { name: 'app' }>) => (
    <AppDetails
      ctx={props.ctx}
      appId={route.appId}
      slug={route.slug}
      onPart={(target) => nav.push({ name: 'appPart', ...target })}
      onGone={() => nav.remove(route)}
      onChanged={props.onChanged}
      onOpen={open}
      onTasks={() => show(targetOf(route), { name: 'tasks' })}
    />
  );
  const manage = (app: DetailsTarget & ManagePlace, leave: () => void) => {
    // Here too, not in the page alone: its file may still be on its way.
    props.ctx.showsAt(() => managePlace(app.appId, app.slug, app.section));
    return (
      <props.ManageApp
        ctx={props.ctx}
        Markdown={props.AppMarkdown}
        {...app}
        onOpen={open}
        onApp={(other) => show(other)}
        onGone={leave}
        onChanged={props.onChanged}
        onTasks={(task) =>
          show(
            targetOf(app),
            task === undefined ? { name: 'tasks' } : { name: 'task', task },
          )
        }
      />
    );
  };
  const part = (target: PartTarget) => (
    <PartRoute
      ctx={props.ctx}
      AppPart={props.AppPart}
      Markdown={props.AppMarkdown}
      target={target}
      onChanged={props.onChanged}
      onPart={(next) => nav.push({ name: 'appPart', ...next })}
      onApp={(app) => show(app)}
    />
  );
  const tasks = (app: DetailsTarget, page: TasksPage) => {
    // Here too, not in the page alone: its file may still be on its way, and
    // the address would name the list meanwhile.
    props.ctx.showsAt(() => tasksPlace(app.appId, app.slug, page));
    return (
      <props.Tasks
        ctx={props.ctx}
        app={app}
        page={page}
        open={(next) => show(app, next)}
        details={() => show(app)}
        askAgent={props.askAgent}
      />
    );
  };
  const allRuns = () => {
    // As for the tasks.
    props.ctx.showsAt(() => '/executions');
    return (
      <props.Executions
        ctx={props.ctx}
        open={show}
        browseApps={() => {
          onPicked();
          nav.popToRoot();
          home.set(untracked(home) + 1);
        }}
      />
    );
  };
  return (
    <StackOriginContext.Provider value={props.pagesOrigin}>
      <StillPagesContext.Provider
        value={{
          enters: (route) => putBack.has(route as Route),
          leaves: (route) => replaced().some((page) => page === route),
        }}
      >
        <NavStack stack={nav}>
          {(route) =>
            route.name === 'executions' ? (
              allRuns()
            ) : route.name === 'app' ? (
              <OnDesk
                desk={() => manage(route, () => nav.remove(route))}
                else={() => details(route)}
              />
            ) : route.name === 'appPart' ? (
              <OnDesk
                desk={() =>
                  manage({ ...route, section: route.part }, () =>
                    nav.remove(route),
                  )
                }
                else={() => part(route)}
              />
            ) : route.name === 'tasks' ? (
              tasks(targetOf(route), route.page)
            ) : (
              <DetailOriginContext.Provider value={origin}>
                <AppList
                  ctx={props.ctx}
                  state={shared.state}
                  actions={shared.actions}
                  beside={props.beside}
                  selected={props.selected}
                  request={wanted}
                  home={home}
                  onAppShown={(shown) => appShown.set(shown)}
                  onPicked={onPicked}
                  details={show}
                  executions={executions}
                  askAgent={props.askAgent}
                  onChanged={props.onChanged}
                />
              </DetailOriginContext.Provider>
            )
          }
        </NavStack>
      </StillPagesContext.Provider>
    </StackOriginContext.Provider>
  );
}

function AppList(props: {
  ctx: Ctx;
  state: AppsState;
  actions: AppActions;
  beside: BesideControl;
  selected: Signal<string | null>;
  request: () => (AppTarget & { at: number }) | null;
  /** Changes when a link asks for the list: the selected App is shown no
   * more (its session keeps running). */
  home: () => number;
  onAppShown: (shown: boolean) => void;
  onPicked: () => void;
  /** Shows the App's details, or a page about its tasks. */
  details: (app: DetailsTarget, page?: TasksPage) => void;
  /** Shows the runs of all Apps. */
  executions: () => void;
  askAgent: (appId?: string) => void;
  onChanged: (listener: (what: DeskChange) => void) => () => void;
}) {
  const { state, actions, beside, selected } = props;
  const { apps, departed, loading, loadFailed, sessions, icons, refresh } =
    state;
  const query = signal('');
  const order = signal<AppOrder>('name');
  const pins = createRead(props.ctx, (stop) =>
    props.ctx.instance.listPins(stop),
  );
  cleanup(
    props.onChanged((what) => {
      if (what === 'pins' || what === 'all') void pins.follow();
    }),
  );
  /** Pins the App, or removes every pin it has. */
  const pin = (app: AppSummary, on: boolean) => {
    const { instance } = props.ctx;
    const done = on
      ? instance.pinApp(app.id, { again: false })
      : instance.unpinApp(app.id);
    done
      .then(
        () => Toast.success(on ? t('apps.pinDone') : t('apps.unpinDone')),
        (error) => {
          if (!isCancelled(error))
            Toast.error(
              on ? t('desk.pins.pinFailed') : t('desk.pins.unpinFailed'),
              errorText(error),
            );
        },
      )
      .finally(() => void pins.follow());
  };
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
    props.onPicked();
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
    if (!app) return false;
    const known = sessionOf(untracked(sessions), app.id) !== null;
    if (!known && !canOpen(app) && !read) return false;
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
    const { home } = wanted;
    const route = wanted.resume && now?.kind === 'running' ? '' : wanted.route;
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
      // No App came of it: nothing leads back to where it was asked for.
      if (failure === null && before === null) props.onPicked();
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

  /** What else the menu of an App in use offers. */
  const more = (app: AppSummary): MenuEntry[] => {
    const has = pins.value()?.filter((one) => one.appId === app.id).length ?? 0;
    return [
      {
        label:
          has === 0
            ? t('apps.pin')
            : has === 1
              ? t('apps.unpin')
              : t('apps.unpinAll', { count: has }),
        icon: IconPin,
        // Which of them it is comes with the pins.
        disabled: pins.value() === null,
        onSelect: () => pin(app, has === 0),
      },
      {
        label: t('apps.askAgent'),
        icon: IconSparkles,
        onSelect: () => props.askAgent(app.id),
      },
    ];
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
          disabled: !session && !canOpen(app),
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
                disabled:
                  (!session && !canOpen(app)) || beside.appId() === app.id,
                onSelect: () => openBeside(app),
              },
            ]
          : []),
        {
          label: t('apps.openInBrowser'),
          icon: IconExternalLink,
          disabled: !app.live || app.status === 'archived',
          onSelect: () => actions.inBrowser(app),
        },
        {
          label: t('apps.details'),
          icon: IconInfoCircle,
          onSelect: () => props.details({ appId: app.id, slug: app.slug }),
        },
        ...(app.hasTasks
          ? [
              {
                label: t('appDetails.tasks'),
                icon: IconListCheck,
                onSelect: () =>
                  props.details(
                    { appId: app.id, slug: app.slug },
                    { name: 'tasks' },
                  ),
              },
            ]
          : []),
        ...(app.status === 'archived' ? [] : more(app)),
        ...(running || opening
          ? [
              'separator' as const,
              ...(running
                ? [
                    {
                      label: t('apps.reload'),
                      icon: IconRefresh,
                      onSelect: () => {
                        if (
                          untracked(beside.appId) !== app.id &&
                          untracked(selected) !== app.id
                        ) {
                          selected.set(app.id);
                          props.onPicked();
                        }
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
    shownApps(apps(), {
      query: query(),
      locale: locale(),
      held: state.held(),
      gone: departed(),
      order: order(),
      archived: true,
    });
  const heading = (app: AppSummary) => {
    if (app.status === 'archived') return t('apps.archived');
    if (order() === 'name') return '';
    switch (periodOf(new Date(app.updatedAt), new Date())) {
      case 'today':
        return t('apps.period.today');
      case 'week':
        return t('apps.period.week');
      case 'month':
        return t('apps.period.month');
      default:
        return t('apps.period.earlier');
    }
  };
  const selectedApp = () => shown().find((one) => one.id === selected());
  const cameFrom = DetailOriginContext();
  /** Where the App shown was opened from, or the one still looked for: once
   * none is found the list is what shows, and it was opened from nowhere. */
  const origin = () => {
    const at = props.request()?.at ?? 0;
    const awaited = at > handled() || (at > settled() && looking());
    return awaited || selectedApp() ? cameFrom() : null;
  };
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

  /** An open App's, in the bar of its page on a phone. */
  const itemActions = (id: string) => {
    // One that left the list runs on until it is closed.
    const app = [...apps(), ...departed()].find((one) => one.id === id);
    if (!app || !viewOf(state, app).startsWith('embedded:')) return undefined;
    return (
      <>
        <IconButton
          icon={IconRefresh}
          label={t('apps.reload')}
          onPress={() => void actions.reload(app)}
        />
        <IconButton
          icon={IconX}
          label={t('apps.close')}
          onPress={() => void actions.close(app)}
        />
      </>
    );
  };

  const { appThemes } = props.ctx;
  const findButton = titleSearch();
  const tools = () => (
    <Row gap="xs">
      {findButton()}
      {deskPhone ? phoneTools() : wideTools()}
      <IconButton
        icon={IconPlus}
        label={t('apps.newApp')}
        onPress={() => props.askAgent()}
      />
    </Row>
  );
  const wideTools = () => (
    <>
      <IconButton
        icon={IconRefresh}
        label={t('apps.refresh')}
        onPress={() => void refresh()}
      />
      <Menu
        label={t('apps.order')}
        icon={IconSortDescending}
        items={[
          {
            label: t('apps.byName'),
            checked: order() === 'name',
            onSelect: () => order.set('name'),
          },
          {
            label: t('apps.byRecent'),
            checked: order() === 'recent',
            onSelect: () => order.set('recent'),
          },
        ]}
      />
      <IconButton
        icon={IconActivity}
        label={t('executions.title')}
        onPress={props.executions}
      />
    </>
  );
  /** On a phone the order is a pair of tabs over the grid, and the list is
   * pulled to refresh it: the rest is in a menu. */
  const phoneTools = () => (
    <Menu
      label={t('apps.more')}
      icon={IconDots}
      items={[
        {
          label: t('apps.refresh'),
          icon: IconRefresh,
          onSelect: () => void refresh(),
        },
        {
          label: t('executions.title'),
          icon: IconActivity,
          onSelect: props.executions,
        },
      ]}
    />
  );
  const notice = () =>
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
      : undefined;
  const empty = (): EmptyStateProps =>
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
            action: {
              label: t('apps.newApp'),
              onPress: () => props.askAgent(),
            },
          };

  const picture = (app: AppSummary) => ({
    name: app.name,
    src: (app.iconPath && icons()[app.iconPath]) || undefined,
    colorKey: app.id,
  });
  /** All Apps as icons: a window's list. */
  const grid = () => (
    <AllApps
      apps={apps}
      query={query}
      order={order}
      pinned={(app) =>
        pins.value()?.some((one) => one.appId === app.id) ?? false
      }
      pinsRead={() => pins.value() !== null}
      picture={picture}
      loading={loading}
      failed={loadFailed}
      retry={() => void refresh()}
      open={(app) => select(app.id)}
      manage={(app) => props.details({ appId: app.id, slug: app.slug })}
      pin={pin}
      askAgent={props.askAgent}
    />
  );
  /** An icon has no line for what the server does: its menu says it first. */
  const tileMenu = (
    app: AppSummary,
    session: AppSession | null,
  ): readonly MenuEntry[] => {
    const menu = rowActions(app, session).menu ?? [];
    const server = serverText(session);
    return server === undefined ? menu : [{ heading: server }, ...menu];
  };
  const tile = (app: () => AppSummary) => {
    const session = () => sessionOf(sessions(), app().id);
    const mark = () => status(session());
    return (
      <View class={app().status === 'archived' ? 'opacity-60' : ''}>
        <StatusTile
          label={app().name}
          status={
            [mark()?.label, serverText(session())].filter(Boolean).join(', ') ||
            undefined
          }
          icon={picture(app())}
          onPress={() => {
            const now = untracked(app);
            // Nothing of it runs yet: what there is to say is in its details.
            if (!now.live && untracked(session) === null)
              props.details({ appId: now.id, slug: now.slug });
            else select(now.id);
          }}
          menu={tileMenu(app(), session())}
        />
        <If when={mark()}>
          {(now) => (
            <View class="pointer-events-none absolute -top-0.5 left-0 right-0 items-center">
              <View class="w-15 items-end">
                <View
                  class={`size-3.5 rounded-full border-2 border-background ${DOT[now().tone ?? 'neutral']}`}
                />
              </View>
            </View>
          )}
        </If>
      </View>
    );
  };
  /** A phone's list: the Apps as icons, by name or the last changed first. */
  const tiles = () => {
    const group = (title: string, apps: () => AppSummary[]) => (
      <If when={apps().length > 0}>
        <Stack gap="md" align="stretch">
          <CountedLabel title={title} count={apps().length} />
          <IconTileGrid>
            <Each of={apps()} key={(app) => app.id}>
              {tile}
            </Each>
          </IconTileGrid>
        </Stack>
      </If>
    );
    const archived = (app: AppSummary) => app.status === 'archived';
    return (
      <Stack gap="xl" align="stretch">
        <Tabs
          label={t('apps.order')}
          fullWidth
          items={[
            { id: 'name', label: t('apps.alphabet') },
            { id: 'recent', label: t('apps.recent') },
          ]}
          value={order()}
          onChange={(id) => order.set(id as AppOrder)}
        />
        {group(t('apps.title'), () => shown().filter((app) => !archived(app)))}
        {group(t('apps.archived'), () => shown().filter(archived))}
      </Stack>
    );
  };
  /** In a window of its own: one App, or all of them. */
  const framed = () => {
    const what = () =>
      selectedApp() ? `app:${selected()}` : pending() ? 'pending' : 'list';
    return (
      <Each of={[what()]}>
        {(key) =>
          untracked(() => {
            if (key() === 'list') return grid();
            if (key() === 'pending')
              return (
                <Page title={t('apps.title')} hideTitle>
                  <Skeleton lines={3} />
                </Page>
              );
            let last = selectedApp() as AppSummary;
            const app = () => (last = selectedApp() ?? last);
            return (
              <Page title={app().name} hideTitle scroll={false} width="full">
                <ListedApp
                  app={app}
                  actions={actions}
                  themes={appThemes}
                  framed
                />
              </Page>
            );
          })
        }
      </Each>
    );
  };
  const windows = DeskModeContext();
  return (
    <If when={!windows()} else={framed()}>
      <DetailThemeContext.Provider
        // With an App beside the sections, no App has the whole window.
        value={(id) => (beside.shown() ? null : appThemes.of(id))}
      >
        <ListBodyContext.Provider
          value={
            deskPhone
              ? {
                  rows: tiles,
                  onRefresh: refresh,
                  itemActions,
                  acrossFold: true,
                }
              : null
          }
        >
          <DetailOriginContext.Provider value={origin}>
            <ListDetailPage
              title={t('apps.title')}
              actions={tools()}
              search={{
                value: query(),
                onChange: (value) => query.set(value),
                label: t('apps.search'),
              }}
              items={shown()}
              getKey={(app) => app.id}
              group={heading}
              loading={loading()}
              notice={notice()}
              selectedKey={selected()}
              onSelect={select}
              empty={empty()}
              renderItem={(app) => {
                const session = sessionOf(sessions(), app.id);
                return {
                  title: app.name,
                  description: serverText(session),
                  avatar: { ...picture(app), shape: 'tile' },
                  status: status(session),
                  badge: stateBadge(app),
                  ...rowActions(app, session),
                };
              }}
              detailTitle={(app) => app.name}
              detailScroll={false}
              renderDetail={(app) => (
                <ListedApp
                  app={app}
                  actions={actions}
                  themes={appThemes}
                  bare={deskPhone}
                />
              )}
            />
          </DetailOriginContext.Provider>
        </ListBodyContext.Provider>
      </DetailThemeContext.Provider>
    </If>
  );
}
