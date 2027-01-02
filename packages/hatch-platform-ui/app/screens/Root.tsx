/**
 * The platform UI: it connects to its host, then shows the signed-in
 * user's instance. Each entry (`main.tsx`, `dev.tsx`) passes its host.
 */
import { t } from 'nsh/i18n';
import {
  AppShell,
  Button,
  Each,
  EmptyState,
  IconAlertTriangle,
  IconExternalLink,
  IconRefresh,
  IconSettings,
  IconApps,
  IconBell,
  IconButton,
  IconDashboard,
  IconHome,
  IconInfoCircle,
  IconLogin,
  IconMessages,
  IconPin,
  IconUser,
  IconX,
  If,
  Page,
  Skeleton,
  Stack,
  Toast,
  setLabels,
  signal,
  IconLayoutGrid,
  IconSparkles,
} from '@hatch/ui';
import type { AppSection, AppShortcuts, LibraryLabels } from '@hatch/ui';
import { Button as BaseButton } from 'nsh/base';
import {
  Text,
  View,
  cleanup,
  computed,
  effect,
  keymap,
  locale,
  localeSettings,
  platform,
  untracked,
  windowSize,
} from 'nsh';
import {
  GroundContext,
  OverPage,
  PaneLayout,
  SectionBeneathContext,
  SectionsListedContext,
  SideStripFrame,
  currentPane,
  defineTheme,
  deskPhone,
  goBack,
  overlayShown,
  showLanguage,
  toggleSidebar,
  windowSides,
} from '@hatch/ui/surfaces';
import type { PaneFold } from '@hatch/ui/surfaces';
import { sessionOf } from '../core/app-sessions';
import { linkNotOpened } from '../core/errors';
import { LANGUAGES } from '../core/account';
import type { Language, MessageMode } from '../core/account';
import { appPath } from '../core/apps';
import type { AppSummary, AppTarget } from '../core/apps';
import { pinTarget } from '../core/desk';
import type { DeskChange } from '../core/desk';
import { Instance } from '../core/instance';
import { linkTarget, managePath, tasksPath } from '../core/links';
import type {
  AppPartPlace,
  ManageSection,
  SettingsPage,
  TasksPage,
} from '../core/links';
import { pagePlace, screenPath, staysHere } from '../core/pages';
import type { HostApi } from '../host/api';
import { browser } from '../host/browser';
import { HostContractError } from '../host/contract';
import type { HostAnnouncement, HostFold, HostSession } from '../host/contract';
import { BelowAnnouncements } from './Announcements';
import { createAddress } from './address';
import { createAppThemes } from './app-themes-state';
import { pageAddress } from './page-address';
import type { ChatRequest } from './Agent';
import { appActions } from './app-actions';
import { followUpdates } from './app-updates';
import type { AppActions, BesideControl } from './app-actions';
import { createApps } from './apps-state';
import type { AppsState } from './apps-state';
import {
  BesideLayout,
  besideSplit,
  deskSplit,
  openingFold,
  surfaceFold,
} from './Beside';
import { createAccount } from './account-state';
import {
  DESK_MIN,
  FOLDED_TO,
  DeskModeContext,
  createReveal,
  windowWidth,
} from './desk-mode';
import type { DeskView } from './desk-mode';
import { DeskGround, WINDOW_BAR_HEIGHT, WindowBar } from './DeskWindow';
import { WindowsContext, createWindows } from './desk/windows';
import type { WindowFace, WindowIcon } from './desk/windows';
import { Dock } from './Dock';
import { MENU_BAR_HEIGHT, MenuBar } from './MenuBar';
import { followThemes } from './theme-state';
import { createLanguage } from './language-state';
import { createLeaving } from './leaving';
import { errorText, isCancelled } from './context';
import type { Ctx } from './context';
import { createNotifications } from './notifications-state';
import { createPages } from './pages-state';
import type { NewChatSeed } from './new-chat-state';
import { createPins } from './pins-state';
import { createRead } from './read';
import { createStart } from './start';
import { ShownOnce } from './once';
import type { Screens } from './screens';
import { WebPage } from './WebPage';
import { createMentionApps } from './mentions-state';
import { Search, SearchButton, SearchContext, createSearch } from './Search';
import { browserPick, createModels, devicePick } from './models-state';

type State =
  | { kind: 'connecting' }
  | { kind: 'incompatible' }
  | { kind: 'failed' }
  | { kind: 'ready'; host: HostApi; session: HostSession };

/** How long requests refused with one token count as one report. */
const REPORT_AGAIN_MS = 10_000;

/** `report`, once for the requests that fail together with one token. A
 * token refused again later is reported again: the host may have kept the
 * session, because the refusal was not the instance's. Without a token
 * nothing tells one session from the next, so every refusal is reported:
 * the page host asks the instance once at a time. */
function reportTogether(report: (token: string | null) => void) {
  let reported: { token: string | null; at: number } | null = null;
  return (token: string | null) => {
    const now = Date.now();
    if (
      token !== null &&
      reported?.token === token &&
      now - reported.at < REPORT_AGAIN_MS
    )
      return;
    reported = { token, at: now };
    report(token);
  };
}

/** The language the host kept of the user, for as long as the instance has
 * not said theirs; `undefined` from a host that keeps none. */
function keptLanguage(host: HostApi): Language | null | undefined {
  const { language } = host.hello;
  if (language === undefined) return undefined;
  return LANGUAGES.find((known) => known === language) ?? null;
}

/** `make()` the first time `get` is called, the same value after; `made`
 * without making it. `made` is not a signal: a computation that reads it
 * does not run again when the value is made, so it must also read a
 * signal that changes only after the value exists. */
function lazily<T>(make: () => T): { get: () => T; made: () => T | null } {
  let value: T | null = null;
  return {
    get: () => {
      value ??= make();
      return value;
    },
    made: () => value,
  };
}
/** While it is not known yet what shows. */
function Opening() {
  return (
    <Page title={t('app.connecting')} hideTitle>
      <Stack gap="md">
        <Skeleton />
        <Skeleton />
        <Skeleton />
      </Stack>
    </Page>
  );
}

/** How often the UI asks whether an Agent Runner is connected, as the Web. */
const RUNNER_READ_MS = 30_000;

