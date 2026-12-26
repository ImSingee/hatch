/** The caller's own account: name, avatar and login sessions (`hatch account …`). */
import {
  invalid,
  onePositional,
  openClient,
  PAGE_OPTIONS,
  pageFlags,
  parseCommandArgs,
  printResult,
  textFlag,
  timeoutSeconds,
  type Flags,
  type OptionSpec,
  type Page,
} from './command-session';
import { assertIconFile, readBinary } from './image';

export type AccountCommand =
  | { kind: 'name-get' }
  | { kind: 'name-set'; name: string }
  | { kind: 'avatar-get' }
  | { kind: 'avatar-set'; file: string }
  | { kind: 'avatar-clear' }
  | { kind: 'session-list'; page: Page }
  | { kind: 'session-revoke'; id: string };

const USAGE =
  'Use hatch account name get or set, hatch account avatar get, set or clear, or hatch account session list or revoke.';

/** Map argv to one command; rejects anything unusable before any RPC. */
export function parseAccountCommand(
  args: readonly string[],
  offset: number,
): { command: AccountCommand; flags: Flags } {
  const action = `${args[offset + 1]} ${args[offset + 2]}`;
  const parse = (options: OptionSpec) => {
    const parsed = parseCommandArgs(args, offset, 3, options);
    textFlag(parsed.flags, 'workdir');
    timeoutSeconds(parsed.flags);
    return parsed;
  };
  const withoutPositionals = (options: OptionSpec) => {
    const { flags, positionals } = parse(options);
    if (positionals.length)
      throw invalid('This command takes no positional arguments.');
    return flags;
  };
  if (action === 'name get')
    return { command: { kind: 'name-get' }, flags: withoutPositionals({}) };
  if (action === 'name set') {
    const { flags, positionals } = parse({});
    if (positionals.length !== 1 || !positionals[0].trim())
      throw invalid(
        'Supply one name that is not blank; quote a name with spaces.',
      );
    return { command: { kind: 'name-set', name: positionals[0] }, flags };
  }
  if (action === 'avatar get')
    return { command: { kind: 'avatar-get' }, flags: withoutPositionals({}) };
  if (action === 'avatar clear')
    return { command: { kind: 'avatar-clear' }, flags: withoutPositionals({}) };
  if (action === 'avatar set') {
    const flags = withoutPositionals({ file: { type: 'string' } });
    const file = textFlag(flags, 'file');
    if (file === undefined)
      throw invalid('Supply the image with --file <path|->.');
    return { command: { kind: 'avatar-set', file }, flags };
  }
  if (action === 'session list') {
    const flags = withoutPositionals(PAGE_OPTIONS);
    return { command: { kind: 'session-list', page: pageFlags(flags) }, flags };
  }
  if (action === 'session revoke') {
    const { flags, positionals } = parse({ yes: { type: 'boolean' } });
    const id = onePositional(positionals, 'login session id');
    if (id.length > 255 || /\s/.test(id))
      throw invalid(
        'A login session id has 1 to 255 characters without spaces; hatch account session list prints them.',
      );
    if (flags.yes !== true)
      throw invalid(
        'Revoking signs that browser, app or CLI out until it signs in again; pass --yes.',
      );
    return { command: { kind: 'session-revoke', id }, flags };
  }
  throw invalid(USAGE);
}

export async function runAccount(
  args: readonly string[],
  offset: number,
  signal: AbortSignal,
) {
  const { command, flags } = parseAccountCommand(args, offset);
  let image: Buffer | undefined;
  if (command.kind === 'avatar-set') {
    image = await readBinary(
      command.file,
      String(flags.workdir ?? '.'),
      signal,
    );
    assertIconFile(image);
  }
  const { account } = await openClient(flags, signal);
  if (command.kind === 'name-get') printResult(await account.name.get(), flags);
  else if (command.kind === 'name-set')
    printResult(await account.name.set({ name: command.name }), flags);
  else if (command.kind === 'avatar-get')
    printResult(await account.avatar.get(), flags);
  else if (command.kind === 'avatar-set')
    printResult(await account.avatar.set({ image: image! }), flags);
  else if (command.kind === 'avatar-clear')
    printResult(await account.avatar.clear(), flags);
  else if (command.kind === 'session-list')
    printResult(await account.sessions.list(command.page), flags);
  else
    printResult(
      await account.sessions.revoke({ sessionId: command.id }),
      flags,
    );
}
