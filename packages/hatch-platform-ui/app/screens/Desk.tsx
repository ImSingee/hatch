/**
 * The Desk, as the Web Desk and the Mobile home show it: the widgets of a
 * dashboard, one dashboard at a time with dots to page between them,
 * refreshed now or every so often, and the pinned Apps. A native widget
 * runs as a session of its App on the host, shown in its
 * card; a web widget in a web view signed in to the instance. Widgets run
 * only while the Desk is on screen. Pushed over it, the Dashboards page
 * makes, orders and deletes dashboards, and the editor changes the widgets
 * of the one on show.
 */
import {
  Scroll,
  Storage,
  Text as BaseText,
  View,
  cleanup,
  effect,
  lifecycle,
  locale,
  platform,
  untracked,
  windowSize,
} from 'nsh';
import type { JSX } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import { t } from 'nsh/i18n';
import {
  Button,
  Card,
  Each,
  EmptyState,
  IconAlertTriangle,
  IconApps,
  IconArrowLeft,
  IconArrowRight,
  IconExternalLink,
  IconDashboard,
  IconPencil,
  IconPin,
  IconPlus,
  IconX,
  IconRefresh,
  IconSettings,
  IconClock,
  IconButton,
  IconInfoCircle,
  IconSparkles,
  IconTile,
  IconTileGrid,
  If,
  List,
  ListItem,
  Menu,
  NavStack,
  Page,
  PageDots,
  Row,
  Section,
  Sheet,
  Skeleton,
  Stack,
  Text,
  Tile,
  TileGrid,
  Toast,
  createNavStack,
  memo,
  onScreen,
  signal,
  Avatar,
  IconChevronRight,
} from '@hatch/ui';
import {
  AddIconTile,
  ThemeScope,
  currentPane,
  SIDEBAR_WIDTH,
  SectionsContext,
  deskPhone,
  nameWindow,
  Glyph,
  PhonePageContext,
  RowMenu,
  splitAtFold,
} from '@hatch/ui/surfaces';
import type { PhonePage } from '@hatch/ui/surfaces';
import type { MenuEntry, IconTileIcon } from '@hatch/ui';
import type { AppSummary, AppTarget } from '../core/apps';
import { managePlace } from '../core/links';
import type { TasksPage } from '../core/links';
import { AppDetails } from './AppDetails';
import { OnDesk } from './OnDesk';
import type { ManagePlace } from './OnDesk';
import { DashboardEditor } from './DashboardEditor';
import { Dashboards } from './Dashboards';
import { createDashboardDialogs } from './dashboard-dialogs';
import { PartRoute } from './PartRoute';
import type { DetailsTarget, PartTarget } from './AppDetails';
import type { Screens } from './screens';
import { IDEAS } from './ideas';
import {
  COLUMNS,
  REFRESH_PRESETS,
  breakpointOf,
  pinTarget,
  placesAt,
} from '../core/desk';
import type {
  Breakpoint,
  DeskChange,
  DeskWidget,
  PinnedApp,
  TilePlace,
} from '../core/desk';
import type { Ctx } from './context';
import { titleSearch } from './Search';
import { errorText, isCancelled } from './context';
import { createDesk } from './desk-state';
import type { DeskState } from './desk-state';
import type { PinsState } from './pins-state';
import { DeskModeContext } from './desk-mode';
import { AddPanel, EditedCard, EditorHeading } from './desk/DeskEditor';
import { DeskLayout, STACKED, ULTRAWIDE } from './desk/DeskLayout';
import {
  DeskEmpty,
  DeskHeading,
  DeskToolbar,
  HeadingActions,
  TodayPanel,
  WidgetPanel,
} from './desk/DeskParts';
import { Empty, PANEL } from './desk/kit';
import { shownLayout } from '../core/dashboard-draft';
import { ROW_STEP, createWidgetDrag } from './dashboard-drag';
import type { DashboardEditor as DashboardDraftEditor } from './dashboard-editor-state';
import { Movable, MovableTiles } from './Movable';
import { createPinDialog } from './pin-dialog';
import { AttachedSurface } from './surface';
import { TodayRuns } from './TodayRuns';
import { WebWidget } from './WebWidget';
import { WidgetProblem } from './WidgetProblem';
import { WidgetPages } from './WidgetPages';
import type { WantedWidget } from './widgets-state';

/** A widget keeps running this long after the Desk leaves the screen, so
 * a quick look elsewhere does not restart it (the Web's grace). */
const OFF_SCREEN_STOP_MS = 1500;

/** Where this device keeps that a phone's Desk shows all widgets in one
 * column. */
const IN_COLUMN_KEY = 'hatch.platform-ui.widgets-in-column';

/** How wide each layout is edited: as on a screen that has it, or as narrow
 * as that layout gets. */
const EDITED_WIDTHS: Readonly<
  Record<Breakpoint, { min: number; max: number }>
> = {
  desktop: { min: 960, max: 1200 },
  tablet: { min: 600, max: 768 },
  mobile: { min: 280, max: 390 },
};

/** Around the widgets while they are edited, in points. */
const EDITED_EDGE = 14;

/** From this width on, the Desk has a column beside the widgets: a chat to
 * start and what ran today. It is the app's width, with the sections'
 * sidebar where there is one: the widgets keep the 960 their desktop layout needs
 * (`breakpointOf`), and some to spare. React waits for 1920, with a column
 * for each. */
const COLUMN_FROM = 1680;

/** The room between the widgets and the pins over a fold, and the narrowest
 * either may be. */
const FOLD_GAP = 16;
const FOLD_MIN = 320;
/** Between the two without a fold, and the page's own edge. */
const HALVES_GAP = 20;
const PAGE_EDGE = 20;
/** What is above and under the widgets of an open fold, whose dots are at the
 * display's end. */
const AROUND_WIDGETS = 210;

/** How long another width must last before the widgets are laid out anew. */
const SETTLE_MS = 400;

/** One thing to do later: the last one asked for. */
function latest() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => clearTimeout(timer);
  return {
    stop,
    after(ms: number, run: () => void) {
      stop();
      timer = setTimeout(run, ms);
    },
  };
}

/** The greeting for the hour, as the Mobile home has it. */
function greeting(hour: number): string {
  return hour < 5
    ? t('desk.goodEvening')
    : hour < 12
      ? t('desk.goodMorning')
      : hour < 18
        ? t('desk.goodAfternoon')
        : t('desk.goodEvening');
}

/** How often a dashboard refreshes, in the user's language: `Every 5 min`.
 * Through the catalogs, as the runtime's `Intl` writes units in English
 * whatever the language. */
function intervalText(seconds: number): string {
  const count = (value: number) =>
    new Intl.NumberFormat(locale()).format(value);
  if (seconds % 3600 === 0)
    return t('desk.intervalHours', { count: count(seconds / 3600) });
  if (seconds % 60 === 0)
    return t('desk.intervalMinutes', { count: count(seconds / 60) });
  return t('desk.intervalSeconds', { count: count(seconds) });
}

/** Why a widget the host runs is not showing, by the host's code. */
function widgetErrorText(code: string): string {
  switch (code) {
    case 'start_timeout':
      return t('desk.widget.startTimeout');
    case 'too_many':
      return t('desk.widget.tooMany');
    case 'unsupported_runtime':
      return t('desk.widget.unsupported');
    case 'package_unavailable':
      return t('apps.error.packageUnavailable');
    case 'untrusted_package':
      return t('apps.error.untrustedPackage');
    case 'incompatible_package':
      return t('apps.error.incompatiblePackage');
    case 'not_deployed':
      return t('apps.error.notDeployed');
    default:
      return t('desk.widget.failed');
  }
}