/** By the sections, while the Agent cannot run. */
function RunnerWarning(props: { onPress: () => void }) {
  const pane = currentPane();
  const windows = DeskModeContext();
  const folded = computed(() => pane.width() <= FOLDED_TO);
  return windows() && folded() ? (
    <BaseButton
      class="size-9 items-center justify-center rounded-(--radius-sm) hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-ring"
      accessibilityLabel={t('web.nav.runnerOfflineLink')}
      onPress={props.onPress}
    >
      <View class="size-1.75 rounded-full bg-danger" />
    </BaseButton>
  ) : windows() ? (
    <BaseButton
      class="mr-1 h-7.5 flex-row items-center gap-1.75 rounded-full bg-danger-tint px-2.5 hover:bg-danger-tint-hover focus-visible:outline-2 focus-visible:outline-ring"
      accessibilityLabel={t('web.nav.runnerOfflineLink')}
      onPress={props.onPress}
    >
      <View class="size-1.75 rounded-full bg-danger" />
      <Text class="text-caption font-strong text-danger-tint-foreground">
        {t('web.desktop.runnerOffline')}
      </Text>
    </BaseButton>
  ) : pane.width() < 640 ? (
    <IconButton
      icon={IconAlertTriangle}
      label={t('runner.offlineLink')}
      onPress={props.onPress}
    />
  ) : (
    <Button
      kind="danger-tint"
      size="sm"
      icon={IconAlertTriangle}
      label={t('runner.offlineShort')}
      onPress={props.onPress}
    />
  );
}

/** The sections' own pages on the web. */
const SECTION_PATHS: Record<string, string> = {
  desk: '/dashboard',
  agent: '/agent',
  apps: '/apps',
  notifications: '/notifications',
  me: '/settings',
};

/** Whether windows cover the desk, where the React UI keeps it. */
const MAXIMIZED_KEY = 'hatch.desk.windowMaximized';

/** What the back button of an App opened from a section names. */
const SECTION_TITLES: Record<string, () => string> = {
  desk: () => t('desk.title'),
  agent: () => t('agent.title'),
  notifications: () => t('notifications.title'),
  me: () => t('me.title'),
};

function counter() {
  let last = 0;
  return { next: () => (last += 1) };
}

/** The screens for one user on one instance: built again when the host
 * signs in as someone else or to another instance. A new token for the
 * same user (`token()`) keeps them. */
