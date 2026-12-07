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
  nativeComponent,
  untracked,
} from 'nsh';
import { t } from 'nsh/i18n';
import {
  Button,
  Each,
  EmptyState,
  IconAlertTriangle,
  IconApps,
  IconExternalLink,
  IconLoader2,
  IconPlayerPlay,
  IconRefresh,
  IconRocket,
  IconButton,
  IconX,
  ListDetailPage,
  Toast,
  signal,
} from '@hatch/ui';
import type { BadgeProps, ListItemProps } from '@hatch/ui';
import { heldApps, sessionOf } from '../core/app-sessions';
import type { AppSession } from '../core/app-sessions';
import { appPageUrl, shownApps } from '../core/apps';
import type { AppSummary } from '../core/apps';
import { APP_SURFACE_COMPONENT } from '../host/contract';
import { attacher, createApps } from './apps-state';
import type { AppsState } from './apps-state';
import type { Ctx } from './context';
import { errorText, randomId } from './context';

/** The host's view of a running App session (`apps.attach`). */
const AppSurface = nativeComponent<{ viewId: string }>(APP_SURFACE_COMPONENT, {
  props: ['viewId'],
});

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

/** Why an open failed, by the host's code. */
function openErrorText(code: string): string {
  switch (code) {
    case 'not_found':
      return t('apps.error.notFound');
    case 'not_deployed':
      return t('apps.error.notDeployed');
    case 'unsupported_runtime':
      return t('apps.error.unsupportedRuntime');
    case 'package_unavailable':
      return t('apps.error.packageUnavailable');
    case 'untrusted_package':
      return t('apps.error.untrustedPackage');
    case 'incompatible_package':
      return t('apps.error.incompatiblePackage');
    case 'too_many':
      return t('apps.error.tooMany');
    case 'no_frontend':
      return t('apps.error.noFrontend');
    default:
      return t('apps.error.generic');
  }
}

/** The host's view, attached once it is laid out; a new view (the pane
 * crossed the wide/narrow width, the App opened again) attaches again. */
function AttachedSurface(props: {
  sessionId: string;
  attach: (sessionId: string, viewId: string) => Promise<boolean>;
  onGone: (sessionId: string) => void;
  onFailed: (sessionId: string) => void;
}) {
  const viewId = `hatch-app-${randomId()}`;
  const once = attacher(
    untracked(() => props.sessionId),
    viewId,
    props.attach,
    props.onGone,
    props.onFailed,
  );
  cleanup(() => once.stop());
  return (
    <AppSurface
      viewId={viewId}
      class="flex-1 self-stretch"
      onLayout={once.onLayout}
    />
  );
}

/** What the screen does with an App, beside its state. */
type AppActions = {
  state: AppsState;
  open: (app: AppSummary) => void;
  close: (app: AppSummary) => void;
  showAgain: (app: AppSummary, route?: string) => void;
  inBrowser: (app: AppSummary) => void;
};

/** What the detail shows of an App, by kind: each kind is built once (a
 * live build would make the host's view again, and attach it again, on
 * every change of any App's session). */
function Detail(props: { app: () => AppSummary; actions: AppActions }) {
  const { app } = props;
  const { state, open, close, showAgain, inBrowser } = props.actions;
  const { hostApps, sessions, ended, unattached } = state;
  const name = () => app().name;
  const session = () => sessionOf(sessions(), app().id);
  const view = computed((): string => {
    const current = app();
    if (!current.live) return `undeployed:${current.status}`;
    if (!hostApps) return 'no-runtime';
    const now = session();
    if (now === null) return `closed:${ended()[current.id] ?? ''}`;
    if (now.kind !== 'running') return now.kind;
    if (now.presentation === 'external' || !hostApps.attach)
      return `external:${now.sessionId}`;
    return unattached().has(now.sessionId)
      ? `unattached:${now.sessionId}`
      : `embedded:${now.sessionId}`;
  });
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
        return (
          <EmptyState
            icon={IconLoader2}
            tone="accent"
            title={t('apps.opening', { name: name() })}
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
            description={openErrorText(failure()?.code ?? '')}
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
            <View class="flex-row justify-end px-2 pb-1">
              <Button
                label={t('apps.close')}
                kind="subtle"
                size="sm"
                icon={IconX}
                onPress={() => close(current)}
              />
            </View>
            <AttachedSurface
              sessionId={rest}
              attach={hostApps.attach}
              onGone={state.gone}
              onFailed={state.attachFailed}
            />
          </>
        ) : undefined;
    }
  };
  return (
    <View class="flex-1 self-stretch">
      <Each of={[view()]}>{(key) => untracked(() => build(key()))}</Each>
    </View>
  );
}

