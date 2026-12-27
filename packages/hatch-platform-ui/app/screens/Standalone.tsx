/**
 * The application of one App (`hello`'s `app`): the App in the whole
 * window, with no sections, list or Desk; signed out, the sign-in to its
 * instance. The host runs only this App here and hands every link to
 * anything else to Hatch itself. On a phone, Settings shows over it.
 */
import {
  Storage,
  View,
  cleanup,
  computed,
  effect,
  platform,
  safeArea,
  untracked,
} from 'nsh';
import { t } from 'nsh/i18n';
import {
  Each,
  EmptyState,
  IconAlertTriangle,
  IconApps,
  IconArchive,
  Page,
  Skeleton,
  Stack,
  Toast,
  signal,
} from '@hatch/ui';
import { elsewhere, needsOpen, sessionOf } from '../core/app-sessions';
import type { AppSummary } from '../core/apps';
import type { Language } from '../core/account';
import { Instance } from '../core/instance';
import { linkTarget } from '../core/links';
import type { HostApi, HostInstances, HostPush } from '../host/api';
import type {
  HostSession,
  InstancesListResponse,
  StandaloneApp,
} from '../host/contract';
import { appActions } from './app-actions';
import { Detail, viewOf } from './Apps';
import { createApps } from './apps-state';
import { errorText } from './context';
import { SignIn } from './Instances';
import { createLanguage } from './language-state';
import { followPlatform } from './platform-events';
import { WithSettings } from './StandaloneSettings';

/** The sign-in of an engine without a session: the instance is the App's. */
export function StandaloneSignIn(props: {
  host: HostApi;
  instances: HostInstances;
  app: StandaloneApp;
}) {
  const list = signal<InstancesListResponse | null>(null);
  // Only for the note that the last session ended.
  props.instances.list().then(
    (read) => list.set(read),
    (error) => console.warn(`platform-ui: no instances: ${String(error)}`),
  );
  const settings = signal(false);
  return (
    <WithSettings
      host={props.host}
      app={props.app}
      slug={() => props.app.slug}
      session={null}
      open={settings}
      onOpen={(open) => settings.set(open)}
      appShown={() => false}
    >
      <SignIn
        host={props.host}
        instances={props.instances}
        origin={props.app.origin}
        title={t('standalone.signInTitle', { name: props.app.name })}
        saved={() =>
          list()?.instances.find(
            (instance) => instance.origin === props.app.origin,
          ) ?? null
        }
        onGone={() => undefined}
      />
    </WithSettings>
  );
}

/** What this device keeps of the user's own choice about notifications. */
const pushKey = (userId: string) => `standalone.push.${userId}`;
const NOTED = 'standalone.settingsNoted';

/** The host's push for Settings, which keeps what the user chose there, also
 * when the instance does not answer: the host turns notifications off later
 * then, and the next start must not turn them on again. */
function keepingChoice(push: HostPush, userId: string): HostPush {
  return {
    ...push,
    async set(enabled) {
      await Storage.setItem(pushKey(userId), enabled ? 'on' : 'off');
      return push.set(enabled);
    },
  };
}

/** On a phone, once the App runs. Its notifications are on unless this user
 * turned them off, also after signing in again; the system asks the user the
 * first time. Then, once: where Settings is, as nothing on screen shows it. */
async function welcome(host: HostApi, userId: string) {
  const { push } = host;
  try {
    if (push && (await Storage.getItem(pushKey(userId))) !== 'off') {
      const state = await push.get();
      if (!state.enabled && state.permission !== 'denied') await push.set(true);
    }
  } catch (error) {
    // Settings shows them off; the next start tries again.
    console.warn(`platform-ui: notifications not on: ${String(error)}`);
  }
  if (await Storage.getItem(NOTED)) return;
  Toast.show({ title: t('standalone.settingsNote'), duration: 12 });
  await Storage.setItem(NOTED, '1');
}

/** The App's session here: opened by itself, at a link's route, and again
 * in a newer version when the user asks. */
