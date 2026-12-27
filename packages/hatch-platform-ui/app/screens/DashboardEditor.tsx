/**
 * Editing a dashboard's widgets, as the Web's editor does: add and remove
 * them, move and size them on the desktop, tablet and mobile layout, and
 * save it all as one change (`hatch dashboard save`). The cards only stand
 * for the widgets, which do not run here: a widget would start again for
 * every size it passes.
 */
import {
  PanResponder,
  Scroll,
  View,
  cleanup,
  effect,
  keymap,
  platform,
  untracked,
} from 'nsh';
import type { JSX } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Badge,
  Button,
  Card,
  Each,
  EmptyState,
  Icon,
  IconAlertTriangle,
  IconArrowDown,
  IconArrowLeft,
  IconArrowRight,
  IconArrowUp,
  IconDashboard,
  IconGripVertical,
  IconLayoutGrid,
  IconPlus,
  IconTrash,
  List,
  ListItem,
  Menu,
  Page,
  Sheet,
  Skeleton,
  Stack,
  Tabs,
  Text,
  TextField,
  Tile,
  TileGrid,
  Toast,
  memo,
  signal,
} from '@hatch/ui';
import type { MenuEntry } from '@hatch/ui';
import {
  moveWidget,
  resizeWidget,
  shownLayout,
  sizesOf,
} from '../core/dashboard-draft';
import { COLUMNS, widgetKey } from '../core/desk';
import type { AvailableWidget, Breakpoint, DeskWidget } from '../core/desk';
import type { Ctx } from './context';
import { errorText, isCancelled } from './context';
import { ROW_STEP, createWidgetDrag } from './dashboard-drag';
import type { DashboardEditor as Editor } from './dashboard-editor-state';
import type { DeskState } from './desk-state';

/** How wide a layout is drawn: at least as wide as a screen that has it, so
 * its cards keep their shape on a phone, and no wider than such a screen. */
const WIDTHS: Readonly<Record<Breakpoint, { min: number; max?: number }>> = {
  desktop: { min: 960 },
  tablet: { min: 600, max: 768 },
  mobile: { min: 280, max: 390 },
};

/** Room below the last card, to drag one there. */
const BELOW = 2 * ROW_STEP;

const ARROWS = [
  ['left', -1, 0],
  ['right', 1, 0],
  ['up', 0, -1],
  ['down', 0, 1],
] as const;

/** Lists longer than this get a search field. */
const SEARCH_FROM = 8;

type Props = {
  ctx: Ctx;
  desk: DeskState;
  /** The dashboard to edit. */
  id: string;
  /** Starts with the widgets to add. */
  adding?: boolean;
  /** The layout the Desk shows. */
  breakpoint: Breakpoint;
  /** Saved, or let go. */
  onDone: () => void;
};

const nameOf = (desk: DeskState, id: string) =>
  desk.dashboards().find((entry) => entry.id === id)?.name ||
  t('desk.untitled');

/** Goes on with the draft there is, or reads the dashboard and starts one. */
export function DashboardEditor(props: Props) {
  const { desk, id } = props;
  props.ctx.showsAt(() => `/dashboard/${encodeURIComponent(id)}`);
  cleanup(desk.openEditor(id));
  const editor = signal<Editor | null>(untracked(() => desk.unsaved(id)));
  const failed = signal<unknown>(null);
  const page = new AbortController();
  cleanup(() => page.abort());
  const read = () => {
    failed.set(null);
    desk.edit(id, page.signal).then(
      (made) => editor.set(made),
      (error) => {
        if (!isCancelled(error)) failed.set(error);
      },
    );
  };
  if (untracked(editor) === null) read();
  return (
    <>
      {editor() ? (
        <Editing {...props} editor={untracked(editor) as Editor} />
      ) : (
        <Page title={nameOf(desk, id)} width="full">
          {failed() ? (
            <EmptyState
              icon={IconAlertTriangle}
              title={t('desk.dashboardFailed')}
              description={errorText(failed())}
              action={{ label: t('app.retry'), onPress: read }}
            />
          ) : (
            <Skeleton lines={3} />
          )}
        </Page>
      )}
    </>
  );
}

