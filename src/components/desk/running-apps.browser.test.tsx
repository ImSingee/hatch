import { MantineProvider } from '@mantine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  type AnyRootRoute,
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  useParams,
} from '@tanstack/react-router';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Toaster } from 'sonner';
import { render } from 'vitest-browser-react';
import { page } from 'vitest/browser';
import type { AppDetail } from '~server/apps';
import { Route as AppRoute } from '~/routes/_app/app/$appSlug';
import { appCssVariablesResolver, appTheme } from '~/ui/theme';
import { PlatformEventsProvider } from '~components/system/platform-events';
import { AppSessionsProvider, useAppSessions } from './app-sessions';
import { DeskShell } from './desk-shell';
import { DeskWindow } from './window';
import { resolvePreset } from '../../../packages/hatch-design-tokens/src';

// The real desk (shell, dock, session manager, platform events) around the
// real App route; stand-in pages for the rest. Browser Mode serves the App
// frames (vitest.config.ts): `native-*` slugs get a stand-in native player
// that records what the surface sends.

type Pin = {
  id: string;
  appId: string;
  appSlug: string;
  label: string;
  entryHash: string | null;
};

const fixtures = vi.hoisted(() => ({
  pins: [] as Pin[],
  /** The live deployment of each App, as the platform reports it. */
  revisions: new Map<string, string>(),
  /** Running deployments (`<App id> <revision>`) whose Data Tables changed. */
  dataStale: new Set<string>(),
  /** Apps whose live deployment has no frontend. */
  frontendless: new Set<string>(),
  /** Delays a fresh App detail read until the test releases it. */
  detailWaits: new Map<string, Promise<void>>(),
  /** How many times each App's details were read. */
  detailReads: new Map<string, number>(),
  /** A slug now owned by another App than `id-<slug>`. */
  owners: new Map<string, string>(),
  /**
   * Old slug to the slug its App was renamed to; the old slug keeps reaching
   * the App unless `owners` gives it to another App.
   */
  renamed: new Map<string, string>(),
  /** The Apps with a theme of their own, and what holds their read back. */
  appThemes: [] as { app: { id: string }; accent: null; resolved: object }[],
  appThemesWait: undefined as Promise<void> | undefined,
  /** How many times the App themes were read. */
  appThemesReads: 0,
  rootRoute: null as AnyRootRoute | null,
}));

const NAMES: Record<string, string> = {
  notes: 'Notes',
  ledger: 'Ledger',
  garden: 'Garden',
  'native-tasks': 'Tasks',
  // Notes renamed (`renameNotes`): a rename keeps the name.
  journal: 'Notes',
};

function appDetail(slug: string): AppDetail {
  return {
    id: fixtures.owners.get(slug) ?? `id-${slug}`,
    slug,
    name: NAMES[slug] ?? slug,
    test: null,
    description: null,
    status: 'deployed',
    capabilities: {
      database: false,
      frontend: !fixtures.frontendless.has(slug),
      widgets: false,
      backend: false,
      cron: false,
      webhook: false,
      kv: false,
      dataTable: false,
    },
    deploymentRevision: fixtures.revisions.get(slug) ?? 'r1',
    compatibility: {
      version: 2,
      latestVersion: 2,
      minimumSupportedVersion: 1,
      isSupported: true,
      isLatest: true,
    },
    reservedShortcuts: [],
    currentSourceCommit: null,
    dbName: null,
    createdAt: '2026-11-20T00:00:00.000Z',
    updatedAt: '2026-11-20T00:00:00.000Z',
  };
}

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@tanstack/react-router')>();
  return {
    ...actual,
    createFileRoute: () => (options: object) =>
      actual.createRoute({
        ...options,
        getParentRoute: () => fixtures.rootRoute!,
        path: '/app/$appSlug',
      }),
  };
});

vi.mock('~server/apps', () => {
  const unused = async () => null;
  return {
    getAppBySlug: async ({ data: slug }: { data: string }) => {
      fixtures.detailReads.set(slug, (fixtures.detailReads.get(slug) ?? 0) + 1);
      await fixtures.detailWaits.get(slug);
      const current = fixtures.owners.has(slug)
        ? slug
        : (fixtures.renamed.get(slug) ?? slug);
      return NAMES[current] ? appDetail(current) : null;
    },
    getAppDeploymentRevision: async ({ data: appId }: { data: string }) =>
      fixtures.revisions.get(appId.replace(/^id-/, '')) ?? 'r1',
    isAppDataStaleFn: async ({
      data,
    }: {
      data: { id: string; deploymentRevision: string };
    }) => fixtures.dataStale.has(`${data.id} ${data.deploymentRevision}`),
    // `journal` is Notes after `renameNotes`, and lists only then.
    listApps: async () =>
      Object.keys(NAMES)
        .filter((slug) =>
          fixtures.renamed.has('notes')
            ? slug !== 'notes' || fixtures.owners.has('notes')
            : slug !== 'journal',
        )
        .map(appDetail),
    getAppDocFn: unused,
    getAppOps: unused,
    getDeploymentBuildLog: unused,
    getNormalizedManifest: unused,
    inspectAppDataTablesFn: unused,
    listAppBackendsFn: unused,
    listAppKvFn: unused,
    listCronRunsFn: unused,
    listDeployments: unused,
  };
});
// The background time comes from the provider here, not the user's
// preference.
vi.mock('~server/desk-preference-settings', () => ({
  getDeskPreferenceSettings: async () => ({ backgroundAppMinutes: 5 }),
  updateDeskPreferenceSettings: async () => ({ backgroundAppMinutes: 5 }),
}));
vi.mock('~queries/agent', () => ({
  agentRunnerStatusQueryOptions: {
    queryKey: ['test-runner-status'],
    queryFn: async () => ({ state: 'connected', runners: [] }),
  },
}));
vi.mock('~queries/sidebar', () => ({
  sidebarItemsQueryOptions: {
    queryKey: ['test-pins'],
    queryFn: async () => fixtures.pins,
  },
}));
vi.mock('~queries/theme', () => ({
  themeQueryOptions: (userId: string) => ({
    queryKey: ['test-theme', userId],
    queryFn: async () => ({ userId, accent: 'indigo', dockLabels: false }),
  }),
  appThemesQueryOptions: (userId: string) => ({
    queryKey: ['test-app-themes', userId],
    queryFn: async () => {
      fixtures.appThemesReads += 1;
      await fixtures.appThemesWait;
      return { userId, apps: fixtures.appThemes };
    },
  }),
  appThemeQueries: { queryKey: ['test-app-themes'] },
  themeQueries: { queryKey: ['test-theme'] },
}));
vi.mock('~server/sidebar', () => ({
  addSidebarItem: async () => undefined,
  removeSidebarItem: async () => undefined,
  reorderSidebarItems: async () => undefined,
  setSidebarPin: async () => undefined,
  updateSidebarItem: async () => undefined,
}));
vi.mock('~auth/client', () => ({
  authClient: {
    signOut: async () => ({}),
    useSession: () => ({
      data: {
        user: { id: 'owner', name: 'Test owner', email: 'owner@example.test' },
      },
    }),
  },
}));
vi.mock('~components/notifications/use-notification-read-state', () => ({
  useNotificationReadState: () => ({ data: { unreadCount: 0 } }),
}));
vi.mock('~components/apps/use-app-icon', () => ({
  appIconUrl: () => '',
  useAppIconKey: () => null,
  useHasAppIcons: () => false,
}));

