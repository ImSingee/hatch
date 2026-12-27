/**
 * The caller's own account: name, avatar, login sessions, password, API keys
 * and passkeys (`hatch account …`).
 */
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
import { CliError } from './error';
import { assertIconFile, readBinary } from './image';
import { readInput } from './input';

export type AccountCommand =
  | { kind: 'name-get' }
  | { kind: 'name-set'; name: string }
  | { kind: 'avatar-get' }
  | { kind: 'avatar-set'; file: string }
  | { kind: 'avatar-clear' }
  | { kind: 'session-list'; page: Page }
  | { kind: 'session-revoke'; id: string }
  | { kind: 'password-set'; file: string }
  | { kind: 'api-key-list'; page: Page }
  | { kind: 'api-key-create'; name: string; expiresInSeconds?: number }
  | { kind: 'api-key-revoke'; id: string }
  | { kind: 'passkey-list'; page: Page }
  | { kind: 'passkey-rename'; id: string; name: string }
  | { kind: 'passkey-delete'; id: string };

const USAGE =
  'Use hatch account name get or set, hatch account avatar get, set or clear, hatch account session list or revoke, hatch account password set, hatch account api-key list, create or revoke, or hatch account passkey list, rename or delete.';

const DAY_SECONDS = 86_400;
const MAX_API_KEY_DAYS = 3650;
const MAX_API_KEY_NAME_LENGTH = 100;
const MAX_PASSKEY_NAME_LENGTH = 200;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;

/** An id as `list` prints it. */
function checkedId(id: string, what: string, list: string): string {
  if (!id || id.length > 255 || /\s/.test(id))
    throw invalid(
      `A ${what} id has 1 to 255 characters without spaces; ${list} prints them.`,
    );
  return id;
}

/**
 * The passwords of `account password set --file`. A refusal names the field
 * and never its value.
 */
