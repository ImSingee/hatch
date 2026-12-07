/** Agent chat commands: list, rename and delete chats. */
import {
  invalid,
  openClient,
  PAGE_OPTIONS,
  parseCommandArgs,
  printResult,
  textFlag,
  type Flags,
  type OptionSpec,
  type Page,
} from './command-session';

/** The platform takes chat titles up to this many characters. */
export const MAX_SESSION_TITLE_LENGTH = 200;
const MAX_ID_LENGTH = 200;
const MAX_CURSOR_LENGTH = 400;

export type AgentCommand =
  | { kind: 'session-list'; page: Page; appId?: string }
  | { kind: 'session-rename'; id: string; title: string }
  | { kind: 'session-delete'; id: string };

/** `--limit` (1–100, or every chat without it) and the opaque `--cursor`. */
function sessionPage(flags: Flags): Page {
  const limitText = textFlag(flags, 'limit');
  const limit = limitText === undefined ? 0 : Number(limitText);
  if (
    limitText !== undefined &&
    (!/^\d+$/.test(limitText) || limit < 1 || limit > 100)
  )
    throw invalid('--limit must be a whole number from 1 to 100.');
  const cursor = textFlag(flags, 'cursor');
  if (
    cursor !== undefined &&
    (cursor.length > MAX_CURSOR_LENGTH || !/^[A-Za-z0-9_-]+$/.test(cursor))
  )
    throw invalid(
      '--cursor must be the nextCursor printed by the previous page.',
    );
  return { limit, cursor };
}

function id(value: string, name: string): string {
  if (!value.trim() || value.length > MAX_ID_LENGTH)
    throw invalid(`Supply a valid ${name}.`);
  return value;
}

/** Map argv to one command; rejects anything unusable before any RPC. */
export function parseAgentCommand(
  args: readonly string[],
  offset: number,
): { command: AgentCommand; flags: Flags } {
  if (args[offset + 1] !== 'session')
    throw invalid('Use hatch agent session list, rename or delete.');
  const operation = args[offset + 2];
  const parse = (options: OptionSpec, positionalCount: number) => {
    const parsed = parseCommandArgs(args, offset, 3, options);
    if (parsed.positionals.length !== positionalCount)
      throw invalid(
        positionalCount
          ? 'Supply exactly one chat id.'
          : 'This command takes no positional arguments.',
      );
    return parsed;
  };
  if (operation === 'list') {
    const { flags } = parse({ ...PAGE_OPTIONS, app: { type: 'string' } }, 0);
    const appId = textFlag(flags, 'app');
    return {
      command: {
        kind: 'session-list',
        page: sessionPage(flags),
        ...(appId === undefined ? {} : { appId: id(appId, '--app') }),
      },
      flags,
    };
  }
  if (operation === 'rename') {
    const { flags, positionals } = parse({ title: { type: 'string' } }, 1);
    const title = textFlag(flags, 'title')?.trim();
    if (!title) throw invalid('Supply --title with a nonblank title.');
    if (Array.from(title).length > MAX_SESSION_TITLE_LENGTH)
      throw invalid(`--title exceeds ${MAX_SESSION_TITLE_LENGTH} characters.`);
    return {
      command: {
        kind: 'session-rename',
        id: id(positionals[0], 'chat id'),
        title,
      },
      flags,
    };
  }
  if (operation === 'delete') {
    const { flags, positionals } = parse({ yes: { type: 'boolean' } }, 1);
    if (flags.yes !== true)
      throw invalid(
        'Deleting a chat removes its messages, runs, attachments and workspace and cannot be undone; pass --yes.',
      );
    return {
      command: { kind: 'session-delete', id: id(positionals[0], 'chat id') },
      flags,
    };
  }
  throw invalid('Use hatch agent session list, rename or delete.');
}

/** Runs a command `parseAgentCommand` already accepted. */
export async function runAgent(
  { command, flags }: ReturnType<typeof parseAgentCommand>,
  signal: AbortSignal,
) {
  const { agentSessions } = await openClient(flags, signal);
  let result: unknown;
  if (command.kind === 'session-list')
    result = await agentSessions.list(command.page, command.appId);
  else if (command.kind === 'session-rename')
    result = await agentSessions.rename(command.id, command.title);
  else result = await agentSessions.delete(command.id);
  printResult(result, flags);
}
