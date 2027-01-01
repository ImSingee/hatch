/**
 * The Dock at the bottom of the desk, as the React UI has it: the pinned Apps
 * in the user's order, the running ones that are not pinned, and all Apps.
 * With a mouse it waits below the edge (`createReveal`); on touch it has a row
 * of its own.
 */
import { Scroll, Text, View, platform, untracked } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import type { JSX } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Avatar,
  Each,
  IconSettings,
  IconApps,
  IconArrowLeft,
  IconArrowRight,
  IconLayoutSidebar,
  IconPencil,
  IconPin,
  IconSparkles,
  IconX,
  If,
  Toast,
  Tooltip,
} from '@hatch/ui';
import { TriggerMenu } from '@hatch/ui/surfaces';
import type { IconTileIcon, MenuEntry } from '@hatch/ui';
import { canOpen, shownApps } from '../core/apps';
import type { AppSummary, AppTarget } from '../core/apps';
import { pinTarget } from '../core/desk';
import type { PinnedApp } from '../core/desk';
import { errorText } from './context';
import type { Reveal } from './desk-mode';
import { Movable } from './Movable';
import { createPinDialog } from './pin-dialog';
import type { PinsState } from './pins-state';

/** An App that runs, or is about to. */
export type RunningApp = { app: AppSummary; route: string };

const TILE = 'size-10 rounded-(--radius-md)';
const ITEM =
  'items-center gap-1.25 rounded-(--radius-md) pt-1 focus-visible:outline-2 focus-visible:outline-ring';

/** One tile: what it opens, its name, and a mark while it runs. */
function DockTile(props: {
  name: string;
  running?: boolean;
  /** Its page shows. */
  current?: boolean;
  named: boolean;
  onPress: () => void;
  children?: JSX.Element;
}) {
  return (
    <Tooltip label={props.name}>
      <BaseButton
        class={`${ITEM} ${props.named ? 'w-16' : 'w-13'}`}
        accessibilityLabel={
          props.running ? t('dock.running', { name: props.name }) : props.name
        }
        onPress={props.onPress}
      >
        <View class="transition-transform duration-150 hover:-translate-y-0.75">
          {props.children}
        </View>
        <If when={props.named}>
          <Text class="max-w-full truncate text-eyebrow font-label text-foreground">
            {props.name}
          </Text>
        </If>
        <View
          class={`size-1 rounded-full ${props.running || props.current ? 'bg-primary' : ''}`}
        />
      </BaseButton>
    </Tooltip>
  );
}

/** A line over the entries of a menu that says what they are. */
const heading = (label: string): MenuEntry => ({
  label,
  disabled: true,
  onSelect: () => undefined,
});

const DOTS = ['bg-tile-1', 'bg-tile-3', 'bg-tile-5', 'bg-tile-7'];