/** The content of a widget the host runs: the App's view once it runs, else
 * what it is doing. Each kind is built once, as the Apps screen's detail is. */
function HostedWidget(props: { desk: DeskState; widget: DeskWidget }) {
  const { widgets } = props.desk;
  const windows = DeskModeContext();
  const hostApps = props.desk.hostApps;
  const placement = props.widget.id;
  const key = (): string => {
    if (!widgets.supported || !hostApps) return 'unsupported';
    const view = widgets.view(placement);
    switch (view.kind) {
      case 'running':
        return `running:${view.sessionId}`;
      case 'unattached':
        return `unattached:${view.sessionId}`;
      case 'failed':
        return `failed:${view.code}`;
      case 'ended':
        return `ended:${view.reason}`;
      default:
        return 'opening';
    }
  };
  const build = (value: string) => {
    const colon = value.indexOf(':');
    const kind = colon < 0 ? value : value.slice(0, colon);
    const rest = colon < 0 ? '' : value.slice(colon + 1);
    switch (kind) {
      case 'unsupported':
        return (
          <WidgetProblem
            title={t('desk.widget.noHostTitle')}
            description={t('desk.widget.noHostDescription')}
          />
        );
      case 'running':
        return hostApps?.attach ? (
          <Stack gap="xs" grow>
            {windows() || widgets.started().has(rest) ? null : (
              <Text size="sm" tone="muted">
                {t('desk.widget.starting')}
              </Text>
            )}
            <AttachedSurface
              sessionId={rest}
              Surface={hostApps.Surface}
              attach={hostApps.attach}
              onGone={widgets.gone}
              onFailed={widgets.attachFailed}
            />
          </Stack>
        ) : null;
      case 'unattached':
        return (
          <WidgetProblem
            app={props.widget.appName}
            title={t('desk.widget.attachFailed')}
            onRetry={() => widgets.retryAttach(rest)}
          />
        );
      case 'failed':
      case 'ended':
        return (
          <WidgetProblem
            app={props.widget.appName}
            title={
              kind === 'failed'
                ? widgetErrorText(rest)
                : rest === 'crashed'
                  ? t('desk.widget.crashed')
                  : t('desk.widget.stopped')
            }
            onRetry={() => widgets.retry(placement)}
          />
        );
      default:
        return <Skeleton lines={2} />;
    }
  };
  return (
    <View class="flex-1 self-stretch">
      <Each of={[key()]}>{(value) => untracked(() => build(value()))}</Each>
    </View>
  );
}

/** One widget's card: its name, its App, and what it shows. The card is
 * made for a placement and the way its App draws it; names follow reads. */
/** A widget's head on a phone: its App's icon, its name, and the App it is
 * from, which a press anywhere on it opens. Holding it offers a refresh of
 * this widget alone. */
function PhoneWidgetHead(props: {
  name: string;
  app: string;
  icon: IconTileIcon;
  refresh: (() => void) | null;
  open: () => void;
}) {
  return (
    <RowMenu
      entries={[
        {
          label: t('desk.widget.open', { app: props.app }),
          icon: IconExternalLink,
          onSelect: props.open,
        },
        {
          label: t('desk.widget.refresh', { name: props.name }),
          icon: IconRefresh,
          disabled: props.refresh === null,
          onSelect: () => props.refresh?.(),
        },
      ]}
    >
      <BaseButton
        class="min-h-9 flex-row items-center gap-2.5 self-stretch rounded-(--radius-sm) px-1.5 active:opacity-60"
        accessibilityLabel={t('desk.widget.open', { app: props.app })}
        onPress={() => props.open()}
      >
        <Avatar
          name={props.icon.name}
          src={props.icon.src}
          colorKey={props.icon.colorKey}
          shape="tile"
          size="sm"
          decorative
        />
        <BaseText
          // oxlint-disable-next-line jsx-a11y/aria-role -- NSH's role for headings.
          role="header"
          accessibilityLevel={2}
          class="min-w-0 flex-1 truncate text-control font-heading text-foreground"
        >
          {props.name}
        </BaseText>
        <BaseText class="min-w-0 max-w-[45%] truncate text-ios-footnote font-label text-muted-foreground">
          {props.app}
        </BaseText>
        <Glyph icon={IconChevronRight} size="sm" color="muted-foreground" />
      </BaseButton>
    </RowMenu>
  );
}

function WidgetCard(props: {
  desk: DeskState;
  ctx: Ctx;
  widget: () => DeskWidget;
  place: () => TilePlace;
  dashboardId: string;
  refreshTick: () => number;
  openApp: (target: AppTarget) => void;
  /** Over its heading, while it is edited on the desk. */
  bar?: () => (() => JSX.Element) | null;
}) {
  const { desk } = props;
  const windows = DeskModeContext();
  const widget = untracked(props.widget);
  const name = () => props.widget().name;
  const appName = () => props.widget().appName;
  const hosted = desk.widgets.runs(widget);
  /** A widget in a web view says whether it refreshes. */
  const web = signal({ refreshable: false, refreshing: false });
  const webRefresh = signal(0);
  const webLoading = signal(true);
  /** Not one of the dashboard yet: the instance has no page of it. */
  const added = widget.id.startsWith('new-') && widget.runtime === 'web';
  const loading = () => {
    if (!hosted) return widget.runtime === 'web' && !added && webLoading();
    const view = desk.widgets.view(widget.id);
    return (
      view.kind === 'opening' ||
      view.kind === 'idle' ||
      (view.kind === 'running' && !view.started)
    );
  };
  const refresh = () => {
    if (hosted) desk.widgets.refresh(widget.id);
    else webRefresh.set(untracked(webRefresh) + 1);
  };
  const state = () =>
    hosted
      ? desk.widgets.refreshState(widget.id)
      : { supported: web().refreshable, busy: web().refreshing };
  const open = () => {
    const now = props.widget();
    props.openApp({ appId: now.appId, slug: now.appSlug, route: '' });
  };
  /** A web widget draws its own page, in the user's theme or none. */
  const theme = () =>
    widget.runtime === 'native' ? props.ctx.appThemes.of(widget.appId) : null;
  const content = () => (
    <>
      {added ? null : hosted ? (
        <HostedWidget desk={desk} widget={widget} />
      ) : widget.runtime === 'web' ? (
        <WebWidget
          ctx={props.ctx}
          dashboardId={props.dashboardId}
          widget={widget}
          units={() => ({ w: props.place().w, h: props.place().h })}
          refreshTick={() => props.refreshTick() + webRefresh()}
          onState={(next) => web.set(next)}
          onLoading={(now) => webLoading.set(now)}
        />
      ) : (
        <WidgetProblem
          title={t('desk.widget.unknownRuntime')}
          description={
            widget.runtimeNamed
              ? t('desk.widget.unknownRuntimeDescription')
              : t('desk.widget.instanceOutdated')
          }
        />
      )}
    </>
  );
  const iconPath = () =>
    desk.apps().find((app) => app.id === widget.appId)?.iconPath;
  return (
    <ThemeScope theme={theme}>
      {windows() ? (
        <WidgetPanel
          name={name()}
          app={appName()}
          icon={{
            name: appName(),
            src: (iconPath() && desk.icons()[iconPath()!]) || undefined,
            colorKey: widget.appId,
          }}
          loading={loading()}
          refresh={
            state().supported ? { busy: state().busy, run: refresh } : null
          }
          open={open}
          bar={props.bar?.() ?? null}
        >
          {content()}
        </WidgetPanel>
      ) : deskPhone ? (
        <Card padding="sm" gap="sm">
          <PhoneWidgetHead
            name={name()}
            app={appName()}
            icon={{
              name: appName(),
              src: (iconPath() && desk.icons()[iconPath()!]) || undefined,
              colorKey: widget.appId,
            }}
            refresh={state().supported && !state().busy ? refresh : null}
            open={open}
          />
          {content()}
        </Card>
      ) : (
        <Card
          title={name()}
          description={appName()}
          padding="sm"
          gap="sm"
          actions={
            <Row gap="xs">
              {state().supported ? (
                <IconButton
                  icon={IconRefresh}
                  label={
                    state().busy
                      ? t('desk.widget.refreshing')
                      : t('desk.widget.refresh', { name: name() })
                  }
                  disabled={state().busy}
                  onPress={refresh}
                />
              ) : null}
              <IconButton
                icon={IconExternalLink}
                label={t('desk.widget.open', { app: appName() })}
                onPress={open}
              />
            </Row>
          }
        >
          {content()}
        </Card>
      )}
    </ThemeScope>
  );
}

