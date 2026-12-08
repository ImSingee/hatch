/**
 * Download a native App's signed package, print the runtime trust, and rotate
 * or revoke the instance's release key.
 */
import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { RuntimeTrustView } from './client';
import {
  invalid,
  onePositional,
  openClient,
  parseCommandArgs,
  textFlag,
  timeoutSeconds,
  type Flags,
} from './command-session';
import { CliError } from './error';

export type NativePackageCommand =
  | { kind: 'package'; app: string; out: string; force: boolean }
  | { kind: 'runtime-trust'; outDir: string | undefined }
  | {
      kind: 'release-key-rotate';
      revokePrevious: boolean;
      expectActive: string | undefined;
    }
  | { kind: 'release-key-revoke'; keyId: string };

/** `hatch app <operation>` words this module handles. */
export const NATIVE_PACKAGE_OPERATIONS = [
  'package',
  'runtime-trust',
  'release-key',
];

const RELEASE_KEY_ID = /^[0-9a-f]{16}$/;

/** Relative paths are read against `--workdir` (default: the cwd). */
function local(flags: Flags, file: string): string {
  return path.resolve(textFlag(flags, 'workdir') ?? '.', file);
}

/** Map argv to one command; rejects anything unusable before any RPC. */
export function parseNativePackageCommand(
  args: readonly string[],
  offset: number,
): { command: NativePackageCommand; flags: Flags } {
  const operation = args[offset + 1];
  // Global flags too: a bad one must fail before a Run credential refresh.
  const checked = (parsed: { flags: Flags; positionals: string[] }) => {
    textFlag(parsed.flags, 'workdir');
    timeoutSeconds(parsed.flags);
    return parsed;
  };
  if (operation === 'package') {
    const { flags, positionals } = checked(
      parseCommandArgs(args, offset, 2, {
        out: { type: 'string' },
        force: { type: 'boolean' },
      }),
    );
    const app = onePositional(positionals, 'App ID or slug to app package');
    const out = textFlag(flags, 'out');
    if (out === undefined)
      throw invalid('Supply --out <path> (or --out - for stdout).');
    if (out === '-' && flags.json)
      throw invalid(
        '--out - writes the package to stdout; it cannot be combined with --json.',
      );
    if (out === '-' && flags.force)
      throw invalid('--force applies only to a file named by --out.');
    return {
      command: { kind: 'package', app, out, force: flags.force === true },
      flags,
    };
  }
  if (operation === 'runtime-trust') {
    const { flags, positionals } = checked(
      parseCommandArgs(args, offset, 2, {
        'out-dir': { type: 'string' },
      }),
    );
    if (positionals.length)
      throw invalid(
        'app runtime-trust takes no App: the trust is the instance’s.',
      );
    return {
      command: { kind: 'runtime-trust', outDir: textFlag(flags, 'out-dir') },
      flags,
    };
  }
  if (operation === 'release-key') {
    const action = args[offset + 2];
    if (action === 'rotate') {
      const { flags, positionals } = checked(
        parseCommandArgs(args, offset, 3, {
          'revoke-previous': { type: 'boolean' },
          'expect-active': { type: 'string' },
          yes: { type: 'boolean' },
        }),
      );
      if (positionals.length)
        throw invalid(
          'app release-key rotate takes no key id: it replaces the active key.',
        );
      const revokePrevious = flags['revoke-previous'] === true;
      if (revokePrevious && flags.yes !== true)
        throw invalid(
          'Revoking the previous key cannot be undone: shells refuse every package it signed. Pass --yes with --revoke-previous.',
        );
      if (!revokePrevious && flags.yes === true)
        throw invalid(
          '--yes confirms --revoke-previous; a rotation alone needs no confirmation.',
        );
      const expectActive = textFlag(flags, 'expect-active');
      if (expectActive !== undefined && !RELEASE_KEY_ID.test(expectActive))
        throw invalid(
          `--expect-active ${expectActive} is not a release key id (16 lowercase hex digits, as hatch app runtime-trust prints them).`,
        );
      return {
        command: { kind: 'release-key-rotate', revokePrevious, expectActive },
        flags,
      };
    }
    if (action === 'revoke') {
      const { flags, positionals } = checked(
        parseCommandArgs(args, offset, 3, { yes: { type: 'boolean' } }),
      );
      const keyId = onePositional(positionals, 'release key id to revoke');
      if (!RELEASE_KEY_ID.test(keyId))
        throw invalid(
          `${keyId} is not a release key id (16 lowercase hex digits, as hatch app runtime-trust prints them).`,
        );
      if (flags.yes !== true)
        throw invalid(
          'Revoking a release key cannot be undone: shells refuse every package it signed. Pass --yes.',
        );
      return { command: { kind: 'release-key-revoke', keyId }, flags };
    }
    throw invalid(
      'Use hatch app release-key rotate or hatch app release-key revoke.',
    );
  }
  throw invalid(
    'Use hatch app package, hatch app runtime-trust or hatch app release-key.',
  );
}

export async function exists(file: string): Promise<boolean> {
  return lstat(file).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return false;
      throw error;
    },
  );
}