/** The platform event stream, driven by the test. */
class TestEventSource extends EventTarget {
  static current: TestEventSource | null = null;
  constructor() {
    super();
    TestEventSource.current = this;
  }
  close() {}
}

let limit = 12;
/** Long enough that no test but the background-time one sees it. */
let backgroundTimeoutMs = 600_000;
/** The clock background time is measured on; tests move it by hand. */
let clock = 0;

function Shell() {
  const { dashboardId } = useParams({ strict: false }) as Record<
    string,
    string | undefined
  >;
  return (
    <PlatformEventsProvider>
      <AppSessionsProvider
        limit={limit}
        backgroundTimeoutMs={backgroundTimeoutMs}
        now={() => clock}
      >
        <OpenItemsShell view={dashboardId ? 'home' : 'window'} />
      </AppSessionsProvider>
    </PlatformEventsProvider>
  );
}

// Mirrors `src/routes/_app.tsx`: the dock marks every running App.
function OpenItemsShell({ view }: { view: 'home' | 'window' }) {
  return (
    <DeskShell view={view} tabDestination={false} openItems={useOpenItems()}>
      <Outlet />
    </DeskShell>
  );
}

function useOpenItems() {
  const { sessions } = useAppSessions();
  return sessions.map((s) => ({
    kind: 'app' as const,
    slug: s.slug,
    route: s.route,
  }));
}

fixtures.rootRoute = createRootRouteWithContext<{
  queryClient: QueryClient;
}>()({ component: Shell });

async function renderDesk(initialEntry: string) {
  const standIn = (path: string, title: string) =>
    createRoute({
      getParentRoute: () => fixtures.rootRoute!,
      path,
      component: () => (
        <DeskWindow title={title}>
          <label>
            {`${title} note`}
            <input />
          </label>
        </DeskWindow>
      ),
    });
  const router = createRouter({
    routeTree: fixtures.rootRoute!.addChildren([
      createRoute({
        getParentRoute: () => fixtures.rootRoute!,
        path: '/dashboard/$dashboardId',
        component: () => <div>Desk home</div>,
      }),
      standIn('/agent', 'Agent'),
      standIn('/apps', 'Apps'),
      AppRoute,
    ]),
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
    context: { queryClient: new QueryClient() },
  });
  const queryClient = router.options.context.queryClient;
  const screen = await render(
    <MantineProvider
      theme={appTheme}
      cssVariablesResolver={appCssVariablesResolver}
    >
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
        <Toaster />
      </QueryClientProvider>
    </MantineProvider>,
  );
  return { router, screen };
}

const frameOf = (slug: string) =>
  document.querySelector<HTMLIFrameElement>(
    `iframe[src="/app/${slug}/embed/"]`,
  );
const framesOf = (slug: string) =>
  document.querySelectorAll(`iframe[src="/app/${slug}/embed/"]`).length;
const windowOf = (slug: string) => frameOf(slug)?.closest('section') ?? null;
const placementOf = (slug: string) =>
  windowOf(slug)?.dataset.windowPlacement ?? null;

/** Wait until `slug`'s own document is loaded, and return its window. */
async function loaded(slug: string) {
  await vi.waitFor(() => {
    const frame = frameOf(slug);
    expect(frame?.contentWindow?.location.pathname).toBe(`/app/${slug}/embed/`);
    expect(frame?.contentDocument?.readyState).toBe('complete');
    expect(windowOf(slug)?.querySelector('.mantine-Loader-root')).toBeNull();
  });
  return frameOf(slug)!.contentWindow!;
}

function dockTile(name: string) {
  return page.getByRole('navigation', { name: 'Dock' }).getByRole('link', {
    name,
  });
}

/** Open the dock's right-click menu on a tile and pick an item. */
async function dockMenu(name: string, item: string) {
  const tile = dockTile(name).element();
  tile.dispatchEvent(
    new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
  );
  let target: HTMLElement | undefined;
  await vi.waitFor(() => {
    target = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ].find((element) => element.textContent?.trim() === item);
    expect(target).toBeTruthy();
  });
  target!.click();
}