/** The pinned Apps as icon tiles, as a phone's home screen shows Apps, in
 * the user's order, with a way to pin another, or one once more. */
function Pins(props: {
  desk: DeskState;
  openApp: (target: AppTarget) => void;
  details: (app: DetailsTarget) => void;
}) {
  const { desk } = props;
  const adding = signal(false);
  const editor = createPinDialog(desk);
  const appOf = (pin: PinnedApp) =>
    desk.apps().find((app) => app.id === pin.appId) ?? null;
  const icon = (iconPath: string | null | undefined) =>
    (iconPath && desk.icons()[iconPath]) || undefined;
  const unpin = (pin: PinnedApp) => {
    desk.unpin(pin.id).catch((error) => {
      Toast.error(t('desk.pins.unpinFailed'), errorText(error));
    });
  };
  const pin = (appId: string) => {
    adding.set(false);
    desk.pin(appId).catch((error) => {
      Toast.error(t('desk.pins.pinFailed'), errorText(error));
    });
  };
  /** One more pin of an App is there to have its own name and page. */
  const pinAgain = (appId: string) => {
    adding.set(false);
    desk.pinAgain(appId).then(editor.edit, (error) => {
      Toast.error(t('desk.pins.pinFailed'), errorText(error));
    });
  };
  const moved = (work: Promise<void>) => {
    work.catch((error) => {
      Toast.error(t('desk.pins.moveFailed'), errorText(error));
    });
  };
  /** Why the Apps to pin are not known: a first read failed. */
  const toPinFailed = (): unknown =>
    desk.appsFailed() && !desk.appsRead()
      ? desk.appsFailed()
      : desk.pinsFailed() && desk.pins() === null
        ? desk.pinsFailed()
        : null;
  /** The Apps with a pin or without one, by name. */
  const toPin = (withPin: boolean) => {
    const pinned = new Set((desk.pins() ?? []).map((entry) => entry.appId));
    return desk
      .apps()
      .filter(
        (app) => app.status !== 'archived' && pinned.has(app.id) === withPin,
      )
      .sort((a, b) => a.name.localeCompare(b.name, locale()));
  };
  const appList = (list: AppSummary[], onPick: (appId: string) => void) => (
    <List
      items={list}
      getKey={(app) => app.id}
      renderItem={(app) => (
        <ListItem
          title={app().name}
          avatar={{
            name: app().name,
            src: icon(app().iconPath),
            shape: 'tile',
            colorKey: app().id,
          }}
          onPress={() => onPick(app().id)}
        />
      )}
    />
  );
  return (
    <Section
      title={deskPhone ? t('apps.title') : t('desk.pins.title')}
      actions={
        deskPhone ? undefined : (
          <IconButton
            icon={IconPlus}
            label={t('desk.pins.add')}
            onPress={() => adding.set(true)}
          />
        )
      }
    >
      {desk.pinsFailed() && desk.pins() === null ? (
        <EmptyState
          icon={IconAlertTriangle}
          title={t('desk.pins.loadFailed')}
          description={errorText(desk.pinsFailed())}
          action={{
            label: t('app.retry'),
            onPress: () => void desk.refresh(),
          }}
        />
      ) : desk.pins() === null ? (
        <Skeleton lines={2} />
      ) : (desk.pins() ?? []).length === 0 && !deskPhone ? (
        <EmptyState
          icon={IconPin}
          title={t('desk.pins.emptyTitle')}
          description={t('desk.pins.emptyDescription')}
        />
      ) : (
        <MovableTiles
          kind="pin"
          onPlace={(id, side, other) => moved(desk.placePin(id, side, other))}
        >
          {() => (
            <IconTileGrid>
              <Each of={desk.pins() ?? []} key={(entry) => entry.id}>
                {(entry) => {
                  const open = () =>
                    props.openApp(pinTarget(entry(), desk.pins() ?? []));
                  const app = () => appOf(entry());
                  const at = () =>
                    (desk.pins() ?? []).findIndex(
                      (pin) => pin.id === entry().id,
                    );
                  return (
                    <Movable
                      kind="pin"
                      along="across"
                      id={entry().id}
                      onPlace={(id, side) =>
                        moved(desk.placePin(id, side, entry().id))
                      }
                    >
                      <IconTile
                        label={entry().label}
                        icon={{
                          name: app()?.name ?? entry().label,
                          src: icon(app()?.iconPath),
                          colorKey: entry().appId,
                        }}
                        onPress={open}
                        menu={[
                          {
                            label: t('desk.pins.open'),
                            icon: IconApps,
                            onSelect: open,
                          },
                          {
                            label: t('desk.pins.details'),
                            icon: IconInfoCircle,
                            onSelect: () =>
                              props.details({
                                appId: entry().appId,
                                slug: entry().appSlug,
                              }),
                          },
                          'separator',
                          {
                            label: t('desk.pins.moveBack'),
                            icon: IconArrowLeft,
                            disabled: at() <= 0,
                            onSelect: () => moved(desk.movePin(entry().id, -1)),
                          },
                          {
                            label: t('desk.pins.moveOn'),
                            icon: IconArrowRight,
                            disabled: at() === (desk.pins() ?? []).length - 1,
                            onSelect: () => moved(desk.movePin(entry().id, 1)),
                          },
                          {
                            label: t('desk.pins.edit'),
                            icon: IconPencil,
                            onSelect: () => editor.edit(entry()),
                          },
                          'separator',
                          {
                            label: t('desk.pins.unpin'),
                            icon: IconX,
                            destructive: true,
                            onSelect: () => unpin(entry()),
                          },
                        ]}
                      />
                    </Movable>
                  );
                }}
              </Each>
              {deskPhone ? (
                <AddIconTile
                  label={t('desk.pins.addShort')}
                  name={t('desk.pins.add')}
                  onPress={() => adding.set(true)}
                />
              ) : null}
            </IconTileGrid>
          )}
        </MovableTiles>
      )}
      <Sheet
        open={adding()}
        onOpenChange={(open) => adding.set(open)}
        title={t('desk.pins.addTitle')}
        description={t('desk.pins.addDescription')}
      >
        {/* Without the pins, it cannot tell which Apps are pinned. */}
        {toPinFailed() !== null ? (
          <EmptyState
            icon={IconAlertTriangle}
            title={t('desk.pins.addFailed')}
            description={errorText(toPinFailed())}
            action={{
              label: t('app.retry'),
              onPress: () => void desk.readToPin(),
            }}
          />
        ) : !desk.appsRead() || desk.pins() === null ? (
          <Skeleton lines={3} />
        ) : (
          <Stack>
            {toPin(false).length === 0 ? (
              <EmptyState compact title={t('desk.pins.nothingToAdd')} />
            ) : (
              appList(toPin(false), pin)
            )}
            {toPin(true).length > 0 ? (
              <Section
                title={t('desk.pins.againTitle')}
                description={t('desk.pins.againDescription')}
              >
                {appList(toPin(true), pinAgain)}
              </Section>
            ) : null}
          </Stack>
        )}
      </Sheet>
      {editor.dialog()}
    </Section>
  );
}

