/** The runs of the tasks of all Apps in a window on a desk. */
import { View } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Avatar,
  Button,
  IconAlertTriangle,
  IconRefresh,
  If,
  Skeleton,
} from '@hatch/ui';
import { IconTimeline } from './icons';
import type { TasksPage } from '../../core/links';
import type { DetailsTarget } from '../AppDetails';
import { errorText } from '../context';
import type { Ctx } from '../context';
import { createRunPages } from '../run-pages';
import { Empty, Toolbar, WindowBody } from './kit';
import { Words } from './parts';
import { RunRows } from './run-table';
import { claimWindow } from './windows';

/** As many as the page shows: it has no next one. */
const SHOWN = 100;

export function ExecutionsWindow(props: {
  ctx: Ctx;
  open: (app: DetailsTarget, page: TasksPage) => void;
  browseApps: () => void;
}) {
  const { ctx } = props;
  const runs = createRunPages(
    ctx,
    (page, stop) => ctx.instance.allTaskRuns(page, stop),
    SHOWN,
  );
  claimWindow(() => ({
    title: t('web.nav.executions'),
    icon: { kind: 'page', icon: IconTimeline, color: 'dark' },
    closeTo: { path: '/apps', label: t('web.nav.allApps') },
  }));
  const many = () => runs.items().length;
  return (
    <WindowBody label={t('web.nav.executions')}>
      <Toolbar
        lead={
          many() === 1
            ? t('web.executions.lead.one', { count: 1 })
            : t('web.executions.lead.other', { count: many() })
        }
      >
        <Button
          label={t('web.executions.apps')}
          onPress={() => props.browseApps()}
        />
      </Toolbar>
      <If
        when={many() > 0}
        else={
          runs.loading() ? (
            <Skeleton lines={5} />
          ) : runs.failed() ? (
            <Empty
              tone="danger"
              icon={IconAlertTriangle}
              title={t('web.tasks.runs.loadFailed')}
              text={errorText(runs.failed())}
              actions={
                <Button
                  icon={IconRefresh}
                  label={t('web.common.retry')}
                  onPress={() => void runs.reload()}
                />
              }
            />
          ) : (
            <Empty
              tone="accent"
              icon={IconTimeline}
              title={t('web.executions.emptyTitle')}
              text={t('web.executions.emptyBody')}
            />
          )
        }
      >
        <RunRows
          label={t('web.nav.executions')}
          runs={runs.items()}
          lead={{
            key: 'source',
            title: t('web.executions.column.source'),
            grow: 2.4,
          }}
          leadCell={(run) => (
            <View class="min-w-0 flex-row items-center gap-2.5">
              <Avatar
                name={run().app.name}
                colorKey={run().app.id}
                shape="tile"
                size="sm"
                decorative
              />
              <Words strong cut>
                {run().app.name}
              </Words>
              <Words size="xs" tone="muted" cut>
                {run().task}
              </Words>
            </View>
          )}
          onOpen={({ app, id }) =>
            props.open(
              { appId: app.id, slug: app.slug },
              { name: 'run', runId: id },
            )
          }
        />
      </If>
    </WindowBody>
  );
}
