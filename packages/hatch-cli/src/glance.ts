/**
 * An App's glance surfaces: the widget layouts and the menu bar item its
 * backend stored and its Live Activities, and ending one. The App's backend
 * changes them with `@hatch/app/glance`; this is the operator's view.
 */
import { parseArgs } from 'node:util';
import { configPath, type Profile, resolveCredential } from './config';
import { type LiveActivityView, platformClient } from './client';
import { CliError, argumentsError, withDeadline } from './error';

const ACTIONS = ['widgets', 'menu-bar', 'activities', 'end'] as const;
type Action = (typeof ACTIONS)[number];
const STATES = ['active', 'ended', 'all'] as const;

export type GlanceCommand = {
  action: Action;
  /** App id or slug. */
  id: string;
  /** `end`: the activity. */
  activityId?: string;
  /** `activities`: unset lists both states. */
  state?: 'active' | 'ended';
  /** `widgets` and `activities`: one page. */
  limit?: number;
  cursor?: string;
  json: boolean;
  timeoutMs: number;
  config?: string;
  profile?: string;
};

const ACTIVITY_ID = /^[0-9A-Za-z]{26}$/;
const WIDGET_ID = /^[a-z][a-z0-9-]{0,39}$/;

function invalid(message: string): CliError {
  return new CliError('invalid_arguments', message);
}

/** Validate arguments locally; nothing is sent until this succeeds. */
export function parseGlanceCommand(
  args: readonly string[],
  offset: number,
): GlanceCommand {
  const action = args[offset + 2] as Action | undefined;
  if (!action || !ACTIONS.includes(action))
    throw invalid(
      'Use hatch app glance widgets, menu-bar, activities or end. See hatch help app glance.',
    );
  let parsed;
  try {
    parsed = parseArgs({
      args: [...args.slice(0, offset), ...args.slice(offset + 3)],
      options: {
        json: { type: 'boolean' },
        config: { type: 'string' },
        profile: { type: 'string' },
        workdir: { type: 'string' },
        timeout: { type: 'string' },
        state: { type: 'string' },
        limit: { type: 'string' },
        cursor: { type: 'string' },
      },
      allowPositionals: true,
    });
  } catch (error) {
    throw argumentsError(error, `app glance ${action}`);
  }
  const v = parsed.values;
  const positionals = parsed.positionals;
  const wanted = action === 'end' ? 2 : 1;
  if (positionals.length !== wanted || positionals.some((value) => !value))
    throw invalid(
      action === 'end'
        ? 'Supply an App ID or slug and one Live Activity id to app glance end.'
        : `Supply exactly one App ID or slug to app glance ${action}.`,
    );
  if (action !== 'activities' && v.state !== undefined)
    throw invalid('--state applies only to app glance activities.');
  if (
    (action === 'end' || action === 'menu-bar') &&
    (v.limit !== undefined || v.cursor !== undefined)
  )
    throw invalid(
      '--limit and --cursor apply only to app glance widgets and activities.',
    );
  const state = v.state ?? 'active';
  if (!(STATES as readonly string[]).includes(state))
    throw invalid('--state must be active, ended or all.');
  let limit: number | undefined;
  if (v.limit !== undefined) {
    limit = Number(v.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw invalid('--limit must be a whole number from 1 to 100.');
  }
  if (
    v.cursor !== undefined &&
    !(action === 'widgets' ? WIDGET_ID : ACTIVITY_ID).test(v.cursor)
  )
    throw invalid('--cursor must be the nextCursor a previous page printed.');
  const activityId = action === 'end' ? positionals[1] : undefined;
  if (activityId !== undefined && !ACTIVITY_ID.test(activityId))
    throw invalid(
      `"${activityId}" is not a Live Activity id; app glance activities lists them.`,
    );

  const seconds = v.timeout === undefined ? 60 : Number(v.timeout);
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 3600)
    throw new CliError(
      'invalid_timeout',
      '--timeout must be between 0 and 3600 seconds.',
    );
  if (
    v.profile !== undefined &&
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(v.profile)
  )
    throw invalid('Invalid profile name.');
  if (v.config === '') throw invalid('--config must not be empty.');
  return {
    action,
    id: positionals[0],
    activityId,
    ...(action === 'activities'
      ? { state: state === 'all' ? undefined : (state as 'active' | 'ended') }
      : {}),
    limit,
    cursor: v.cursor,
    json: v.json === true,
    timeoutMs: Math.ceil(seconds * 1000),
    config: v.config,
    profile: v.profile,
  };
}

/** The families a document lays out, such as `small medium`. */
function families(document: unknown): string {
  const layouts = (document as { layouts?: object } | null)?.layouts;
  return layouts ? Object.keys(layouts).join(' ') : '';
}

function activityLine(activity: LiveActivityView): string {
  const parts = [activity.id, activity.state];
  if (activity.key) parts.push(`key ${activity.key}`);
  parts.push(`started ${activity.startedAt}`);
  if (activity.endedAt) parts.push(`ended ${activity.endedAt}`);
  else parts.push(`updated ${activity.updatedAt}`);
  if (activity.staleAt) parts.push(`stale ${activity.staleAt}`);
  return parts.join('  ');
}

