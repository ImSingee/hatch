/**
 * The screens in a browser: each is a file of its own, loaded with the parts
 * of NSH's engine only it needs. The first download then holds neither, which
 * takes 30 % off it (`docs/web-ui.md`).
 */
// oxlint-disable local/no-dynamic-import -- `nsh` makes a file of each.
import { View, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Each,
  EmptyState,
  IconAlertTriangle,
  IconRefresh,
  Page,
  Skeleton,
  Stack,
  signal,
} from '@hatch/ui';
import type { AppPartPlace, LinkTarget, SettingsPage } from '../core/links';
import { browser } from '../host/browser';
import type { Screens } from './screens';

type State<P> =
  | { kind: 'loading' }
  | { kind: 'ready'; Screen: (props: P) => JSX.Element }
  /** `outdated`: the instance has another build, without this page's files. */
  | { kind: 'failed'; outdated: boolean };

type Lazy<P> = ((props: P) => JSX.Element) & {
  /** Loads the screen, once; settles when it is there or has failed. */
  load: () => Promise<void>;
};

/** `title`: of a whole page; without one the screen is a part of a page. */
export function lazy<P extends object>(
  file: () => Promise<(props: P) => JSX.Element>,
  title?: () => string,
): Lazy<P> {
  const state = signal<State<P>>({ kind: 'loading' });
  let loading: Promise<void> | null = null;
  const load = () => {
    loading ??= file().then(
      (Screen) => {
        state.set({ kind: 'ready', Screen });
      },
      async (error: unknown) => {
        console.warn(`platform-ui: a screen did not load: ${String(error)}`);
        const outdated = (await browser?.isOutdated()) ?? false;
        loading = null;
        state.set({ kind: 'failed', outdated });
      },
    );
    return loading;
  };
  const again = () => {
    state.set({ kind: 'loading' });
    void load();
  };
  const framed = (content: JSX.Element) =>
    title ? (
      <Page title={title()} hideTitle>
        {content}
      </Page>
    ) : (
      <View class="flex-1 self-stretch p-4">{content}</View>
    );
  const Loaded = (props: P) => {
    // One that failed before the user came here is tried again.
    if (untracked(state).kind === 'failed') again();
    else void load();
    const build = (now: State<P>) => {
      switch (now.kind) {
        case 'ready':
          return <now.Screen {...props} />;
        case 'loading':
          return framed(
            <Stack gap="md">
              <Skeleton />
              <Skeleton />
              <Skeleton />
            </Stack>,
          );
        case 'failed':
          return framed(
            <EmptyState
              icon={now.outdated ? IconRefresh : IconAlertTriangle}
              title={
                now.outdated ? t('app.updatedTitle') : t('app.loadFailedTitle')
              }
              description={
                now.outdated
                  ? t('app.updatedDescription')
                  : t('app.loadFailedDescription')
              }
              action={
                now.outdated
                  ? { label: t('app.reload'), onPress: () => browser?.reload() }
                  : { label: t('app.retry'), onPress: again }
              }
            />,
          );
      }
    };
    return <Each of={[state()]}>{(now) => untracked(() => build(now()))}</Each>;
  };
  return Object.assign(Loaded, { load });
}