function createStandalone(
  ctx: { host: HostApi; instance: Instance },
  own: StandaloneApp,
  /** The user asked for the App: it comes back over anything else. */
  toApp: () => void,
) {
  const { host } = ctx;
  const state = createApps(ctx);
  cleanup(state.dispose);
  const actions = appActions(ctx, state);
  const session = () => sessionOf(state.sessions(), own.id);
  const running = () => session()?.kind === 'running';
  const app = computed<AppSummary | null>(
    () =>
      [...state.apps(), ...state.departed()].find(
        (entry) => entry.id === own.id,
      ) ?? null,
  );

  /** What a link asked for, until the App opens: its route, and the slug
   * the link has for the App, with its id perhaps. */
  type Asked = { slug: string; route: string; appId?: string };
  let asked: Asked | null = null;
  /** The route `link` asks of `now`. A link with another slug is to another
   * App (the host opens it in Hatch), which took the one this App had when
   * its application was made; unless it names this App by id. */
  const routeIn = (now: AppSummary, link: Asked | null) =>
    link && (link.slug === now.slug || link.appId === own.id) ? link.route : '';
  /** The App opened, or the user closed what did: from then on it opens
   * when they ask. */
  let begun = false;
  /** The live version it runs, to tell when a newer one is live. */
  let version: number | null = null;
  /** The toast that offers it. */
  let offer: string | null = null;
  /** Opens what the list says is live. The list may be old, and another
   * version live since: `again` reads it first, while the App shows as
   * opening. */
  const start = (again: boolean) => {
    const listed = untracked(app);
    if (!listed?.live) return;
    begun = true;
    const link = asked;
    asked = null;
    const route = routeIn(listed, link);
    // One that runs is shown where it is, unless the link names another page
    // than it was opened at: it starts again there, as in Hatch's Apps.
    if (elsewhere(untracked(state.sessions), listed.id, route)) {
      asked = link;
      return void reload();
    }
    if (!needsOpen(untracked(state.sessions), listed.id)) return;
    state.open(listed, route, async () => {
      if (again) await state.refresh();
      const now = untracked(app) ?? listed;
      version = now.version;
      return { app: now, route: routeIn(now, link) };
    });
  };
  const open = async () => {
    if (untracked(app)?.live) return start(true);
    // Nothing to open that is known of.
    await state.refresh();
    start(false);
  };
  // At once, and as soon as there is something to open: the instance
  // answered after all, or the App was deployed.
  effect(() => {
    const now = app();
    if (now?.live && now.status !== 'archived' && !begun)
      untracked(() => start(false));
  });
  const reload = async () => {
    const now = untracked(app);
    if (offer) Toast.dismiss(offer);
    if (!now) return state.refresh();
    if (await actions.close(now, false)) await open();
    // It runs as before, where it was.
    else asked = null;
  };
  effect(() => {
    const now = app();
    if (!running() || now?.version == null || version === null) return;
    if (now.version === version) return;
    version = now.version;
    offer = untracked(() =>
      Toast.show({
        title: t('standalone.newVersion', { name: now.name }),
        action: {
          label: t('standalone.reload'),
          onPress: () => {
            toApp();
            void reload();
          },
        },
        // Later there is Reload in the menu (on a phone, behind the app's
        // icon), or the next start.
        duration: 30,
      }),
    );
  });

  const go = (link: Asked) => {
    toApp();
    asked = link;
    if (begun) void open();
  };
  if (host.apps) cleanup(host.apps.onNavigate(go));
  if (host.links)
    cleanup(
      host.links.onOpen((event) => {
        const target = linkTarget(event.path, ctx.instance.origin);
        // The host opens the others in Hatch.
        if (target?.kind === 'app') go(target);
      }),
    );
  if (host.commands)
    cleanup(
      host.commands.onCommand(({ command }) => {
        if (command === 'reload') {
          toApp();
          void reload();
        } else if (command === 'openInBrowser')
          actions.inBrowser(untracked(app) ?? { slug: own.slug });
      }),
    );

  return {
    state,
    actions: { ...actions, open: () => void open() },
    app,
    running,
  };
}

