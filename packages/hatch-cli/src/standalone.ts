/**
 * `hatch app standalone`: write the folder an iPhone app and an Android app of
 * its own are built from, for one App: `hatch-app.json` and `icon.png`.
 * Building and signing them is the deployer's (docs/standalone-ios.md,
 * docs/standalone-android.md); the platform signs for nobody.
 */
import { mkdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  APP_CONFIG_FILE,
  appNameProblem,
  applicationIdProblem,
  bundleIdProblem,
  instanceOrigin,
  isDevelopmentOrigin,
  parseAppConfig,
  pngSize,
} from '../../hatch-platform-api/standalone-app';
import { credentialHeaders, platformClient } from './client';
import {
  invalid,
  onePositional,
  parseCommandArgs,
  resolveSession,
  textFlag,
  timeoutSeconds,
  type Flags,
} from './command-session';
import type { Profile } from './config';
import { CliError, fetchFailure, withDeadline } from './error';
import { exists, writeWhole } from './native-package';

/** The largest each system shows. The platform stores up to 256 px. */
const ICON_SIZES = { ios: 1024, android: 288 };
const STORED_ICON_SIZE = 256;
const MAX_ICON_FILE_BYTES = 16 * 1024 * 1024;
const ICON_FILE = 'icon.png';

export type StandaloneCommand = {
  /** App id or slug. */
  app: string;
  /** One of the two at least. */
  bundleId: string | undefined;
  applicationId: string | undefined;
  out: string;
  name: string | undefined;
  icon: string | undefined;
  origin: string | undefined;
  force: boolean;
};

/** Map argv to the command; rejects anything unusable before any request. */
export function parseStandaloneCommand(
  args: readonly string[],
  offset: number,
): { command: StandaloneCommand; flags: Flags } {
  const { flags, positionals } = parseCommandArgs(args, offset, 2, {
    'ios-bundle-id': { type: 'string' },
    'android-app-id': { type: 'string' },
    out: { type: 'string' },
    name: { type: 'string' },
    icon: { type: 'string' },
    origin: { type: 'string' },
    force: { type: 'boolean' },
  });
  textFlag(flags, 'workdir');
  timeoutSeconds(flags);
  const app = onePositional(positionals, 'App ID or slug to app standalone');
  const id = (flag: string, problem: (value: string) => string | null) => {
    const value = textFlag(flags, flag);
    const found = value === undefined ? null : problem(value);
    if (found) throw invalid(`--${flag} ${found}.`);
    return value;
  };
  const bundleId = id('ios-bundle-id', bundleIdProblem);
  const applicationId = id('android-app-id', applicationIdProblem);
  if (bundleId === undefined && applicationId === undefined)
    throw invalid(
      'Supply --ios-bundle-id <id>, --android-app-id <id> or both: the ids of the new apps, such as com.example.todo.',
    );
  const out = textFlag(flags, 'out');
  if (out === undefined)
    throw invalid('Supply --out <dir>: the folder to write.');
  const name = textFlag(flags, 'name');
  const nameProblem = name === undefined ? null : appNameProblem(name);
  if (nameProblem) throw invalid(`--name ${nameProblem}.`);
  const given = textFlag(flags, 'origin');
  const origin = given === undefined ? undefined : instanceOrigin(given);
  if (origin === null)
    throw invalid(
      '--origin must be the instance as https://host[:port] (http:// only on localhost, for a development build).',
    );
  return {
    command: {
      app,
      bundleId,
      applicationId,
      out,
      name,
      icon: textFlag(flags, 'icon'),
      origin,
      force: flags.force === true,
    },
    flags,
  };
}

/** The address the new app opens: `--origin`, or the one the CLI uses. */
function appOrigin(command: StandaloneCommand, credential: Profile): string {
  if (command.origin) return command.origin;
  const origin = instanceOrigin(credential.url);
  // A Run may reach the platform at an address only its Runner knows.
  const inRun = process.env.HATCH_CLI_RUN_ENDPOINT !== undefined;
  if (!origin || (inRun && isDevelopmentOrigin(origin)))
    throw invalid(
      `Supply --origin <url>: a phone cannot open ${credential.url}, the address this command uses.`,
    );
  return origin;
}

/** `value` as one word of a POSIX shell command. */
const shellWord = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

async function readIconFile(file: string): Promise<Uint8Array> {
  try {
    if ((await stat(file)).size > MAX_ICON_FILE_BYTES)
      throw invalid('--icon must be at most 16 MiB.');
    return await readFile(file);
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw invalid(`--icon ${file} cannot be read.`);
  }
}

const iconFailure = (status?: number) =>
  new CliError(
    'download_failed',
    "The App's icon could not be downloaded; nothing was written. Try again, or supply --icon <file>.",
    7,
    status,
  );

/** The App's own icon, or null when it shows its monogram. */
async function storedIcon(
  credential: Profile,
  id: string,
  signal: AbortSignal,
): Promise<Uint8Array | null> {
  const target = new URL(
    `/api/app/${encodeURIComponent(id)}/icon?size=${STORED_ICON_SIZE}`,
    credential.url,
  );
  let response: Response;
  let body: ArrayBuffer;
  try {
    response = await fetch(target, {
      redirect: 'error',
      headers: credentialHeaders(credential),
      signal,
    });
    body = await response.arrayBuffer();
  } catch (error) {
    if (!signal.aborted) throw fetchFailure(credential.url, error);
    const timedOut = (signal.reason as Error)?.name === 'TimeoutError';
    throw timedOut
      ? iconFailure()
      : new CliError('cancelled', 'Cancelled.', 130);
  }
  if (response.status === 404) return null;
  if (!response.ok) throw iconFailure(response.status);
  return new Uint8Array(body);
}

