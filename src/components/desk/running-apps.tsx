import { useMediaQuery } from '@mantine/hooks';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { isNotFound, useRouter } from '@tanstack/react-router';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { toast } from 'sonner';
import { movedAppHref } from '~components/apps/app-address';
import { AppGlyph } from '~components/apps/app-glyph';
import { canRunApp } from '~components/apps/app-view-policy';
import { AppWindowToolbar } from '~components/apps/app-window-toolbar';
import { useAppDeploymentUpdate } from '~components/apps/use-app-deployment-update';
import { useAppTheme } from '~components/system/use-app-theme';
import { useExternalWindowFocus } from '~hooks/use-external-window-focus';
import { useLatestCommitted } from '~hooks/use-latest-committed';
import { useErrorText, useI18n } from '~i18n';
import { DEFAULT_BACKGROUND_APP_MINUTES } from '~/desk-preferences';
import { appDataStaleQueryOptions, appViewQueryOptions } from '~queries/apps';
import { deskPreferencesQueryOptions } from '~queries/desk-preferences';
import { AppThemeProvider, coverPageWithAppTheme } from '~ui/theme';
import { type AppDetail, getAppDeploymentRevision } from '~server/apps';
import {
  type AppSession,
  useAppSessionStore,
  useAppSessions,
} from './app-sessions';
import {
  AppSurface,
  type AppSurfaceHandle,
  canonicalRoute,
} from './app-surface';
import { DeskWindow, type WindowPlacement } from './window';

/** How long the notice shows before an App whose data changed loads again. */
const RELOAD_NOTICE_MS = 8_000;
/** How long after a failed try the next one comes. */
const RELOAD_RETRY_MS = 15_000;

const readDeploymentRevision = (appId: string) =>
  getAppDeploymentRevision({ data: appId });

/** The still percent-encoded fragment of an href, without '#'. */
function rawFragment(href: string) {
  const index = href.indexOf('#');
  return index < 0 ? '' : href.slice(index + 1);
}

/** Which running App is on screen beside the window in front, if any. */
export function useVisibleBeside(besideShown: boolean) {
  const { sessions, front, beside } = useAppSessions();
  return besideShown &&
    beside !== null &&
    beside !== front &&
    sessions.some((session) => session.slug === beside)
    ? beside
    : null;
}

/**
 * Every running App's window, kept mounted while it waits on the desk so the
 * App keeps its screen and unsaved input. The windows render in the order
 * the Apps were opened, which never changes, so no frame ever moves in the
 * document; where a window shows (in front, beside it, or not at all) is
 * only its placement. A hidden App keeps running, listeners and all, until
 * its background time is up.
 */
export function RunningApps({ besideShown }: { besideShown: boolean }) {
  const store = useAppSessionStore();
  const { sessions, front } = useAppSessions();
  const beside = useVisibleBeside(besideShown);
  const onScreen = sessions
    .filter((session) => session.slug === front || session.slug === beside)
    .map((session) => session.key);
  const onScreenKey = onScreen.join('\n');

  // Re-run for a new session too: one that starts off screen (an App
  // restored beside a narrow window) starts its background time.
  const runningKeys = sessions.map((session) => session.key).join('\n');
  useEffect(() => {
    store.setVisible(onScreenKey ? onScreenKey.split('\n') : []);
  }, [store, onScreenKey, runningKeys]);

  // Stop Apps that waited in the background too long. Re-armed whenever the
  // running Apps, what is on screen or the background time change.
  const { data: preferences } = useQuery({
    ...deskPreferencesQueryOptions,
    enabled: store.backgroundTimeoutMs === undefined,
  });
  const timeoutMs =
    store.backgroundTimeoutMs ??
    (preferences?.backgroundAppMinutes ?? DEFAULT_BACKGROUND_APP_MINUTES) *
      60_000;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      const due = store.stopWaiting(timeoutMs);
      if (due !== null) {
        // Re-check at least every second: timers drift and stall while the
        // computer sleeps, and the clock may jump meanwhile.
        timer = setTimeout(
          check,
          Math.min(Math.max(0, due - store.now()), 1000),
        );
      }
    };
    check();
    return () => clearTimeout(timer);
  }, [store, timeoutMs, sessions, onScreenKey]);

  return sessions.map((session) => (
    <SessionWindow
      key={session.key}
      session={session}
      placement={
        session.slug === front
          ? 'front'
          : session.slug === beside
            ? 'beside'
            : 'hidden'
      }
    />
  ));
}

