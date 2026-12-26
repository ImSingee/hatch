/**
 * Theme commands: the caller's own active theme, accent and dock labels, what
 * they gave single Apps (`--app`), and the shared theme library.
 */
import type { JsonObject } from '@bufbuild/protobuf';
import {
  ACCENT_NAMES,
  isAccentName,
  type AccentName,
} from '../../../src/ui/theme/accents';
import {
  PAGE_OPTIONS,
  invalid,
  onePositional,
  openClient,
  pageFlags,
  parseCommandArgs,
  printResult,
  textFlag,
  type Flags,
  type Page,
} from './command-session';
import { CliError } from './error';
import { readInput } from './input';

/** Theme documents are small; a larger file is not a theme. */
const MAX_THEME_BYTES = 16_384;
/** Preset names and custom theme ids (lowercase ULIDs). */
const THEME_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

export type ThemeCommand =
  /** With `app` (an id or slug): the theme the caller gave that App. */
  | { kind: 'get'; resolve: boolean; app?: string }
  | {
      kind: 'set';
      accent?: AccentName;
      clearAccent?: true;
      dockLabels?: boolean;
      /** The theme to activate: a preset name or a custom theme id. */
      theme?: string;
    }
  | {
      kind: 'set-app';
      app: string;
      theme?: string;
      clearTheme?: true;
      accent?: AccentName;
      clearAccent?: true;
    }
  | { kind: 'list'; page: Page }
  /** The Apps with a theme or an accent of their own. */
  | { kind: 'apps'; page: Page }
  /** `file`: a path, or `-` for stdin. */
  | { kind: 'create'; file: string }
  | { kind: 'update'; id: string; file: string }
  | { kind: 'delete'; id: string }
  | { kind: 'check'; file: string }
  | { kind: 'reset'; app?: string };

const OPERATIONS = [
  'get',
  'set',
  'list',
  'apps',
  'create',
  'update',
  'delete',
  'check',
  'reset',
] as const;
type Operation = (typeof OPERATIONS)[number];

const APP = { app: { type: 'string' } } as const;
const FILE = { file: { type: 'string' } } as const;
const OPTIONS: Record<Operation, Parameters<typeof parseCommandArgs>[3]> = {
  get: { ...APP, resolved: { type: 'boolean' } },
  set: {
    ...APP,
    accent: { type: 'string' },
    'clear-accent': { type: 'boolean' },
    'dock-labels': { type: 'boolean' },
    'no-dock-labels': { type: 'boolean' },
    theme: { type: 'string' },
    'clear-theme': { type: 'boolean' },
  },
  list: PAGE_OPTIONS,
  apps: PAGE_OPTIONS,
  create: FILE,
  update: FILE,
  delete: { yes: { type: 'boolean' } },
  check: FILE,
  reset: APP,
};

/** Operations that take one theme id as their positional argument. */
const WITH_ID: readonly Operation[] = ['update', 'delete'];

function themeId(value: string, label: string): string {
  if (!THEME_ID.test(value))
    throw invalid(
      `${label} must be a theme id from hatch theme list (lowercase letters, digits and hyphens).`,
    );
  return value;
}

function fileFlag(flags: Flags): string {
  const file = textFlag(flags, 'file');
  if (file === undefined) throw invalid('Supply --file <path|->.');
  return file;
}

/** `--app`, when given: the App a get, set or reset is about. */
function appFlag(flags: Flags): { app?: string } {
  const app = textFlag(flags, 'app');
  return app === undefined ? {} : { app };
}

function parseSet(flags: Flags): ThemeCommand {
  const { app } = appFlag(flags);
  const accent = textFlag(flags, 'accent');
  if (accent !== undefined && !isAccentName(accent))
    throw invalid(`--accent must be one of: ${ACCENT_NAMES.join(', ')}.`);
  const clearAccent = flags['clear-accent'] === true;
  if (accent !== undefined && clearAccent)
    throw invalid('Supply at most one of --accent and --clear-accent.');
  const show = flags['dock-labels'] === true;
  const hide = flags['no-dock-labels'] === true;
  if (show && hide)
    throw invalid('Supply at most one of --dock-labels and --no-dock-labels.');
  const themeFlag = textFlag(flags, 'theme');
  const theme =
    themeFlag === undefined ? undefined : themeId(themeFlag, '--theme');
  const clearTheme = flags['clear-theme'] === true;
  if (theme !== undefined && clearTheme)
    throw invalid('Supply at most one of --theme and --clear-theme.');
  if (app !== undefined) {
    if (show || hide)
      throw invalid(
        '--dock-labels and --no-dock-labels are not a setting of one App; leave out --app.',
      );
    if (
      theme === undefined &&
      !clearTheme &&
      accent === undefined &&
      !clearAccent
    )
      throw invalid(
        'Supply --theme, --clear-theme, --accent or --clear-accent with --app.',
      );
    return {
      kind: 'set-app',
      app,
      ...(theme === undefined ? {} : { theme }),
      ...(clearTheme ? { clearTheme: true as const } : {}),
      ...(accent === undefined ? {} : { accent }),
      ...(clearAccent ? { clearAccent: true as const } : {}),
    };
  }
  if (clearTheme)
    throw invalid(
      '--clear-theme lets one App follow your theme again; name it with --app. To go back to desk yourself, use --theme desk.',
    );
  if (
    accent === undefined &&
    !clearAccent &&
    !show &&
    !hide &&
    theme === undefined
  )
    throw invalid(
      'Supply --theme, --accent, --clear-accent, --dock-labels or --no-dock-labels.',
    );
  return {
    kind: 'set',
    ...(accent === undefined ? {} : { accent }),
    ...(clearAccent ? { clearAccent: true as const } : {}),
    ...(show || hide ? { dockLabels: show } : {}),
    ...(theme === undefined ? {} : { theme }),
  };
}