export async function runStandalone(
  args: readonly string[],
  offset: number,
  signal: AbortSignal,
): Promise<void> {
  const { command, flags } = parseStandaloneCommand(args, offset);
  const local = (file: string) =>
    path.resolve(textFlag(flags, 'workdir') ?? '.', file);
  const out = local(command.out);
  const files = {
    config: path.join(out, APP_CONFIG_FILE),
    icon: path.join(out, ICON_FILE),
  };
  const unwritable = () =>
    invalid(`--out ${out} is not a folder that can be written.`);
  if (!command.force)
    for (const file of Object.values(files))
      if (
        await exists(file).catch(() => {
          throw unwritable();
        })
      )
        throw new CliError(
          'output_exists',
          `${file} already exists; pass --force to replace it.`,
          6,
        );
  // Before any request: a wrong file costs none.
  const chosen = command.icon && (await readIconFile(local(command.icon)));

  const { credential, timeoutMs } = await resolveSession(flags);
  const origin = appOrigin(command, credential);
  const { app, appName, name, icon, health } = await withDeadline(
    signal,
    timeoutMs,
    async (deadline) => {
      const { apps } = platformClient(credential, timeoutMs, deadline);
      const app = await apps.get({ id: command.app });
      const appName = typeof app.name === 'string' ? app.name : app.slug;
      const name = command.name ?? appName;
      const nameProblem = appNameProblem(name);
      if (nameProblem)
        throw invalid(
          `The App's name cannot be the new app's: it ${nameProblem}. Supply --name.`,
        );
      const icon = chosen || (await storedIcon(credential, app.id, deadline));
      // Not whether it is granted: that may change without a new build.
      const health =
        command.bundleId !== undefined &&
        (await apps.native.list({ id: app.id })).capabilities.some(
          ({ capability, declared }) => capability === 'health' && declared,
        );
      return { app, appName, name, icon, health };
    },
  );
  if (!icon)
    throw invalid(
      `${appName} has no icon and an app needs one. Supply --icon <file> (a square PNG, ${ICON_SIZES.ios} px).`,
    );
  const size = pngSize(icon);
  if (!size || size.width !== size.height)
    throw chosen
      ? invalid('--icon must be a square PNG.')
      : new CliError(
          'invalid_response',
          'The platform returned an icon that is not a square PNG.',
          7,
        );

  const text = `${JSON.stringify(
    {
      version: 1,
      app: { origin, id: app.id, slug: app.slug, name: appName },
      name,
      icon: ICON_FILE,
      ...(command.bundleId
        ? {
            ios: {
              bundleId: command.bundleId,
              ...(health ? { health: true } : {}),
            },
          }
        : {}),
      ...(command.applicationId
        ? { android: { applicationId: command.applicationId } }
        : {}),
    },
    null,
    2,
  )}\n`;
  // What the build reads must pass what the build checks.
  const config = parseAppConfig(text);
  try {
    await mkdir(out, { recursive: true });
    await writeWhole(files.icon, icon, command.force);
    await writeWhole(files.config, Buffer.from(text, 'utf8'), command.force);
  } catch (error) {
    throw error instanceof CliError ? error : unwritable();
  }

  const warnings: string[] = [];
  const systems = [
    { key: 'ios', name: 'iOS', id: command.bundleId, on: ', on a Mac' },
    { key: 'android', name: 'Android', id: command.applicationId, on: '' },
  ] as const;
  const made = systems.filter((system) => system.id !== undefined);
  const soft = made
    .filter(({ key }) => size.width < ICON_SIZES[key])
    .map(({ key, name }) => `${name} shows ${ICON_SIZES[key]} px`);
  if (soft.length)
    warnings.push(
      `The icon is ${size.width} px and ${soft.join(' and ')}, so it will look soft. Supply --icon <file> with a larger one.`,
    );
  if (isDevelopmentOrigin(origin))
    warnings.push(
      `${origin} is this computer: only a Debug build in a simulator or an emulator can open it. Supply --origin for a phone.`,
    );
  const build = Object.fromEntries(
    made.map(({ key }) => [
      key,
      `HATCH_APP_CONFIG=${shellWord(out)} clients/${key}/scripts/build.sh prepare`,
    ]),
  );
  if (flags.json) {
    process.stdout.write(
      `${JSON.stringify({ config, files, iconSize: size.width, warnings, build })}\n`,
    );
    return;
  }
  for (const warning of warnings) process.stderr.write(`Warning: ${warning}\n`);
  process.stdout.write(
    `Wrote ${files.config} and ${files.icon}\n${name} (${made.map(({ name, id }) => `${name} ${id}`).join(', ')}) opens ${appName} (${app.id}, ${app.slug}) on ${origin}.\n${made
      .map(
        ({ key, name, on }) =>
          `For ${name}, in a checkout of Hatch${on}: ${build[key]}\n`,
      )
      .join('')}`,
  );
}