beforeEach(() => {
  sessionStorage.clear();
  fixtures.pins = [];
  fixtures.revisions.clear();
  fixtures.dataStale.clear();
  fixtures.frontendless.clear();
  fixtures.detailWaits.clear();
  fixtures.detailReads.clear();
  fixtures.owners.clear();
  fixtures.renamed.clear();
  fixtures.appThemes = [];
  fixtures.appThemesWait = undefined;
  fixtures.appThemesReads = 0;
  limit = 12;
  backgroundTimeoutMs = 600_000;
  clock = 0;
  vi.stubGlobal('EventSource', TestEventSource);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await page.viewport(1280, 720);
});

test('switching away and back keeps a running App on the same screen with its unsaved input', async () => {
  fixtures.pins = [
    {
      id: 'pin-notes',
      appId: 'id-notes',
      appSlug: 'notes',
      label: 'Notes',
      entryHash: null,
    },
  ];
  const { router } = await renderDesk('/app/notes');
  const notes = await loaded('notes');
  const notesDocument = notes.document;
  notes.history.pushState(null, '', '#/drafts');
  const draft = notesDocument.createElement('textarea');
  notesDocument.body.append(draft);
  draft.value = 'Unsaved draft';
  // A long page, scrolled down.
  notesDocument.body.style.height = '4000px';
  notes.scrollTo(0, 900);
  await vi.waitFor(() => expect(router.state.location.hash).toBe('/drafts'));

  // Another page, then another App, in front: Notes waits, still running.
  await router.navigate({ to: '/agent' });
  await expect
    .element(page.getByRole('heading', { name: 'Agent' }))
    .toBeVisible();
  expect(placementOf('notes')).toBe('hidden');
  expect(windowOf('notes')).not.toBeVisible();
  await router.navigate({
    to: '/app/$appSlug',
    params: { appSlug: 'native-tasks' },
  });
  await loaded('native-tasks');
  expect(placementOf('notes')).toBe('hidden');

  // Its dock tile brings it back as it was left. (With a mouse the dock
  // waits below the edge; the tile's link is what matters here.)
  (dockTile('Notes').element() as HTMLElement).click();
  await vi.waitFor(() => expect(placementOf('notes')).toBe('front'));
  expect(frameOf('notes')!.contentDocument).toBe(notesDocument);
  expect(draft.value).toBe('Unsaved draft');
  expect(notes.scrollY).toBe(900);
  expect(notes.location.hash).toBe('#/drafts');
  expect(router.state.location.hash).toBe('/drafts');
  // The tab names the page the App in front is on.
  expect(document.title).toBe('Embedded app');
  expect(placementOf('native-tasks')).toBe('hidden');

  // Back goes to the App that was in front before, still running.
  router.history.back();
  await vi.waitFor(() => expect(placementOf('native-tasks')).toBe('front'));
  expect(placementOf('notes')).toBe('hidden');
  expect(framesOf('notes')).toBe(1);
});

test('opening a running App focuses it instead of starting a second copy', async () => {
  const { router } = await renderDesk('/app/notes#/inbox');
  const notes = await loaded('notes');
  expect(notes.location.hash).toBe('#/inbox');
  await router.navigate({ to: '/agent' });

  // A bare link (All apps, a search result) brings it forward as it is.
  await router.navigate({ to: '/app/$appSlug', params: { appSlug: 'notes' } });
  await vi.waitFor(() => expect(router.state.location.hash).toBe('/inbox'));
  expect(placementOf('notes')).toBe('front');
  expect(frameOf('notes')!.contentWindow).toBe(notes);

  // A link to a page of the App moves the running App there.
  await router.navigate({ to: '/agent' });
  await router.navigate({
    to: '/app/$appSlug',
    params: { appSlug: 'notes' },
    hash: '/settings',
  });
  await vi.waitFor(() => expect(notes.location.hash).toBe('#/settings'));
  expect(frameOf('notes')!.contentWindow).toBe(notes);
  expect(framesOf('notes')).toBe(1);
});

test('past the limit the App shown least recently stops, and reopens where it was left', async () => {
  limit = 2;
  const { router } = await renderDesk('/app/notes');
  const open = (slug: string) =>
    router.navigate({ to: '/app/$appSlug', params: { appSlug: slug } });
  const notes = await loaded('notes');
  notes.history.pushState(null, '', '#/a');
  await vi.waitFor(() => expect(router.state.location.hash).toBe('/a'));
  await open('ledger');
  const ledger = await loaded('ledger');
  ledger.history.pushState(null, '', '#/b');
  await vi.waitFor(() => expect(router.state.location.hash).toBe('/b'));
  // Notes is shown again, so Ledger is now the one shown least recently.
  await open('notes');
  await vi.waitFor(() => expect(placementOf('notes')).toBe('front'));

  await open('garden');
  await loaded('garden');
  await vi.waitFor(() => expect(frameOf('ledger')).toBeNull());
  expect(frameOf('notes')!.contentWindow).toBe(notes);
  await expect.element(dockTile('Ledger')).not.toBeInTheDocument();
  await expect.element(dockTile('Notes')).toHaveAttribute('data-open', 'true');

  // Ledger opens again where it was; Notes is now the least recent.
  await open('ledger');
  const reopened = await loaded('ledger');
  expect(reopened.location.hash).toBe('#/b');
  await vi.waitFor(() => expect(router.state.location.hash).toBe('/b'));
  await vi.waitFor(() => expect(frameOf('notes')).toBeNull());
  expect(frameOf('garden')).not.toBeNull();
});

