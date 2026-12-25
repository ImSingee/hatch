/**
 * `hatch app shortcut`: the page an App's icon on a phone's home screen
 * opens, through the same domain service as the manage page of the Web UI.
 */
import { parseArgs } from 'node:util';
import { type AppShortcutView, platformClient } from './client';
import { configPath, resolveCredential } from './config';
import { argumentsError, CliError, withDeadline } from './error';
import { assertIconFile, CANDIDATE_ID_RE, readBinary } from './image';

const OPERATIONS = ['get', 'enable', 'rotate', 'disable'] as const;
type Operation = (typeof OPERATIONS)[number];

export type ShortcutAction =
  | { kind: Operation; id: string }
  | { kind: 'icon-set'; id: string; file: string }
  | { kind: 'icon-set'; id: string; candidateId: string }
  | { kind: 'icon-clear'; id: string };

export type ShortcutCommand = {
  action: ShortcutAction;
  json: boolean;
  timeoutMs: number;
  workdir: string;
  config?: string;
  profile?: string;
};

const DEFAULT_TIMEOUT_SECONDS = 60;

const invalid = (message: string) => new CliError('invalid_arguments', message);

function operationOf(args: readonly string[]): {
  kind: ShortcutAction['kind'];
  depth: number;
} {
  const [first, second] = args;
  const operation = OPERATIONS.find((value) => value === first);
  if (operation) return { kind: operation, depth: 3 };
  if (first === 'icon' && (second === 'set' || second === 'clear'))
    return { kind: `icon-${second}`, depth: 4 };
  throw invalid(
    'Use hatch app shortcut get, enable, rotate, disable, icon set or icon clear.',
  );
}

/** Validate arguments locally; nothing is sent until this succeeds. */
export function parseShortcutCommand(
  args: readonly string[],
  offset: number,
): ShortcutCommand {
  const { kind, depth } = operationOf(args.slice(offset + 2));
  let parsed;
  try {
    parsed = parseArgs({
      args: [...args.slice(0, offset), ...args.slice(offset + depth)],
      options: {
        json: { type: 'boolean' },
        config: { type: 'string' },
        profile: { type: 'string' },
        workdir: { type: 'string' },
        timeout: { type: 'string' },
        file: { type: 'string' },
        candidate: { type: 'string' },
      },
      allowPositionals: true,
    });
  } catch (error) {
    throw argumentsError(error, `app shortcut ${kind.replace('-', ' ')}`);
  }
  const v = parsed.values;
  const [id, ...rest] = parsed.positionals;
  if (!id || rest.length) throw invalid('Supply exactly one App ID or slug.');
  if (kind !== 'icon-set' && (v.file ?? v.candidate) !== undefined)
    throw invalid('Only app shortcut icon set takes --file or --candidate.');

  const seconds =
    v.timeout === undefined ? DEFAULT_TIMEOUT_SECONDS : Number(v.timeout);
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
  if (v.config === '' || v.workdir === '')
    throw invalid('Paths must not be empty.');
  return {
    action: kind === 'icon-set' ? iconSource(id, v) : { kind, id },
    json: v.json === true,
    timeoutMs: Math.ceil(seconds * 1000),
    workdir: v.workdir ?? '.',
    config: v.config,
    profile: v.profile,
  };
}

function iconSource(
  id: string,
  v: { file?: string; candidate?: string },
): ShortcutAction {
  if ((v.file === undefined) === (v.candidate === undefined))
    throw invalid('Supply exactly one of --file and --candidate.');
  if (v.candidate !== undefined) {
    if (!CANDIDATE_ID_RE.test(v.candidate))
      throw invalid('--candidate is not a valid candidate id.');
    return { kind: 'icon-set', id, candidateId: v.candidate };
  }
  if (!v.file) throw invalid('--file must not be empty.');
  return { kind: 'icon-set', id, file: v.file };
}

const ICON_TEXT: Record<string, string> = {
  shortcut: 'its own picture',
  app: "the App's icon",
  monogram: "the first letter of the App's name",
};

export function shortcutText(view: AppShortcutView): string {
  const icon = `Icon: ${ICON_TEXT[view.iconSource] ?? view.iconSource}`;
  return view.url
    ? `The home-screen page of ${view.app} is on: ${view.url}\n${icon}`
    : `The home-screen page of ${view.app} is off. Turn it on with hatch app shortcut enable ${view.app}.\n${icon}`;
}

export async function runShortcut(
  args: readonly string[],
  offset: number,
  signal: AbortSignal,
) {
  const command = parseShortcutCommand(args, offset);
  const { action } = command;
  const credential = await resolveCredential(
    process.env,
    configPath(process.env, command.config),
    command.profile,
  );
  const image =
    'file' in action
      ? await readBinary(action.file, command.workdir, signal)
      : undefined;
  if (image) assertIconFile(image);
  const view = await withDeadline(signal, command.timeoutMs, (deadline) => {
    const { shortcut } = platformClient(
      credential,
      command.timeoutMs,
      deadline,
    ).apps;
    const { id } = action;
    if (action.kind === 'icon-clear') return shortcut.clearIcon({ id });
    if (action.kind === 'icon-set')
      return shortcut.setIcon(
        'candidateId' in action
          ? { id, candidateId: action.candidateId }
          : { id, image: image! },
      );
    return shortcut[action.kind]({ id });
  });
  process.stdout.write(
    `${command.json ? JSON.stringify(view) : shortcutText(view)}\n`,
  );
}