export function Dock(props: {
  pins: PinsState;
  /** The Apps that run, in the order they are listed. */
  running: () => readonly RunningApp[];
  /** Icons of Apps that are not pinned, by their path. */
  icons: () => Readonly<Record<string, string | null>>;
  /** Whether the user wants the names under the tiles. */
  named: () => boolean;
  openApp: (target: AppTarget) => void;
  /** `null` while the App cannot be put beside what shows. */
  beside: (appId: string) => (() => void) | null;
  quit: (app: AppSummary) => void;
  manage: (slug: string) => void;
  allApps: () => void;
  allAppsShown: () => boolean;
  newApp: () => void;
  reveal: Reveal;
}) {
  const { pins, reveal } = props;
  const editor = createPinDialog(pins);
  void pins.start();
  const list = () => pins.pins() ?? [];
  const runs = (appId: string) =>
    props.running().find((one) => one.app.id === appId);
  /** Of several pins of an App, the one whose page it is on. */
  const open = (pin: PinnedApp) => {
    const now = runs(pin.appId);
    if (!now) return false;
    const home = (route: string) => (route === '/' ? '' : route);
    return (
      list().filter((other) => other.appId === pin.appId).length === 1 ||
      home(now.route) === home(pin.route)
    );
  };
  const others = () =>
    props
      .running()
      .filter(({ app }) => !list().some((pin) => pin.appId === app.id));
  const src = (app: AppSummary | undefined) =>
    (app?.iconPath &&
      (pins.icons()[app.iconPath] ?? props.icons()[app.iconPath])) ||
    undefined;
  const failed = (title: string) => (error: unknown) =>
    void Toast.error(title, errorText(error));

  const pin = (appId: string) => {
    pins
      .pin(appId)
      .then(
        () => Toast.success(t('web.dock.pinned')),
        failed(t('desk.pins.pinFailed')),
      );
  };
  const moved = (work: Promise<void>) => {
    work.catch(failed(t('desk.pins.moveFailed')));
  };

  /** The Apps to pin, and below them those to pin once more. */
  const adding = (): MenuEntry[] => {
    const pinned = new Set(list().map((pin) => pin.appId));
    const apps = shownApps(pins.apps(), {}).filter(canOpen);
    const fresh = apps.filter((app) => !pinned.has(app.id));
    const again = apps.filter((app) => pinned.has(app.id));
    if (apps.length === 0)
      return [
        heading(
          pins.appsRead()
            ? t('web.dock.noDeployedApps')
            : t('web.common.loading'),
        ),
      ];
    return [
      ...(fresh.length > 0 ? [heading(t('web.dock.pinDeployed'))] : []),
      ...fresh.map((app) => ({
        label: app.name,
        icon: IconApps,
        onSelect: () => pin(app.id),
      })),
      ...(again.length > 0 ? [heading(t('web.dock.addShortcut'))] : []),
      ...again.map((app) => ({
        label: app.name,
        icon: IconApps,
        onSelect: () => {
          // One more pin is there to have a name and a page of its own.
          pins
            .pinAgain(app.id)
            .then(editor.edit, failed(t('desk.pins.pinFailed')));
        },
      })),
    ];
  };
  const always = (): MenuEntry[] => [
    { label: t('web.dock.addAnApp'), icon: IconApps, items: adding() },
    {
      label: t('web.dock.newWithAgent'),
      icon: IconSparkles,
      onSelect: () => {
        Toast.show({ title: t('web.dock.createHint'), tone: 'info' });
        props.newApp();
      },
    },
  ];
  /** What a tile's menu offers of its App where it runs, or could. */
  const session = (appId: string): MenuEntry[] => {
    const beside = props.beside(appId);
    const now = runs(appId);
    return [
      ...(beside
        ? [
            {
              label: t('web.dock.openBeside'),
              icon: IconLayoutSidebar,
              onSelect: beside,
            },
          ]
        : []),
      ...(now
        ? [
            {
              label: t('web.dock.quit'),
              icon: IconX,
              onSelect: () => props.quit(now.app),
            },
          ]
        : []),
    ];
  };
  /** A finger drags nothing here: its menu moves a pin. */
  const moving = (pin: PinnedApp): MenuEntry[] => {
    if (platform.desktop || list().length < 2) return [];
    const at = list().findIndex((one) => one.id === pin.id);
    return [
      {
        label: t('desk.pins.moveBack'),
        icon: IconArrowLeft,
        disabled: at <= 0,
        onSelect: () => moved(pins.movePin(pin.id, -1)),
      },
      {
        label: t('desk.pins.moveOn'),
        icon: IconArrowRight,
        disabled: at === list().length - 1,
        onSelect: () => moved(pins.movePin(pin.id, 1)),
      },
    ];
  };
  const menuOf = (pin: PinnedApp): MenuEntry[] => [
    ...session(pin.appId),
    ...moving(pin),
    {
      label: t('web.common.edit'),
      icon: IconPencil,
      onSelect: () => editor.edit(pin),
    },
    {
      label: t('web.dock.unpin'),
      icon: IconPin,
      onSelect: () => {
        pins
          .unpin(pin.id)
          .then(
            () => Toast.success(t('web.dock.unpinned')),
            failed(t('desk.pins.unpinFailed')),
          );
      },
    },
    {
      label: t('web.common.manage'),
      icon: IconSettings,
      onSelect: () => props.manage(pin.appSlug),
    },
    'separator',
    ...always(),
  ];
  const onMenu = (now: boolean) => {
    reveal.hold(now);
    if (now) void pins.readApps();
  };
  const title = (name: string) => (
    <Text class="truncate px-2.5 pb-1 pt-1.5 text-caption text-muted-foreground">
      {name}
    </Text>
  );
  const picture = (icon: IconTileIcon) => (
    <Avatar
      name={icon.name}
      src={icon.src}
      colorKey={icon.colorKey}
      shape="tile"
      size="lg"
      decorative
    />
  );

  const bar = (
    <View
      class="max-w-full flex-row items-start gap-1 rounded-(--radius-window) border border-hairline bg-surface-dock px-4 pb-1 pt-2.5 shadow-dock backdrop-blur-xl"
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no list element; the role is its list.
      role="list"
      accessibilityLabel={t('web.dock.label')}
    >
      {/* All Apps stays in reach at its end. */}
      <Scroll
        horizontal
        scrollbar={false}
        class="-mt-1 min-w-0 shrink grow-0"
        contentClass="flex-row items-start gap-1 pt-1"
      >
        <Each of={list()} key={(pin) => pin.id}>
          {(pin) => {
            const app = () => pins.apps().find((one) => one.id === pin().appId);
            return (
              <Movable
                kind="dock-pin"
                along="across"
                id={untracked(pin).id}
                onPlace={(id, side) => {
                  moved(pins.placePin(id, side, untracked(pin).id));
                }}
              >
                <TriggerMenu
                  context
                  header={title(pin().label)}
                  items={menuOf(pin())}
                  onOpenChange={onMenu}
                  trigger={
                    <View>
                      <DockTile
                        name={pin().label}
                        running={open(pin())}
                        named={props.named()}
                        onPress={() => props.openApp(pinTarget(pin(), list()))}
                      >
                        {picture({
                          name: app()?.name ?? pin().label,
                          src: src(app()),
                          colorKey: pin().appId,
                        })}
                      </DockTile>
                    </View>
                  }
                />
              </Movable>
            );
          }}
        </Each>
        <If when={pins.pins() !== null && list().length === 0}>
          <TriggerMenu
            items={always()}
            onOpenChange={onMenu}
            trigger={
              <View
                class={`${TILE} mx-1.5 mt-1 items-center justify-center border border-dashed border-control-border hover:bg-surface-hover`}
                accessibilityLabel={t('web.dock.addApp')}
              >
                <Text class="text-control text-muted-foreground">+</Text>
              </View>
            }
          />
        </If>
        <If when={others().length > 0}>
          <View class="mx-1 mt-1 h-10 w-px bg-hairline" />
        </If>
        <Each of={others()} key={({ app }) => app.id}>
          {(one) => (
            <TriggerMenu
              context
              header={title(one().app.name)}
              onOpenChange={onMenu}
              items={[
                ...session(one().app.id),
                {
                  label: t('web.dock.pin'),
                  icon: IconPin,
                  onSelect: () => pin(untracked(one).app.id),
                },
                {
                  label: t('web.common.manage'),
                  icon: IconSettings,
                  onSelect: () => props.manage(untracked(one).app.slug),
                },
                'separator',
                ...always(),
              ]}
              trigger={
                <View>
                  <DockTile
                    name={one().app.name}
                    running
                    named={props.named()}
                    onPress={() => {
                      const { app } = untracked(one);
                      props.openApp({
                        appId: app.id,
                        slug: app.slug,
                        route: '',
                        resume: true,
                      });
                    }}
                  >
                    {picture({
                      name: one().app.name,
                      src: src(one().app),
                      colorKey: one().app.id,
                    })}
                  </DockTile>
                </View>
              }
            />
          )}
        </Each>
      </Scroll>
      <If when={list().length > 0}>
        <TriggerMenu
          context
          items={always()}
          onOpenChange={onMenu}
          trigger={
            <View>
              <DockTile
                name={t('web.nav.allApps')}
                named={props.named()}
                current={props.allAppsShown()}
                onPress={props.allApps}
              >
                <View
                  class={`${TILE} flex-row flex-wrap content-center items-center justify-center gap-1 px-2 bg-card shadow-card`}
                >
                  <Each of={DOTS}>
                    {(dot) => <View class={`size-2.5 rounded-full ${dot()}`} />}
                  </Each>
                </View>
              </DockTile>
            </View>
          }
        />
      </If>
    </View>
  );

  if (!platform.desktop)
    return (
      <View class="items-center self-stretch px-4 pb-4 pt-1">
        {bar}
        {editor.dialog()}
      </View>
    );
  const { onMouseEnter, onMouseLeave } = reveal;
  return (
    <View
      class="absolute inset-x-0 bottom-0 items-center"
      style={{ pointerEvents: 'box-none' }}
    >
      <View
        testID="dock-edge"
        class="absolute inset-x-0 bottom-0 h-1.5"
        onMouseEnter={onMouseEnter}
        onMouseLeave={onMouseLeave}
      />
      <View
        class={`absolute bottom-0 h-4 w-30 items-center justify-end pb-1.5 transition-opacity duration-150 ${reveal.shown() ? 'opacity-0' : ''}`}
        onMouseEnter={onMouseEnter}
        onMouseLeave={onMouseLeave}
      >
        <View class="h-1.25 w-16 rounded-full bg-control-border" />
      </View>
      <View
        class={`max-w-full px-4 pb-5 pt-3 transition-all duration-300 ease-out ${reveal.shown() ? '' : 'translate-y-full opacity-0'}`}
        style={{ pointerEvents: reveal.shown() ? 'auto' : 'none' }}
        onMouseEnter={onMouseEnter}
        onMouseLeave={onMouseLeave}
        onFocusIn={reveal.onFocusIn}
        onFocusOut={reveal.onFocusOut}
      >
        {bar}
      </View>
      {editor.dialog()}
    </View>
  );
}
