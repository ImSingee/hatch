/** The page the platform opens on (`hatch homepage get|set`). */
import {
  invalid,
  openClient,
  parseCommandArgs,
  printResult,
  textFlag,
  timeoutSeconds,
  type Flags,
} from './command-session';

export const HOMEPAGE_PAGES = [
  'dashboard',
  'agent',
  'apps',
  'dashboards',
  'executions',
  'settings',
] as const;
const MAX_ENTRY_LENGTH = 512;

export type HomepageTargetInput =
  | { page: string }
  | { dashboardId: string }
  | { appId: string; entryHash?: string };
export type HomepageCommand =
  | { kind: 'get' }
  | { kind: 'set'; target: HomepageTargetInput };

/** Map argv to one command; rejects anything unusable before any RPC. */
export function parseHomepageCommand(
  args: readonly string[],
  offset: number,
): { command: HomepageCommand; flags: Flags } {
  const operation = args[offset + 1];
  if (operation !== 'get' && operation !== 'set')
    throw invalid('Use hatch homepage get or hatch homepage set.');
  const { flags, positionals } = parseCommandArgs(
    args,
    offset,
    2,
    operation === 'set'
      ? {
          page: { type: 'string' },
          dashboard: { type: 'string' },
          app: { type: 'string' },
          entry: { type: 'string' },
        }
      : {},
  );
  timeoutSeconds(flags);
  if (positionals.length)
    throw invalid('This command takes no positional arguments.');
  if (operation === 'get') return { command: { kind: 'get' }, flags };

  const page = textFlag(flags, 'page');
  const dashboardId = textFlag(flags, 'dashboard');
  const appId = textFlag(flags, 'app');
  const entryHash = textFlag(flags, 'entry');
  if ([page, dashboardId, appId].filter((v) => v !== undefined).length !== 1)
    throw invalid('Supply exactly one of --page, --dashboard and --app.');
  if (entryHash !== undefined && appId === undefined)
    throw invalid('--entry names a page inside an App; supply --app.');
  if (entryHash !== undefined && entryHash.length > MAX_ENTRY_LENGTH)
    throw invalid(`--entry must be at most ${MAX_ENTRY_LENGTH} characters.`);
  if (
    page !== undefined &&
    !(HOMEPAGE_PAGES as readonly string[]).includes(page)
  )
    throw invalid(`--page must be one of ${HOMEPAGE_PAGES.join(', ')}.`);
  for (const [name, value] of [
    ['dashboard', dashboardId],
    ['app', appId],
  ] as const)
    if (value !== undefined && (value.length > 191 || /\s/.test(value)))
      throw invalid(`--${name} must be 1 to 191 characters without spaces.`);
  const target: HomepageTargetInput =
    page !== undefined
      ? { page }
      : dashboardId !== undefined
        ? { dashboardId }
        : { appId: appId!, entryHash };
  return { command: { kind: 'set', target }, flags };
}

export async function runHomepage(
  args: readonly string[],
  offset: number,
  signal: AbortSignal,
) {
  const { command, flags } = parseHomepageCommand(args, offset);
  const { homepage } = await openClient(flags, signal);
  printResult(
    command.kind === 'get'
      ? await homepage.get()
      : await homepage.set(command.target),
    flags,
  );
}