test('a minimised App stops after its background time and reopens where it was left', async () => {
  // The background time runs on a clock the test moves by hand, so a slow
  // machine can neither stop the App early nor keep it running late.
  backgroundTimeoutMs = 60_000;
  const { router } = await renderDesk('/app/notes');
  await loaded('notes');
  const notes = frameOf('notes');
  notes!.contentWindow!.history.pushState(null, '', '#/drafts');
  await vi.waitFor(() => expect(router.state.location.hash).toBe('/drafts'));

  await router.navigate({ to: '/app/$appSlug', params: { appSlug: 'ledger' } });
  await loaded('ledger');
  clock += 59_999;
  // Within its time it keeps running in the background.
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(frameOf('notes')).toBe(notes);

  clock += 1;
  await vi.waitFor(() => expect(frameOf('notes')).toBeNull(), {
    timeout: 3000,
  });
  // The App in front is never stopped.
  expect(placementOf('ledger')).toBe('front');

  await router.navigate({ to: '/app/$appSlug', params: { appSlug: 'notes' } });
  expect((await loaded('notes')).location.hash).toBe('#/drafts');
  await vi.waitFor(() => expect(router.state.location.hash).toBe('/drafts'));
});

test('a new deployment marks a running App instead of replacing it', async () => {
  const { router } = await renderDesk('/app/notes');
  await loaded('notes');
  const frame = frameOf('notes');
  fixtures.revisions.set('notes', 'r2');
  TestEventSource.current!.dispatchEvent(
    new MessageEvent('platform', {
      data: JSON.stringify({
        type: 'app.deployment.activated',
        appId: 'id-notes',
        deploymentRevision: 'r2',
      }),
    }),
  );
  const pill = page.getByRole('button', {
    name: 'Update available — reload app',
  });
  await expect.element(pill).toBeVisible();
  expect(frameOf('notes')).toBe(frame);

  // Switching away and back (which re-reads the App) keeps the old bundle
  // running, and the mark.
  await router.navigate({ to: '/agent' });
  await router.navigate({ to: '/app/$appSlug', params: { appSlug: 'notes' } });
  await vi.waitFor(() => expect(placementOf('notes')).toBe('front'));
  await expect.element(pill).toBeVisible();
  expect(frameOf('notes')).toBe(frame);

  // Reloading loads the new deployment.
  await pill.click();
  await vi.waitFor(() => expect(frameOf('notes')).not.toBe(frame));
  await expect
    .element(page.getByRole('button', { name: 'Reload app' }))
    .toBeVisible();
});

test('a deployment that changed the Data Tables reloads a running App by itself', async () => {
  const activate = () => {
    fixtures.revisions.set('notes', 'r2');
    fixtures.dataStale.add('id-notes r1');
    TestEventSource.current!.dispatchEvent(
      new MessageEvent('platform', {
        data: JSON.stringify({
          type: 'app.deployment.activated',
          appId: 'id-notes',
          deploymentRevision: 'r2',
          occurredAt: new Date().toISOString(),
        }),
      }),
    );
  };
  // On screen: told first, and loaded again at once when the user asks.
  const { router } = await renderDesk('/app/notes');
  const first = await loaded('notes');
  first.history.pushState(null, '', '#/drafts');
  await vi.waitFor(() => expect(router.state.location.hash).toBe('/drafts'));
  const document1 = first.document;
  activate();
  await expect.element(page.getByText('Notes was updated')).toBeVisible();
  expect(frameOf('notes')!.contentDocument).toBe(document1);
  (
    page.getByRole('button', { name: 'Reload now' }).element() as HTMLElement
  ).click();
  await vi.waitFor(() =>
    expect(frameOf('notes')!.contentDocument).not.toBe(document1),
  );
  const second = await loaded('notes');
  expect(second.location.hash).toBe('#/drafts');
  await expect
    .element(page.getByText('Notes was updated'))
    .not.toBeInTheDocument();

  // Waiting on the desk: at once, and where it was.
  await router.navigate({ to: '/agent' });
  await vi.waitFor(() => expect(placementOf('notes')).toBe('hidden'));
  const document2 = second.document;
  fixtures.dataStale.add('id-notes r2');
  fixtures.revisions.set('notes', 'r3');
  TestEventSource.current!.dispatchEvent(
    new MessageEvent('platform', {
      data: JSON.stringify({
        type: 'app.deployment.activated',
        appId: 'id-notes',
        deploymentRevision: 'r3',
        occurredAt: new Date().toISOString(),
      }),
    }),
  );
  await vi.waitFor(() =>
    expect(frameOf('notes')!.contentDocument).not.toBe(document2),
  );
  expect((await loaded('notes')).location.hash).toBe('#/drafts');
  expect(placementOf('notes')).toBe('hidden');
});

