/** Runs listed a page at a time, newest first, and read again while they are
 * on screen: those of one App, or of all. */
import { cleanup } from 'nsh';
import type { JSX } from 'nsh';
import { t } from 'nsh/i18n';
import {
  EmptyState,
  IconAlertTriangle,
  IconHistory,
  If,
  List,
} from '@hatch/ui';
import type { EmptyStateProps } from '@hatch/ui';
import { isActiveRun } from '../core/tasks';
import type { TaskRun } from '../core/tasks';
import { errorText } from './context';
import type { Ctx } from './context';
import { createPaged } from './paged';
import type { PageAnswer, PageRequest, Paged } from './paged';
import { whileShown } from './read';
import { RetryNote } from './RetryNote';
import { readAgainIn } from './task-parts';

/** Runs per page. */
const PAGE = 50;

export function createRunPages<T extends TaskRun>(
  ctx: Ctx,
  read: (page: PageRequest, stop: AbortSignal) => Promise<PageAnswer<T>>,
  size = PAGE,
): Paged<T> {
  const runs = createPaged(read, size);
  cleanup(runs.dispose);
  whileShown(ctx, runs.reload, () =>
    readAgainIn(runs.items().some(isActiveRun)),
  );
  return runs;
}

export function RunPages<T extends TaskRun>(props: {
  runs: Paged<T>;
  /** What to say when there is none. */
  empty: Pick<EmptyStateProps, 'title' | 'description' | 'action'>;
  children: (run: () => T) => JSX.Element;
}) {
  const { runs } = props;
  const nothing = () => !runs.loading() && runs.items().length === 0;
  return (
    <>
      <If when={runs.items().length > 0 ? runs.failed() : null}>
        {(error) => (
          <RetryNote
            title={t('tasks.runsFailed')}
            description={errorText(error())}
            onRetry={() => void runs.reload()}
          />
        )}
      </If>
      <If
        when={!nothing()}
        else={
          runs.failed() ? (
            <EmptyState
              icon={IconAlertTriangle}
              title={t('tasks.runsFailed')}
              description={errorText(runs.failed())}
              action={{
                label: t('app.retry'),
                onPress: () => void runs.reload(),
              }}
            />
          ) : (
            <EmptyState icon={IconHistory} {...props.empty} />
          )
        }
      >
        <List
          items={runs.items()}
          getKey={(run) => run.id}
          loading={runs.loading()}
          loadingMore={runs.loadingMore()}
          onEndReached={runs.reachedEnd}
          renderItem={(run) => props.children(run)}
        />
        <If when={runs.moreFailed()}>
          {(error) => (
            <RetryNote
              title={t('app.loadMoreFailed')}
              description={errorText(error())}
              onRetry={() => void runs.loadMore()}
            />
          )}
        </If>
      </If>
    </>
  );
}