export function glanceWidgetsText(view: {
  appId: string;
  widgets: { widgetId: string; document: unknown; updatedAt: string }[];
  nextCursor: string | null;
}): string {
  const lines = view.widgets.length
    ? view.widgets.map(
        (widget) =>
          `${widget.widgetId}  updated ${widget.updatedAt}  layouts: ${families(widget.document)}`,
      )
    : [
        `${view.appId}: no widget layouts (the App's backend stores them with @hatch/app/glance).`,
      ];
  if (view.nextCursor) lines.push(`Next page: --cursor ${view.nextCursor}`);
  return lines.join('\n');
}

type MenuRow = Partial<{
  type: string;
  label: string;
  icon: string;
  action: string;
  route: string;
  children: MenuRow[];
  checked: boolean;
  disabled: boolean;
}>;

function menuRows(rows: readonly MenuRow[], indent: string): string[] {
  return rows.flatMap((row) => {
    if (row.type === 'menu-divider') return [`${indent}---`];
    const parts = [`${indent}${row.checked ? '[x] ' : ''}${row.label}`];
    if (row.icon) parts.push(`icon ${row.icon}`);
    if (row.action) parts.push(`action ${row.action}`);
    if (row.route) parts.push(`route ${row.route}`);
    if (row.disabled) parts.push('disabled');
    return [
      parts.join('  '),
      ...(row.children ? menuRows(row.children, `${indent}  `) : []),
    ];
  });
}

export function menuBarItemText(
  id: string,
  view: {
    item: {
      appId: string;
      slug: string;
      name: string;
      document: unknown;
      updatedAt: string;
    } | null;
  },
): string {
  const { item } = view;
  if (!item)
    return `${id}: no menu bar item (the App's backend stores it with @hatch/app/glance; it is listed while the menu-bar capability is declared and granted).`;
  const document = item.document as {
    layouts?: {
      bar?: {
        icon?: string;
        text?: string;
        bind?: string;
        children?: object[];
      };
      menu?: { children?: MenuRow[] };
    };
    data?: Record<string, unknown>;
    route?: string;
  } | null;
  const bar = document?.layouts?.bar;
  const shown = ((bar?.children ?? [bar]) as (typeof bar)[]).flatMap((part) => {
    if (part?.icon) return [`icon ${part.icon}`];
    const value = part?.bind ? document?.data?.[part.bind] : undefined;
    const text = value ?? part?.text;
    return text === undefined ? [] : [`text ${JSON.stringify(String(text))}`];
  });
  return [
    `${item.name} (${item.slug}, ${item.appId})  updated ${item.updatedAt}`,
    `bar: ${shown.join('  ')}`,
    ...(document?.route ? [`route: ${document.route}`] : []),
    ...(document?.layouts?.menu?.children
      ? ['menu:', ...menuRows(document.layouts.menu.children, '  ')]
      : []),
  ].join('\n');
}

export function liveActivitiesText(view: {
  activities: LiveActivityView[];
  nextCursor: string | null;
}): string {
  const lines = view.activities.length
    ? view.activities.map(activityLine)
    : ['No Live Activities.'];
  if (view.nextCursor) lines.push(`Next page: --cursor ${view.nextCursor}`);
  return lines.join('\n');
}

export function endedActivityText(view: {
  activity: LiveActivityView;
  delivery: {
    ios: { devices: number; sent: number; failed: number };
    android: string;
  };
}): string {
  const { ios, android } = view.delivery;
  return [
    activityLine(view.activity),
    `iOS: ${ios.sent} of ${ios.devices} devices sent the end push (${ios.failed} failed); Android: ${android}`,
  ].join('\n');
}

export async function runGlance(
  args: readonly string[],
  offset: number,
  signal: AbortSignal,
) {
  const command = parseGlanceCommand(args, offset);
  const credential = await resolveCredential(
    process.env,
    configPath(process.env, command.config),
    command.profile,
  );
  await withDeadline(signal, command.timeoutMs, (deadline) =>
    requestGlance(command, credential, deadline),
  );
}

async function requestGlance(
  command: GlanceCommand,
  credential: Profile,
  deadline: AbortSignal,
) {
  const { glance } = platformClient(
    credential,
    command.timeoutMs,
    deadline,
  ).apps;
  let json: unknown;
  let text: string;
  if (command.action === 'widgets') {
    const view = await glance.widgets({
      id: command.id,
      limit: command.limit,
      cursor: command.cursor,
    });
    [json, text] = [view, glanceWidgetsText(view)];
  } else if (command.action === 'menu-bar') {
    const view = await glance.menuBar({ id: command.id });
    [json, text] = [view, menuBarItemText(command.id, view)];
  } else if (command.action === 'activities') {
    const view = await glance.activities({
      id: command.id,
      state: command.state,
      limit: command.limit,
      cursor: command.cursor,
    });
    [json, text] = [view, liveActivitiesText(view)];
  } else {
    const view = await glance.end({
      id: command.id,
      activityId: command.activityId as string,
    });
    [json, text] = [view, endedActivityText(view)];
  }
  process.stdout.write(
    command.json ? `${JSON.stringify(json)}\n` : `${text}\n`,
  );
}