/**
 * Carries a running App over to the slug a fresh read of its old one found
 * (it was renamed, maybe in another tab): its session, its cached details
 * and, in front, the host URL. Returns the slug it runs under now.
 */
function useFollowRename() {
  const store = useAppSessionStore();
  const queryClient = useQueryClient();
  const router = useRouter();
  return (slug: string, app: AppDetail) => {
    if (app.slug === slug) return slug;
    const front = store.getSnapshot().front === slug;
    queryClient.setQueryData(appViewQueryOptions(app.slug).queryKey, app);
    store.followRename(slug, { appId: app.id, slug: app.slug });
    const moved = front
      ? movedAppHref(router.state.location.href, slug, app.slug)
      : null;
    if (moved !== null) void router.navigate({ href: moved, replace: true });
    return app.slug;
  };
}

function SessionWindow({
  session,
  placement,
}: {
  session: AppSession;
  placement: WindowPlacement;
}) {
  const store = useAppSessionStore();
  const queryClient = useQueryClient();
  const followRename = useFollowRename();
  const { slug, revision } = session;
  const { data: app, error } = useQuery(appViewQueryOptions(slug));

  // Deleted, renamed away or archived: stop it (in front, the App's page
  // then says why). A new deployment that cannot run here does not stop a
  // running frame: it keeps the bundle it loaded until a reload.
  // Also gone: the slug now names another App (this one was renamed and
  // its old slug reused before the session followed it).
  const gone =
    isNotFound(error) ||
    app?.status === 'archived' ||
    Boolean(app && session.appId && app.id !== session.appId);
  useEffect(() => {
    if (gone) store.quit(slug);
  }, [gone, store, slug]);

  // Renamed: its old slug still reaches it, so a read of it says where it
  // went. Follow it rather than stop it, keeping the running frame.
  const renamed = Boolean(app && !gone && app.slug !== slug);
  const follow = useEffectEvent(() => {
    if (app) followRename(slug, app);
  });
  useEffect(() => {
    if (renamed) follow();
  }, [renamed]);

  useEffect(() => {
    // An App started without its details (restored beside after a reload)
    // reads its live deployment before it loads, and is judged on that read
    // alone: cached details may predate a deploy.
    if (revision !== undefined) return;
    let current = true;
    queryClient.fetchQuery({ ...appViewQueryOptions(slug), staleTime: 0 }).then(
      (fresh) => {
        if (!current) return;
        if (canRunApp(fresh)) {
          store.setLoaded(slug, {
            appId: fresh.id,
            revision: fresh.deploymentRevision,
          });
        } else {
          store.quit(slug);
        }
      },
      () => {
        // Not found, or unreachable: nothing to run. It was only restored,
        // so stopping it costs no unsaved state.
        if (current) store.quit(slug);
      },
    );
    return () => {
      current = false;
    };
  }, [queryClient, revision, store, slug]);

  if (!app || gone || revision === undefined) return null;
  return (
    <ThemedAppWindow
      app={app}
      session={session}
      revision={revision}
      placement={placement}
    />
  );
}

type RunningAppWindowProps = {
  app: AppDetail;
  session: AppSession;
  revision: string | null;
  placement: WindowPlacement;
};

/**
 * An App's window in the theme the user gave the App. It opens once that is
 * known, so it never shows the platform's theme first.
 */
