/** A list of runs of tasks as a table, on the pages on the desk. */
import { View } from 'nsh';
import type { JSX } from 'nsh';
import { t } from 'nsh/i18n';
import { If, Skeleton } from '@hatch/ui';
import type { TaskRun } from '../../core/tasks';
import { EmptyLine, Group, GroupCard } from './kit';
import { Table } from './parts';
import type { Column } from './parts';
import { RunCell, runColumns } from './run-status';

/** The rows alone; `lead`: a column before how they went. */
export function RunRows<T extends TaskRun>(props: {
  label: string;
  runs: readonly T[];
  lead?: Column;
  leadCell?: (run: () => T) => JSX.Element;
  onOpen: (run: T) => void;
}) {
  return (
    <GroupCard>
      <Table
        label={props.label}
        headed
        bare
        minWidth={props.lead ? 480 : 380}
        columns={[...(props.lead ? [props.lead] : []), ...runColumns()]}
        rows={props.runs}
        rowKey={(run) => run.id}
        cell={(run, column) =>
          column === props.lead?.key ? (
            props.leadCell?.(run)
          ) : (
            <RunCell run={run} column={column} />
          )
        }
        onRow={props.onOpen}
      />
    </GroupCard>
  );
}

/** They, under their heading. */
export function RunGroup<T extends TaskRun>(props: {
  title: string;
  runs: readonly T[];
  loading: boolean;
  /** What to say when there is none. */
  empty: string;
  lead?: Column;
  leadCell?: (run: () => T) => JSX.Element;
  aside?: JSX.Element;
  onOpen: (run: T) => void;
  children?: JSX.Element;
}) {
  return (
    <Group
      title={props.title}
      meta={props.runs.length > 0 ? String(props.runs.length) : undefined}
      aside={props.aside}
    >
      <If
        when={props.runs.length > 0}
        else={
          <GroupCard>
            <If
              when={props.loading}
              else={<EmptyLine>{props.empty}</EmptyLine>}
            >
              <View
                class="p-4"
                accessible
                accessibilityLabel={t('web.common.loading')}
              >
                <Skeleton lines={2} />
              </View>
            </If>
          </GroupCard>
        }
      >
        <RunRows
          label={props.title}
          runs={props.runs}
          lead={props.lead}
          leadCell={props.leadCell}
          onOpen={props.onOpen}
        />
      </If>
      {props.children}
    </Group>
  );
}