/**
 * Write `bytes` to `file` whole, so no reader sees half of it. Without
 * `replace` an existing file is never overwritten, also one another process
 * created while the package downloaded (`output_exists`).
 */
export async function writeWhole(
  file: string,
  bytes: Uint8Array,
  replace: boolean,
): Promise<void> {
  const staged = path.join(
    path.dirname(file),
    `.${path.basename(file)}.${randomUUID()}.tmp`,
  );
  try {
    await writeFile(staged, bytes, { flag: 'wx' });
    if (replace) await rename(staged, file);
    else
      await link(staged, file).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') throw error;
        throw new CliError(
          'output_exists',
          `${file} already exists; pass --force to replace it.`,
          6,
        );
      });
  } finally {
    await rm(staged, { force: true });
  }
}

/** The files `--out-dir` holds, as `nsh verify --root/--revocations` read them. */
export function trustFiles(trust: RuntimeTrustView): Record<string, string> {
  const files: Record<string, string> = {};
  for (const root of trust.roots)
    files[`root-${root.keyId}.pub`] = `${root.publicKey}\n`;
  for (const key of trust.releaseKeys)
    files[`release-${key.keyId}.cert`] = `${key.certificate}\n`;
  if (trust.revocations)
    files['revocations.json'] = `${trust.revocations.signed}\n`;
  return files;
}

export function trustText(trust: RuntimeTrustView): string {
  if (!trust.initialized)
    return 'No native package has been signed on this instance yet; its keys are created with the first one (a native deployment, or the platform UI package).';
  return [
    `App ids: ${trust.appIdPattern}`,
    ...trust.roots.map((root) => `root ${root.keyId}  ${root.publicKey}`),
    ...trust.releaseKeys.map(
      (key) =>
        `release ${key.keyId}${key.active ? ' (active)' : ''}${
          key.revoked ? ' (revoked)' : ''
        }  signs ${key.apps.join(', ')} from ${key.notBefore} to ${key.notAfter}`,
    ),
    trust.revocations
      ? `revocations: list ${trust.revocations.sequence}, ${trust.revocations.keyIds.length} key(s), ${trust.revocations.packageSha256s.length} package(s)`
      : 'revocations: none',
  ].join('\n');
}

export async function runNativePackage(
  args: readonly string[],
  offset: number,
  signal: AbortSignal,
): Promise<void> {
  const { command, flags } = parseNativePackageCommand(args, offset);
  if (command.kind === 'package') {
    const target = command.out === '-' ? null : local(flags, command.out);
    // Checked before the download too, so a refusal costs no download.
    if (target && !command.force && (await exists(target)))
      throw new CliError(
        'output_exists',
        `${command.out} already exists; pass --force to replace it.`,
        6,
      );
    const client = await openClient(flags, signal);
    const result = await client.apps.nativePackage.get({ id: command.app });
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
        : `Wrote ${target}\n${view.nshAppId} build ${view.build} (version ${view.version}, deployment ${view.deploymentId}), ${view.size} bytes, sha256 ${view.sha256}, signed by release key ${view.keyId}${view.bytecode ? ', with bytecode' : ', source only'}\n`,
    );
    return;
  }
  if (command.kind === 'release-key-rotate') {
    const client = await openClient(flags, signal);
    const result = await client.apps.nativePackage.rotateKey({
      revokePrevious: command.revokePrevious,
      expectedActiveKeyId: command.expectActive,
    });
    process.stdout.write(
      flags.json
        ? `${JSON.stringify(result)}\n`
        : `Release key ${result.keyId} is active; it replaces ${result.previousKeyId}, which ${
            result.previousRevoked
              ? 'is revoked'
              : result.previousRevocationPending
                ? 'could not be revoked yet: the revocation is pending and the next change or trust read finishes it (do not rotate again to retry)'
                : 'still verifies the packages it signed'
          }.\n${trustText(result.trust)}\n`,
    );
    return;
  }
  if (command.kind === 'release-key-revoke') {
    const client = await openClient(flags, signal);
    const result = await client.apps.nativePackage.revokeKey({
      keyId: command.keyId,
    });
    process.stdout.write(
      flags.json
        ? `${JSON.stringify(result)}\n`
        : `${
            result.alreadyRevoked
              ? `Release key ${result.keyId} was already revoked; no new list was signed.`
              : `Revoked release key ${result.keyId} (revocation list ${result.trust.revocations?.sequence}).`
          }\n${trustText(result.trust)}\n`,
    );
    return;
  }
  const client = await openClient(flags, signal);
  const trust = await client.apps.nativePackage.trust();
  const written: string[] = [];
  if (command.outDir) {
    const dir = local(flags, command.outDir);
    await mkdir(dir, { recursive: true });
    for (const [name, content] of Object.entries(trustFiles(trust))) {
      const file = path.join(dir, name);
      // A file left by an earlier run is replaced.
      await writeWhole(file, Buffer.from(content, 'utf8'), true);
      written.push(file);
    }
  }
  const view = command.outDir ? { ...trust, files: written } : trust;
  process.stdout.write(
    flags.json
      ? `${JSON.stringify(view)}\n`
      : `${trustText(trust)}${written.length ? `\nWrote ${written.join(', ')}` : ''}\n`,
  );
}
