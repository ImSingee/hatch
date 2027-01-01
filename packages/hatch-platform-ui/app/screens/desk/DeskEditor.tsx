/**
 * Editing the widgets where they are, as the React UI does: what takes the
 * greeting's place, the panel of widgets to add, and what a widget's card has
 * over it meanwhile. The draft and the drag are the editor page's
 * (`dashboard-editor-state`, `dashboard-drag`).
 */
import {
  PanResponder,
  Text,
  View,
  cleanup,
  effect,
  keymap,
  signal,
  untracked,
} from 'nsh';
import type { JSX } from 'nsh';
import { Button as BaseButton } from 'nsh/base';
import { t } from 'nsh/i18n';
import {
  Avatar,
  Button,
  Each,
  Icon,
  IconAlertCircle,
  IconButton,
  IconCheck,
  IconDeviceDesktop,
  IconDeviceMobile,
  IconGripVertical,
  IconPencil,
  IconPlus,
  IconSearch,
  IconX,
  If,
  Skeleton,
  Tabs,
  TextField,
  Toast,
  memo,
} from '@hatch/ui';
import { IconDeviceTablet, IconLayoutGridAdd, IconPuzzle } from './icons';
import type { IconData } from '@hatch/ui';
import { Glyph } from '@hatch/ui/surfaces';
import { sizesOf } from '../../core/dashboard-draft';
import { widgetKey } from '../../core/desk';
import type { Breakpoint, DeskWidget, TilePlace } from '../../core/desk';
import { errorText } from '../context';
import type { createWidgetDrag } from '../dashboard-drag';
import type { DashboardEditor } from '../dashboard-editor-state';
import type { DeskState } from '../desk-state';
import { intervalLabel, refreshText } from './DeskParts';
import {
  ColorTile,
  Empty,
  EmptyLine,
  Group,
  GroupCard,
  Item,
  PANEL,
  Segments,
  SmallButton,
} from './kit';

const LAYOUTS: readonly {
  id: Breakpoint;
  label: () => string;
  icon: IconData;
}[] = [
  {
    id: 'desktop',
    label: () => t('web.dashboard.preview.desktop'),
    icon: IconDeviceDesktop,
  },
  {
    id: 'tablet',
    label: () => t('web.dashboard.preview.tablet'),
    icon: IconDeviceTablet,
  },
  {
    id: 'mobile',
    label: () => t('web.dashboard.preview.mobile'),
    icon: IconDeviceMobile,
  },
];

/** What is wrong with the draft, in place of the save that did not go. */
function draftProblem(editor: DashboardEditor): string | null {
  switch (editor.status()) {
    case 'conflict':
      return t('web.dashboard.draft.conflict');
    case 'unknown':
      return t('web.dashboard.draft.unknown');
    case 'notSaved':
      return t('web.dashboard.draft.notSaved');
    default:
      return null;
  }
}