/** The App for one user: built again when the host signs in as another. */
export function Standalone(props: {
  host: HostApi;
  session: NonNullable<HostSession>;
  token: () => string | null;
  app: StandaloneApp;
  /** The host's `session.expired`, once per token. */
  expired: (token: string | null) => void;
  showIn: (language: Language | null) => void;
  /** The language shown already, when the host kept one. */
  kept: Language | null | undefined;
}) {
  const { host, app: own } = props;
  const instance = new Instance({
    origin: props.session.origin,
    token: props.token,
    onUnauthenticated: props.expired,
  });
  cleanup(() => instance.dispose());
  const ctx = { host, instance };
  const language = createLanguage(ctx, props.showIn, props.kept);
  void language.load();
  cleanup(language.dispose);
  // Picked on another device, or on the web: the App and what the host draws
  // around it change at once. The desktop host follows it by itself.
  const { themeChanged } = host;
  if (themeChanged && !platform.desktop)
    cleanup(
      followPlatform(
        { instance, token: props.token },
        { onThemeChanged: themeChanged },
      ),
    );

  const settings = signal(false);
  const { state, actions, app, running } = createStandalone(ctx, own, () =>
    settings.set(false),
  );
  let welcomed = platform.desktop;
  effect(() => {
    if (welcomed || !running() || !host.commands) return;
    welcomed = true;
    welcome(host, props.session.user.id).catch((error) =>
      console.warn(`platform-ui: no welcome: ${String(error)}`),
    );
  });
  const appShown = () => {
    const now = app();
    return now !== null && viewOf(state, now).startsWith('embedded:');
  };
  const view = () => {
    const now = app();
    if (now)
      return now.status === 'archived' && !running() ? 'archived' : 'app';
    if (state.loading()) return 'loading';
    return state.loadFailed() ? 'unreachable' : 'gone';
  };
  /** Words in the App's place, in the middle and clear of the status bar:
   * the App itself has the whole screen, and a page its own insets. */
  const says = () => !appShown() && view() !== 'loading';
  const build = (key: string) => {
    switch (key) {
      case 'app':
        return (
          <Detail
            app={() => app() as AppSummary}
            actions={actions}
            bare
            centered
          />
        );
      case 'loading':
        return (
          <Page title={own.name} hideTitle>
            <Stack gap="md">
              <Skeleton />
              <Skeleton />
              <Skeleton />
            </Stack>
          </Page>
        );
      case 'archived':
        return (
          <EmptyState
            icon={IconArchive}
            title={t('standalone.archivedTitle', { name: own.name })}
            description={t('standalone.archivedDescription')}
          />
        );
      case 'unreachable':
        return (
          <EmptyState
            icon={IconAlertTriangle}
            title={t('standalone.unreachableTitle', { name: own.name })}
            description={errorText(state.loadFailed())}
            action={{
              label: t('app.retry'),
              onPress: () => void state.refresh(),
            }}
          />
        );
      default:
        return (
          <EmptyState
            icon={IconApps}
            title={t('standalone.goneTitle', { name: own.name })}
            description={
              platform.desktop
                ? t('standalone.goneDescriptionDesktop')
                : t('standalone.goneDescription')
            }
          />
        );
    }
  };
  const { user } = props.session;
  return (
    <WithSettings
      host={{ ...host, push: host.push && keepingChoice(host.push, user.id) }}
      app={own}
      slug={() => app()?.slug ?? own.slug}
      session={{ instance, language, user }}
      open={settings}
      onOpen={(open) => settings.set(open)}
      appShown={appShown}
    >
      <View
        class={`flex-1 self-stretch ${says() ? 'justify-center' : ''}`}
        style={{ paddingTop: says() ? safeArea().top : 0 }}
      >
        <Each of={[view()]}>{(key) => untracked(() => build(key()))}</Each>
      </View>
    </WithSettings>
  );
}
