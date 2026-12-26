/** Commands about the platform server itself. */
import { createHash } from 'node:crypto';
import path from 'node:path';
import type { PlatformUiPackageView } from './client';
import {
  invalid,
  openClient,
  parseCommandArgs,
  printResult,
  textFlag,
  timeoutSeconds,
  type Flags,
} from './command-session';
import { CliError } from './error';
import { exists, writeWhole } from './native-package';
import {
  parseTailscaleCommand,
  runTailscale,
  type TailscaleCommand,
} from './tailscale';

export type ServerCommand =
  | { kind: 'info' }
  | { kind: 'agent-runner' }
  | TailscaleCommand
  /** `out`: where to write the package (`-` for stdout); without it only
   * the description is fetched. */
  | { kind: 'platform-ui'; out: string | undefined; force: boolean };

/** Map argv to one command; rejects anything unusable before any RPC. */
export function parseServerCommand(
  args: readonly string[],
  offset: number,
): { command: ServerCommand; flags: Flags } {
  const operation = args[offset + 1];
  if (operation === 'info' || operation === 'agent-runner') {
    const { flags, positionals } = parseCommandArgs(args, offset, 2, {});
    if (positionals.length)
      throw invalid('This command takes no positional arguments.');
    return { command: { kind: operation }, flags };
  }
  if (operation === 'platform-ui') {
    const { flags, positionals } = parseCommandArgs(args, offset, 2, {
      out: { type: 'string' },
      force: { type: 'boolean' },
    });
    // Global flags too: a bad one must fail before a Run credential refresh.
    textFlag(flags, 'workdir');
    timeoutSeconds(flags);
    if (positionals.length)
      throw invalid(
        'server platform-ui takes no positional arguments: the package is the instance’s.',
      );
    const out = textFlag(flags, 'out');
    if (flags.force && out === undefined)
      throw invalid('--force replaces the file named by --out; supply --out.');
    if (out === '-' && flags.json)
      throw invalid(
        '--out - writes the package to stdout; it cannot be combined with --json.',
      );
    if (out === '-' && flags.force)
      throw invalid('--force applies only to a file named by --out.');
    return {
      command: { kind: 'platform-ui', out, force: flags.force === true },
      flags,
    };
  }
  if (operation === 'tailscale') return parseTailscaleCommand(args, offset);
  throw invalid(
    'Use hatch server info, agent-runner, platform-ui or tailscale.',
  );
}

export function platformUiText(view: PlatformUiPackageView): string {
  return [
    `${view.nshAppId} ${view.version}, build ${view.build}`,
    `runs on hosts serving contract ${view.hostApi.major} (built for ${view.hostApi.major}.${view.hostApi.minor}), nsh ${view.nshVersion} or newer${view.bytecode ? ', with bytecode' : ', source only'}`,
    `sha256 ${view.sha256}, ${view.size} bytes, signed by release key ${view.keyId}`,
    view.commit
      ? `built with the instance at ${view.commit} (${view.commitTime ?? 'no time recorded'})`
      : 'built with an instance that recorded no commit',
  ].join('\n');
}

export async function runServer(
  args: readonly string[],
  offset: number,
  signal: AbortSignal,
) {
  const { command, flags } = parseServerCommand(args, offset);
  if (command.kind === 'info') {
    const client = await openClient(flags, signal);
    printResult(await client.server.info(), flags);
    return;
  }
  if (command.kind === 'agent-runner') {
    const client = await openClient(flags, signal);
    printResult(await client.server.agentRunner(), flags);
    return;
  }
  if (command.kind !== 'platform-ui') {
    await runTailscale(command, flags, signal);
    return;
  }
  const target =
    command.out === undefined || command.out === '-'
      ? null
      : path.resolve(textFlag(flags, 'workdir') ?? '.', command.out);
  // Checked before the download too, so a refusal costs no download.
  if (target && !command.force && (await exists(target)))
    throw new CliError(
      'output_exists',
      `${command.out} already exists; pass --force to replace it.`,
      6,
    );
  const client = await openClient(flags, signal);
  const result = await client.server.platformUi({
    descriptionOnly: command.out === undefined,
  });
  if (command.out === undefined) {
    process.stdout.write(
      flags.json
        ? `${JSON.stringify(result.package)}\n`
        : `${platformUiText(result.package)}\n`,
    );
    return;
  }
  const digest = createHash('sha256').update(result.bytes).digest('hex');
  if (
    result.bytes.length !== result.package.size ||
    digest !== result.package.sha256
  )
    throw new CliError(
      'package_incomplete',
      'The downloaded package does not match the size and SHA-256 the platform announced; nothing was written. Try again.',
      7,
    );
  if (!target) {
    process.stdout.write(result.bytes);
    return;
  }
  await writeWhole(target, result.bytes, command.force);
  const view = { ...result.package, path: target };
  process.stdout.write(
    flags.json
      ? `${JSON.stringify(view)}\n`
      : `Wrote ${target}\n${platformUiText(result.package)}\n`,
  );
}