export function EditorHeading(props: {
  editor: DashboardEditor;
  name: string;
  refreshSeconds: number;
  layout: Breakpoint;
  onLayout: (layout: Breakpoint) => void;
  done: () => void;
  check: () => void;
}) {
  const { editor } = props;
  const count = () => editor.draft().widgets.length;
  const problem = () => draftProblem(editor);
  return (
    <View
      class={`flex-row flex-wrap items-center gap-3 py-3.5 pl-5 pr-4 ${PANEL}`}
      role="toolbar"
      accessibilityLabel={t('web.dashboard.editor.label')}
    >
      <View class="min-w-0 flex-1 gap-1" style={{ flexBasis: 220 }}>
        <View class="flex-row items-center gap-1.5">
          <Icon icon={IconPencil} size="sm" tone="accent" />
          <Text class="text-caption font-heading uppercase tracking-eyebrow text-primary-strong">
            {t('web.dashboard.editor.eyebrow')}
          </Text>
        </View>
        <Text
          // oxlint-disable-next-line jsx-a11y/aria-role -- NSH's role for headings.
          role="header"
          accessibilityLevel={1}
          class="text-title font-heading text-foreground"
        >
          {t('web.dashboard.editor.title')}
        </Text>
        <Text class="text-control-sm font-strong text-muted-foreground text-pretty">
          {count() === 1
            ? t('web.dashboard.editor.hint.one', { count: 1 })
            : t('web.dashboard.editor.hint.other', { count: count() })}
        </Text>
      </View>
      <View class="flex-row flex-wrap items-center gap-2.5">
        <View>
          <Tabs
            label={t('web.dashboard.preview.label')}
            value={props.layout}
            onChange={(id) => props.onLayout(id as Breakpoint)}
            items={LAYOUTS.map((entry) => ({
              id: entry.id,
              label: entry.label(),
              icon: entry.icon,
            }))}
          />
        </View>
        <Text class="text-control-sm font-strong text-muted-foreground">
          {`${props.name} · ${refreshText(props.refreshSeconds)}`}
        </Text>
        <If when={problem() !== null}>
          <View
            class="max-w-full flex-row items-center gap-2 rounded-(--radius-xl) bg-danger-tint px-2.5 py-1"
            role="alert"
          >
            <Icon icon={IconAlertCircle} tone="danger" />
            <Text class="shrink text-control-sm font-strong text-danger-tint-foreground">
              {problem() ?? ''}
            </Text>
            {editor.status() === 'unknown' ? (
              <Button
                kind="subtle"
                size="sm"
                label={t('web.dashboard.editor.checkStatus')}
                onPress={props.check}
              />
            ) : null}
          </View>
        </If>
        <If when={editor.status() === 'checking'}>
          <Text
            accessibilityLiveRegion="polite"
            class="rounded-(--radius-xl) bg-surface-hover px-2.5 py-1 text-control-sm font-strong text-muted-foreground"
          >
            {t('web.dashboard.editor.checking')}
          </Text>
        </If>
        <Button
          kind="primary"
          icon={IconCheck}
          label={t('web.common.done')}
          loading={editor.status() === 'saving'}
          disabled={!editor.takes()}
          onPress={props.done}
        />
      </View>
    </View>
  );
}

/** The intervals the panel offers; another one in use is added. */
const INTERVALS = [0, 10, 60, 300, 900, 3600];
/** A longer list gets a field to search it. */
const SEARCH_FROM = 8;