function ThemedAppWindow(props: RunningAppWindowProps) {
  const { ready, state } = useAppTheme(props.app.id);
  // At this width a window is the page (window.module.css), so the browser's
  // own bars follow the App in front.
  const phone = useMediaQuery('(max-width: 35em)', false, {
    getInitialValueInEffect: false,
  });
  const pageTheme =
    phone && props.placement === 'front' ? (state?.theme ?? null) : null;
  useEffect(
    () => (pageTheme ? coverPageWithAppTheme(pageTheme) : undefined),
    [pageTheme],
  );
  if (!ready) return null;
  return (
    <AppThemeProvider appId={props.app.id} state={state}>
      <RunningAppWindow {...props} />
    </AppThemeProvider>
  );
}

function RunningAppWindow({
  app,
  session,
  revision,
  placement,
}: RunningAppWindowProps) {
  const errorText = useErrorText();
  const { t } = useI18n();
  const store = useAppSessionStore();
  const router = useRouter();
  const queryClient = useQueryClient();
  const followRename = useFollowRename();
  const surface = useRef<AppSurfaceHandle>(null);
  const placementAtReload = useLatestCommitted(placement);
  const [reloading, setReloading] = useState(false);
  const [pageTitle, setPageTitle] = useState<string | null>(null);
  const { slug } = session;
  const { pendingRevision, updateAvailable } = useAppDeploymentUpdate({
    appId: app.id,
    deploymentRevision: revision,
    revisionReader: readDeploymentRevision,
  });

  useEffect(
    () =>
      store.register(session.key, {
        navigate: (route) => surface.current?.navigate(route),
      }),
    [store, session.key],
  );

  // The App moved by itself. In front, mirror its route out to the host URL
  // so the URL stays shareable and refreshable; an App beside keeps its
  // route to itself.
  const onRouteChange = (fragment: string) => {
    store.setRoute(slug, fragment);
    if (store.getSnapshot().front !== slug) return;
    const { latestLocation, state } = router;
    const resolved = state.resolvedLocation ?? state.location;
    // A navigation away from this App is in flight; don't override it.
    if (latestLocation.pathname !== resolved.pathname) return;
    const own = router.buildLocation({
      to: '/app/$appSlug',
      params: { appSlug: slug },
    });
    if (resolved.pathname !== own.pathname) return;
    if (
      canonicalRoute(fragment) ===
      canonicalRoute(rawFragment(latestLocation.href))
    )
      return;
    void router.navigate({
      to: '/app/$appSlug',
      params: { appSlug: slug },
      // The router writes `hash` into the URL verbatim, so pass it encoded.
      hash: fragment,
      replace: true,
      resetScroll: false,
      hashScrollIntoView: false,
    });
  };

  // The surface reports on every change to the App's head, often with the
  // same title; equal values keep the state.
  const onTitleChange = (title: string | null) => setPageTitle(title);

  // The live deployment changed the Data Tables: the page that runs can
  // neither read nor save, so it loads again even unasked.
  const { data: dataStale = false } = useQuery({
    ...appDataStaleQueryOptions(app.id, revision, pendingRevision),
    enabled: updateAvailable && revision !== null,
  });
  const mustReload = updateAvailable && dataStale;
  const [failedReloads, setFailedReloads] = useState(0);

  const reload = async ({ unasked = false } = {}) => {
    if (reloading) return;
    setReloading(true);
    try {
      // Refetch through the query rather than invalidating the route: a failed
      // route loader replaces the whole view with an error state, while a
      // failed query refetch keeps the cached snapshot and its running App.
      const fresh = await queryClient.fetchQuery({
        ...appViewQueryOptions(slug),
        staleTime: 0,
      });
      // The slug now names another App: stop this one rather than load the
      // other App's bundle into its window; in front, the route shows it.
      if (session.appId && fresh.id !== session.appId) {
        const front = store.getSnapshot().front === slug;
        store.quit(slug);
        if (front) await router.invalidate();
        return;
      }
      // Renamed, maybe in another tab: reload under the current slug.
      const current = followRename(slug, fresh);
      // The user may have hidden this window while its details were loading:
      // replacing or stopping the frame now would discard the state this
      // shield protects. Leave the running revision alone so the update
      // stays pending. One whose data changed has nothing left to protect.
      if (placementAtReload.current === 'hidden' && !mustReload) return;
      // A reload applies the live deployment: one that cannot run here stops
      // the App (in front, its page then says why).
      if (!canRunApp(fresh)) {
        store.quit(current);
        return;
      }
      const renamed = session.frameSlug !== current;
      store.reloaded(current, fresh.deploymentRevision);
      setFailedReloads(0);
      // A renamed App's frame source changes, which loads it afresh anyway.
      if (!renamed) surface.current?.reload();
    } catch (error) {
      if (isNotFound(error)) {
        // The app was deleted or renamed: stop it, and in front let the
        // route's loader render not-found.
        const front = store.getSnapshot().front === slug;
        store.quit(slug);
        if (front) await router.invalidate();
        return;
      }
      setFailedReloads((count) => count + 1);
      // The next try comes by itself, and the title bar offers one.
      if (!unasked) toast.error(errorText(error, 'appDetail.reloadFailed'));
    } finally {
      setReloading(false);
    }
  };

  // Returning from another application applies an available deployment to
  // the windows the user can see; a hidden App keeps its unsaved screen.
  useExternalWindowFocus(
    () => {
      void reload();
    },
    updateAvailable && placement !== 'hidden',
  );

  const noticeId = `app-data-changed-${session.key}`;
  const hidden = placement === 'hidden';
  const reloadUnasked = useEffectEvent(() => void reload({ unasked: true }));
  const showNotice = useEffectEvent(() => {
    toast.info(t('appDetail.dataChanged.title', { name: app.name }), {
      id: noticeId,
      description: t('appDetail.dataChanged.body'),
      duration: RELOAD_NOTICE_MS,
      action: {
        label: t('appDetail.dataChanged.reload'),
        onClick: () => void reload(),
      },
    });
  });
  useEffect(() => {
    if (!mustReload || reloading) return;
    const first = failedReloads === 0;
    if (first && !hidden) showNotice();
    const timer = setTimeout(
      reloadUnasked,
      first ? (hidden ? 0 : RELOAD_NOTICE_MS) : RELOAD_RETRY_MS,
    );
    return () => {
      clearTimeout(timer);
      toast.dismiss(noticeId);
    };
  }, [mustReload, reloading, failedReloads, hidden, noticeId]);

  return (
    <DeskWindow
      fill
      placement={placement}
      title={app.name}
      documentTitle={pageTitle || app.name}
      tile={<AppGlyph name={app.name} seed={app.id} size="sm" />}
      toolbar={
        <AppWindowToolbar
          slug={slug}
          canOpen
          updateAvailable={updateAvailable}
          reloading={reloading}
          onReload={() => void reload()}
        />
      }
      // Minimising (and Escape, and the back button) leaves the App running
      // on the desk; beside, it stops showing there. Close stops the App.
      onMinimise={() => {
        if (placement === 'beside') store.hideBeside();
      }}
      onClose={() => store.quit(slug)}
    >
      <AppSurface
        ref={surface}
        // The slug the running frame was loaded from: renaming the App keeps
        // the frame; the next reload uses the new slug.
        app={{ slug: session.frameSlug, name: app.name }}
        route={session.route}
        visible={placement !== 'hidden'}
        reservedShortcuts={app.reservedShortcuts}
        onRouteChange={onRouteChange}
        onTitleChange={onTitleChange}
        latestDeployment={updateAvailable ? pendingRevision : revision}
      />
    </DeskWindow>
  );
}
