/** Commands about the instance's accounts and who may create one. */
import {
  invalid,
  onePositional,
  openClient,
  PAGE_OPTIONS,
  pageFlags,
  parseCommandArgs,
  printResult,
  switchFlag,
  type Flags,
} from './command-session';

export type UserCommand =
  | { kind: 'list'; page: { limit: number; cursor?: string } }
  | { kind: 'delete'; id: string }
  | { kind: 'signup-get' }
  | { kind: 'signup-set'; allowSignup: boolean };

/** Map argv to one command; rejects anything unusable before any RPC. */
export function parseUserCommand(
  args: readonly string[],
  offset: number,
): { command: UserCommand; flags: Flags } {
  const operation = args[offset + 1];
  if (operation === 'list') {
    const { flags, positionals } = parseCommandArgs(
      args,
      offset,
      2,
      PAGE_OPTIONS,
    );
    if (positionals.length)
      throw invalid('This command takes no positional arguments.');
    return { command: { kind: 'list', page: pageFlags(flags) }, flags };
  }
  if (operation === 'delete') {
    const { flags, positionals } = parseCommandArgs(args, offset, 2, {
      yes: { type: 'boolean' },
    });
    const id = onePositional(positionals, 'user id');
    if (!flags.yes)
      throw invalid('Deleting an account cannot be undone; pass --yes.');
    return { command: { kind: 'delete', id }, flags };
  }
  if (operation === 'signup') {
    const action = args[offset + 2];
    if (action === 'get' || action === 'set') {
      const { flags, positionals } = parseCommandArgs(
        args,
        offset,
        3,
        action === 'set'
          ? { open: { type: 'boolean' }, closed: { type: 'boolean' } }
          : {},
      );
      if (positionals.length)
        throw invalid('This command takes no positional arguments.');
      if (action === 'get') return { command: { kind: 'signup-get' }, flags };
      const allowSignup = switchFlag(flags, 'open', 'closed');
      if (allowSignup === undefined)
        throw invalid('Supply --open or --closed.');
      return { command: { kind: 'signup-set', allowSignup }, flags };
    }
    throw invalid('Use hatch user signup get or set.');
  }
  throw invalid('Use hatch user list, delete or signup.');
}

export async function runUser(
  args: readonly string[],
  offset: number,
  signal: AbortSignal,
) {
  const { command, flags } = parseUserCommand(args, offset);
  const { users } = await openClient(flags, signal);
  let result: unknown;
  if (command.kind === 'list') result = await users.list(command.page);
  else if (command.kind === 'delete') result = await users.delete(command.id);
  else if (command.kind === 'signup-get') result = await users.signup();
  else result = await users.setSignup(command.allowSignup);
  printResult(result, flags);
}
