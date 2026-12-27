/**
 * The user's dashboards: make one, name and describe it, pin it, put them in
 * order, delete one, or show one on the Desk. The Web's page at
 * `/dashboards`, and `hatch dashboard` and `hatch pin`. It works on the
 * Desk's own state, so the Desk under it already shows a change on the way
 * back.
 */
import { View, platform } from 'nsh';
import type { JSX } from 'nsh';
import { t } from 'nsh/i18n';
import {
  AlertDialog,
  Button,
  EmptyState,
  IconAlertTriangle,
  IconArrowDown,
  IconArrowUp,
  IconDashboard,
  IconFileText,
  IconPencil,
  IconPin,
  IconPlus,
  IconTrash,
  List,
  ListItem,
  Menu,
  Page,
  Skeleton,
  Stack,
  Text,
  Toast,
  memo,
  signal,
} from '@hatch/ui';
import type { MenuEntry } from '@hatch/ui';
import type { DashboardSummary } from '../core/desk';
import type { Ctx } from './context';
import { errorText } from './context';
import { createDashboardDialogs } from './dashboard-dialogs';
import type { DeskState } from './desk-state';

export function Dashboards(props: {
  ctx: Ctx;
  /** The Desk's state, which this page changes. */
  desk: DeskState;
  /** Shows the dashboard on the Desk. */
  onOpen: (id: string) => void;
}) {
  const { desk } = props;
  props.ctx.showsAt(() => '/dashboards');
  const dialogs = createDashboardDialogs(desk);
  const name = (dashboard: DashboardSummary) =>
    dashboard.name || t('desk.untitled');

  /** Runs a change the list shows at once; a failure says so. */
  const attempt = (work: Promise<unknown>, failed: string) => {
    work.catch((error) => Toast.error(failed, errorText(error)));
  };
  const remove = async (dashboard: DashboardSummary) => {
    const sure = await AlertDialog.confirm({
      title: t('dashboards.deleteTitle', { name: name(dashboard) }),
      description: t('dashboards.deleteConfirm'),
      confirmLabel: t('dashboards.delete'),
      destructive: true,
    });
    if (sure) attempt(desk.remove(dashboard.id), t('dashboards.deleteFailed'));
  };
  const entries = (dashboard: DashboardSummary): MenuEntry[] => {
    const list = desk.dashboards();
    const at = list.findIndex((entry) => entry.id === dashboard.id);
    const move = (by: -1 | 1) =>
      attempt(desk.move(dashboard.id, by), t('dashboards.moveFailed'));
    return [
      {
        label: t('dashboards.pin'),
        icon: IconPin,
        checked: dashboard.pinned,
        onSelect: () =>
          attempt(
            desk.setPinned(dashboard.id, !dashboard.pinned),
            t('dashboards.pinFailed'),
          ),
      },
      {
        label: t('dashboards.moveUp'),
        icon: IconArrowUp,
        disabled: at <= 0,
        onSelect: () => move(-1),
      },
      {
        label: t('dashboards.moveDown'),
        icon: IconArrowDown,
        disabled: at === list.length - 1,
        onSelect: () => move(1),
      },
      'separator',
      {
        label: t('dashboards.rename'),
        icon: IconPencil,
        onSelect: () => dialogs.rename(dashboard),
      },
      {
        label: t('dashboards.describe'),
        icon: IconFileText,
        onSelect: () => dialogs.describe(dashboard),
      },
      'separator',
      {
        label: t('dashboards.delete'),
        icon: IconTrash,
        destructive: true,
        // The instance keeps at least one.
        disabled: list.length <= 1,
        onSelect: () => void remove(dashboard),
      },
    ];
  };

  const body = memo(() =>
    desk.dashboards().length > 0
      ? 'list'
      : desk.loadFailed()
        ? 'failed'
        : desk.loading()
          ? 'loading'
          : 'empty',
  );
  return (
    <Page
      title={t('dashboards.title')}
      onRefresh={() => desk.refresh()}
      actions={
        <Button
          label={t('dashboards.new')}
          icon={IconPlus}
          kind="primary"
          onPress={() => dialogs.create()}
        />
      }
    >
      {body() === 'failed' ? (
        <EmptyState
          icon={IconAlertTriangle}
          title={t('desk.loadFailed')}
          description={errorText(desk.loadFailed())}
          action={{
            label: t('app.retry'),
            onPress: () => void desk.refresh(),
          }}
        />
      ) : body() === 'loading' ? (
        <Skeleton lines={3} />
      ) : body() === 'empty' ? (
        <EmptyState
          icon={IconDashboard}
          title={t('desk.emptyTitle')}
          description={t('desk.emptyDescription')}
        />
      ) : (
        <Stack gap="sm">
          <List
            items={desk.dashboards()}
            getKey={(dashboard) => dashboard.id}
            renderItem={(dashboard) => (
              <Row
                id={dashboard().id}
                onPlace={(id, side) =>
                  attempt(
                    desk.place(id, side, dashboard().id),
                    t('dashboards.moveFailed'),
                  )
                }
              >
                <ListItem
                  title={name(dashboard())}
                  description={dashboard().description ?? undefined}
                  icon={IconDashboard}
                  badge={
                    dashboard().pinned
                      ? { label: t('dashboards.pinned') }
                      : undefined
                  }
                  onPress={() => props.onOpen(dashboard().id)}
                  menu={entries(dashboard())}
                  control={
                    <Menu
                      label={t('dashboards.options', {
                        name: name(dashboard()),
                      })}
                      items={entries(dashboard())}
                    />
                  }
                />
              </Row>
            )}
          />
          <Text size="sm" tone="muted">
            {t('dashboards.note')}
          </Text>
        </Stack>
      )}
      {dialogs.dialog()}
    </Page>
  );
}

/** A row the mouse takes to another place in the list. A finger's long press
 * opens the row's menu, which moves it too. */
function Row(props: {
  id: string;
  /** The dashboard `id` was let go before or after this one. */
  onPlace: (id: string, side: 'before' | 'after') => void;
  children: JSX.Element;
}) {
  const line = signal<'before' | 'after' | null>(null);
  const sideAt = (event: { y: number; height: number }) =>
    event.y < event.height / 2 ? 'before' : 'after';
  if (!platform.desktop) return props.children;
  return (
    <View
      dragValue={{ dashboard: props.id }}
      canDrop={(value) => idOf(value) !== null && idOf(value) !== props.id}
      onDragOver={(event) => line.set(sideAt(event))}
      onDragLeave={() => line.set(null)}
      onDrop={(event) => {
        line.set(null);
        const id = idOf(event.value);
        if (id !== null) props.onPlace(id, sideAt(event));
      }}
    >
      {props.children}
      <View
        style={{ pointerEvents: 'none' }}
        class={`absolute inset-x-0 h-0.5 bg-primary ${
          line() === 'after' ? 'bottom-0' : 'top-0'
        } ${line() ? '' : 'opacity-0'}`}
      />
    </View>
  );
}

/** The dashboard a dragged row stands for. */
const idOf = (value: unknown): string | null =>
  typeof value === 'object' &&
  value !== null &&
  'dashboard' in value &&
  typeof value.dashboard === 'string'
    ? value.dashboard
    : null;