function Editing(props: Props & { editor: Editor }) {
  const { desk, editor } = props;
  const breakpoint = signal<Breakpoint>(props.breakpoint);
  const adding = signal(props.adding === true);
  /** The room for the layout, once laid out. */
  const pane = signal(0);
  const width = () => {
    const { min, max } = WIDTHS[breakpoint()];
    return Math.max(min, Math.min(pane(), max ?? pane()));
  };
  const drag = createWidgetDrag(editor, breakpoint, width);
  /** In the widgets' own order, whatever their places: a card moved among the
   * others would lose the focus the arrow keys need. */
  const tiles = memo(() => {
    const draft = drag.draft() ?? editor.draft();
    const layout = shownLayout(draft, breakpoint());
    return draft.widgets.flatMap((widget) => {
      const place = layout.find((entry) => entry.id === widget.id);
      return place ? [{ widget, place }] : [];
    });
  });

  /** On its own: a handle stays while it is dragged. */
  const takes = memo(() => editor.takes());
  /** The widgets with more than one size, while they can be changed. */
  const sizable = memo(
    () =>
      new Set(
        takes()
          ? editor
              .draft()
              .widgets.filter(
                (widget) => sizesOf(widget, breakpoint()).length !== 1,
              )
              .map((widget) => widget.id)
          : [],
      ),
  );

  /** Read on its own, so that a change does not draw every card anew. */
  const empty = memo(() => tiles().length === 0);

  /** The page is there. A save may outlast it, and another page may show
   * the editor by then: that one is not closed. */
  let here = true;
  const end = () => {
    desk.endEdit(editor.id);
    props.onDone();
  };
  const settle = (saved: boolean) => {
    if (saved && here) end();
  };
  cleanup(() => {
    here = false;
    // Left without a change: there is no draft to come back to.
    if (untracked(() => editor.takes() && !editor.dirty()))
      desk.endEdit(editor.id);
  });
  const reload = () => {
    editor.reload().catch((error) => {
      Toast.error(t('desk.dashboardFailed'), errorText(error));
    });
  };

  const entries = (widget: DeskWidget, w: number, h: number): MenuEntry[] => {
    const at = breakpoint();
    const draft = editor.draft();
    const off = !editor.takes();
    const move = (
      label: string,
      icon: typeof IconArrowUp,
      dx: number,
      dy: number,
    ): MenuEntry => ({
      label,
      icon,
      disabled: off || moveWidget(draft, at, widget.id, dx, dy) === null,
      onSelect: () => editor.move(at, widget.id, dx, dy),
    });
    const size = (
      label: string,
      to: { w: number; h: number },
      checked?: boolean,
    ): MenuEntry => ({
      label,
      checked,
      disabled:
        off || (!checked && resizeWidget(draft, at, widget.id, to) === null),
      onSelect: () => editor.resize(at, widget.id, to),
    });
    const sizes = sizesOf(widget, at);
    return [
      move(t('dashboardEditor.moveLeft'), IconArrowLeft, -1, 0),
      move(t('dashboardEditor.moveRight'), IconArrowRight, 1, 0),
      move(t('dashboardEditor.moveUp'), IconArrowUp, 0, -1),
      move(t('dashboardEditor.moveDown'), IconArrowDown, 0, 1),
      'separator',
      {
        label: t('dashboardEditor.size'),
        icon: IconLayoutGrid,
        note: sizeText(w, h),
        // One size: there is nothing to choose.
        disabled: off || sizes.length === 1,
        items:
          sizes.length > 0
            ? sizes.map((entry) =>
                size(
                  sizeText(entry.w, entry.h),
                  entry,
                  entry.w === w && entry.h === h,
                ),
              )
            : [
                size(t('dashboardEditor.wider'), { w: w + 1, h }),
                size(t('dashboardEditor.narrower'), { w: w - 1, h }),
                size(t('dashboardEditor.taller'), { w, h: h + 1 }),
                size(t('dashboardEditor.shorter'), { w, h: h - 1 }),
              ],
      },
      'separator',
      {
        label: t('dashboardEditor.remove'),
        icon: IconTrash,
        destructive: true,
        disabled: off,
        onSelect: () => editor.remove(widget.id),
      },
    ];
  };

  const gone = memo(() => new Set(editor.gone()));
  const problem = memo(() => {
    const status = editor.status();
    if (editor.takes() && gone().size > 0) return 'gone';
    if (status === 'checking') return 'unknown';
    return status === 'conflict' || status === 'unknown' ? status : null;
  });

  return (
    <Page
      title={nameOf(desk, editor.id)}
      description={
        platform.desktop
          ? t('dashboardEditor.hintKeys')
          : t('dashboardEditor.hint')
      }
      width="full"
      actions={
        <>
          <Button
            label={t('dashboardEditor.add')}
            icon={IconPlus}
            disabled={!editor.takes()}
            onPress={() => adding.set(true)}
          />
          <Button
            label={t('dashboardEditor.cancel')}
            disabled={!editor.discardable()}
            onPress={end}
          />
          <Button
            label={t('dashboardEditor.done')}
            kind="primary"
            loading={editor.status() === 'saving'}
            disabled={!editor.takes()}
            onPress={() => void editor.save().then(settle)}
          />
        </>
      }
    >
      {problem() === 'conflict' ? (
        <Card
          title={t('dashboardEditor.conflictTitle')}
          description={t('dashboardEditor.conflictDescription')}
          padding="sm"
          actions={
            <Button label={t('dashboardEditor.reload')} onPress={reload} />
          }
        />
      ) : problem() === 'unknown' ? (
        <Card
          title={t('dashboardEditor.unknownTitle')}
          description={t('dashboardEditor.unknownDescription')}
          padding="sm"
          actions={
            <Button
              label={t('dashboardEditor.check')}
              loading={editor.status() === 'checking'}
              onPress={() => void editor.check().then(settle)}
            />
          }
        />
      ) : problem() === 'gone' ? (
        <Card
          title={t('dashboardEditor.goneTitle')}
          description={t('dashboardEditor.goneDescription')}
          padding="sm"
        />
      ) : editor.status() === 'notSaved' ? (
        <Text tone="danger">
          {editor.failure()
            ? `${t('dashboardEditor.notSaved')} ${errorText(editor.failure())}`
            : t('dashboardEditor.notSaved')}
        </Text>
      ) : null}
      <Tabs
        label={t('dashboardEditor.layout')}
        value={breakpoint()}
        onChange={(id) => breakpoint.set(id as Breakpoint)}
        items={[
          { id: 'desktop', label: t('dashboardEditor.desktop') },
          { id: 'tablet', label: t('dashboardEditor.tablet') },
          { id: 'mobile', label: t('dashboardEditor.mobile') },
        ]}
      />
      {empty() ? (
        <EmptyState
          icon={IconDashboard}
          title={t('desk.noWidgetsTitle')}
          description={t('dashboardEditor.emptyDescription')}
          action={{
            label: t('dashboardEditor.add'),
            onPress: () => adding.set(true),
          }}
        />
      ) : (
        <Scroll
          horizontal
          class="self-stretch grow-0"
          onLayout={(event) => pane.set(event.bounds.size.width)}
        >
          <View
            style={{ width: width(), paddingBottom: BELOW }}
            canDrop={(value) =>
              editor.draft().widgets.some((widget) => widget.id === value)
            }
            onDragOver={({ value, x, y }) => drag.over(String(value), x, y)}
            onDragLeave={drag.cancel}
            onDrop={({ value, x, y }) => drag.drop(String(value), x, y)}
          >
            <TileGrid columns={COLUMNS[breakpoint()]}>
              <Each of={tiles()} key={(entry) => entry.widget.id}>
                {(entry) => {
                  const id = () => entry().widget.id;
                  // On its own: the corner stays while it is dragged.
                  const sizes = memo(() => sizable().has(id()));
                  return (
                    <Tile
                      x={entry().place.x}
                      y={entry().place.y}
                      w={entry().place.w}
                      h={entry().place.h}
                    >
                      <View class="grid">
                        <View
                          class="grid"
                          style={{
                            userSelect: 'none',
                            cursor:
                              platform.desktop && takes() ? 'grab' : 'default',
                          }}
                          // The mouse takes a card anywhere. A finger scrolls
                          // the page with it, and has a handle.
                          dragValue={platform.desktop && takes() ? id() : null}
                        >
                          <Card
                            title={entry().widget.name}
                            description={`${entry().widget.appName} · ${sizeText(
                              entry().place.w,
                              entry().place.h,
                            )}`}
                            padding="sm"
                            actions={
                              <>
                                {platform.desktop || !takes() ? null : (
                                  <Handle
                                    testID={`move-${id()}`}
                                    cursor="grab"
                                    class="items-center justify-center"
                                    onMove={(dx, dy) => drag.move(id(), dx, dy)}
                                    onEnd={(dx, dy) => drag.moved(id(), dx, dy)}
                                    onCancel={drag.cancel}
                                  >
                                    <Icon
                                      icon={IconGripVertical}
                                      tone="muted"
                                    />
                                  </Handle>
                                )}
                                <ArrowKeys
                                  move={(dx, dy) =>
                                    editor.move(breakpoint(), id(), dx, dy)
                                  }
                                >
                                  <Menu
                                    label={t('dashboardEditor.options', {
                                      name: entry().widget.name,
                                    })}
                                    items={entries(
                                      entry().widget,
                                      entry().place.w,
                                      entry().place.h,
                                    )}
                                  />
                                </ArrowKeys>
                              </>
                            }
                          >
                            {gone().has(id()) ? (
                              <Badge
                                label={t('dashboardEditor.gone')}
                                tone="danger"
                              />
                            ) : null}
                          </Card>
                        </View>
                        {/* Inside the card: the page cuts off what is around
                            the outermost ones. */}
                        <View
                          style={{ pointerEvents: 'none' }}
                          class={`absolute inset-0 rounded-(--radius-lg) border-2 border-primary ${
                            drag.id() === id() ? '' : 'opacity-0'
                          }`}
                        />
                        {sizes() ? (
                          <Handle
                            testID={`size-${id()}`}
                            cursor="nwse-resize"
                            class="absolute right-0 bottom-0 items-end justify-end p-2"
                            onMove={(dx, dy) => drag.size(id(), dx, dy)}
                            onEnd={(dx, dy) => drag.sized(id(), dx, dy)}
                            onCancel={drag.cancel}
                          >
                            <View class="size-2.5 border-r-2 border-b-2 border-muted-foreground" />
                          </Handle>
                        ) : null}
                      </View>
                    </Tile>
                  );
                }}
              </Each>
            </TileGrid>
          </View>
        </Scroll>
      )}
      <AddWidgets
        desk={desk}
        editor={editor}
        open={adding()}
        onOpenChange={(open) => adding.set(open)}
      />
    </Page>
  );
}

