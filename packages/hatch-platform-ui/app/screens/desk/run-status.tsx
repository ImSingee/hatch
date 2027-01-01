/** How a run of a task went, how it began and how long it took, in the words
 * of the pages on the desk. */
import { View } from 'nsh';
import { t } from 'nsh/i18n';
import { Badge, IconCheck, IconX, If } from '@hatch/ui';
import type { BadgeProps, IconData } from '@hatch/ui';
import { Glyph } from '@hatch/ui/surfaces';
import { runDuration } from '../../core/tasks';
import type { RunStatus, TaskRun } from '../../core/tasks';
import { When, Words } from './parts';
import type { Column } from './parts';

export function runStatusBadge(status: RunStatus): BadgeProps {
  switch (status) {
    case 'queued':
      return { label: t('web.runStatus.queued') };
    case 'running':
      return { label: t('web.runStatus.running'), tone: 'accent', dot: true };
    case 'succeeded':
      return { label: t('web.runStatus.succeeded'), tone: 'accent' };
    case 'failed':
      return { label: t('web.runStatus.failed'), tone: 'danger' };
    case 'canceled':
      return { label: t('web.runStatus.canceled') };
    default:
      return { label: status };
  }
}

export const RunStatusBadge = (props: { status: RunStatus }) => (
  <Badge {...runStatusBadge(props.status)} />
);

export function runTriggerText(trigger: string): string {
  switch (trigger) {
    case 'manual':
      return t('web.runTrigger.manual');
    case 'cron':
      return t('web.runTrigger.cron');
    case 'webhook':
      return t('web.runTrigger.webhook');
    case 'app':
      return t('web.runTrigger.app');
    default:
      return trigger;
  }
}

export const durationText = (ms: number | null): string =>
  ms === null ? '—' : runDuration(ms);

/** What a table of runs says of each, after what it belongs to. */
export const runColumns = (): Column[] => [
  { key: 'status', title: t('web.executions.column.status'), width: 84 },
  { key: 'trigger', title: t('web.executions.column.trigger') },
  { key: 'steps', title: t('web.executions.column.steps'), grow: 0.6 },
  { key: 'duration', title: t('web.executions.column.duration') },
  { key: 'started', title: t('web.executions.column.started'), grow: 1.4 },
];

export function RunCell(props: { run: () => TaskRun; column: string }) {
  const { run, column } = props;
  if (column === 'status') return <RunStatusBadge status={run().status} />;
  if (column === 'started')
    return <When size="sm" at={run().startedAt ?? run().createdAt} />;
  return (
    <Words size="sm" tone="muted" cut>
      {column === 'trigger'
        ? runTriggerText(run().trigger)
        : column === 'steps'
          ? `${run().steps}`
          : durationText(run().durationMs)}
    </Words>
  );
}

type BulletTone = 'accent' | 'danger' | 'muted';
const BULLET: Record<BulletTone, { full: string; tint: string }> = {
  accent: { full: 'bg-primary', tint: 'bg-primary-tint' },
  danger: { full: 'bg-danger', tint: 'bg-danger-tint' },
  muted: { full: 'bg-control-border', tint: 'bg-control-border' },
};

/** One thing of a line of them, each under the one before. */
export function TimelineItem(props: {
  tone: BulletTone;
  /** Pale: it is over, or one of many. */
  tint?: boolean;
  icon?: IconData;
  last: boolean;
  children?: import('nsh').JSX.Element;
}) {
  const mark = (): IconData =>
    props.icon ?? (props.tone === 'danger' ? IconX : IconCheck);
  return (
    <View class="min-w-0 flex-row gap-3 self-stretch">
      <View class="w-5 shrink-0 items-center">
        <View
          class={`size-5 items-center justify-center rounded-full ${BULLET[props.tone][props.tint ? 'tint' : 'full']}`}
        >
          <If when={props.tone !== 'muted'}>
            <Glyph
              icon={mark()}
              size="sm"
              color={
                !props.tint
                  ? props.tone === 'danger'
                    ? 'tile-foreground'
                    : 'primary-foreground'
                  : props.tone === 'danger'
                    ? 'danger-strong'
                    : 'primary-strong'
              }
            />
          </If>
        </View>
        {props.last ? null : (
          <View class="w-0.5 flex-1 bg-hairline" style={{ minHeight: 8 }} />
        )}
      </View>
      <View class={`min-w-0 flex-1 gap-1.5 ${props.last ? '' : 'pb-4'}`}>
        {props.children}
      </View>
    </View>
  );
}