/** Map argv to one command; rejects anything unusable before any RPC. */
export function parseThemeCommand(
  args: readonly string[],
  offset: number,
): { command: ThemeCommand; flags: Flags } {
  const operation = args[offset + 1];
  if (!(OPERATIONS as readonly (string | undefined)[]).includes(operation))
    throw invalid(
      `Use hatch theme ${OPERATIONS.join(', ')}. See hatch help theme.`,
    );
  const op = operation as Operation;
  const { flags, positionals } = parseCommandArgs(args, offset, 2, OPTIONS[op]);
  if (WITH_ID.includes(op)) {
    const id = themeId(onePositional(positionals, 'theme id'), 'The theme id');
    if (op === 'delete') {
      if (flags.yes !== true)
        throw invalid('Deleting a custom theme cannot be undone; pass --yes.');
      return { command: { kind: 'delete', id }, flags };
    }
    return { command: { kind: 'update', id, file: fileFlag(flags) }, flags };
  }
  if (positionals.length)
    throw invalid('This command takes no positional arguments.');
  switch (op) {
    case 'get':
      return {
        command: {
          kind: 'get',
          resolve: flags.resolved === true,
          ...appFlag(flags),
        },
        flags,
      };
    case 'set':
      return { command: parseSet(flags), flags };
    case 'list':
      return { command: { kind: 'list', page: pageFlags(flags) }, flags };
    case 'apps':
      return { command: { kind: 'apps', page: pageFlags(flags) }, flags };
    case 'create':
      return { command: { kind: 'create', file: fileFlag(flags) }, flags };
    case 'check':
      return { command: { kind: 'check', file: fileFlag(flags) }, flags };
    case 'reset':
      return { command: { kind: 'reset', ...appFlag(flags) }, flags };
    default:
      throw invalid(`Use hatch theme ${OPERATIONS.join(', ')}.`);
  }
}

/**
 * The note `theme set --theme` prints when the chosen accent hides the
 * theme's own primary; null when it shows as set.
 */
export function accentOverrideNote(
  state: {
    accent: string | null;
    accentOverridesPrimary: boolean;
    theme: { name: string; primary: string | null };
  },
  /** The App whose own accent it is, as the command names it. */
  app?: string,
): string | null {
  if (!state.accent || !state.accentOverridesPrimary) return null;
  return `Note: the ${state.accent} accent replaces the primary ${state.theme.primary} of the theme "${state.theme.name}". Run hatch theme set ${app === undefined ? '' : `--app ${app} `}--clear-accent to show it.`;
}

function readTheme(file: string, signal: AbortSignal): Promise<JsonObject> {
  return readInput(file, signal, MAX_THEME_BYTES) as Promise<JsonObject>;
}

export async function runTheme(
  args: readonly string[],
  offset: number,
  signal: AbortSignal,
) {
  const { command, flags } = parseThemeCommand(args, offset);
  // Read the file before connecting, so an unreadable one sends nothing.
  const document =
    'file' in command ? await readTheme(command.file, signal) : undefined;
  const client = await openClient(flags, signal);
  switch (command.kind) {
    case 'get':
      printResult(
        command.app === undefined
          ? await client.theme.get(command.resolve)
          : await client.theme.app.get(command.app, command.resolve),
        flags,
      );
      return;
    case 'set': {
      const state = await client.theme.set({
        accent: command.accent,
        clearAccent: command.clearAccent,
        dockLabels: command.dockLabels,
        theme: command.theme,
      });
      const note = command.theme ? accentOverrideNote(state) : null;
      if (note && !flags.json) process.stderr.write(`${note}\n`);
      printResult(state, flags);
      return;
    }
    case 'set-app': {
      const { kind: _kind, ...change } = command;
      const state = await client.theme.app.set(change);
      const note = change.theme ? accentOverrideNote(state, change.app) : null;
      if (note && !flags.json) process.stderr.write(`${note}\n`);
      printResult(state, flags);
      return;
    }
    case 'list':
      printResult(await client.theme.list(command.page), flags);
      return;
    case 'apps':
      printResult(await client.theme.app.list(command.page), flags);
      return;
    case 'create':
      printResult(await client.theme.create(document!), flags);
      return;
    case 'update':
      printResult(await client.theme.update(command.id, document!), flags);
      return;
    case 'delete':
      printResult(await client.theme.delete(command.id), flags);
      return;
    case 'check': {
      const result = await client.theme.validate(document!);
      if (!result.ok)
        // The code `create` and `update` get from the platform.
        throw new CliError(
          'THEME_INVALID',
          [
            'The theme was rejected:',
            ...result.problems.map((problem) => `- ${problem.message}`),
          ].join('\n'),
          2,
          undefined,
          { problems: result.problems },
        );
      printResult(result, flags);
      return;
    }
    case 'reset':
      printResult(
        command.app === undefined
          ? await client.theme.reset()
          : await client.theme.app.reset(command.app),
        flags,
      );
  }
}