/** Moves a card with the arrow keys while the focus is on its button. */
function ArrowKeys(props: {
  move: (dx: number, dy: number) => void;
  children: JSX.Element;
}) {
  const focused = signal(false);
  effect(() => {
    if (!focused()) return;
    for (const [key, dx, dy] of ARROWS)
      cleanup(keymap.bind(key, () => props.move(dx, dy), { repeat: true }));
  });
  return (
    <View
      onFocusIn={() => focused.set(true)}
      onFocusOut={() => focused.set(false)}
    >
      {props.children}
    </View>
  );
}

/** A place on a card that drags as soon as it is touched. The menu does what
 * it does, so assistive technologies are not offered it. */
function Handle(props: {
  testID: string;
  cursor: 'grab' | 'nwse-resize';
  class: string;
  /** How far the pointer went since it came down. */
  onMove: (dx: number, dy: number) => void;
  onEnd: (dx: number, dy: number) => void;
  onCancel: () => void;
  children: JSX.Element;
}) {
  const active = signal(false);
  const cancel = () => {
    if (!untracked(active)) return;
    active.set(false);
    props.onCancel();
  };
  effect(() => {
    if (active()) cleanup(keymap.bind('escape', cancel));
  });
  cleanup(cancel);
  const pan = PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => active.set(true),
    onPanResponderMove: (_, { dx, dy }) => {
      if (untracked(active)) props.onMove(dx, dy);
    },
    onPanResponderRelease: (_, { dx, dy }) => {
      if (!untracked(active)) return;
      active.set(false);
      props.onEnd(dx, dy);
    },
    onPanResponderTerminate: cancel,
  });
  return (
    <View
      {...pan.panHandlers}
      testID={props.testID}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      class={`${platform.desktop ? 'size-7' : 'size-11'} ${props.class}`}
      style={{ cursor: props.cursor }}
    >
      {props.children}
    </View>
  );
}

