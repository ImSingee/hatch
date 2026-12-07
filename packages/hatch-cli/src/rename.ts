/**
 * `hatch app rename`: change an App's slug, the name in its `/app/<slug>`
 * address, through the same domain service as the Web UI.
 */
import { parseArgs } from 'node:util';
import { APP_SLUG_MAX_LENGTH } from '../../hatch-manifest/src/app-identity.js';
import { isValidAppSlug } from '../../hatch-manifest/src/identifiers.js';
import { configPath, resolveCredential } from './config';
import { type AppRenameView, platformClient } from './client';
import { CliError, argumentsError } from './error';

export type RenameCommand = {
  /** App id or current slug. */
  id: string;
  slug: string;
  json: boolean;
  timeoutMs: number;
  config?: string;
  profile?: string;
};

function invalid(message: string): CliError {
  return new CliError('invalid_arguments', message);
}

/** Validate arguments locally; nothing is sent until this succeeds. */
export function parseRenameCommand(
  args: readonly string[],
  offset: number,
): RenameCommand {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...args.slice(0, offset), ...args.slice(offset + 2)],
      options: {
        json: { type: 'boolean' },
        config: { type: 'string' },
        profile: { type: 'string' },
        workdir: { type: 'string' },
        timeout: { type: 'string' },
        slug: { type: 'string' },
      },
      allowPositionals: true,
    });
  } catch (error) {
    throw argumentsError(error, 'app rename');
  }
  const v = parsed.values;
  const positionals = parsed.positionals;
  if (positionals.length !== 1 || !positionals[0])
    throw invalid('Supply exactly one App ID or slug to app rename.');
  if (v.slug === undefined)
    throw invalid('--slug is required: the new slug for the App.');
  // Checked as given: the platform would trim, but a slug with spaces is
  // more likely a quoting mistake than intent.
  if (v.slug.length > APP_SLUG_MAX_LENGTH)
    throw invalid(`--slug must be at most ${APP_SLUG_MAX_LENGTH} characters.`);
  if (!isValidAppSlug(v.slug))
    throw invalid(
      '--slug must be lowercase letters, digits and hyphens, starting with a letter or digit.',
    );

  const seconds = v.timeout === undefined ? 30 : Number(v.timeout);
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
  if (v.config === '') throw invalid('--config must not be empty.');
  return {
    id: positionals[0],
    slug: v.slug,
    json: v.json === true,
    timeoutMs: Math.ceil(seconds * 1000),
    config: v.config,
    profile: v.profile,
  };
}

/** Every identifier a follow-up command needs. */
export function renameText(view: AppRenameView): string {
  return view.changed
    ? `Renamed ${view.id} from ${view.previousSlug} to ${view.slug}. Its address is now /app/${view.slug}; /app/${view.previousSlug} keeps reaching it until another App takes that slug.`
    : `${view.id} already has slug ${view.slug}; nothing changed.`;
}

export async function runRename(
  args: readonly string[],
  offset: number,
  signal: AbortSignal,
) {
  const command = parseRenameCommand(args, offset);
  const credential = await resolveCredential(
    process.env,
    configPath(process.env, command.config),
    command.profile,
  );
  const deadline = AbortSignal.any([
    signal,
    AbortSignal.timeout(command.timeoutMs),
  ]);
  const view = await platformClient(
    credential,
    command.timeoutMs,
    deadline,
  ).apps.rename({ id: command.id, slug: command.slug });
  process.stdout.write(
    command.json ? `${JSON.stringify(view)}\n` : `${renameText(view)}\n`,
  );
}
