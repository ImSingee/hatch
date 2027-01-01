/** The window of the user's dashboards: pin one, put them in order, name,
 * delete or open one, or make one. */
import { signal, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Button,
  Each,
  Icon,
  IconAlertTriangle,
  IconArrowRight,
  IconButton,
  IconDashboard,
  IconGripVertical,
  IconPencil,
  IconPlus,
  IconTrash,
  If,
  Skeleton,
  Switch,
  Tooltip,
} from '@hatch/ui';
import { IconAppWindow } from './icons';
import type { DashboardSummary } from '../../core/desk';
import { errorText } from '../context';
import { Movable } from '../Movable';
import type { Side } from '../Movable';
import {
  Empty,
  GroupCard,
  Item,
  LeadTile,
  PageHeading,
  RedIconButton,
  WindowBody,
} from './kit';
import { claimWindow } from './windows';

export function DashboardsWindow(props: {
  dashboards: () => readonly DashboardSummary[];
  name: (dashboard: DashboardSummary) => string;
  loading: () => boolean;
  failed: () => unknown;
  retry: () => void;
  create: (name: string) => Promise<void>;
  pin: (dashboard: DashboardSummary, on: boolean) => void;
  place: (id: string, side: Side, other: string) => void;
  rename: (dashboard: DashboardSummary) => void;
  remove: (dashboard: DashboardSummary) => void;
  open: (id: string) => void;
  dialog: () => JSX.Element;
}) {
  claimWindow(() => ({
    title: t('web.dashboards.title'),
    icon: { kind: 'page', icon: IconAppWindow, color: 'slate' },
    maxWidth: 880,
    fits: true,
  }));
  const creating = signal(false);
  const create = async () => {
    if (untracked(creating)) return;
    creating.set(true);
    // Named in the language of whoever makes it.
    await props.create(t('web.dashboards.defaultName'));
    creating.set(false);
  };
  return (
    <WindowBody label={t('web.dashboards.title')} size={760}>
      <PageHeading
        description={t('web.dashboards.description')}
        actions={
          <Button
            kind="primary"
            label={t('web.dashboard.new')}
            icon={IconPlus}
            loading={creating()}
            onPress={() => void create()}
          />
        }
      />
      <If when={props.failed()}>
        {(error) => (
          <Empty
            icon={IconAlertTriangle}
            title={t('desk.loadFailed')}
            text={errorText(error())}
            actions={<Button label={t('app.retry')} onPress={props.retry} />}
          />
        )}
      </If>
      <If when={props.loading()}>
        <Skeleton lines={3} />
      </If>
      <If when={props.dashboards().length > 0}>
        <GroupCard>
          <Each of={props.dashboards()} key={(entry) => entry.id}>
            {(entry) => (
              <Movable
                kind="dashboard"
                along="down"
                id={untracked(entry).id}
                onPlace={(id, side) =>
                  props.place(id, side, untracked(entry).id)
                }
              >
                <Item
                  lead={
                    <>
                      <Icon icon={IconGripVertical} tone="muted" />
                      <LeadTile icon={IconDashboard} />
                    </>
                  }
                  title={props.name(entry())}
                  trailing={
                    <>
                      <Tooltip
                        label={
                          entry().pinned
                            ? t('web.dashboards.pinned')
                            : t('web.dashboards.notPinned')
                        }
                      >
                        <Switch
                          label={t('web.dashboards.pin')}
                          labelHidden
                          checked={entry().pinned}
                          onChange={(on) => props.pin(untracked(entry), on)}
                        />
                      </Tooltip>
                      <IconButton
                        icon={IconPencil}
                        label={t('web.dashboard.rename.title')}
                        onPress={() => props.rename(untracked(entry))}
                      />
                      <RedIconButton
                        icon={IconTrash}
                        label={t('web.dashboard.delete.title')}
                        disabled={props.dashboards().length <= 1}
                        onPress={() => props.remove(untracked(entry))}
                      />
                      <Button
                        kind="tint"
                        size="sm"
                        label={t('web.common.open')}
                        iconEnd={IconArrowRight}
                        onPress={() => props.open(untracked(entry).id)}
                      />
                    </>
                  }
                />
              </Movable>
            )}
          </Each>
        </GroupCard>
      </If>
      {props.dialog()}
    </WindowBody>
  );
}