const sizeText = (w: number, h: number) => `${w} × ${h}`;

/** The widgets the Apps offer, and the Apps that offer none. */
function AddWidgets(props: {
  desk: DeskState;
  editor: Editor;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { desk, editor } = props;
  void desk.readToAdd();
  const search = signal('');
  const placed = memo(() => new Set(editor.draft().widgets.map(widgetKey)));
  const found = memo(() => {
    const words = search().trim().toLocaleLowerCase();
    return (desk.available() ?? []).filter((widget) =>
      `${widget.name} ${widget.appName}`.toLocaleLowerCase().includes(words),
    );
  });
  const without = memo(() => {
    const offering = new Set(
      (desk.available() ?? []).map((widget) => widget.appId),
    );
    return desk
      .apps()
      .filter((app) => app.status !== 'archived' && !offering.has(app.id));
  });
  const iconOf = (appId: string) => {
    const path = desk.apps().find((app) => app.id === appId)?.iconPath;
    return (path && desk.icons()[path]) || undefined;
  };
  const row = (widget: () => AvailableWidget) => {
    const there = () => placed().has(widgetKey(widget()));
    return (
      <ListItem
        title={widget().name}
        description={t('dashboardEditor.from', { app: widget().appName })}
        avatar={{
          name: widget().appName,
          src: iconOf(widget().appId),
          shape: 'tile',
          colorKey: widget().appId,
        }}
        badge={there() ? { label: t('dashboardEditor.added') } : undefined}
        control={
          there() ? undefined : (
            <Button
              label={t('dashboardEditor.addOne')}
              disabled={!editor.takes()}
              onPress={() => editor.add(widget())}
            />
          )
        }
      />
    );
  };
  return (
    <Sheet
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={t('dashboardEditor.add')}
      description={t('dashboardEditor.addDescription')}
    >
      {desk.available() === null ? (
        desk.availableFailed() ? (
          <EmptyState
            icon={IconAlertTriangle}
            title={t('dashboardEditor.addFailed')}
            description={errorText(desk.availableFailed())}
            action={{
              label: t('app.retry'),
              onPress: () => void desk.readToAdd(),
            }}
          />
        ) : (
          <Skeleton lines={3} />
        )
      ) : (
        <Stack gap="lg">
          {(desk.available() ?? []).length > SEARCH_FROM ? (
            <TextField
              label={t('dashboardEditor.search')}
              kind="search"
              value={search()}
              onChange={(value) => search.set(value)}
            />
          ) : null}
          {(desk.available() ?? []).length === 0 ? (
            <EmptyState
              compact
              title={t('dashboardEditor.noneTitle')}
              description={t('dashboardEditor.noneDescription')}
            />
          ) : found().length === 0 ? (
            <EmptyState compact title={t('dashboardEditor.noMatches')} />
          ) : (
            <List items={found()} getKey={widgetKey} renderItem={row} />
          )}
          {without().length > 0 ? (
            <List
              title={t('dashboardEditor.withoutWidgets')}
              items={without()}
              getKey={(app) => app.id}
              renderItem={(app) => (
                <ListItem
                  title={app().name}
                  avatar={{
                    name: app().name,
                    src: iconOf(app().id),
                    shape: 'tile',
                    colorKey: app().id,
                  }}
                />
              )}
            />
          ) : null}
        </Stack>
      )}
    </Sheet>
  );
}
