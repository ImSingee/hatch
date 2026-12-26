/** `hatch server tailscale`: the instance's node in a Tailscale network. */
import path from 'node:path';
import { platformClient } from './client';
import {
  invalid,
  parseCommandArgs,
  printResult,
  resolveSession,
  textFlag,
  timeoutSeconds,
  type Flags,
} from './command-session';
import { CliError } from './error';
import { readTextInput } from './input';

const HOSTNAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const MAX_AUTH_KEY_LENGTH = 4096;

export type TailscaleCommand =
  | { kind: 'tailscale-status' }
  | {
      kind: 'tailscale-connect';
      hostname?: string;
      /** A path or `-` for stdin, read when the command runs. */
      authKeyFile?: string;
      yes: boolean;
    }
  | { kind: 'tailscale-disconnect'; yes: boolean };

/** Map argv to one command; rejects anything unusable before any RPC. */
export function parseTailscaleCommand(
  args: readonly string[],
  offset: number,
): { command: TailscaleCommand; flags: Flags } {
  const operation = args[offset + 2];
  const parse = (options: Parameters<typeof parseCommandArgs>[3]) => {
    const { flags, positionals } = parseCommandArgs(args, offset, 3, options);
    // Global flags too: a bad one must fail before a Run credential refresh.
    timeoutSeconds(flags);
    if (positionals.length)
      throw invalid('This command takes no positional arguments.');
    return flags;
  };
  if (operation === 'status')
    return { command: { kind: 'tailscale-status' }, flags: parse({}) };
  if (operation === 'connect') {
    const flags = parse({
      hostname: { type: 'string' },
      'auth-key-file': { type: 'string' },
      // Declared only to refuse it with a pointer to --auth-key-file.
      'auth-key': { type: 'string' },
      yes: { type: 'boolean' },
    });
    if (flags['auth-key'] !== undefined)
      throw invalid(
        'Auth keys are never taken as an argument, which shell history and process lists would record. Write the key to a file or pipe it, and pass --auth-key-file <path|->.',
      );
    const hostname = textFlag(flags, 'hostname');
    if (hostname !== undefined && !HOSTNAME.test(hostname))
      throw invalid(
        '--hostname must be 1 to 63 lowercase letters, digits or hyphens, and start and end with a letter or digit.',
      );
    const authKeyFile = textFlag(flags, 'auth-key-file');
    return {
      command: {
        kind: 'tailscale-connect',
        ...(hostname === undefined ? {} : { hostname }),
        ...(authKeyFile === undefined ? {} : { authKeyFile }),
        yes: flags.yes === true,
      },
      flags,
    };
  }
  if (operation === 'disconnect') {
    const flags = parse({ yes: { type: 'boolean' } });
    return {
      command: { kind: 'tailscale-disconnect', yes: flags.yes === true },
      flags,
    };
  }
  throw invalid('Use hatch server tailscale status, connect or disconnect.');
}

/** Read the auth key from a file or stdin, trimmed, never from argv. */
async function readAuthKey(
  file: string,
  workdir: string,
  signal: AbortSignal,
): Promise<string> {
  if (file === '-' && process.stdin.isTTY)
    throw new CliError(
      'stdin_required',
      'Pipe the auth key for --auth-key-file -.',
    );
  const key = (
    await readTextInput(
      file === '-' ? '-' : path.resolve(workdir, file),
      signal,
      MAX_AUTH_KEY_LENGTH + 2,
    )
  ).trim();
  if (!/^[!-~]+$/.test(key) || key.length > MAX_AUTH_KEY_LENGTH)
    throw new CliError(
      'invalid_input',
      '--auth-key-file must hold one Tailscale auth key, without spaces.',
    );
  return key;
}

export async function runTailscale(
  command: TailscaleCommand,
  flags: Flags,
  signal: AbortSignal,
) {
  const authKey =
    command.kind === 'tailscale-connect' && command.authKeyFile !== undefined
      ? await readAuthKey(
          command.authKeyFile,
          textFlag(flags, 'workdir') ?? '.',
          signal,
        )
      : undefined;
  const { credential, timeoutMs } = await resolveSession(flags);
  const { tailscale } = platformClient(credential, timeoutMs, signal);
  if (command.kind === 'tailscale-status') {
    printResult(await tailscale.status(), flags);
    return;
  }
  // Both close the address first. A command that came through it cannot get
  // its answer, and after a disconnect cannot reach the platform at all.
  if (!command.yes) {
    const { origin } = await tailscale.status();
    if (origin && origin === new URL(credential.url).origin)
      throw new CliError(
        'tailscale_in_use',
        `This command reaches the platform through ${origin}, which it would close. Use a profile for another address, or pass --yes.`,
        6,
      );
  }
  printResult(
    command.kind === 'tailscale-connect'
      ? await tailscale.connect({ hostname: command.hostname, authKey })
      : await tailscale.disconnect(),
    flags,
  );
}