export const lazyScreens = {
  AboutHatch: lazy(
    () => import('./AboutHatch').then((file) => file.AboutHatch),
    () => t('about.title'),
  ),
  Account: lazy(
    () => import('./Account').then((file) => file.Account),
    () => t('account.title'),
  ),
  Agent: lazy(
    () => import('./Agent').then((file) => file.Agent),
    () => t('agent.title'),
  ),
  AgentRunner: lazy(
    () => import('./AgentRunner').then((file) => file.AgentRunner),
    () => t('runner.title'),
  ),
  AiProviders: lazy(
    () => import('./AiProviders').then((file) => file.AiProviders),
    () => t('providers.title'),
  ),
  AnnouncementTexts: lazy(() =>
    import('./AnnouncementTexts').then((file) => file.AnnouncementTexts),
  ),
  AppMarkdown: lazy(() =>
    import('./app-markdown').then((file) => file.AppMarkdown),
  ),
  AppPart: lazy(
    () => import('./AppPart').then((file) => file.AppPartPage),
    () => t('appDetails.title'),
  ),
  Appearance: lazy(
    () => import('./Appearance').then((file) => file.Appearance),
    () => t('appearance.title'),
  ),
  Apps: lazy(
    () => import('./Apps').then((file) => file.Apps),
    () => t('apps.title'),
  ),
  Backends: lazy(
    () => import('./Backends').then((file) => file.Backends),
    () => t('backends.title'),
  ),
  BesideApp: lazy(() => import('./BesideApp').then((file) => file.BesideApp)),
  Builder: lazy(
    () => import('./Builder').then((file) => file.Builder),
    () => t('builder.title'),
  ),
  Chat: lazy(() => import('./Chat').then((file) => file.Chat)),
  ChooseInstance: lazy(() =>
    import('./Instances').then((file) => file.ChooseInstance),
  ),
  Desk: lazy(
    () => import('./Desk').then((file) => file.Desk),
    () => t('desk.title'),
  ),
  Executions: lazy(
    () => import('./Executions').then((file) => file.Executions),
    () => t('executions.title'),
  ),
  Instances: lazy(() => import('./Instances').then((file) => file.Instances)),
  Me: lazy(
    () => import('./Me').then((file) => file.Me),
    () => t('me.title'),
  ),
  NewChat: lazy(() => import('./NewChat').then((file) => file.NewChat)),
  Notifications: lazy(
    () => import('./Notifications').then((file) => file.Notifications),
    () => t('notifications.title'),
  ),
  QuickChat: lazy(() => import('./QuickChat').then((file) => file.QuickChat)),
  Standalone: lazy(() =>
    import('./Standalone').then((file) => file.Standalone),
  ),
  StandaloneSignIn: lazy(() =>
    import('./Standalone').then((file) => file.StandaloneSignIn),
  ),
  Tasks: lazy(
    () => import('./Tasks').then((file) => file.Tasks),
    () => t('tasks.title'),
  ),
  Tailscale: lazy(
    () => import('./Tailscale').then((file) => file.Tailscale),
    () => t('tailscale.title'),
  ),
  DeliverySettings: lazy(
    () => import('./DeliverySettings').then((file) => file.DeliverySettings),
    () => t('notifications.settings.title'),
  ),
  Users: lazy(
    () => import('./Users').then((file) => file.Users),
    () => t('users.title'),
  ),
} satisfies Screens;

const settings: Record<SettingsPage, Lazy<never>> = {
  about: lazyScreens.AboutHatch,
  account: lazyScreens.Account,
  'agent-runner': lazyScreens.AgentRunner,
  appearance: lazyScreens.Appearance,
  backends: lazyScreens.Backends,
  builder: lazyScreens.Builder,
  notifications: lazyScreens.DeliverySettings,
  providers: lazyScreens.AiProviders,
  tailscale: lazyScreens.Tailscale,
  users: lazyScreens.Users,
};

/** The parts of an App whose pages have Markdown. */
const READS: AppPartPlace['part'][] = ['api', 'docs'];

/** What a page opened at `target` shows first. */
function firstOf(target: LinkTarget | null): Lazy<never>[] {
  const {
    Agent,
    AppMarkdown,
    AppPart,
    Apps,
    Chat,
    Desk,
    Executions,
    Me,
    NewChat,
    Notifications,
    Tasks,
  } = lazyScreens;
  switch (target?.kind) {
    case 'agent':
      return [Agent, target.chatId ? Chat : NewChat];
    case 'appDetails':
      if (!target.place) return [Apps];
      return READS.includes(target.place.part)
        ? [Apps, AppPart, AppMarkdown]
        : [Apps, AppPart];
    case 'app':
    case 'apps':
      return [Apps];
    case 'appTasks':
      return [Apps, Tasks];
    case 'executions':
      return [Apps, Executions];
    case 'notifications':
      return [Notifications];
    case 'me':
      return target.page ? [Me, settings[target.page]] : [Me];
    default:
      return [Desk];
  }
}

/**
 * Loads what a page opened at `target` shows first, at once: the session and
 * the rest of the page do not have to be there. Then the other sections, one
 * after the other, so that they open without a wait, and still do once the
 * instance has another build. Not the pages of the settings, of an App's
 * tasks and of all runs, nor the chat on the Desk: few visits show one.
 */
export async function loadScreens(target: LinkTarget | null): Promise<void> {
  const { Agent, Apps, BesideApp, Chat, Desk, Me, NewChat, Notifications } =
    lazyScreens;
  await Promise.all(firstOf(target).map(({ load }) => load()));
  // What the first screen asks the instance for goes first.
  await new Promise((resolve) => setTimeout(resolve, 1000));
  for (const { load } of [
    Apps,
    Agent,
    Desk,
    Me,
    BesideApp,
    NewChat,
    Chat,
    Notifications,
  ])
    await load();
}
