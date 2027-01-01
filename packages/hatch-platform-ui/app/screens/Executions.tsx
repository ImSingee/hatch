/** The runs of the tasks of all Apps, newest first: the web's page at
 * `/executions`, and `hatch app task runs --all`. */
import { t } from 'nsh/i18n';
import { Page } from '@hatch/ui';
import type { TasksPage } from '../core/links';
import type { DetailsTarget } from './AppDetails';
import type { Ctx } from './context';
import { ExecutionsWindow } from './desk/ExecutionsWindow';
import { OnDesk } from './OnDesk';
import { RunPages, createRunPages } from './run-pages';
import { RunRow } from './task-parts';

type Props = {
  ctx: Ctx;
  /** Shows a page about the tasks of an App. */
  open: (app: DetailsTarget, page: TasksPage) => void;
  /** Shows the list of all Apps. */
  browseApps: () => void;
};

export const Executions = (props: Props) => (
  <OnDesk
    desk={() => <ExecutionsWindow {...props} />}
    else={() => <ExecutionsPage {...props} />}
  />
);

function ExecutionsPage(props: Props) {
  const { ctx } = props;
  const runs = createRunPages(ctx, (page, stop) =>
    ctx.instance.allTaskRuns(page, stop),
  );
  return (
    <Page
      title={t('executions.title')}
      description={t('executions.description')}
      width="narrow"
      onRefresh={runs.reload}
    >
      <RunPages
        runs={runs}
        empty={{
          title: t('executions.emptyTitle'),
          description: t('executions.emptyDescription'),
          action: { label: t('desk.browseApps'), onPress: props.browseApps },
        }}
      >
        {(run) => (
          <RunRow
            run={run()}
            app={run().app}
            onPress={() => {
              const { app, id } = run();
              props.open(
                { appId: app.id, slug: app.slug },
                { name: 'run', runId: id },
              );
            }}
          />
        )}
      </RunPages>
    </Page>
  );
}