type Route =
  | { name: 'desk' }
  | { name: 'dashboards' }
  | { name: 'edit'; id: string; breakpoint: Breakpoint; adding: boolean }
  | ({ name: 'app' } & DetailsTarget & ManagePlace)
  | ({ name: 'appPart' } & PartTarget);

export function Desk(props: {
  ctx: Ctx;
  AppMarkdown: Screens['AppMarkdown'];
  AppPart: Screens['AppPart'];
  /** All of an App's details in a window on a desk. */
  ManageApp: Screens['ManageApp'];
  /** The pinned Apps, which the sidebar has too. */
  pins: PinsState;
  /** Whether the Desk itself shows, with no page over it. */
  onHome?: (home: boolean) => void;
  /** Told once how to ask whether a session is one of the Desk's widgets. */
  onWidgets?: (holds: (sessionId: string) => boolean) => void;
  /** On a phone: the App shown was opened from here. */
  beneath?: () => boolean;
  openApp: (target: AppTarget) => void;
  /** Shows the tasks of the App `app` (its id or slug), or a page about
   * them, in Apps. */
  openTasks: (app: string, page?: TasksPage) => void;
  /** Shows the runs of all Apps, in Apps. */
  openExecutions: () => void;
  /** Starts a chat with the Agent, with this in the message. */
  askAgent: (prompt?: string) => void;
  /** The chat to start in the column of a wide Desk. */
  QuickChat: Screens['QuickChat'];
  /** Shows a chat in the Agent, or the list of all (`null`). */
  openChat: (id: string | null) => void;
  /** The chat the user opened or deleted last in the Agent. */
  takenChat: () => string | null;
  /** Shows the list of all Apps. */
  browseApps: () => void;
  /** A dashboard to show, or the page of all of them (`list`), from a
   * link: kept until the Desk takes it; `at` tells one request from the
   * next. */
  opening?: () => {
    dashboardId: string | null;
    list: boolean;
    at: number;
  } | null;
  onOpening?: () => void;
  /** Calls the listener when the Desk's lists may have changed elsewhere;
   * answers how to stop. */
  onChanged: (listener: (what: DeskChange) => void) => () => void;
}) {
  const nav = createNavStack<Route>([{ name: 'desk' }]);
  effect(() => props.onHome?.(nav.routes().length === 1));
  // The Desk and its Dashboards page show the same list.
  const desk = createDesk(props.ctx, props.pins);
  cleanup(() => desk.dispose());
  props.onWidgets?.(desk.widgets.holds);
  props.ctx.holdsUnsaved(desk.anyUnsaved);
  cleanup(props.onChanged(desk.changed));
  /** The dashboard asked for, until the Desk's home shows it. One it does
   * not have shows the first, as an unknown pick does. */
  const wanted = signal<string | null>(null);
  effect(() => {
    const request = props.opening?.();
    if (!request) return;
    untracked(() => {
      nav.popToRoot();
      if (request.dashboardId !== null) wanted.set(request.dashboardId);
      if (request.list) nav.push({ name: 'dashboards' });
      props.onOpening?.();
    });
  });
  const open = (app: AppSummary) => {
    // The App opens in Apps; the Desk is the Desk again on the way back.
    nav.popToRoot();
    props.openApp({ appId: app.id, slug: app.slug, route: '' });
  };
  const tasks = (appId: string, page?: TasksPage) => {
    nav.popToRoot();
    props.openTasks(appId, page);
  };
  const manage = (app: DetailsTarget & ManagePlace, leave: () => void) => {
    // Here too, not in the page alone: its file may still be on its way.
    props.ctx.showsAt(() => managePlace(app.appId, app.slug, app.section));
    return (
      <props.ManageApp
        ctx={props.ctx}
        Markdown={props.AppMarkdown}
        {...app}
        onOpen={open}
        onApp={(other) => nav.push({ name: 'app', ...other })}
        onGone={leave}
        onChanged={props.onChanged}
        onTasks={(task) =>
          tasks(
            app.appId,
            task === undefined ? undefined : { name: 'task', task },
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
      onApp={(app) => nav.push({ name: 'app', ...app })}
    />
  );
  return (
    <NavStack stack={nav}>
      {(route) =>
        route.name === 'app' ? (
          <OnDesk
            desk={() => manage(route, () => nav.remove(route))}
            else={() => (
              <AppDetails
                ctx={props.ctx}
                appId={route.appId}
                slug={route.slug}
                onPart={(target) => nav.push({ name: 'appPart', ...target })}
                onGone={() => nav.remove(route)}
                onChanged={props.onChanged}
                onOpen={open}
                onTasks={() => tasks(route.appId)}
              />
            )}
          />
        ) : route.name === 'appPart' ? (
          <OnDesk
            desk={() =>
              manage({ ...route, section: route.part }, () => nav.remove(route))
            }
            else={() => part(route)}
          />
        ) : route.name === 'dashboards' ? (
          <Dashboards
            ctx={props.ctx}
            desk={desk}
            onOpen={(id) => {
              desk.select(id);
              nav.popToRoot();
            }}
          />
        ) : route.name === 'edit' ? (
          <DashboardEditor
            ctx={props.ctx}
            desk={desk}
            id={route.id}
            breakpoint={route.breakpoint}
            adding={route.adding}
            onDone={() => nav.pop()}
          />
        ) : (
          <DeskHome
            ctx={props.ctx}
            desk={desk}
            openApp={props.openApp}
            openTasks={props.openTasks}
            openExecutions={props.openExecutions}
            askAgent={props.askAgent}
            QuickChat={props.QuickChat}
            openChat={props.openChat}
            takenChat={props.takenChat}
            browseApps={props.browseApps}
            details={(app) => nav.push({ name: 'app', ...app })}
            manage={() => nav.push({ name: 'dashboards' })}
            edit={(breakpoint, adding) => {
              const id = untracked(desk.current)?.id;
              if (id) nav.push({ name: 'edit', id, breakpoint, adding });
            }}
            wanted={wanted}
            onWanted={() => wanted.set(null)}
            beneath={() => props.beneath?.() === true}
          />
        )
      }
    </NavStack>
  );
}

/** For a user without Apps: what the Agent does, and some to start with. */
function Welcome(props: { askAgent: (prompt?: string) => void }) {
  return (
    <Stack gap="lg">
      <EmptyState
        icon={IconSparkles}
        tone="accent"
        title={t('desk.welcome.title')}
        description={t('desk.welcome.description')}
        action={{
          label: t('desk.welcome.build'),
          onPress: () => props.askAgent(),
        }}
      />
      <Section title={t('newChat.ideas.title')} gap="sm">
        <List>
          <Each of={IDEAS}>
            {(idea) => (
              <ListItem
                icon={idea().icon}
                title={idea().text()}
                onPress={() => props.askAgent(untracked(idea).text())}
              />
            )}
          </Each>
        </List>
      </Section>
    </Stack>
  );
}

function DeskHome(props: {
  ctx: Ctx;
  desk: DeskState;
  openApp: (target: AppTarget) => void;
  openTasks: (app: string, page?: TasksPage) => void;
  openExecutions: () => void;
  askAgent: (prompt?: string) => void;
  QuickChat: Screens['QuickChat'];
  openChat: (id: string | null) => void;
  takenChat: () => string | null;
  browseApps: () => void;
  details: (app: DetailsTarget) => void;
  /** Opens the page of all dashboards. */
  manage: () => void;
  /** Edits the widgets of the dashboard on show; `adding` starts with the
   * ones to add. */
  edit: (breakpoint: Breakpoint, adding: boolean) => void;
  /** A dashboard to show, from a link. */
  wanted: () => string | null;
  onWanted: () => void;
  beneath: () => boolean;
}) {
  const { ctx, desk } = props;
  const dialogs = createDashboardDialogs(desk);
  const make = () => dialogs.create((made) => desk.select(made.id));
  effect(() => {
    const id = props.wanted();
    if (id === null) return;
    untracked(() => {
      desk.select(id);
      props.onWanted();
    });
  });
  ctx.showsAt(() => {
    const current = desk.current();
    if (current && props.wanted() === null)
      return `/dashboard/${encodeURIComponent(current.id)}`;
    // Which one shows is not known before the list is read.
    return desk.loading() || desk.loadFailed() !== null || current
      ? undefined
      : null;
  });
  const seen = onScreen();
  /** On screen, with no App over it, and the app is not in the
   * background. */
  const visible = () =>
    seen() && !ctx.host.covered() && lifecycle() !== 'background';
  /** Widgets run while this holds: it turns off a moment after the Desk
   * leaves the screen. */
  const awake = signal(untracked(visible));
  /** Under an App opened from it, where Back uncovers it: its widgets run on. */
  const beneath = () =>
    props.beneath() && !ctx.host.covered() && lifecycle() !== 'background';
  let away = !untracked(awake);
  let sleep: ReturnType<typeof setTimeout> | undefined;
  effect(() => {
    clearTimeout(sleep);
    if (visible()) {
      awake.set(true);
      // Back on screen: what changed elsewhere meanwhile shows.
      if (away) void desk.refresh();
      away = false;
      return;
    }
    const runsOn = beneath();
    if (runsOn) awake.set(true);
    sleep = setTimeout(() => {
      away = true;
      awake.set(runsOn);
    }, OFF_SCREEN_STOP_MS);
  });
  cleanup(() => clearTimeout(sleep));
  void desk.refresh();

  /** The grid's width, once laid out: the breakpoint follows the pane. */
  const width = signal(0);
  const breakpoint = memo(() => breakpointOf(width()));
  const settling = latest();
  /** The grid is `next` wide. On a phone another layout waits until that
   * lasts: as a display unfolds, the window grows before its insets and its
   * fold are known, and a layout for the widths in between would start every
   * widget again. */
  const laidOut = (next: number) => {
    settling.stop();
    // Off screen the pane may be laid out at no width: the grid keeps the
    // last, so leaving the Desk does not stop widgets at once.
    if (next <= 0) return;
    const now = untracked(width);
    if (deskPhone && now > 0 && breakpointOf(next) !== breakpointOf(now))
      settling.after(SETTLE_MS, () => width.set(next));
    else width.set(next);
  };
  cleanup(settling.stop);
  const shown = memo(() => {
    const current = desk.current();
    const read = desk.detail();
    return current && read?.id === current.id ? read.detail : null;
  });
  const windows = DeskModeContext();
  /** The draft edited in place, on a desk. */
  const edited = signal<DashboardDraftEditor | null>(null);
  const editor = memo(() => {
    const now = edited();
    return windows() && now?.id === desk.current()?.id ? now : null;
  });
  /** The layout that is edited. */
  const layout = signal<Breakpoint>('desktop');
  const drawn = () => {
    const { min, max } = EDITED_WIDTHS[layout()];
    return Math.min(max, Math.max(min, width() - 2 * EDITED_EDGE - 2));
  };
  const drag = memo(() => {
    const now = editor();
    return now ? createWidgetDrag(now, layout, drawn) : null;
  });
  const places = memo(() => {
    const now = editor();
    if (now) {
      const draft = drag()?.draft() ?? now.draft();
      const all = shownLayout(draft, layout());
      // In the widgets' own order: one moved among them keeps the focus.
      return draft.widgets.flatMap((widget) => {
        const place = all.find((entry) => entry.id === widget.id);
        return place ? [{ widget, place }] : [];
      });
    }
    const detail = shown();
    return detail ? placesAt(detail, breakpoint()) : [];
  });
  /** Starts the editor of the dashboard on show in place of the heading. */
  const starting = new AbortController();
  cleanup(() => starting.abort());
  const editHere = () => {
    const id = untracked(desk.current)?.id;
    if (!id) return;
    layout.set(breakpointOf(Math.min(untracked(width), 1200)));
    const draft = untracked(() => desk.unsaved(id));
    if (draft) edited.set(draft);
    else
      desk.edit(id, starting.signal).then(
        (made) => edited.set(made),
        (error) => {
          if (!isCancelled(error))
            Toast.error(t('desk.dashboardFailed'), errorText(error));
        },
      );
  };
  effect(() => {
    const now = editor();
    if (now) cleanup(untracked(() => desk.openEditor(now.id)));
  });
  // A draft that was left, or not saved, is what shows.
  effect(() => {
    const id = desk.current()?.id;
    if (!windows() || !id) return;
    const draft = desk.unsaved(id);
    if (draft && untracked(edited) !== draft) untracked(editHere);
  });
  const stopEditing = () => {
    const now = untracked(edited);
    edited.set(null);
    if (now) desk.endEdit(now.id);
  };
  const saved = (done: boolean) => {
    if (!done) return;
    stopEditing();
    Toast.success(t('web.dashboard.toast.saved'));
  };
  const finish = () => {
    const now = untracked(editor);
    if (!now) return;
    if (untracked(now.dirty)) void now.save().then(saved);
    else stopEditing();
  };
  const edit = (adding: boolean) => {
    if (untracked(windows)) editHere();
    else props.edit(untracked(breakpoint), adding);
  };
  /** What the user changed of the dashboard on show and has not saved. */
  const unsaved = memo(() => {
    const current = desk.current();
    return current ? desk.unsaved(current.id) : null;
  });
  const placeOf = (id: string): TilePlace =>
    places().find((entry) => entry.widget.id === id)?.place ?? {
      x: 0,
      y: 0,
      w: 1,
      h: 1,
    };

  // The dashboard on show is read when another one shows; not when its
  // summary changes, which a read itself does.
  const currentId = memo(() => desk.current()?.id ?? null);
  effect(() => {
    if (currentId()) untracked(() => void desk.readDetail());
  });

  // The widgets the host runs of the dashboard on show run while the Desk
  // is awake and laid out.
  effect(() => {
    const wanted = new Map<string, WantedWidget>();
    if (awake() && width() > 0)
      for (const { widget, place } of places())
        if (desk.widgets.runs(widget))
          wanted.set(widget.id, {
            widget,
            units: { w: place.w, h: place.h },
            dashboardId: untracked(currentId) ?? '',
          });
    untracked(() => desk.widgets.sync(wanted));
  });

  /** Bumped by every refresh: web widgets refresh on each new value. */
  const refreshTick = signal(0);
  const refreshWidgets = () => {
    desk.widgets.refresh();
    refreshTick.set(untracked(refreshTick) + 1);
    void desk.readDetail();
  };
  const seconds = () => desk.current()?.autoRefreshSeconds ?? 0;
  effect(() => {
    const every = seconds();
    if (!awake() || every <= 0 || editor()) return;
    const timer = setInterval(refreshWidgets, every * 1000);
    cleanup(() => clearInterval(timer));
  });

  const refreshAll = () => {
    refreshWidgets();
    return desk.refresh();
  };
  const setInterval_ = (value: number) => {
    desk.setInterval(value).catch((error) => {
      Toast.error(t('desk.intervalFailed'), errorText(error));
    });
  };
  const intervals = (): MenuEntry[] => {
    const current = seconds();
    const options = REFRESH_PRESETS.includes(current)
      ? REFRESH_PRESETS
      : [...REFRESH_PRESETS, current];
    return options.map((value) => ({
      label: value === 0 ? t('desk.intervalOff') : intervalText(value),
      checked: value === current,
      onSelect: () => setInterval_(value),
    }));
  };

  // What shows, as a kind: a branch is built again only when its kind
  // changes, not on every read, which would make every widget again.
  const body = memo(() =>
    desk.loadFailed() && desk.dashboards().length === 0
      ? 'loadFailed'
      : desk.loading()
        ? 'loading'
        : desk.dashboards().length === 0
          ? 'empty'
          : 'desk',
  );
  const grid = memo(() => {
    if (editor()) return places().length === 0 ? 'editing' : 'grid';
    const detail = shown();
    if (detail === null) {
      // Another dashboard's failure: this one is still loading.
      const failed = desk.detailFailed();
      return failed && failed.id === desk.current()?.id ? 'none' : 'loading';
    }
    return detail.widgets.length === 0 ? 'empty' : 'grid';
  });

  const waiting = () => !desk.appsRead() && desk.appsFailed() === null;
  /** The user has no App yet: nothing to pin, and no widget to add. */
  const noApps = memo(
    () =>
      desk.appsRead() && desk.apps().every((app) => app.status === 'archived'),
  );
  /** What a dashboard without widgets offers. */
  const start = memo(() => {
    if (waiting()) return 'loading';
    if (!desk.appsRead()) return 'add';
    if (noApps()) return 'welcome';
    const widgets = desk.available();
    if (widgets === null)
      return desk.availableFailed() === null ? 'loading' : 'add';
    return widgets.length === 0 ? 'none' : 'add';
  });
  effect(() => {
    // After each read of the Apps, which may have got their first widget.
    if (grid() === 'empty' && desk.apps().length > 0)
      untracked(() => void desk.readAvailable());
  });

  const index = () =>
    Math.max(
      0,
      desk.dashboards().findIndex((entry) => entry.id === desk.current()?.id),
    );
  /** The dashboards and what changes them. */
  const dashboardItems = (): MenuEntry[] => [
    ...desk.dashboards().map((entry) => ({
      label: entry.name || t('desk.untitled'),
      checked: entry.id === desk.current()?.id,
      onSelect: () => desk.select(entry.id),
    })),
    'separator' as const,
    {
      label: t('dashboardEditor.edit'),
      icon: IconPencil,
      disabled: shown() === null,
      onSelect: () => edit(false),
    },
    { label: t('dashboards.new'), icon: IconPlus, onSelect: make },
    {
      label: t('dashboards.manage'),
      icon: IconSettings,
      onSelect: props.manage,
    },
  ];
  /** On a phone the dashboard's name is under its widgets, not by the title. */
  const dashboardName = () => (
    <Menu
      label={desk.current()?.name || t('desk.untitled')}
      trigger="button"
      quiet
      items={dashboardItems()}
    />
  );
  const today = () =>
    new Intl.DateTimeFormat(locale(), {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
    }).format(desk.now());

  /** A widget's card. Widgets run only while the Desk is awake; their cards
   * stay, so the layout does not jump. */
  const card = (
    entry: () => { widget: DeskWidget; place: TilePlace },
    bar?: () => (() => JSX.Element) | null,
  ) => (
    <>
      {awake() ? (
        <WidgetCard
          desk={desk}
          ctx={ctx}
          widget={() => entry().widget}
          place={() => placeOf(untracked(entry).widget.id)}
          dashboardId={untracked(desk.current)?.id ?? ''}
          refreshTick={refreshTick}
          openApp={props.openApp}
          bar={bar}
        />
      ) : windows() ? (
        <WidgetPanel
          name={entry().widget.name}
          app={entry().widget.appName}
          icon={{
            name: entry().widget.appName,
            colorKey: entry().widget.appId,
          }}
          loading={false}
          refresh={null}
          open={() => undefined}
          bar={bar?.() ?? null}
        />
      ) : (
        <Card
          title={entry().widget.name}
          description={entry().widget.appName}
          padding="sm"
        />
      )}
    </>
  );
  /** The user wants all widgets in one column on this device; `null` until
   * that is read. */
  const column = signal<boolean | null>(null);
  void Storage.getItem(IN_COLUMN_KEY)
    .catch(() => null)
    .then((kept) => column.set(kept === 'yes'));
  const showInColumn = (all: boolean) => {
    column.set(all);
    void (
      all
        ? Storage.setItem(IN_COLUMN_KEY, 'yes')
        : Storage.removeItem(IN_COLUMN_KEY)
    ).catch(() => undefined);
  };
  /** One widget a page, on a phone's width in a browser and in the phone
   * apps. The desktop clients keep the column. Memos, as every read brings
   * new places: what follows these would make each widget again. */
  const pageable = memo(
    () =>
      (platform.os === 'web' || deskPhone) &&
      breakpoint() === 'mobile' &&
      places().length > 1,
  );
  const paged = memo(() => pageable() && column() === false);
  const lone = memo(
    () => deskPhone && breakpoint() === 'mobile' && places().length === 1,
  );
  /** The only widget of a dashboard on a phone: in from the edges as the ones
   * that page, for the card to keep its place from dashboard to dashboard. */
  const alone = memo(() => lone() && column() !== true);
  const dashboardDots = () => (
    <PageDots
      count={paged() ? 0 : desk.dashboards().length}
      index={index()}
      onSelect={(page) => {
        const target = untracked(desk.dashboards)[page];
        if (target) desk.select(target.id);
      }}
      pageLabel={(page) =>
        untracked(desk.dashboards)[page]?.name || t('desk.untitled')
      }
    />
  );
  const pane = currentPane();
  /** Room for the column beside the widgets, and whether there ever was. */
  const room = memo(() => pane.width() >= COLUMN_FROM);
  const hadRoom = memo((had?: boolean): boolean => had === true || room());
  const findButton = titleSearch();

  /** A card on the desk, with what edits it over it. It is made once: a
   * widget goes on through editing. */
  const deskCard = (entry: () => { widget: DeskWidget; place: TilePlace }) => {
    const bar = signal<(() => JSX.Element) | null>(null);
    return (
      <View class="grid">
        {untracked(() => card(entry, bar))}
        <If when={editor() !== null}>
          <EditedCard
            widget={entry().widget}
            place={entry().place}
            layout={layout()}
            editor={untracked(editor) as DashboardDraftEditor}
            drag={untracked(drag) as ReturnType<typeof createWidgetDrag>}
            onBar={(next) => bar.set(() => next)}
          />
        </If>
      </View>
    );
  };
  const user = () => props.ctx.user.name;
  const liveApps = () =>
    desk.apps().filter((app) => app.status !== 'archived').length;
  const headingActions = () => (
    <HeadingActions
      apps={liveApps()}
      newApp={() => props.askAgent()}
      allApps={props.browseApps}
    />
  );
  const stackedDesk = memo(() => pane.width() <= STACKED);
  const ultraDesk = memo(() => pane.width() >= ULTRAWIDE);
  const onDesk = () => (
    <DeskLayout
      editing={editor() !== null}
      heading={() => (
        <DeskHeading
          now={desk.now()}
          name={user()}
          description={desk.current()?.description?.trim() || undefined}
          large={ultraDesk()}
          actionsBeside={stackedDesk()}
          actions={
            stackedDesk() || ultraDesk() ? untracked(headingActions) : undefined
          }
        />
      )}
      toolbar={() => (
        <If when={desk.current() !== null}>
          <DeskToolbar
            desk={desk}
            dialogs={dialogs}
            newApp={
              stackedDesk() || ultraDesk() ? undefined : () => props.askAgent()
            }
            editButton={!stackedDesk()}
            edit={() => edit(false)}
            refreshAll={() => void refreshAll()}
            make={make}
            manage={props.manage}
          />
        </If>
      )}
      editor={() => (
        <Each of={editor() ? [editor() as DashboardDraftEditor] : []}>
          {(now) => (
            <EditorHeading
              editor={untracked(now)}
              name={desk.current()?.name || t('web.dashboard.fallbackName')}
              refreshSeconds={seconds()}
              layout={layout()}
              onLayout={(next) => layout.set(next)}
              done={finish}
              check={() => void untracked(now).check().then(saved)}
            />
          )}
        </Each>
      )}
      panel={() => (
        <Each of={editor() ? [editor() as DashboardDraftEditor] : []}>
          {(now) => (
            <AddPanel
              desk={desk}
              editor={untracked(now)}
              askAgent={props.askAgent}
              cancel={stopEditing}
              done={finish}
            />
          )}
        </Each>
      )}
      today={() => (
        <TodayPanel
          ctx={ctx}
          openTasks={props.openTasks}
          openExecutions={props.openExecutions}
          allApps={props.browseApps}
        />
      )}
      companion={() => (
        <props.QuickChat
          ctx={ctx}
          shown={ultraDesk}
          openChat={props.openChat}
          taken={props.takenChat}
        />
      )}
    >
      <View
        class="self-stretch"
        onLayout={(event) => laidOut(event.bounds.size.width)}
      >
        {body() === 'loadFailed' || (body() === 'desk' && grid() === 'none') ? (
          <View class={`py-4 ${PANEL}`}>
            <Empty
              icon={IconAlertTriangle}
              tone="danger"
              title={t('web.dashboard.deskError')}
              text={errorText(
                body() === 'loadFailed'
                  ? desk.loadFailed()
                  : desk.detailFailed()?.error,
              )}
              actions={
                <Button
                  kind="primary"
                  icon={IconRefresh}
                  label={t('web.common.tryAgain')}
                  onPress={refreshAll}
                />
              }
            />
          </View>
        ) : body() === 'loading' ||
          (body() === 'desk' && grid() === 'loading') ||
          ((body() === 'empty' || grid() === 'empty') &&
            start() === 'loading') ? (
          <View
            class={`p-5 ${PANEL}`}
            accessible
            accessibilityLabel={t('web.dashboard.loadingDesk')}
          >
            <Skeleton lines={4} />
          </View>
        ) : body() === 'empty' || grid() === 'empty' ? (
          <DeskEmpty
            state={
              start() === 'welcome' || start() === 'none'
                ? (start() as 'welcome' | 'none')
                : 'add'
            }
            askAgent={props.askAgent}
            browseApps={props.browseApps}
            add={() => (untracked(body) === 'empty' ? make() : edit(true))}
          />
        ) : grid() === 'editing' ? (
          <DeskEmpty
            state="editing"
            askAgent={props.askAgent}
            browseApps={props.browseApps}
            add={() => undefined}
          />
        ) : (
          <Scroll
            horizontal
            class={`grow-0 self-stretch ${editor() ? 'rounded-(--radius-xl) border border-hairline' : ''}`}
            style={{ overflow: editor() ? 'hidden' : 'visible' }}
            scrollable={editor() !== null}
          >
            <View
              class={`mx-auto ${editor() ? 'p-3.5' : ''}`}
              style={{
                width: editor()
                  ? drawn() + 2 * EDITED_EDGE
                  : Math.max(width(), 1),
                paddingBottom: editor() ? 2 * ROW_STEP : 0,
              }}
            >
              <TileGrid columns={COLUMNS[editor() ? layout() : breakpoint()]}>
                <Each
                  of={places()}
                  key={(entry) => `${entry.widget.id}/${entry.widget.runtime}`}
                >
                  {(entry) => (
                    <Tile
                      x={entry().place.x}
                      y={entry().place.y}
                      w={entry().place.w}
                      h={entry().place.h}
                    >
                      {untracked(() => deskCard(entry))}
                    </Tile>
                  )}
                </Each>
              </TileGrid>
            </View>
          </Scroll>
        )}
      </View>
    </DeskLayout>
  );
  // On a desk the Dock has them.
  const pinned = () => (
    <If when={!windows() && (!noApps() || (desk.pins()?.length ?? 0) > 0)}>
      <Pins desk={desk} openApp={props.openApp} details={props.details} />
    </If>
  );
  const sections = SectionsContext();
  /** Over a phone's fold the widgets take one side, the pins the other, as
   * they do where there is room for both. */
  const halves = memo(() => {
    if (!deskPhone) return null;
    const fold = pane.fold();
    if (fold) return splitAtFold(pane.width(), fold, FOLD_GAP, FOLD_MIN);
    const sidebar = sections() === 'beside' ? SIDEBAR_WIDTH : 0;
    const part = (pane.width() - sidebar - HALVES_GAP) / 2;
    return part >= FOLD_MIN + PAGE_EDGE
      ? { leading: part, gutter: HALVES_GAP, trailing: part }
      : null;
  });
  const phone: PhonePage = deskPhone
    ? { second: { split: halves, content: pinned } }
    : {};
  nameWindow(() => desk.current()?.name || t('desk.title'));
  return windows() ? (
    <>
      {untracked(onDesk)}
      {dialogs.dialog()}
    </>
  ) : (
    <>
      <PhonePageContext.Provider value={phone}>
        <Page
          title={greeting(desk.now().getHours())}
          description={today()}
          width="full"
          onRefresh={refreshAll}
          actions={
            <>
              {findButton()}
              {deskPhone ? (
                <View class="rounded-full bg-card shadow-card">
                  <Menu
                    label={t('desk.refresh')}
                    icon={IconRefresh}
                    items={[
                      {
                        label: t('desk.refresh'),
                        icon: IconRefresh,
                        onSelect: () => void refreshAll(),
                      },
                      {
                        label: t('desk.interval'),
                        note:
                          seconds() > 0
                            ? intervalText(seconds())
                            : t('desk.intervalOff'),
                        disabled: desk.current() === null,
                        items: intervals(),
                      },
                    ]}
                  />
                </View>
              ) : (
                <>
                  <IconButton
                    icon={IconRefresh}
                    label={t('desk.refresh')}
                    onPress={refreshAll}
                  />
                  <Menu
                    label={
                      seconds() > 0
                        ? intervalText(seconds())
                        : t('desk.interval')
                    }
                    icon={IconClock}
                    items={desk.current() ? intervals() : []}
                  />
                  {desk.dashboards().length > 0 ? (
                    <Menu
                      label={desk.current()?.name || t('desk.untitled')}
                      trigger="button"
                      icon={IconDashboard}
                      items={dashboardItems()}
                    />
                  ) : null}
                </>
              )}
            </>
          }
        >
          <View class="flex-row items-start gap-6 self-stretch">
            {/* Once there it stays, for what is written in it. */}
            <If when={hadRoom()}>
              <View class={room() ? 'w-90 shrink-0 gap-6' : 'hidden'}>
                <props.QuickChat
                  ctx={ctx}
                  shown={room}
                  openChat={props.openChat}
                  taken={props.takenChat}
                />
                <If when={room() && !noApps()}>
                  <TodayRuns
                    ctx={ctx}
                    openTasks={props.openTasks}
                    openExecutions={props.openExecutions}
                  />
                </If>
              </View>
            </If>
            <View class="min-w-0 flex-1 gap-6">
              <View
                class="self-stretch"
                onLayout={(event) => laidOut(event.bounds.size.width)}
              >
                {body() === 'loadFailed' ? (
                  <EmptyState
                    icon={IconAlertTriangle}
                    title={t('desk.loadFailed')}
                    description={errorText(desk.loadFailed())}
                    action={{ label: t('app.retry'), onPress: refreshAll }}
                  />
                ) : body() === 'loading' ? (
                  <Skeleton lines={3} />
                ) : body() === 'empty' && waiting() ? (
                  <Skeleton lines={3} />
                ) : body() === 'empty' && noApps() ? (
                  <Welcome askAgent={props.askAgent} />
                ) : body() === 'empty' ? (
                  <EmptyState
                    icon={IconDashboard}
                    title={t('desk.emptyTitle')}
                    description={t('desk.emptyDescription')}
                    action={{ label: t('dashboards.new'), onPress: make }}
                  />
                ) : (
                  <Stack gap="md">
                    {/* On a phone only over all the widgets. */}
                    {desk.current()?.description && (!deskPhone || column()) ? (
                      <View class={deskPhone ? 'px-1' : ''}>
                        <Text tone="muted">
                          {desk.current()?.description ?? ''}
                        </Text>
                      </View>
                    ) : null}
                    {unsaved() ? (
                      <Card
                        title={t('dashboardEditor.unsavedTitle')}
                        description={t('dashboardEditor.unsavedDescription')}
                        padding="sm"
                        actions={
                          <Row gap="xs">
                            <Button
                              label={t('dashboardEditor.discard')}
                              disabled={!unsaved()?.discardable()}
                              onPress={() => {
                                const editor = untracked(unsaved);
                                if (editor) desk.endEdit(editor.id);
                              }}
                            />
                            <Button
                              label={t('dashboardEditor.continue')}
                              kind="primary"
                              onPress={() => edit(false)}
                            />
                          </Row>
                        }
                      />
                    ) : null}
                    {desk.detailFailed()?.id === desk.current()?.id &&
                    desk.detailFailed() ? (
                      <EmptyState
                        icon={IconAlertTriangle}
                        title={t('desk.dashboardFailed')}
                        description={errorText(desk.detailFailed()?.error)}
                        action={{
                          label: t('app.retry'),
                          onPress: () => void desk.readDetail(),
                        }}
                      />
                    ) : null}
                    {grid() === 'none' ? null : grid() === 'loading' ? (
                      <Skeleton lines={3} />
                    ) : grid() === 'empty' && start() === 'loading' ? (
                      <Skeleton lines={3} />
                    ) : grid() === 'empty' && start() === 'welcome' ? (
                      <Welcome askAgent={props.askAgent} />
                    ) : grid() === 'empty' && start() === 'none' ? (
                      <EmptyState
                        icon={IconDashboard}
                        title={t('desk.nothingToAddTitle')}
                        description={t('desk.nothingToAddDescription')}
                        action={{
                          label: t('desk.askForWidget'),
                          onPress: () =>
                            props.askAgent(t('desk.askForWidgetPrompt')),
                        }}
                        secondaryAction={{
                          label: t('desk.browseApps'),
                          onPress: props.browseApps,
                        }}
                      />
                    ) : grid() === 'empty' ? (
                      <EmptyState
                        icon={IconDashboard}
                        title={t('desk.noWidgetsTitle')}
                        description={t('desk.noWidgetsDescription')}
                        action={{
                          label: t('dashboardEditor.add'),
                          onPress: () => edit(true),
                        }}
                      />
                    ) : pageable() && column() === null ? (
                      // Drawn once it is known how, so no widget starts twice.
                      <Skeleton lines={3} />
                    ) : paged() ? (
                      <WidgetPages
                        places={places}
                        start={deskPhone ? dashboardName : undefined}
                        showAll={() => showInColumn(true)}
                        minHeight={
                          deskPhone && pane.fold() && halves()
                            ? windowSize().height - AROUND_WIDGETS
                            : undefined
                        }
                      >
                        {card}
                      </WidgetPages>
                    ) : (
                      <View
                        class={`self-stretch ${alone() ? 'px-3.5 pb-2' : ''}`}
                      >
                        <TileGrid columns={COLUMNS[breakpoint()]}>
                          {/* A card is kept across reads, and made again when
                    its App draws the widget another way. */}
                          <Each
                            of={places()}
                            key={(entry) =>
                              `${entry.widget.id}/${entry.widget.runtime}`
                            }
                          >
                            {(entry) => (
                              <Tile
                                x={entry().place.x}
                                y={entry().place.y}
                                w={entry().place.w}
                                h={entry().place.h}
                              >
                                {card(entry)}
                              </Tile>
                            )}
                          </Each>
                        </TileGrid>
                      </View>
                    )}
                    {(deskPhone && !paged()) || (pageable() && column()) ? (
                      <Row justify={deskPhone ? 'between' : 'end'}>
                        {deskPhone ? (
                          <View class="min-w-20 flex-1 items-start">
                            {dashboardName()}
                          </View>
                        ) : null}
                        {/* More dots than fit scroll beside the name. */}
                        {deskPhone ? (
                          <View class="min-w-0 shrink">{dashboardDots()}</View>
                        ) : null}
                        {/* On a phone as wide as the name, for the dots to be
                        centered. */}
                        <View
                          class={deskPhone ? 'min-w-32 flex-1 items-end' : ''}
                        >
                          {(pageable() || lone()) && column() ? (
                            <Button
                              kind="subtle"
                              size="sm"
                              label={t('desk.pages.one')}
                              onPress={() => showInColumn(false)}
                            />
                          ) : alone() ? (
                            <Button
                              kind="subtle"
                              size="sm"
                              label={t('desk.pages.all')}
                              iconEnd={IconChevronRight}
                              onPress={() => showInColumn(true)}
                            />
                          ) : null}
                        </View>
                      </Row>
                    ) : null}
                    {/* One row of dots at a time: the title's menu switches the
                    dashboards too. */}
                    {deskPhone ? null : dashboardDots()}
                  </Stack>
                )}
              </View>
              {deskPhone ? null : pinned()}
            </View>
          </View>
        </Page>
      </PhonePageContext.Provider>
      {dialogs.dialog()}
    </>
  );
}