export function passwordInput(input: Record<string, unknown>): {
  currentPassword: string;
  newPassword: string;
} {
  const refuse = (message: string) => new CliError('invalid_input', message);
  const { currentPassword, newPassword, ...rest } = input;
  if (Object.keys(rest).length)
    throw refuse(
      'The --file object takes only currentPassword and newPassword.',
    );
  if (typeof currentPassword !== 'string' || !currentPassword)
    throw refuse('The --file object needs currentPassword, a string.');
  if (typeof newPassword !== 'string' || !newPassword)
    throw refuse('The --file object needs newPassword, a string.');
  if (
    newPassword.length < MIN_PASSWORD_LENGTH ||
    newPassword.length > MAX_PASSWORD_LENGTH
  )
    throw refuse(
      `newPassword must have ${MIN_PASSWORD_LENGTH} to ${MAX_PASSWORD_LENGTH} characters.`,
    );
  if (currentPassword.length > MAX_PASSWORD_LENGTH)
    throw refuse(
      `currentPassword has at most ${MAX_PASSWORD_LENGTH} characters.`,
    );
  return { currentPassword, newPassword };
}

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
    const id = checkedId(
      onePositional(positionals, 'login session id'),
      'login session',
      'hatch account session list',
    );
    if (flags.yes !== true)
      throw invalid(
        'Revoking signs that browser, app or CLI out until it signs in again; pass --yes.',
      );
    return { command: { kind: 'session-revoke', id }, flags };
  }
  if (action === 'password set') {
    const flags = withoutPositionals({
      file: { type: 'string' },
      yes: { type: 'boolean' },
    });
    const file = textFlag(flags, 'file');
    if (file === undefined)
      throw invalid('Supply the passwords with --file <path|->.');
    if (flags.yes !== true)
      throw invalid(
        'A new password signs every other browser, app and CLI out until it signs in again; pass --yes.',
      );
    return { command: { kind: 'password-set', file }, flags };
  }
  if (action === 'api-key list') {
    const flags = withoutPositionals(PAGE_OPTIONS);
    return { command: { kind: 'api-key-list', page: pageFlags(flags) }, flags };
  }
  if (action === 'api-key create') {
    const { flags, positionals } = parse({
      'expires-in-days': { type: 'string' },
      'never-expires': { type: 'boolean' },
    });
    if (positionals.length !== 1 || !positionals[0].trim())
      throw invalid(
        'Supply one name that is not blank; quote a name with spaces.',
      );
    const name = positionals[0].trim();
    if (name.length > MAX_API_KEY_NAME_LENGTH)
      throw invalid(
        `The name has at most ${MAX_API_KEY_NAME_LENGTH} characters.`,
      );
    const days = textFlag(flags, 'expires-in-days');
    if ((days !== undefined) === (flags['never-expires'] === true))
      throw invalid(
        'Supply exactly one of --expires-in-days and --never-expires.',
      );
    if (
      days !== undefined &&
      (!/^[1-9][0-9]*$/.test(days) || Number(days) > MAX_API_KEY_DAYS)
    )
      throw invalid(
        `--expires-in-days must be a whole number from 1 to ${MAX_API_KEY_DAYS}.`,
      );
    return {
      command: {
        kind: 'api-key-create',
        name,
        expiresInSeconds:
          days === undefined ? undefined : Number(days) * DAY_SECONDS,
      },
      flags,
    };
  }
  if (action === 'api-key revoke') {
    const { flags, positionals } = parse({ yes: { type: 'boolean' } });
    const id = checkedId(
      onePositional(positionals, 'API key id'),
      'key',
      'hatch account api-key list',
    );
    if (flags.yes !== true)
      throw invalid(
        'A revoked key stops working at once and for good; pass --yes.',
      );
    return { command: { kind: 'api-key-revoke', id }, flags };
  }
  if (action === 'passkey list') {
    const flags = withoutPositionals(PAGE_OPTIONS);
    return { command: { kind: 'passkey-list', page: pageFlags(flags) }, flags };
  }
  if (action === 'passkey rename') {
    const { flags, positionals } = parse({});
    if (positionals.length !== 2)
      throw invalid(
        'Supply the passkey id and one name; quote a name with spaces.',
      );
    const id = checkedId(
      positionals[0],
      'passkey',
      'hatch account passkey list',
    );
    const name = positionals[1].trim();
    if (!name || name.length > MAX_PASSKEY_NAME_LENGTH)
      throw invalid(
        `The name must be not blank and have at most ${MAX_PASSKEY_NAME_LENGTH} characters.`,
      );
    return { command: { kind: 'passkey-rename', id, name }, flags };
  }
  if (action === 'passkey delete') {
    const { flags, positionals } = parse({ yes: { type: 'boolean' } });
    const id = checkedId(
      onePositional(positionals, 'passkey id'),
      'passkey',
      'hatch account passkey list',
    );
    if (flags.yes !== true)
      throw invalid(
        'A deleted passkey no longer signs in, and only a browser can add another; pass --yes.',
      );
    return { command: { kind: 'passkey-delete', id }, flags };
  }
  if (args[offset + 1] === 'passkey' && args[offset + 2] === 'add')
    throw invalid(
      'Only a browser can add a passkey: open Settings, Account in the Web UI.',
    );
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
  const passwords =
    command.kind === 'password-set'
      ? passwordInput(
          await readInput(command.file, String(flags.workdir ?? '.'), signal),
        )
      : undefined;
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
  else if (command.kind === 'session-revoke')
    printResult(
      await account.sessions.revoke({ sessionId: command.id }),
      flags,
    );
  else if (command.kind === 'password-set')
    printResult(await account.password.set(passwords!), flags);
  else if (command.kind === 'api-key-list')
    printResult(await account.apiKeys.list(command.page), flags);
  else if (command.kind === 'api-key-create')
    printResult(
      await account.apiKeys.create({
        name: command.name,
        expiresInSeconds: command.expiresInSeconds,
      }),
      flags,
    );
  else if (command.kind === 'api-key-revoke')
    printResult(await account.apiKeys.revoke({ apiKeyId: command.id }), flags);
  else if (command.kind === 'passkey-list')
    printResult(await account.passkeys.list(command.page), flags);
  else if (command.kind === 'passkey-rename')
    printResult(
      await account.passkeys.rename({
        passkeyId: command.id,
        name: command.name,
      }),
      flags,
    );
  else
    printResult(
      await account.passkeys.delete({ passkeyId: command.id }),
      flags,
    );
}