/** An App a link elsewhere opens (a notification's), at its route. */
export type AppLink = { slug: string; route: string };

export function Apps(props: {
  ctx: Ctx;
  /** A link to open, once the Apps are listed. */
  link?: () => AppLink | null;
  /** The link was handled. */
  onLink?: () => void;
}) {
  const { ctx } = props;
  const state = createApps(ctx);
  cleanup(() => state.dispose());
  const { apps, departed, loading, loadFailed, sessions, icons, refresh } =
    state;
  const query = signal('');
  const selected = signal<string | null>(null);

  const actions: AppActions = {
    state,
    open: (app) => state.open(app),
    close: (app) => {
      state.close(app).catch((error) => {
        Toast.error(t('apps.closeFailed'), errorText(error));
      });
    },
    showAgain: (app, route) => {
      state
        .showAgain(app, route)
        .then((answer) => {
          if (answer && 'error' in answer)
            Toast.error(
              t('apps.openFailedTitle', { name: app.name }),
              openErrorText(answer.error.code),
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

  const select = (id: string | null) => {
    selected.set(id);
    const app = id
      ? [...untracked(apps), ...untracked(departed)].find(
          (entry) => entry.id === id,
        )
      : null;
    if (app) state.open(app);
  };

  // A link opens its App here when the host runs Apps and it is listed;
  // else the instance's page for it, which also follows a renamed slug.
  effect(() => {
    const link = props.link?.();
    if (!link || loading()) return;
    const listed = apps().find((app) => app.slug === link.slug);
    // An App still opening takes no route yet: the link waits until its
    // session runs (Show again goes there) or the open failed (opened
    // again, at the route).
    if (listed && sessionOf(state.sessions(), listed.id)?.kind === 'opening')
      return;
    untracked(() => {
      props.onLink?.();
      if (listed && listed.live && ctx.host.apps) {
        // A search left in the list would hide it, and its detail with it.
        query.set('');
        selected.set(listed.id);
        state.open(listed, link.route);
        actions.showAgain(listed, link.route);
        return;
      }
      const page = `${ctx.instance.origin}/app/${encodeURIComponent(
        link.slug,
      )}/${link.route ? `#${link.route}` : ''}`;
      ctx.host
        .openUrl(page)
        .catch((error) => Toast.error(t('apps.openFailed'), errorText(error)));
    });
  });

  const rowActions = (
    app: AppSummary,
    session: AppSession | null,
  ): Pick<ListItemProps, 'menu' | 'swipeActions'> => {
    const running = session?.kind === 'running';
    return {
      swipeActions: running
        ? [
            {
              label: t('apps.close'),
              icon: IconX,
              destructive: true,
              onPress: () => actions.close(app),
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
        {
          label: t('apps.openInBrowser'),
          icon: IconExternalLink,
          disabled: !app.live,
          onSelect: () => actions.inBrowser(app),
        },
        ...(running
          ? [
              'separator' as const,
              {
                label: t('apps.close'),
                icon: IconX,
                destructive: true,
                onSelect: () => actions.close(app),
              },
            ]
          : []),
      ],
    };
  };

  const shown = () =>
    shownApps(apps(), query(), locale(), heldApps(sessions()), departed());

  return (
    <ListDetailPage
      title={t('apps.title')}
      actions={
        <IconButton
          icon={IconRefresh}
          label={t('apps.refresh')}
          onPress={() => void refresh()}
        />
      }
      search={{
        value: query(),
        onChange: (value) => query.set(value),
        placeholder: t('apps.search'),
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
              }
      }
      renderItem={(app) => {
        const session = sessionOf(sessions(), app.id);
        return {
          title: app.name,
          avatar: {
            name: app.name,
            src: (app.iconPath && icons()[app.iconPath]) || undefined,
            shape: 'tile',
            colorKey: app.id,
          },
          status:
            session?.kind === 'running'
              ? { tone: 'success', label: t('apps.running') }
              : session?.kind === 'opening'
                ? { tone: 'accent', label: t('apps.openingShort') }
                : session?.kind === 'failed'
                  ? { tone: 'danger', label: t('apps.failedShort') }
                  : undefined,
          badge: stateBadge(app),
          ...rowActions(app, session),
        };
      }}
      detailTitle={(app) => app.name}
      detailScroll={false}
      renderDetail={(app) => <Detail app={app} actions={actions} />}
    />
  );
}