function Signed(props: {
  host: HostApi;
  session: NonNullable<HostSession>;
  token: () => string | null;
  /** The host's `session.expired`, once per token. */
  expired: (token: string | null) => void;
  /** The window's width, and the fold across it. */
  width: () => number;
  fold: () => PaneFold | null;
  announcements: () => readonly HostAnnouncement[];
  openUrl: (url: string) => Promise<void>;
  languages: () => readonly string[];
  /** Shows the UI in a language; `null` follows the device. */
  showIn: (language: Language | null) => void;
  /** The language shown already, when the host kept one. */
  kept: Language | null | undefined;
  screens: Screens;
}) {
  const { host, session } = props;
  const { Agent, Apps, BesideApp, Desk, Me, Notifications } = props.screens;
  const instance = new Instance({
    origin: session.origin,
    token: props.token,
    onUnauthenticated: props.expired,
    wholeUploads: browser !== null,
  });
  // Signed out, or another user or instance: what is still in flight here
  // ends, and nothing more is sent.
  cleanup(() => instance.dispose());
  /** The web page over the sections. */
  const pages = createPages(host, instance);
  cleanup(pages.dispose);
  const address = createAddress();
  /** The page's own address, in a browser. */
  const page = pageAddress(session.origin);
  /** Opens a web address: in an app, one this UI has a page for shows that,
   * and a page of the settings in a browser too. An App's address opens
   * outside: a screen that can run Apps asks for the App itself. */
  const openUrl = (url: string): Promise<void> => {
    if (
      staysHere(url, session.origin) ||
      (!page && pagePlace(url, session.origin) === 'screen')
    ) {
      const path = screenPath(url);
      const kind = linkTarget(path, session.origin)?.kind;
      if (kind && kind !== 'app' && kind !== 'url') {
        openLink(path);
        return Promise.resolve();
      }
    }
    return pages.openUrl(url);
  };
  const messageMode = signal<MessageMode | null>(null);
  instance.onMessageMode = (mode) => messageMode.set(mode);
  const ctx: Ctx = {
    host,
    instance,
    user: session.user,
    openUrl,
    openHere: (path) => goTo(path),
    appChanged(app, gone = false) {
      const made = apps.made();
      if (gone) void made?.actions.close(app);
      void made?.state.refresh();
    },
    onPageLeft: pages.onLeft,
    showsAt: address.showsAt,
    holdsUnsaved: createLeaving(browser).holds,
    token: props.token,
    models: createModels(
      instance,
      browser
        ? browserPick(browser)
        : devicePick(session.origin, session.user.id),
    ),
    messageMode,
    mentionApps: createMentionApps(instance),
    appThemes: createAppThemes({ host, instance, defineTheme }),
  };
  cleanup(ctx.mentionApps.dispose);
  cleanup(ctx.appThemes.dispose);
  void ctx.appThemes.refresh();
  // Answers record where they were given.
  const notifications = createNotifications(
    ctx,
    page ? 'web' : platform.desktop ? 'desktop' : 'mobile',
    () => void apps.made()?.state.refresh(),
  );
  // The user's language on every client; the device's until it is read.
  const language = createLanguage(ctx, props.showIn, props.kept);
  void language.load();
  cleanup(language.dispose);
  // Settings on the web changes the first four, an App's Manage the Apps
  // and their themes.
  cleanup(
    pages.onLeft(() => {
      host.themeChanged?.();
      void ctx.appThemes.refresh();
      void language.load();
      void ctx.models.load().catch(() => undefined);
      void apps.made()?.state.refresh();
    }),
  );
  void notifications.reload();
  void notifications.refreshRead();
  /** What the events say of the Desk's lists, for the Desk once it is made. */
  const deskListeners = new Set<(what: DeskChange) => void>();
  const onDeskChanged = (listener: (what: DeskChange) => void) => {
    deskListeners.add(listener);
    return () => void deskListeners.delete(listener);
  };
  cleanup(
    notifications.follow({
      // Picked on another device, or on a page over the sections: the host
      // draws what lies around it. The desktop app follows it by itself.
      onThemeChanged: () => {
        ctx.appThemes.changed();
        if (!platform.desktop || page) host.themeChanged?.();
      },
      onDeskChanged: (what) => {
        for (const listener of deskListeners) listener(what);
      },
    }),
  );
  cleanup(notifications.dispose);
  /** The pinned Apps, for the sidebar and the Desk. */
  const pins = createPins(instance);
  cleanup(pins.dispose);
  cleanup(onDeskChanged(pins.changed));
  // The Desk, unless the page's address or the user's homepage (`startup`)
  // names something else.
  const section = signal('desk');
  /** Orders every App request and link: a screen that takes two at once
   * (Apps, made after both) knows which came last. */
  const asks = counter();
  /** The App another screen asked to open, for the Apps screen. */
  const request = signal<(AppTarget & { at: number }) | null>(null);
  /** Apps does not look for it yet: it may not be made. */
  const requested = signal(false);
  /** The section the App that shows was opened from, where Back leads: each
   * keeps its page. `null`: the list of Apps, as for an App picked there or
   * one the app started with. In a browser the history leads back. */
  const appFrom = signal<string | null>(null);
  /** The same for the pages over the list: an App's details, its tasks, the
   * runs of all Apps. In a browser too, for their own Back. */
  const pagesFrom = signal<string | null>(null);
  effect(() => {
    // Left by the sections or a link: Back no longer leads past it.
    if (section() === 'apps') return;
    appFrom.set(null);
    pagesFrom.set(null);
  });
  const originOf = (from: string | null) =>
    from === null
      ? null
      : {
          title: SECTION_TITLES[from](),
          back: () => section.set(from),
        };
  const appOrigin = () => originOf(appFrom());
  const pagesOrigin = () => originOf(pagesFrom());
  /** On iPhone it stays drawn under the App, for a swipe back to uncover. */
  const beneath = () =>
    deskPhone && platform.os === 'ios' && section() === 'apps'
      ? (appFrom() ?? pagesFrom())
      : null;
  /** Asks for pages over the list. Over others, Back leads to where those
   * were opened. */
  const openPages = (
    asked: NonNullable<ReturnType<typeof appDetails>>,
    starts: boolean,
  ) => {
    untracked(() => {
      if (section() !== 'apps') pagesFrom.set(starts ? null : section());
    });
    appDetails.set(asked);
    section.set('apps');
  };
  const openApp = (target: AppTarget) => {
    untracked(() => {
      if (page || startup?.waiting()) return;
      if (section() !== 'apps') {
        appFrom.set(section());
        return;
      }
      // Over another App, or one still looked for, Back leads to where that
      // one was opened; over the list or a page about an App, to the list.
      const on = address.shown();
      const app = typeof on === 'object' && on?.of.startsWith('app:');
      if (on !== undefined && !app) appFrom.set(null);
    });
    startup?.end();
    pages.leave();
    pagesFrom.set(null);
    // First: Apps may take the request, and say so, as soon as it is made.
    requested.set(true);
    // A new `at` each time, so the same App asked for again opens again.
    request.set({ ...target, at: asks.next() });
    section.set('apps');
  };
  /** Whether a session is a widget of Home's. */
  const homeWidgets = signal<((sessionId: string) => boolean) | null>(null);
  // An App or a widget asked to open an App (`hatch.nav.open`).
  const unlisten =
    host.apps?.onNavigate((event) => {
      // On a phone Home stays drawn under an App opened from it, so the host
      // takes its widgets for ones the user sees: they lead nowhere then.
      if (
        deskPhone &&
        section() !== 'desk' &&
        untracked(homeWidgets)?.(event.sessionId)
      )
        return;
      openApp({ appId: null, slug: event.slug, route: event.route });
    }) ?? (() => undefined);
  cleanup(unlisten);
  /** The notification of a push the user opened, until the section shows
   * it; `null`: the section's own page, or its delivery log, from a link. */
  const pushOpened = signal<{
    notificationId: string | null;
    log?: true;
  } | null>(null);
  if (host.push)
    cleanup(
      host.push.onOpened((event) => {
        startup?.end();
        pages.leave();
        pushOpened.set(event);
        section.set('notifications');
      }),
    );
  /** What a link asked the Agent, the Desk and Apps to show, until they
   * take it; `at` tells one request from the next. A `null` id asks for the
   * section's own page, with nothing pushed over it. */
  const chatOpening = signal<ChatRequest | null>(null);
  /** The chat the user opened or deleted last in the Agent. */
  const chatTaken = signal<string | null>(null);
  const dashboardOpening = signal<{
    dashboardId: string | null;
    /** The page of all dashboards. */
    list: boolean;
    at: number;
  } | null>(null);
  const appDetails = signal<{
    appId: string | null;
    /** The page of a part of them, over them. */
    place?: AppPartPlace;
    /** Another section of them, where one page has them all. */
    section?: ManageSection;
    /** A page about its tasks, not its details. */
    tasks?: TasksPage;
    /** The runs of all Apps. */
    executions?: true;
    at: number;
  } | null>(null);
  const settingsOpening = signal<{ page: SettingsPage | null } | null>(null);
  /** What the page was opened at in a browser shows. */
  let began = !page;
  /** Shows what `path` names. An App without a route in it shows where it is,
   * unless `home` is meant. */
  const openLink = (path: string, home = false) => {
    const target = linkTarget(path, session.origin);
    const at = asks.next();
    // The page it starts at was opened from none.
    const starts = !began || startup?.waiting() === true;
    // A web page gives way to the screen, or the page, a link names.
    if (target) {
      startup?.end();
      pages.leave();
    }
    switch (target?.kind) {
      case undefined:
        console.warn('platform-ui: a link names no page this UI opens');
        return;
      case 'desk':
        dashboardOpening.set({
          dashboardId: target.dashboardId ?? null,
          list: target.list === true,
          at,
        });
        section.set('desk');
        return;
      case 'apps':
        pagesFrom.set(null);
        appDetails.set({ appId: null, at });
        section.set('apps');
        return;
      case 'app':
        openApp({ appId: null, slug: target.slug, route: target.route, home });
        return;
      case 'appDetails':
        openPages(
          {
            appId: target.slug,
            place: target.place,
            section: target.section,
            at,
          },
          starts,
        );
        return;
      case 'appTasks':
        openPages({ appId: target.slug, tasks: target.page, at }, starts);
        return;
      case 'executions':
        openPages({ appId: null, executions: true, at }, starts);
        return;
      case 'agent':
        chatOpening.set({
          chatId: target.chatId ?? null,
          ...(target.prompt !== undefined || target.appId !== undefined
            ? { create: { prompt: target.prompt, appId: target.appId } }
            : {}),
          at,
        });
        section.set('agent');
        return;
      case 'notifications':
        pushOpened.set({
          notificationId: target.notificationId ?? null,
          log: target.log,
        });
        section.set('notifications');
        return;
      case 'me':
        settingsOpening.set({ page: target.page ?? null });
        section.set('me');
        return;
      case 'url':
        pages.openUrl(target.url).catch((error: unknown) => {
          console.warn(`platform-ui: a link did not open: ${String(error)}`);
        });
        return;
    }
  };
  /** Shows a page of the instance the user picked; Me as it was left. */
  const goTo = (path: string) => {
    if (path !== SECTION_PATHS.me) return openLink(path);
    startup?.end();
    pages.leave();
    section.set('me');
  };
  /** Starts a chat with the Agent, with `seed` in the message. */
  const newChat = (seed: NewChatSeed) => {
    chatOpening.set({ chatId: null, create: seed, at: asks.next() });
    section.set('agent');
  };
  const runner = createRead(ctx, (stop) => instance.runnerStatus(stop), {
    every: () => RUNNER_READ_MS,
  });
  const runnerOffline = () => runner.value()?.state === 'offline';
  const openRunner = () => openLink('/settings/agent-runner');
  /** As the Web does: an App without a page to open is managed. */
  const openFound = (app: AppSummary) => {
    if (app.live && app.hasPage)
      openApp({ appId: app.id, slug: app.slug, route: '' });
    else openLink(managePath(app.slug));
  };
  /** An app starts at the user's homepage; a page at its address. */
  const startup = page
    ? null
    : createStart(instance, (path) => {
        // A page only the web has shows here or not at all: an app that
        // starts does not open the browser.
        const kind = linkTarget(path, session.origin)?.kind;
        if (kind !== 'url' || host.apps?.openPage) openLink(path);
      });
  if (host.links) cleanup(host.links.onOpen((event) => openLink(event.path)));
  /** What the section on screen is still asked to show. What another one is
   * asked for does not count: its file may be long in coming, and the user is
   * elsewhere. */
  const awaited = () => {
    switch (section()) {
      case 'desk':
        return dashboardOpening() !== null;
      case 'agent':
        return chatOpening() !== null;
      case 'apps':
        return requested() || appDetails() !== null;
      case 'notifications':
        return pushOpened() !== null;
      default:
        return settingsOpening() !== null;
    }
  };
  /** The path of the section or of the page in it on screen; `undefined`
   * while something is still asked to show. */
  const shown = () => {
    if (awaited()) return undefined;
    const path = address.shown();
    return path === null ? SECTION_PATHS[section()] : path;
  };
  /** The page of the App the Apps look for; `null` when they look for none. */
  const sought = () => {
    const app = request();
    return app &&
      section() === 'apps' &&
      (requested() || address.shown() === undefined)
      ? appPath(app.slug, app.route)
      : null;
  };
  const search = createSearch(ctx);
  /** The web page of what is on screen. */
  const here = () =>
    untracked(() => {
      if (pages.page() !== null) return pages.address();
      const now = shown() ?? sought() ?? SECTION_PATHS[section()];
      return session.origin + (typeof now === 'string' ? now : now.path);
    });
  if (page) {
    const show = (path: string, within = false) => {
      // A step to Me leads to where Me was, also in a page of its own that
      // left no entry when another section showed. And a page of the settings
      // that is the React UI's when the page loads: an entry this page made
      // for it is Me.
      if (
        path === '/settings' ||
        (path.startsWith('/settings/') &&
          linkTarget(path, session.origin)?.kind === 'url')
      )
        section.set('me');
      // A step within the App that shows leads to where it was: home too.
      else openLink(path, within);
    };
    // Before the sections are made: only the one the address names starts.
    show(page.first);
    began = true;
    page.follow(shown, show);
  }
  /** The section the shell starts on, once that is known. */
  const first = computed(() =>
    startup?.waiting() ? undefined : untracked(section),
  );
  // The Desk reads the pins itself, with all it shows.
  effect(() => {
    if (!startup?.waiting() && section() !== 'desk')
      untracked(() => void pins.start());
  });
  if (host.commands)
    cleanup(
      host.commands.onCommand(({ command }) => {
        switch (command) {
          case 'back':
            goBack();
            return;
          case 'toggleSidebar':
            toggleSidebar();
            return;
          case 'openInBrowser':
            // Not `openUrl`: a page would open in the app.
            host.openUrl(here()).catch((error: unknown) => {
              if (!isCancelled(error))
                Toast.error(t('webPage.browserFailed'), errorText(error));
            });
            return;
        }
      }),
    );
  // The Apps' state, shared with the App beside the sections: made when
  // Apps first shows, as the section's own state was.
  /** The App beside the sections, by id ("Open beside"): one at a time. */
  const besideId = signal<string | null>(null);
  /** The App the Apps section shows, by id: it keeps running when another
   * does, or none. */
  const frontId = signal<string | null>(null);
  /** Whether that state is made, for what follows it from outside Apps. */
  const appsMade = signal(false);
  const apps = lazily((): { state: AppsState; actions: AppActions } => {
    const state = createApps(ctx);
    // Not while whatever made it still computes.
    void Promise.resolve().then(() => appsMade.set(true));
    const actions = appActions(ctx, state, goTo);
    return {
      state,
      actions: {
        ...actions,
        // Closed by the user, from its row or beside: no longer beside.
        // (One the host ended stays, saying why, as in Apps.) One the host
        // could not close runs as before, and comes back beside unless
        // another App went there meanwhile.
        close: (app, byUser) => {
          const wasBeside = untracked(besideId) === app.id;
          if (wasBeside) besideId.set(null);
          return actions.close(app, byUser).then((closed) => {
            if (!closed && wasBeside && untracked(besideId) === null)
              besideId.set(app.id);
            return closed;
          });
        },
      },
    };
  });
  const appsOf = apps.get;
  cleanup(() => apps.made()?.state.dispose());
  // An App the host runs by itself, for its server, is taken over as soon as
  // the host names it, wherever the user is: what it was loaded from is what
  // is live then, and a later version is told from it.
  effect(() => {
    const servers = ctx.host.servers?.running() ?? [];
    if (servers.length > 0 || appsMade())
      untracked(appsOf).state.adopt(servers);
  });
  // `besideId` is set only once the Apps' state is made (`open` makes it
  // first; `close` belongs to it), so while it names an App, `apps.made()`
  // is that state; the computations below read `besideId` and see it.
  const beside: BesideControl = {
    appId: besideId,
    open: (app) => {
      const { state } = appsOf();
      besideId.set(app.id);
      state.open(app);
    },
    clear: () => besideId.set(null),
    room: () =>
      deskMode()
        ? deskSplit(props.width(), 'window') !== null
        : besideSplit(props.width(), props.fold()) !== null,
    shown: () => split() !== null,
  };
  const besideApp = () => {
    const id = besideId();
    const made = apps.made();
    if (id === null || !made) return null;
    const { state } = made;
    return (
      [...state.apps(), ...state.departed()].find((app) => app.id === id) ??
      null
    );
  };
  const split = computed(() =>
    !besideApp()
      ? null
      : deskMode()
        ? deskSplit(props.width(), deskView())
        : besideSplit(props.width(), props.fold()),
  );
  // An App the host shows outside the UI (`presentation: 'external'`) has
  // no view to show beside; one that left the list has nothing to show.
  effect(() => {
    const id = besideId();
    const made = apps.made();
    if (id === null || !made) return;
    const { state } = made;
    const now = sessionOf(state.sessions(), id);
    const external = now?.kind === 'running' && now.presentation === 'external';
    const gone = !state.loading() && besideApp() === null;
    if (external || gone) untracked(() => besideId.set(null));
  });
  const unread = () => notifications.unread();
  /** The pinned Apps in the sidebar, to open from every page. Their order and
   * names are changed on the Desk. */
  const shortcuts = (): AppShortcuts => {
    const list = pins.pins() ?? [];
    const icons = pins.icons();
    return {
      title: t('desk.pins.title'),
      icon: IconPin,
      items: list.map((pin) => {
        const app = pins.apps().find((entry) => entry.id === pin.appId);
        const open = () => openApp(pinTarget(pin, list));
        return {
          id: pin.id,
          label: pin.label,
          icon: {
            name: app?.name ?? pin.label,
            src: (app?.iconPath && icons[app.iconPath]) || undefined,
            colorKey: pin.appId,
          },
          onPress: open,
          menu: [
            { label: t('desk.pins.open'), icon: IconApps, onSelect: open },
            {
              label: t('desk.pins.details'),
              icon: IconInfoCircle,
              onSelect: () =>
                openLink(`/app/${encodeURIComponent(pin.appSlug)}/manage`),
            },
            'separator',
            {
              label: t('desk.pins.unpin'),
              icon: IconX,
              destructive: true,
              onSelect: () => {
                pins.unpin(pin.id).catch((error: unknown) => {
                  Toast.error(t('desk.pins.unpinFailed'), errorText(error));
                });
              },
            },
          ],
        };
      }),
    };
  };
  /** Apps shows an App itself, as it does while another section is open. */
  const appShown = signal(false);
  /** Apps shows its list, or an App in its place, and no page over it. */
  const appsRoot = signal(true);

  // In a browser with a wide window the sections are windows on a desk, as in
  // the React UI, whose choice of a maximized window this one shares.
  /** The Desk itself shows, no page over it. */
  const deskHome = signal(true);
  const deskMode = () => browser !== null && props.width() >= DESK_MIN;
  const maximized = signal(browser?.read(MAXIMIZED_KEY) === 'true');
  const toggleMaximized = () => {
    const next = !untracked(maximized);
    maximized.set(next);
    browser?.write(MAXIMIZED_KEY, String(next));
  };
  const deskView = computed((): DeskView =>
    section() === 'desk' && deskHome()
      ? 'home'
      : maximized()
        ? 'maximized'
        : 'window',
  );
  const account = lazily(() => createAccount(ctx));
  cleanup(() => account.made()?.dispose());
  /** An App the Apps know, also one that left their list while it runs. */
  const knownApp = (id: string | null) => {
    const made = appsMade() ? apps.made() : null;
    if (id === null || !made) return null;
    const { state } = made;
    return (
      [...state.apps(), ...state.departed()].find((app) => app.id === id) ??
      null
    );
  };
  /** The App whose window is in front. */
  const frontApp = computed(() =>
    section() === 'apps' && appsRoot() ? knownApp(frontId()) : null,
  );
  effect(() => {
    const made = appsMade() ? apps.made() : null;
    if (!made) return;
    untracked(() =>
      followUpdates({
        state: made.state,
        shown: (id) =>
          (split() !== null && besideId() === id) ||
          (section() === 'apps' && appsRoot() && frontId() === id),
        // A window has it in its title bar.
        offers: () => !deskMode(),
        serves: (sessionId) =>
          ctx.host.servers
            ?.running()
            .some((server) => server.sessionId === sessionId) ?? false,
        reload: (app, route) => void made.actions.reload(app, route),
      }),
    );
  });
  const goHome = () => openLink(SECTION_PATHS.desk);
  /** Closes the window in front: back to the desk. An App ends. */
  const closeFront = () => {
    const app = untracked(frontApp);
    const closeTo = untracked(front).closeTo;
    if (closeTo) openLink(closeTo.path);
    else goHome();
    if (!app) return;
    frontId.set(null);
    void appsOf().actions.close(app);
  };
  /** Starts an App, or brings it, beside the window in front. */
  const openBeside = (app: AppSummary) => {
    // An App has one view.
    if (untracked(frontId) === app.id) frontId.set(null);
    beside.open(app);
  };
  const iconOf = (app: AppSummary): WindowIcon => ({
    kind: 'app',
    icon: {
      name: app.name,
      src: (app.iconPath && appsOf().state.icons()[app.iconPath]) || undefined,
      colorKey: app.id,
    },
  });
  /** Where the App is. */
  const at = (app: () => AppSummary) => {
    const session = sessionOf(
      untracked(appsOf().state.sessions),
      untracked(app).id,
    );
    return session?.kind === 'running' ? session.route : '';
  };
  /** `app` is read on each press: what it names may have changed. */
  const appTools = (app: () => AppSummary) => {
    const { actions } = appsOf();
    return (
      <>
        <If
          when={actions.state.update(app().id) !== null}
          else={
            <IconButton
              icon={IconRefresh}
              size="sm"
              label={t('apps.reload')}
              onPress={() => void actions.reload(untracked(app))}
            />
          }
        >
          <Button
            kind="tint"
            size="sm"
            icon={IconRefresh}
            label={t('web.appDetail.updateAvailable')}
            onPress={() => void actions.reload(untracked(app), at(app))}
          />
        </If>
        <IconButton
          icon={IconExternalLink}
          size="sm"
          label={t('apps.openInBrowser')}
          onPress={() => actions.inBrowser(untracked(app))}
        />
        <IconButton
          icon={IconSettings}
          size="sm"
          label={t('apps.details')}
          onPress={() => openLink(managePath(untracked(app).slug))}
        />
      </>
    );
  };
  const windows = createWindows();
  const front = (): WindowFace => {
    const app = frontApp();
    return app
      ? { title: app.name, icon: iconOf(app) }
      : (windows.face() ?? {
          // Until the page has loaded.
          title: t('app.name'),
          icon: { kind: 'page', icon: IconApps },
        });
  };
  /** How tall a window that fits its content is; `null`: it fills the stage. */
  const fitted = () =>
    front().fits && deskView() === 'window'
      ? windows.content() + WINDOW_BAR_HEIGHT
      : null;
  // Escape leaves the window in front, as its button does; an App goes on
  // running. What is open over the window, or edited in it, has the key first.
  effect(() => {
    if (!deskMode() || deskView() === 'home') return;
    cleanup(
      keymap.bind(
        'escape',
        () => {
          if (overlayShown()) return;
          if (untracked(frontApp)) goHome();
          else closeFront();
        },
        { when: 'notEditing' },
      ),
    );
  });
  const dockReveal = createReveal();
  const barReveal = createReveal();
  // Made again as the layout changes.
  effect(() => {
    if (!deskMode() || deskView() !== 'maximized') barReveal.reset();
    if (!deskMode()) dockReveal.reset();
  });
  const running = () => {
    const made = appsMade() ? apps.made() : null;
    if (!made) return [];
    const sessions = made.state.sessions();
    return Object.keys(sessions).flatMap((id) => {
      const session = sessionOf(sessions, id);
      const app = knownApp(id);
      return app && session && session.kind !== 'failed'
        ? [{ app, route: session.route }]
        : [];
    });
  };
  /** Puts an App of the Dock beside what shows, where there is room. */
  const besideFromDock = (id: string) => {
    if (
      deskView() === 'home' ||
      !beside.room() ||
      frontApp()?.id === id ||
      (besideId() === id && beside.shown())
    )
      return null;
    const app = knownApp(id) ?? pins.apps().find((one) => one.id === id);
    return app ? () => openBeside(app) : null;
  };
  const menuBar = () => (
    <MenuBar
      ctx={ctx}
      account={account.get()}
      goHome={goHome}
      places={[
        {
          id: 'desk',
          label: t('desk.title'),
          current: deskView() === 'home',
          open: goHome,
        },
        {
          id: 'agent',
          label: t('agent.title'),
          current: section() === 'agent',
          open: () => section.set('agent'),
        },
        {
          id: 'apps',
          label: t('web.nav.allApps'),
          current: section() === 'apps' && appsRoot() && frontApp() === null,
          open: () => openLink(SECTION_PATHS.apps),
        },
      ]}
      unread={unread}
      openNotifications={() => section.set('notifications')}
      inNotifications={section() === 'notifications'}
      openDashboards={() => openLink('/dashboards')}
      openSettings={() => section.set('me')}
      onMenu={barReveal.hold}
    >
      <If when={runnerOffline()}>
        <RunnerWarning onPress={openRunner} />
      </If>
      <SearchButton search={search} />
    </MenuBar>
  );
  /** Whether the Dock has names. Here, not in the Dock: that one goes as the
   * window gets narrow, and its reads with it. */
  const dockNames = browser
    ? createRead(ctx, (stop) => instance.themeSettings(stop))
    : null;
  if (dockNames) followThemes(ctx, dockNames);
  const desk = {
    on: deskMode,
    view: deskView,
    front: () => windowWidth(props.width(), deskView(), front().maxWidth),
    height: fitted,
    ground: () => <DeskGround />,
    menuBar: () => (
      <Each of={[deskView() === 'maximized' && platform.desktop]}>
        {(hides) =>
          untracked(hides) ? (
            <View
              class="absolute inset-x-0 top-0"
              style={{ pointerEvents: 'box-none' }}
            >
              <View
                testID="menu-edge"
                class="absolute inset-x-0 top-0 h-1.5"
                onMouseEnter={barReveal.onMouseEnter}
                onMouseLeave={barReveal.onMouseLeave}
              />
              <View
                class={`bg-background transition-all duration-300 ease-out ${barReveal.shown() ? '' : '-translate-y-full opacity-0'}`}
                style={{
                  height: MENU_BAR_HEIGHT,
                  pointerEvents: barReveal.shown() ? 'auto' : 'none',
                }}
                onMouseEnter={barReveal.onMouseEnter}
                onMouseLeave={barReveal.onMouseLeave}
                onFocusIn={barReveal.onFocusIn}
                onFocusOut={barReveal.onFocusOut}
              >
                {untracked(menuBar)}
              </View>
            </View>
          ) : (
            untracked(menuBar)
          )
        }
      </Each>
    ),
    titleBar: () => (
      <WindowBar
        title={front().title}
        icon={front().icon}
        badge={
          <Each of={front().badge ? [front().badge] : []}>
            {(badge) => untracked(() => badge()?.())}
          </Each>
        }
        tools={
          <>
            <Each of={frontApp() ? [frontApp() as AppSummary] : []} key="index">
              {(app) => appTools(app)}
            </Each>
            <Each of={front().tools ? [front().tools] : []}>
              {(tools) => untracked(() => tools()?.())}
            </Each>
          </>
        }
        onMinimise={frontApp() ? goHome : undefined}
        maximized={maximized()}
        onMaximize={toggleMaximized}
        onClose={closeFront}
        closeLabel={t('web.window.closeBackTo', {
          target: front().closeTo?.label ?? t('web.window.desk'),
        })}
      />
    ),
    dock: () => (
      <Dock
        pins={pins}
        running={running}
        icons={() => (appsMade() ? (apps.made()?.state.icons() ?? {}) : {})}
        named={() => dockNames?.value()?.dockLabels === true}
        openApp={openApp}
        beside={besideFromDock}
        quit={(app) => {
          if (untracked(frontApp)?.id === app.id) closeFront();
          else {
            if (untracked(frontId) === app.id) frontId.set(null);
            void appsOf().actions.close(app);
          }
        }}
        manage={(slug) => openLink(managePath(slug))}
        allApps={() => openLink(SECTION_PATHS.apps)}
        allAppsShown={() =>
          section() === 'apps' && appsRoot() && frontApp() === null
        }
        newApp={() => newChat({})}
        reveal={dockReveal}
      />
    ),
  };
  // A tab bar on phones, a sidebar on wide panes, as each platform has it;
  // an App beside them where the window has room.
  return (
    <DeskModeContext.Provider value={deskMode}>
      <WindowsContext.Provider value={windows}>
        <SectionsListedContext.Provider value={deskMode}>
          <BesideLayout
            desk={desk}
            width={props.width}
            fold={props.fold}
            split={split}
            waits={() =>
              deskMode() && deskView() === 'home' && besideApp() !== null
            }
            column={() => (
              <BesideApp
                app={besideApp}
                actions={appsOf().actions}
                themes={ctx.appThemes}
                hide={beside.clear}
                icon={iconOf}
                tools={appTools}
              />
            )}
          >
            <BelowAnnouncements
              announcements={props.announcements}
              Texts={props.screens.AnnouncementTexts}
              openUrl={props.openUrl}
              languages={props.languages}
              appShown={() => section() === 'apps' && appShown()}
              beside={() => split() !== null}
            >
              <OverPage
                open={() => pages.page() !== null}
                onBack={pages.leave}
                page={() => <WebPage apps={host.apps} state={pages} />}
              >
                <SearchContext.Provider value={search}>
                  <If when={startup?.waiting() ?? false}>
                    <Opening />
                  </If>
                  <If when={!startup?.waiting()}>
                    <SectionBeneathContext.Provider value={beneath}>
                      <AppShell
                        title={t('app.name')}
                        value={section()}
                        defaultValue={first()}
                        onChange={(id) => section.set(id)}
                        actions={
                          <>
                            <SearchButton search={search} />
                            <If when={runnerOffline()}>
                              <RunnerWarning onPress={openRunner} />
                            </If>
                          </>
                        }
                        shortcuts={shortcuts()}
                        sections={inOrder([
                          {
                            id: 'desk',
                            label: deskPhone ? t('desk.home') : t('desk.title'),
                            icon: deskPhone ? IconHome : IconDashboard,
                            content: () => (
                              <GroundContext.Provider value={deskMode}>
                                <Desk
                                  onHome={(home) => deskHome.set(home)}
                                  onWidgets={(holds) => homeWidgets.set(holds)}
                                  beneath={() =>
                                    deskPhone && appFrom() === 'desk'
                                  }
                                  ctx={ctx}
                                  AppMarkdown={props.screens.AppMarkdown}
                                  AppPart={props.screens.AppPart}
                                  ManageApp={props.screens.ManageApp}
                                  pins={pins}
                                  openApp={openApp}
                                  askAgent={(prompt) => newChat({ prompt })}
                                  QuickChat={props.screens.QuickChat}
                                  openChat={(id) =>
                                    openLink(
                                      id === null
                                        ? SECTION_PATHS.agent
                                        : `/agent/${encodeURIComponent(id)}`,
                                    )
                                  }
                                  takenChat={chatTaken}
                                  browseApps={() =>
                                    openLink(SECTION_PATHS.apps)
                                  }
                                  openTasks={(app, page = { name: 'tasks' }) =>
                                    openLink(tasksPath(app, page))
                                  }
                                  openExecutions={() => openLink('/executions')}
                                  opening={dashboardOpening}
                                  onOpening={() => dashboardOpening.set(null)}
                                  onChanged={onDeskChanged}
                                />
                              </GroundContext.Provider>
                            ),
                          },
                          {
                            id: 'agent',
                            label: t('agent.title'),
                            icon: deskPhone ? IconSparkles : IconMessages,
                            content: () => (
                              <Agent
                                ctx={ctx}
                                Chat={props.screens.Chat}
                                NewChat={props.screens.NewChat}
                                openApp={openApp}
                                runnerOffline={runnerOffline}
                                openRunner={openRunner}
                                opening={chatOpening}
                                onOpening={() => chatOpening.set(null)}
                                onTaken={(id) => chatTaken.set(id)}
                              />
                            ),
                          },
                          {
                            id: 'apps',
                            label: t('apps.title'),
                            icon: deskPhone ? IconLayoutGrid : IconApps,
                            content: () => (
                              <Apps
                                ctx={ctx}
                                AppMarkdown={props.screens.AppMarkdown}
                                AppPart={props.screens.AppPart}
                                ManageApp={props.screens.ManageApp}
                                apps={appsOf}
                                beside={beside}
                                selected={frontId}
                                onRoot={(root) => appsRoot.set(root)}
                                Tasks={props.screens.Tasks}
                                Executions={props.screens.Executions}
                                onAppShown={(shown) => appShown.set(shown)}
                                origin={appOrigin}
                                pagesOrigin={pagesOrigin}
                                onPicked={() => {
                                  appFrom.set(null);
                                  pagesFrom.set(null);
                                }}
                                request={request}
                                onRequest={() => requested.set(false)}
                                details={appDetails}
                                onDetails={() => appDetails.set(null)}
                                askAgent={(appId) => newChat({ appId })}
                                onChanged={onDeskChanged}
                              />
                            ),
                          },
                          {
                            id: 'notifications',
                            label: t('notifications.title'),
                            icon: IconBell,
                            // The count every device shares; more than 99 shows as 99+.
                            badge:
                              unread() > 99
                                ? '99+'
                                : unread() > 0
                                  ? String(unread())
                                  : undefined,
                            content: () => (
                              <Notifications
                                ctx={ctx}
                                Settings={props.screens.DeliverySettings}
                                state={notifications}
                                openApp={openApp}
                                opening={pushOpened}
                                onOpening={() => pushOpened.set(null)}
                              />
                            ),
                          },
                          {
                            id: 'me',
                            label: t('me.title'),
                            icon: IconUser,
                            content: () => (
                              <Me
                                ctx={ctx}
                                account={account.get()}
                                language={language}
                                screens={props.screens}
                                opening={settingsOpening}
                                onOpening={() => settingsOpening.set(null)}
                                openLink={openLink}
                              />
                            ),
                          },
                        ])}
                      />
                    </SectionBeneathContext.Provider>
                  </If>
                </SearchContext.Provider>
              </OverPage>
            </BelowAnnouncements>
            <ShownOnce ctx={ctx} />
            <Search ctx={ctx} search={search} goTo={goTo} openApp={openFound} />
          </BesideLayout>
        </SectionsListedContext.Provider>
      </WindowsContext.Provider>
    </DeskModeContext.Provider>
  );
}