export function AddPanel(props: {
  desk: DeskState;
  editor: DashboardEditor;
  askAgent: (prompt?: string) => void;
  cancel: () => void;
  done: () => void;
}) {
  const { desk, editor } = props;
  void desk.readToAdd();
  const search = signal('');
  const placed = memo(() => new Set(editor.draft().widgets.map(widgetKey)));
  const all = () => desk.available() ?? [];
  const found = memo(() => {
    const words = search().trim().toLocaleLowerCase();
    return all().filter((widget) =>
      `${widget.name} ${widget.appName}`.toLocaleLowerCase().includes(words),
    );
  });
  const without = memo(() => {
    const offering = new Set(all().map((widget) => widget.appId));
    return desk
      .apps()
      .filter((app) => app.status !== 'archived' && !offering.has(app.id));
  });
  const glyph = (id: string, name: string, size: 'sm' | 'md') => {
    const path = desk.apps().find((app) => app.id === id)?.iconPath;
    return (
      <Avatar
        name={name}
        src={(path && desk.icons()[path]) || undefined}
        colorKey={id}
        shape="tile"
        size={size}
        decorative
      />
    );
  };
  const seconds = () => desk.current()?.autoRefreshSeconds ?? 0;
  return (
    <View
      class="self-stretch overflow-hidden rounded-(--radius-window) bg-card shadow-window"
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no section element; the role is its landmark.
      role="region"
      accessibilityLabel={t('web.dashboard.addPanel.title')}
    >
      <View class="h-11.5 flex-row items-center gap-2.5 border-b border-hairline bg-muted pl-4 pr-2.5">
        <ColorTile icon={IconLayoutGridAdd} color="primary" />
        <Text
          // oxlint-disable-next-line jsx-a11y/aria-role -- NSH's role for headings.
          role="header"
          accessibilityLevel={2}
          class="flex-1 text-body font-heading text-foreground"
        >
          {t('web.dashboard.addPanel.title')}
        </Text>
        <IconButton
          icon={IconX}
          size="sm"
          label={t('web.dashboard.addPanel.close')}
          disabled={!editor.discardable()}
          onPress={props.cancel}
        />
      </View>
      <View class="gap-5 bg-surface-window px-4 py-4.5">
        <Group
          title={t('web.dashboard.addPanel.available')}
          aside={
            <Text class="text-caption font-label text-muted-foreground">
              {t('web.dashboard.addPanel.addedCount', {
                added: all().filter((widget) => placed().has(widgetKey(widget)))
                  .length,
                total: all().length,
              })}
            </Text>
          }
        >
          <If when={all().length > SEARCH_FROM}>
            <TextField
              kind="search"
              icon={IconSearch}
              label={t('web.dashboard.addPanel.search')}
              labelHidden
              placeholder={t('web.dashboard.addPanel.search')}
              value={search()}
              onChange={(value) => search.set(value)}
            />
          </If>
          {desk.available() === null ? (
            desk.availableFailed() ? (
              <Empty
                variant="dashed"
                tone="danger"
                icon={IconAlertCircle}
                title={t('dashboardEditor.addFailed')}
                text={errorText(desk.availableFailed())}
                actions={
                  <Button
                    size="sm"
                    label={t('web.common.tryAgain')}
                    onPress={() => void desk.readToAdd()}
                  />
                }
              />
            ) : (
              <Skeleton lines={3} />
            )
          ) : all().length === 0 ? (
            <Empty
              variant="dashed"
              icon={IconPuzzle}
              title={t('web.dashboard.addPanel.noneTitle')}
              text={t('web.dashboard.addPanel.noneBody')}
            />
          ) : found().length === 0 ? (
            <EmptyLine>{t('web.dashboard.addPanel.noMatches')}</EmptyLine>
          ) : (
            <GroupCard>
              <Each of={found()} key={widgetKey}>
                {(widget) => (
                  <Item
                    lead={glyph(
                      untracked(widget).appId,
                      untracked(widget).appName,
                      'md',
                    )}
                    title={widget().name}
                    meta={t('web.dashboard.addPanel.from', {
                      app: widget().appName,
                    })}
                    trailing={
                      <If
                        when={placed().has(widgetKey(widget()))}
                        else={
                          <SmallButton
                            icon={IconPlus}
                            label={t('web.common.add')}
                            name={t('web.dashboard.addPanel.addWidget', {
                              name: widget().name,
                            })}
                            disabled={!editor.takes()}
                            onPress={() => editor.add(untracked(widget))}
                          />
                        }
                      >
                        <View class="flex-row items-center gap-1 rounded-full bg-success-tint px-2.5 py-0.75">
                          <Icon icon={IconCheck} size="sm" tone="success" />
                          <Text class="text-caption font-heading text-success-tint-foreground">
                            {t('web.dashboard.addPanel.added')}
                          </Text>
                        </View>
                      </If>
                    }
                  />
                )}
              </Each>
            </GroupCard>
          )}
        </Group>
        <If when={without().length > 0}>
          <Group
            title={t('web.dashboard.addPanel.otherApps')}
            aside={
              <Text class="text-caption font-label text-muted-foreground">
                {String(without().length)}
              </Text>
            }
          >
            <GroupCard padded dashed>
              <Text class="text-control-sm font-label text-foreground">
                {t('web.dashboard.addPanel.noWidgetApps')}
              </Text>
              <View class="flex-row flex-wrap gap-x-2.5 gap-y-2">
                <Each of={without()} key={(app) => app.id}>
                  {(app) => (
                    <View
                      class="min-w-0 flex-row items-center gap-2"
                      style={{ width: 128 }}
                    >
                      {untracked(() => glyph(app().id, app().name, 'sm'))}
                      <Text class="min-w-0 flex-1 truncate text-caption font-label text-neutral-strong">
                        {app().name}
                      </Text>
                    </View>
                  )}
                </Each>
              </View>
              <BaseButton
                class="self-start rounded-(--radius-xs) focus-visible:outline-2 focus-visible:outline-ring"
                // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no link element; the role is its link.
                role="link"
                onPress={() =>
                  props.askAgent(t('web.dashboard.agentPrompt.addWidget'))
                }
              >
                <Text class="text-control-sm text-primary-strong">
                  {t('web.dashboard.addPanel.askAgent')}
                </Text>
              </BaseButton>
            </GroupCard>
          </Group>
        </If>
        <Group title={t('web.dashboard.addPanel.autoRefresh')}>
          <GroupCard padded>
            <Segments
              fill
              label={t('web.dashboard.addPanel.autoRefresh')}
              value={String(seconds())}
              onChange={(value) => {
                desk.setInterval(Number(value)).catch((error) => {
                  Toast.error(t('desk.intervalFailed'), errorText(error));
                });
              }}
              items={[...new Set([...INTERVALS, seconds()])]
                .sort((a, b) => a - b)
                .map((value) => ({
                  id: String(value),
                  label:
                    value === 0
                      ? t('web.dashboard.refresh.offOption')
                      : intervalLabel(value),
                }))}
            />
            <Text class="text-caption text-muted-foreground">
              {seconds() > 0
                ? t('web.dashboard.addPanel.refreshHintOn', {
                    interval: intervalLabel(seconds()),
                  })
                : t('web.dashboard.addPanel.refreshHintOff')}
            </Text>
          </GroupCard>
        </Group>
        <View class="flex-row gap-2">
          <View style={{ flex: 1 }}>
            <Button
              fullWidth
              label={t('web.common.cancel')}
              disabled={!editor.discardable()}
              onPress={props.cancel}
            />
          </View>
          <View style={{ flex: 2 }}>
            <Button
              fullWidth
              kind="primary"
              label={t('web.common.done')}
              loading={editor.status() === 'saving'}
              disabled={!editor.takes()}
              onPress={props.done}
            />
          </View>
        </View>
      </View>
    </View>
  );
}