test('returning from outside the browser applies an available update', async () => {
  await renderDesk('/app/notes');
  await loaded('notes');
  const frame = frameOf('notes');
  fixtures.revisions.set('notes', 'r2');
  TestEventSource.current!.dispatchEvent(
    new MessageEvent('platform', {
      data: JSON.stringify({
        type: 'app.deployment.activated',
        appId: 'id-notes',
        deploymentRevision: 'r2',
      }),
    }),
  );
  await expect
    .element(
      page.getByRole('button', { name: 'Update available — reload app' }),
    )
    .toBeVisible();

  frame!.contentWindow!.focus();
  frame!.contentDocument!.body.tabIndex = 0;
  frame!.contentDocument!.body.focus();
  await vi.waitFor(() => expect(document.activeElement).toBe(frame));

  let windowHasFocus = true;
  const parentHasFocus = vi
    .spyOn(document, 'hasFocus')
    .mockImplementation(() => windowHasFocus);
  try {
    // Let the hook observe that focus is now inside the frame.
    await new Promise((resolve) => setTimeout(resolve, 150));
    // Moving focus from the host into the frame is internal.
    window.dispatchEvent(new Event('blur'));
    frame!.contentWindow!.dispatchEvent(new Event('focus'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(frameOf('notes')).toBe(frame);

    // When the frame had focus, the later OS-level blur and focus can be
    // delivered to that frame alone rather than to the parent window.
    windowHasFocus = false;
    frame!.contentWindow!.dispatchEvent(new Event('blur'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(frameOf('notes')).toBe(frame);
    windowHasFocus = true;
    frame!.contentWindow!.dispatchEvent(new Event('focus'));

    await vi.waitFor(() => expect(frameOf('notes')).not.toBe(frame));
    await expect
      .element(page.getByRole('button', { name: 'Reload app' }))
      .toBeVisible();
  } finally {
    parentHasFocus.mockRestore();
  }
});

test('an update that arrives while outside the browser applies on return', async () => {
  await renderDesk('/app/notes');
  await loaded('notes');
  const frame = frameOf('notes');
  let windowHasFocus = true;
  const hasFocus = vi
    .spyOn(document, 'hasFocus')
    .mockImplementation(() => windowHasFocus);
  try {
    windowHasFocus = false;
    fixtures.revisions.set('notes', 'r2');
    TestEventSource.current!.dispatchEvent(
      new MessageEvent('platform', {
        data: JSON.stringify({
          type: 'app.deployment.activated',
          appId: 'id-notes',
          deploymentRevision: 'r2',
        }),
      }),
    );
    await expect
      .element(
        page.getByRole('button', { name: 'Update available — reload app' }),
      )
      .toBeVisible();
    // Let the newly enabled hook observe that the browser is already away.
    await new Promise((resolve) => setTimeout(resolve, 20));

    windowHasFocus = true;
    window.dispatchEvent(new Event('focus'));

    await vi.waitFor(() => expect(frameOf('notes')).not.toBe(frame));
    await expect
      .element(page.getByRole('button', { name: 'Reload app' }))
      .toBeVisible();
  } finally {
    hasFocus.mockRestore();
  }
});

test('an automatic reload that finishes hidden keeps the old frame pending', async () => {
  const { router } = await renderDesk('/app/notes');
  await loaded('notes');
  const frame = frameOf('notes');
  fixtures.revisions.set('notes', 'r2');
  TestEventSource.current!.dispatchEvent(
    new MessageEvent('platform', {
      data: JSON.stringify({
        type: 'app.deployment.activated',
        appId: 'id-notes',
        deploymentRevision: 'r2',
      }),
    }),
  );
  await expect
    .element(
      page.getByRole('button', { name: 'Update available — reload app' }),
    )
    .toBeVisible();

  let releaseDetail: (() => void) | undefined;
  fixtures.detailWaits.set(
    'notes',
    new Promise<void>((resolve) => {
      releaseDetail = resolve;
    }),
  );
  let windowHasFocus = true;
  const hasFocus = vi
    .spyOn(document, 'hasFocus')
    .mockImplementation(() => windowHasFocus);
  try {
    const readsBeforeReload = fixtures.detailReads.get('notes') ?? 0;
    windowHasFocus = false;
    window.dispatchEvent(new Event('blur'));
    // Returning before the deferred blur check still counts as an external
    // focus cycle when the same window is focused again.
    windowHasFocus = true;
    window.dispatchEvent(new Event('focus'));
    await vi.waitFor(() =>
      expect(fixtures.detailReads.get('notes') ?? 0).toBeGreaterThan(
        readsBeforeReload,
      ),
    );

    await router.navigate({ to: '/agent' });
    await vi.waitFor(() => expect(placementOf('notes')).toBe('hidden'));
    releaseDetail?.();
    releaseDetail = undefined;
    await new Promise((resolve) => setTimeout(resolve, 250));

    expect(frameOf('notes')).toBe(frame);
    await router.navigate({
      to: '/app/$appSlug',
      params: { appSlug: 'notes' },
    });
    await vi.waitFor(() => expect(placementOf('notes')).toBe('front'));
    await expect
      .element(
        page.getByRole('button', { name: 'Update available — reload app' }),
      )
      .toBeVisible();
    expect(frameOf('notes')).toBe(frame);
  } finally {
    releaseDetail?.();
    hasFocus.mockRestore();
  }
});

test('an automatic reload that finishes hidden does not stop an unsupported update', async () => {
  const { router } = await renderDesk('/app/notes');
  await loaded('notes');
  const frame = frameOf('notes');
  fixtures.revisions.set('notes', 'r2');
  fixtures.frontendless.add('notes');
  TestEventSource.current!.dispatchEvent(
    new MessageEvent('platform', {
      data: JSON.stringify({
        type: 'app.deployment.activated',
        appId: 'id-notes',
        deploymentRevision: 'r2',
      }),
    }),
  );
  await expect
    .element(
      page.getByRole('button', { name: 'Update available — reload app' }),
    )
    .toBeVisible();

  let releaseDetail: (() => void) | undefined;
  fixtures.detailWaits.set(
    'notes',
    new Promise<void>((resolve) => {
      releaseDetail = resolve;
    }),
  );
  let windowHasFocus = true;
  const hasFocus = vi
    .spyOn(document, 'hasFocus')
    .mockImplementation(() => windowHasFocus);
  try {
    const readsBeforeReload = fixtures.detailReads.get('notes') ?? 0;
    windowHasFocus = false;
    window.dispatchEvent(new Event('blur'));
    windowHasFocus = true;
    window.dispatchEvent(new Event('focus'));
    await vi.waitFor(() =>
      expect(fixtures.detailReads.get('notes') ?? 0).toBeGreaterThan(
        readsBeforeReload,
      ),
    );

    await router.navigate({ to: '/agent' });
    await vi.waitFor(() => expect(placementOf('notes')).toBe('hidden'));
    releaseDetail?.();
    releaseDetail = undefined;
    await new Promise((resolve) => setTimeout(resolve, 250));

    // The unsupported deployment stays pending instead of stopping the
    // hidden frame and discarding its unsaved screen.
    expect(frameOf('notes')).toBe(frame);
    await router.navigate({
      to: '/app/$appSlug',
      params: { appSlug: 'notes' },
    });
    await vi.waitFor(() => expect(placementOf('notes')).toBe('front'));
    await expect
      .element(
        page.getByRole('button', { name: 'Update available — reload app' }),
      )
      .toBeVisible();
    expect(frameOf('notes')).toBe(frame);
  } finally {
    releaseDetail?.();
    hasFocus.mockRestore();
  }
});

test('an App sits beside another window; below tablet width only the front one shows', async () => {
  const { router } = await renderDesk('/app/native-tasks');
  const player = (await loaded('native-tasks')) as Window & {
    received: { type: string; visible?: boolean }[];
  };
  await router.navigate({ to: '/agent' });
  await vi.waitFor(() => expect(placementOf('native-tasks')).toBe('hidden'));

  await dockMenu('Tasks', 'Open beside');
  await vi.waitFor(() => expect(placementOf('native-tasks')).toBe('beside'));
  const agent = page.getByRole('textbox', { name: 'Agent note' });
  await expect.element(agent).toBeVisible();
  expect(windowOf('native-tasks')).toBeVisible();
  const agentBox = agent.element().closest('section')!.getBoundingClientRect();
  const appBox = windowOf('native-tasks')!.getBoundingClientRect();
  expect(appBox.left).toBeGreaterThanOrEqual(agentBox.right);
  await vi.waitFor(() =>
    expect(player.received.at(-1)).toEqual({
      type: 'visibility',
      visible: true,
    }),
  );
  // Both stay usable: the page in front keeps its field, the URL its page.
  await agent.fill('Side by side');
  await expect.element(agent).toHaveValue('Side by side');
  expect(router.state.location.pathname).toBe('/agent');

  // Narrower than a tablet, only the front window shows; the App waits.
  await page.viewport(700, 720);
  await vi.waitFor(() => expect(placementOf('native-tasks')).toBe('hidden'));
  await vi.waitFor(() =>
    expect(player.received.at(-1)).toEqual({
      type: 'visibility',
      visible: false,
    }),
  );
  await page.viewport(1280, 720);
  await vi.waitFor(() => expect(placementOf('native-tasks')).toBe('beside'));

  // Minimising it beside leaves it running on the desk.
  await page.getByRole('button', { name: 'Minimise window' }).nth(1).click();
  await vi.waitFor(() => expect(placementOf('native-tasks')).toBe('hidden'));
  await expect.element(dockTile('Tasks')).toHaveAttribute('data-open', 'true');
});

test('the dock lists running Apps, and Quit or Close stops one', async () => {
  fixtures.pins = [
    {
      id: 'pin-notes',
      appId: 'id-notes',
      appSlug: 'notes',
      label: 'Notes',
      entryHash: null,
    },
  ];
  const { router } = await renderDesk('/app/ledger');
  await loaded('ledger');
  await router.navigate({ to: '/app/$appSlug', params: { appSlug: 'notes' } });
  await loaded('notes');

  // The pinned App is marked; the unpinned one gets a tile while it runs.
  await expect.element(dockTile('Notes')).toHaveAttribute('data-open', 'true');
  await expect.element(dockTile('Ledger')).toHaveAttribute('data-open', 'true');

  await dockMenu('Ledger', 'Quit');
  await vi.waitFor(() => expect(frameOf('ledger')).toBeNull());
  await expect.element(dockTile('Ledger')).not.toBeInTheDocument();

  // Close stops the App in front and returns to the desk; it starts fresh.
  frameOf('notes')!.contentWindow!.history.pushState(null, '', '#/old');
  await vi.waitFor(() => expect(router.state.location.hash).toBe('/old'));
  await page
    .getByRole('link', { name: 'Close window, back to the desk' })
    .click();
  await vi.waitFor(() => expect(frameOf('notes')).toBeNull());
  await expect
    .element(dockTile('Notes'))
    .not.toHaveAttribute('data-open', 'true');
  await router.navigate({ to: '/app/$appSlug', params: { appSlug: 'notes' } });
  expect((await loaded('notes')).location.hash).toBe('');
});

test('a reload keeps the App beside and reopens Apps where they were', async () => {
  const first = await renderDesk('/app/notes#/kept');
  await loaded('notes');
  await first.router.navigate({ to: '/agent' });
  await dockMenu('Notes', 'Open beside');
  await vi.waitFor(() => expect(placementOf('notes')).toBe('beside'));
  await first.router.navigate({
    to: '/app/$appSlug',
    params: { appSlug: 'ledger' },
  });
  const ledger = await loaded('ledger');
  ledger.history.pushState(null, '', '#/month');
  await vi.waitFor(() =>
    expect(first.router.state.location.hash).toBe('/month'),
  );
  await first.screen.unmount();

  // The page loads again: the App beside comes back, still at its page, and
  // the others open where they were left.
  const second = await renderDesk('/agent');
  await vi.waitFor(() => expect(placementOf('notes')).toBe('beside'));
  expect((await loaded('notes')).location.hash).toBe('#/kept');
  expect(frameOf('ledger')).toBeNull();
  await second.router.navigate({
    to: '/app/$appSlug',
    params: { appSlug: 'ledger' },
  });
  expect((await loaded('ledger')).location.hash).toBe('#/month');
  expect(second.router.state.location.hash).toBe('/month');
});

test('a new deployment that cannot run here keeps the running App until it is reloaded', async () => {
  const { router } = await renderDesk('/app/notes');
  await loaded('notes');
  const frame = frameOf('notes');
  fixtures.revisions.set('notes', 'r2');
  fixtures.frontendless.add('notes');
  TestEventSource.current!.dispatchEvent(
    new MessageEvent('platform', {
      data: JSON.stringify({
        type: 'app.deployment.activated',
        appId: 'id-notes',
        deploymentRevision: 'r2',
      }),
    }),
  );
  const pill = page.getByRole('button', {
    name: 'Update available — reload app',
  });
  await expect.element(pill).toBeVisible();

  // Coming back re-reads the App (now without a frontend): the running
  // bundle stays in front.
  await router.navigate({ to: '/agent' });
  await router.navigate({ to: '/app/$appSlug', params: { appSlug: 'notes' } });
  await vi.waitFor(() => expect(placementOf('notes')).toBe('front'));
  expect(frameOf('notes')).toBe(frame);

  // Reloading applies the deployment: the App stops and its page says why.
  await pill.click();
  await expect.element(page.getByText('Backend-only app')).toBeVisible();
  expect(frameOf('notes')).toBeNull();
});

test('Open beside reads the App afresh rather than trusting older details', async () => {
  fixtures.pins = [
    {
      id: 'pin-ledger',
      appId: 'id-ledger',
      appSlug: 'ledger',
      label: 'Ledger',
      entryHash: null,
    },
  ];
  // Seen before its frontend was deployed.
  fixtures.frontendless.add('ledger');
  const { router } = await renderDesk('/app/ledger');
  await expect.element(page.getByText('Backend-only app')).toBeVisible();
  fixtures.frontendless.delete('ledger');
  await router.navigate({ to: '/agent' });

  await dockMenu('Ledger', 'Open beside');

  await vi.waitFor(() => expect(placementOf('ledger')).toBe('beside'));
  await loaded('ledger');
});

test("Open beside on another App's pin never shows a renamed App under its old slug", async () => {
  // A pin of another App that will take over the slug `notes`.
  fixtures.pins = [
    {
      id: 'pin-other',
      appId: 'id-other',
      appSlug: 'notes',
      label: 'Other notes',
      entryHash: null,
    },
  ];
  const { router } = await renderDesk('/app/notes');
  await loaded('notes');
  const old = frameOf('notes');
  await router.navigate({ to: '/agent' });
  // Notes was renamed elsewhere, and the other App now uses its old slug.
  fixtures.owners.set('notes', 'id-other');

  await dockMenu('Other notes', 'Open beside');

  await vi.waitFor(() => expect(placementOf('notes')).toBe('beside'));
  await loaded('notes');
  // A fresh frame for the other App; the renamed App's frame is gone.
  expect(frameOf('notes')).not.toBe(old);
  expect(old!.isConnected).toBe(false);
  expect(framesOf('notes')).toBe(1);
});

test('a reused slug opens its new App, not the renamed App still running', async () => {
  const { router } = await renderDesk('/app/notes');
  await loaded('notes');
  const old = frameOf('notes');
  await router.navigate({ to: '/agent' });
  // Notes was renamed elsewhere; its old slug now belongs to a backend-only
  // App.
  fixtures.owners.set('notes', 'id-other');
  fixtures.frontendless.add('notes');

  await router.navigate({ to: '/app/$appSlug', params: { appSlug: 'notes' } });

  await expect.element(page.getByText('Backend-only app')).toBeVisible();
  expect(old!.isConnected).toBe(false);
  expect(framesOf('notes')).toBe(0);
});

/** Notes is renamed to `journal` elsewhere (another tab, the CLI). */
function renameNotes() {
  fixtures.renamed.set('notes', 'journal');
  fixtures.owners.set('journal', 'id-notes');
}

test('a page loaded at an old slug moves to the App under its current slug', async () => {
  renameNotes();

  const { router } = await renderDesk('/app/notes#/inbox');

  await vi.waitFor(() =>
    expect(router.state.location.pathname).toBe('/app/journal'),
  );
  expect(router.state.location.hash).toBe('/inbox');
  expect((await loaded('journal')).location.hash).toBe('#/inbox');
  expect(framesOf('notes')).toBe(0);
});

test('reloading an App renamed in another tab reloads it at its new address', async () => {
  const { router } = await renderDesk('/app/notes#/drafts');
  const notes = await loaded('notes');
  renameNotes();

  await page.getByRole('button', { name: 'Reload app' }).click();

  await vi.waitFor(() =>
    expect(router.state.location.pathname).toBe('/app/journal'),
  );
  expect(router.state.location.hash).toBe('/drafts');
  expect((await loaded('journal')).location.hash).toBe('#/drafts');
  expect(placementOf('journal')).toBe('front');
  expect(frameOf('notes')).toBeNull();
  expect(notes.closed).toBe(true);
  expect(dockTile('Notes').elements()).toHaveLength(1);
});

test('a running App renamed in another tab follows the rename and keeps its screen', async () => {
  const { router } = await renderDesk('/app/notes#/drafts');
  const notes = await loaded('notes');
  const draft = notes.document.createElement('textarea');
  notes.document.body.append(draft);
  draft.value = 'Unsaved draft';
  await router.navigate({ to: '/agent' });
  renameNotes();

  // A link still names the old slug (a pin, a notification, history).
  await router.navigate({ to: '/app/$appSlug', params: { appSlug: 'notes' } });

  await vi.waitFor(() =>
    expect(router.state.location.pathname).toBe('/app/journal'),
  );
  await vi.waitFor(() => expect(placementOf('notes')).toBe('front'));
  // The same frame, still at the old address, which still reaches it.
  expect(frameOf('notes')!.contentWindow).toBe(notes);
  expect(draft.value).toBe('Unsaved draft');
  expect(router.state.location.hash).toBe('/drafts');
  expect(dockTile('Notes').elements()).toHaveLength(1);
  expect(framesOf('journal')).toBe(0);
});

test('an App beside reloads at its new address without moving the page in front', async () => {
  const { router } = await renderDesk('/app/notes');
  await loaded('notes');
  await router.navigate({ to: '/agent' });
  await dockMenu('Notes', 'Open beside');
  await vi.waitFor(() => expect(placementOf('notes')).toBe('beside'));
  renameNotes();

  await page.getByRole('button', { name: 'Reload app' }).click();

  await loaded('journal');
  expect(placementOf('journal')).toBe('beside');
  expect(frameOf('notes')).toBeNull();
  expect(router.state.location.pathname).toBe('/agent');
  // Its links name the current slug.
  expect(
    windowOf('journal')!
      .querySelector('a[aria-label="Manage"]')!
      .getAttribute('href'),
  ).toBe('/app/journal/manage');
});

test('reloading a renamed App whose deployment cannot run stops its window', async () => {
  const { router } = await renderDesk('/app/notes');
  const notes = await loaded('notes');
  renameNotes();
  // Its latest deployment dropped the frontend.
  fixtures.frontendless.add('journal');

  await page.getByRole('button', { name: 'Reload app' }).click();

  await expect.element(page.getByText('Backend-only app')).toBeVisible();
  expect(router.state.location.pathname).toBe('/app/journal');
  expect(framesOf('notes')).toBe(0);
  expect(framesOf('journal')).toBe(0);
  expect(notes.closed).toBe(true);
});

test('an App with a theme of its own opens in it, and takes a change without reloading', async () => {
  const dark = resolvePreset('desk-dark');
  const tasksInDark = {
    app: { id: 'id-native-tasks' },
    accent: null,
    resolved: dark,
  };
  fixtures.appThemes = [tasksInDark];
  let release!: () => void;
  fixtures.appThemesWait = new Promise((resolve) => (release = resolve));
  const { router } = await renderDesk('/app/native-tasks');

  // Nothing of the App shows in the platform's light theme first. Only the
  // component that holds the window back reads the themes, once it has all
  // else, so from this read on the themes alone are missing.
  await vi.waitFor(() => expect(fixtures.appThemesReads).toBe(1));
  expect(windowOf('native-tasks')).toBeNull();
  release();
  const player = (await loaded('native-tasks')) as Window & {
    received: { type: string; themeKey?: string }[];
  };
  const appWindow = windowOf('native-tasks')!;
  const background = () => getComputedStyle(appWindow).backgroundColor;
  const rgb = (hex: string) => {
    const value = Number.parseInt(hex.slice(1), 16);
    return `rgb(${value >> 16}, ${(value >> 8) & 255}, ${value & 255})`;
  };
  const light = resolvePreset('desk');
  expect(background()).toBe(rgb(dark.colors.card));
  expect(getComputedStyle(appWindow).color).toBe(rgb(dark.colors.foreground));
  expect(getComputedStyle(appWindow).colorScheme).toBe('dark');
  const key = () =>
    player.received.filter((message) => message.themeKey).at(-1)?.themeKey;
  const darkKey = key();
  expect(darkKey).toBeTruthy();

  // Another App and the page around them stay in the platform's theme.
  await router.navigate({ to: '/app/$appSlug', params: { appSlug: 'notes' } });
  await loaded('notes');
  expect(getComputedStyle(windowOf('notes')!).backgroundColor).toBe(
    rgb(light.colors.card),
  );
  expect(getComputedStyle(document.body).color).toBe(
    rgb(light.colors.foreground),
  );
  await router.navigate({
    to: '/app/$appSlug',
    params: { appSlug: 'native-tasks' },
  });

  // Reset elsewhere: the running App follows the platform again.
  fixtures.appThemes = [];
  TestEventSource.current!.dispatchEvent(
    new MessageEvent('platform', {
      data: JSON.stringify({
        type: 'theme.updated',
        userId: 'owner',
        accent: 'indigo',
        appId: 'id-native-tasks',
      }),
    }),
  );
  await vi.waitFor(() => expect(background()).toBe(rgb(light.colors.card)));
  await vi.waitFor(() => expect(key()).not.toBe(darkKey));
  expect(frameOf('native-tasks')!.contentWindow).toBe(player);
  expect(windowOf('native-tasks')).toBe(appWindow);
});

test("on a phone the browser's own bars follow the App in front", async () => {
  await page.viewport(390, 720);
  const dark = resolvePreset('desk-dark');
  fixtures.appThemes = [
    { app: { id: 'id-native-tasks' }, accent: null, resolved: dark },
  ];
  const { router } = await renderDesk('/app/native-tasks');
  const barColor = () =>
    document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
      ?.content;
  const platform = resolvePreset('desk').colors.background;
  await vi.waitFor(() => expect(barColor()).toBe(dark.colors.background));

  // Behind another window, and behind an App without a theme of its own.
  await router.navigate({ to: '/app/$appSlug', params: { appSlug: 'notes' } });
  await vi.waitFor(() => expect(barColor()).toBe(platform));
  await router.navigate({
    to: '/app/$appSlug',
    params: { appSlug: 'native-tasks' },
  });
  await vi.waitFor(() => expect(barColor()).toBe(dark.colors.background));

  // Where the desk shows around the window, the page is the platform's.
  await page.viewport(1280, 720);
  await vi.waitFor(() => expect(barColor()).toBe(platform));
  await page.viewport(390, 720);
  await vi.waitFor(() => expect(barColor()).toBe(dark.colors.background));
  await router.navigate({ to: '/agent' });
  await vi.waitFor(() => expect(barColor()).toBe(platform));
});