/** The phone apps' tabs, in their order; the rest go by the web's. */
const PHONE_ORDER = ['desk', 'apps', 'agent', 'notifications', 'me'];

function inOrder(sections: AppSection[]): AppSection[] {
  return deskPhone
    ? PHONE_ORDER.flatMap((id) => sections.filter((one) => one.id === id))
    : sections;
}

export function Root(props: {
  connect: () => Promise<HostApi>;
  screens: Screens;
}) {
  const { ChooseInstance, Instances, Standalone, StandaloneSignIn } =
    props.screens;
  // The library's own words (a page's Back, a sheet's Cancel) in the
  // user's language: every one, so a word the library adds cannot stay in
  // English.
  setLabels(
    () =>
      ({
        back: t('common.back'),
        cancel: t('common.cancel'),
        close: t('common.close'),
        resize: t('common.resize'),
        search: t('common.search'),
        clear: t('common.clear'),
        ok: t('common.ok'),
        discard: t('common.discard'),
        loading: t('common.loading'),
        sections: t('common.sections'),
        showSidebar: t('common.showSidebar'),
        hideSidebar: t('common.hideSidebar'),
        previousMonth: t('common.previousMonth'),
        nextMonth: t('common.nextMonth'),
        time: t('common.time'),
        fieldTime: t('common.fieldTime'),
        showValue: t('common.showValue'),
        hideValue: t('common.hideValue'),
        choose: t('common.choose'),
        pickDate: t('common.pickDate'),
        empty: t('common.empty'),
        required: t('common.required'),
        submitFailed: t('common.submitFailed'),
        restored: t('common.restored'),
        nothingSelected: t('common.nothingSelected'),
        nothingSelectedDescription: t('common.nothingSelectedDescription'),
      }) satisfies Required<LibraryLabels>,
  );
  const state = signal<State>({ kind: 'connecting' });
  /** The folds across the surface, as the host last reported them:
   * kept for the engine's life, since the host reports them once after
   * `hello` and then only when they change. */
  const folds = signal<readonly HostFold[]>([]);
  /** The announcements to show, as the host last sent them: kept for
   * the engine's life, as the folds are. */
  const announcements = signal<readonly HostAnnouncement[]>([]);
  /** The language the signed-in user picked, over the device's. */
  const picked = signal<Language | null>(null);
  const showIn = (language: Language | null) => {
    picked.set(language);
    showLanguage(language);
  };
  const languages = () => {
    const own = picked();
    return [...(own ? [own] : []), ...localeSettings().languages, locale()];
  };
  // The screens lay out between the window's left and right safe area (a
  // phone's camera held sideways, a display's status bar along its side),
  // in a pane of their own: `@hatch/ui`'s layouts and the fold read its
  // points, not the surface's. The top and bottom are each page's to keep
  // clear of, as its bars reach under them.
  // An iPad window's controls are only over its corner: the bar beside them
  // makes room (`corner`), not the whole height.
  const sides = computed(windowSides);
  const width = () =>
    Math.max(0, windowSize().width - sides().left - sides().right);
  const fold = computed(
    () =>
      surfaceFold(folds(), width(), sides().left) ??
      openingFold(windowSize().width, width(), sides()),
  );
  /** Stops the current attempt: its session listener, and its answers. */
  const attempt = { stop: () => undefined as void };
  /**
   * The instance this engine serves: the origin of the first session it
   * sees, for its whole life (`docs/platform-ui-host.md`, "One instance per
   * engine"). A host starts another engine for another instance; a session
   * for one anyway is never used here, and the screens stay signed out.
   */
  const bound = { origin: null as string | null };
  const ready = (host: HostApi, session: HostSession) => {
    if (session && bound.origin !== null && session.origin !== bound.origin) {
      console.warn(
        `platform-ui: ignored a session for ${session.origin}: this engine serves ${bound.origin}`,
      );
      state.set({ kind: 'ready', host, session: null });
      return;
    }
    if (session) bound.origin = session.origin;
    state.set({ kind: 'ready', host, session });
  };
  const connect = () => {
    attempt.stop();
    state.set({ kind: 'connecting' });
    // The folds and the announcements stay: the host reports them only
    // after the engine's first `hello`, and then only their changes.
    let current = true;
    let unlisten = () => undefined as void;
    attempt.stop = () => {
      current = false;
      unlisten();
    };
    // An event while the first look is out is newer than its answer, and
    // than its failure.
    let changed = false;
    props
      .connect()
      .then(async (host) => {
        if (!current) return;
        showIn(keptLanguage(host) ?? null);
        const remove = host.onSessionChanged((session) => {
          if (!current) return;
          changed = true;
          ready(host, session);
        });
        const unfold =
          host.window?.onChanged((event) => {
            if (current) folds.set(event.folds);
          }) ?? (() => undefined);
        const unannounce =
          host.announcements?.onChanged((event) => {
            if (current) announcements.set(event.announcements);
          }) ?? (() => undefined);
        unlisten = () => {
          remove();
          unfold();
          unannounce();
        };
        const session = await host.session();
        if (current && !changed) ready(host, session);
      })
      .catch((error) => {
        if (!current || changed) return;
        console.warn(`platform-ui: the host did not connect: ${String(error)}`);
        attempt.stop();
        state.set({
          kind:
            error instanceof HostContractError && error.code === 'incompatible'
              ? 'incompatible'
              : 'failed',
        });
      });
  };
  connect();
  cleanup(() => attempt.stop());

  /** The session the screens show, by who and where. */
  const signedIn = () => {
    const current = state();
    return current.kind === 'ready' && current.session
      ? { host: current.host, session: current.session }
      : null;
  };
  /** The host, while it has no session for this engine. */
  const signedOut = () => {
    const current = state();
    return current.kind === 'ready' && !signedIn() ? current.host : null;
  };
  /** What opens a link of an announcement, once a host is there. */
  const openUrl = async (url: string) => {
    const current = state();
    // The sheet says so: an announcement stays when the host is lost.
    if (current.kind !== 'ready') throw linkNotOpened();
    await current.host.openUrl(url);
  };
  const identity = () => {
    const current = signedIn();
    return current
      ? `${current.session.origin} ${current.session.user.id}`
      : null;
  };

  return (
    // The sides take the pages' ground on iOS and Android, the only
    // platforms with side insets: the strip reads as the page's margin.
    // There `Page` lays out on `bg-background`; `bg-surface-window` is the
    // desktop and web pages' ground.
    <View
      class="flex-1 self-stretch bg-background"
      style={{ paddingLeft: sides().left, paddingRight: sides().right }}
    >
      <SideStripFrame>
        {/* One `Signed` per user and instance, built once: a function child
          of `If` without a parameter is live content, rebuilt by every
          signal its build reads. */}
        <Each of={identity() === null ? [] : [identity() as string]}>
          {() =>
            untracked(() => {
              const current = signedIn();
              if (!current) return undefined;
              const { host, session } = current;
              const token = () => {
                // A new token for the same user and instance only: once the
                // host switches, this instance never sees another's.
                const now = signedIn()?.session;
                return now &&
                  now.origin === session.origin &&
                  now.user.id === session.user.id
                  ? now.token
                  : session.token;
              };
              const expired = reportTogether((refused) =>
                host.sessionExpired({ origin: session.origin, token: refused }),
              );
              return host.hello.app ? (
                <Standalone
                  host={host}
                  session={session}
                  app={host.hello.app}
                  token={token}
                  expired={expired}
                  showIn={showIn}
                  kept={keptLanguage(host)}
                />
              ) : (
                <Signed
                  host={host}
                  session={session}
                  width={width}
                  fold={fold}
                  announcements={announcements}
                  openUrl={openUrl}
                  languages={languages}
                  showIn={showIn}
                  kept={keptLanguage(host)}
                  screens={props.screens}
                  token={token}
                  expired={expired}
                />
              );
            })
          }
        </Each>
        {/* The other screens, in one frame while no one is signed in. */}
        <If when={identity() === null}>
          <PaneLayout width={width} fold={fold} corner>
            <BelowAnnouncements
              announcements={announcements}
              Texts={props.screens.AnnouncementTexts}
              openUrl={openUrl}
              languages={languages}
            >
              <If when={state().kind === 'connecting'}>
                <Opening />
              </If>
              {/* Signed out: the instance picker where the host started this
          engine for it, else the way to it, else a note. Built once
          per answer, as the signed-in screens are. */}
              <Each of={signedOut() ? ['signed-out'] : []}>
                {() =>
                  untracked(() => {
                    const host = signedOut();
                    if (!host) return undefined;
                    if (host.hello.app && host.instances)
                      return (
                        <StandaloneSignIn
                          host={host}
                          instances={host.instances}
                          app={host.hello.app}
                        />
                      );
                    if (host.instances)
                      return (
                        <Instances host={host} instances={host.instances} />
                      );
                    if (host.chooseInstance)
                      return <ChooseInstance choose={host.chooseInstance} />;
                    return (
                      <Page title={t('app.signedOutTitle')} hideTitle>
                        <EmptyState
                          icon={IconLogin}
                          title={t('app.signedOutTitle')}
                          description={t('app.signedOutDescription')}
                        />
                      </Page>
                    );
                  })
                }
              </Each>
              <If
                when={
                  state().kind === 'incompatible' || state().kind === 'failed'
                }
              >
                <Page title={t('app.hostErrorTitle')} hideTitle>
                  <EmptyState
                    icon={IconAlertTriangle}
                    title={
                      state().kind === 'incompatible'
                        ? t('app.incompatibleTitle')
                        : t('app.hostErrorTitle')
                    }
                    description={
                      state().kind === 'incompatible'
                        ? t('app.incompatibleDescription')
                        : browser
                          ? t('app.hostErrorPageDescription')
                          : t('app.hostErrorDescription')
                    }
                    action={{ label: t('app.retry'), onPress: connect }}
                    secondaryAction={
                      browser
                        ? {
                            label: t('app.openClassic'),
                            onPress: browser.openClassic,
                          }
                        : undefined
                    }
                  />
                </Page>
              </If>
            </BelowAnnouncements>
          </PaneLayout>
        </If>
      </SideStripFrame>
    </View>
  );
}