/** Follows a pointer from where it came down, until Escape. */
function panOf(on: {
  move: (dx: number, dy: number) => void;
  end: (dx: number, dy: number) => void;
  cancel: () => void;
}) {
  const active = signal(false);
  const cancel = () => {
    if (!untracked(active)) return;
    active.set(false);
    on.cancel();
  };
  effect(() => {
    if (active()) cleanup(keymap.bind('escape', cancel));
  });
  cleanup(cancel);
  return PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => active.set(true),
    onPanResponderMove: (_, { dx, dy }) => {
      if (untracked(active)) on.move(dx, dy);
    },
    onPanResponderRelease: (_, { dx, dy }) => {
      if (!untracked(active)) return;
      active.set(false);
      on.end(dx, dy);
    },
    onPanResponderTerminate: cancel,
  }).panHandlers;
}

const ARROWS = [
  ['left', -1, 0],
  ['right', 1, 0],
  ['up', 0, -1],
  ['down', 0, 1],
] as const;

const sizeText = (size: { w: number; h: number }) => `${size.w}×${size.h}`;

/** What a widget's card has over it while it is edited: how it is moved, its
 * sizes, and taking it off. Nothing in the widget answers then. */
export function EditedCard(props: {
  widget: DeskWidget;
  place: TilePlace;
  layout: Breakpoint;
  editor: DashboardEditor;
  drag: ReturnType<typeof createWidgetDrag>;
  /** Takes what goes over the card's heading, and `null` at the end. */
  onBar: (bar: (() => JSX.Element) | null) => void;
}) {
  const { editor, drag } = props;
  const { id } = untracked(() => props.widget);
  const focused = signal(false);
  effect(() => {
    if (!focused()) return;
    for (const [key, dx, dy] of ARROWS)
      cleanup(
        keymap.bind(
          key,
          () =>
            editor.move(
              untracked(() => props.layout),
              id,
              dx,
              dy,
            ),
          { repeat: true },
        ),
      );
  });
  const moving = panOf({
    move: (dx, dy) => drag.move(id, dx, dy),
    end: (dx, dy) => drag.moved(id, dx, dy),
    cancel: drag.cancel,
  });
  const sizing = panOf({
    move: (dx, dy) => drag.size(id, dx, dy),
    end: (dx, dy) => drag.sized(id, dx, dy),
    cancel: drag.cancel,
  });
  const sizes = memo(() => sizesOf(props.widget, props.layout));
  const gone = () => editor.gone().includes(id);
  const bar = () => (
    <View
      class="flex-row items-center gap-2 border-b border-dashed border-hairline pb-2.5"
      style={{ userSelect: 'none' }}
    >
      <View
        {...moving}
        testID={`move-${id}`}
        focusable
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH draws the handle itself; the role is its button.
        role="button"
        accessibilityLabel={t('web.dashboard.widget.move', {
          name: props.widget.name,
        })}
        onFocusIn={() => focused.set(true)}
        onFocusOut={() => focused.set(false)}
        class="h-7.5 flex-row items-center gap-1 rounded-(--radius-md) bg-surface-hover pl-1.5 pr-2.5 hover:bg-surface-pressed focus-visible:outline-2 focus-visible:outline-ring"
        style={{ cursor: 'grab' }}
      >
        <Icon icon={IconGripVertical} />
        <Text class="text-caption font-label text-foreground">
          {t('web.dashboard.widget.drag')}
        </Text>
      </View>
      <If
        when={sizes().length > 1}
        else={
          <Text class="text-caption font-label text-muted-foreground">
            {sizeText(props.place)}
          </Text>
        }
      >
        <View
          class="min-w-0 flex-row gap-0.5 rounded-(--radius-md) bg-surface-sunken p-0.75"
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- NSH has no fieldset; the role is its group.
          role="group"
          accessibilityLabel={t('web.dashboard.widget.size', {
            name: props.widget.name,
          })}
        >
          <Each of={sizes()} key={sizeText}>
            {(size) => {
              const now = () =>
                size().w === props.place.w && size().h === props.place.h;
              return (
                <BaseButton
                  selected={now()}
                  disabled={!editor.takes()}
                  class="h-6 items-center justify-center rounded-(--radius-sm) px-2.25 selected:bg-card selected:shadow-card focus-visible:outline-2 focus-visible:outline-ring"
                  onPress={() => {
                    if (!untracked(now))
                      editor.resize(
                        untracked(() => props.layout),
                        id,
                        untracked(size),
                      );
                  }}
                >
                  <Text
                    class={`text-caption font-heading ${now() ? 'text-foreground' : 'text-neutral-strong'}`}
                  >
                    {sizeText(size())}
                  </Text>
                </BaseButton>
              );
            }}
          </Each>
        </View>
      </If>
      <If when={gone()}>
        <Text class="min-w-0 flex-1 truncate text-caption font-label text-danger">
          {t('dashboardEditor.gone')}
        </Text>
      </If>
    </View>
  );
  untracked(() => props.onBar(bar));
  cleanup(() => props.onBar(null));
  return (
    <View class="absolute inset-0" style={{ pointerEvents: 'box-none' }}>
      <View
        style={{ pointerEvents: 'none' }}
        class={`absolute inset-0 rounded-(--radius-window) border-2 border-primary ${drag.id() === id ? '' : 'border-dashed'}`}
      />
      <View class="absolute" style={{ top: -11, right: -11 }}>
        <BaseButton
          class="size-7.5 items-center justify-center rounded-full border-2 border-card bg-tile-5 shadow-dock hover:bg-danger focus-visible:outline-2 focus-visible:outline-ring"
          accessibilityLabel={t('web.dashboard.widget.remove')}
          disabled={!editor.takes()}
          onPress={() => editor.remove(id)}
        >
          <Glyph icon={IconX} size="sm" color="tile-foreground" />
        </BaseButton>
      </View>
      <If when={sizes().length === 0 && editor.takes()}>
        <View
          {...sizing}
          testID={`size-${id}`}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          class="absolute bottom-0 right-0 size-7 items-end justify-end p-2"
          style={{ cursor: 'nwse-resize' }}
        >
          <View class="size-2.5 border-b-2 border-r-2 border-muted-foreground" />
        </View>
      </If>
    </View>
  );
}
