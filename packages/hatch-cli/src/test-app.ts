/**
 * `hatch app test`: test Apps, where a change is tried before the App people
 * use gets it. A test App is an ordinary App every other command works on;
 * `hatch app deploy --test-app` deploys a checkout of the tested App to it.
 */
import { parseArgs } from 'node:util';
import { APP_SLUG_MAX_LENGTH } from '../../hatch-manifest/src/app-identity.js';
import { isValidAppSlug } from '../../hatch-manifest/src/identifiers.js';
import { configPath, resolveCredential } from './config';
import { type ResourceView, platformClient } from './client';
import { CliError, argumentsError, withDeadline } from './error';

const OPERATIONS = ['create', 'list', 'link', 'extend', 'delete'] as const;
const PLATFORMS = ['web', 'ios', 'android', 'macos', 'windows'];
type Operation = (typeof OPERATIONS)[number];

export type TestAppCommand = {
  operation: Operation;
  /** The tested App for create and list, the test App for the others. */
  id?: string;
  slug?: string;
  ttlSeconds?: number;
  limit: number;
  cursor?: string;
  /** The platform whose look a link's page takes. */
  platform?: string;
  json: boolean;
  timeoutMs: number;
  config?: string;
  profile?: string;
};

const UNIT_SECONDS = { m: 60, h: 3600, d: 86_400 } as const;
const MIN_TTL_SECONDS = 600;
const MAX_TTL_SECONDS = 7 * UNIT_SECONDS.d;

function invalid(message: string): CliError {
  return new CliError('invalid_arguments', message);
}

function lifetime(value: string): number {
  const match = /^([1-9]\d{0,5})([mhd])$/.exec(value);
  const seconds = match
    ? Number(match[1]) * UNIT_SECONDS[match[2] as keyof typeof UNIT_SECONDS]
    : 0;
  if (seconds < MIN_TTL_SECONDS || seconds > MAX_TTL_SECONDS)
    throw invalid(
      '--expires-in must be a whole number with m, h or d, from 10m to 7d (24h, say).',
    );
  return seconds;
}

/** Validate arguments locally; nothing is sent until this succeeds. */
export function parseTestAppCommand(
  args: readonly string[],
  offset: number,
): TestAppCommand {
  const operation = args[offset + 2] as Operation;
  if (!OPERATIONS.includes(operation))
    throw invalid(
      'Use app test create, app test list, app test link, app test extend or app test delete.',
    );
  let parsed;
  try {
    parsed = parseArgs({
      args: [...args.slice(0, offset), ...args.slice(offset + 3)],
      options: {
        json: { type: 'boolean' },
        config: { type: 'string' },
        profile: { type: 'string' },
        workdir: { type: 'string' },
        timeout: { type: 'string' },
        ...(operation === 'create' ? { slug: { type: 'string' } } : {}),
        ...(operation === 'create' || operation === 'extend'
          ? { 'expires-in': { type: 'string' } }
          : {}),
        ...(operation === 'list'
          ? { limit: { type: 'string' }, cursor: { type: 'string' } }
          : {}),
        ...(operation === 'link' ? { platform: { type: 'string' } } : {}),
        ...(operation === 'delete' ? { yes: { type: 'boolean' } } : {}),
      } as const,
      allowPositionals: true,
    });
  } catch (error) {
    throw argumentsError(error, `app test ${operation}`);
  }
  const v = parsed.values as Record<string, string | boolean | undefined>;
  const text = (name: string) => v[name] as string | undefined;
  const [id, ...extra] = parsed.positionals;
  if (extra.length > 0 || id === '' || (!id && operation !== 'list'))
    throw invalid(
      `Supply ${operation === 'list' ? 'at most' : 'exactly'} one App ID or slug to app test ${operation}.`,
    );
  const slug = text('slug');
  if (slug !== undefined) {
    if (slug.length > APP_SLUG_MAX_LENGTH)
      throw invalid(
        `--slug must be at most ${APP_SLUG_MAX_LENGTH} characters.`,
      );
    if (!isValidAppSlug(slug))
      throw invalid(
        '--slug must be lowercase letters, digits and hyphens, starting with a letter or digit.',
      );
  }
  const platform = text('platform');
  if (platform !== undefined && !PLATFORMS.includes(platform))
    throw invalid(`--platform must be one of ${PLATFORMS.join(', ')}.`);
  const expiresIn = text('expires-in');
  if (operation === 'extend' && expiresIn === undefined)
    throw invalid('--expires-in is required: how long it lives from now.');
  if (operation === 'delete' && v.yes !== true)
    throw invalid(
      'Deleting a test App removes its deployments and data for good; pass --yes.',
    );
  const limit = text('limit') ?? '20';
  if (!/^[1-9]\d?$|^100$/.test(limit))
    throw invalid('--limit must be a whole number from 1 to 100.');
  const cursor = text('cursor');
  if (cursor !== undefined && !/^[0-9a-z-]{1,191}$/i.test(cursor))
    throw invalid('--cursor must be the nextCursor of the previous page.');
  // Deleting waits for a release in progress and drops databases.
  const seconds =
    v.timeout === undefined
      ? operation === 'delete'
        ? 300
        : 30
      : Number(v.timeout);
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 3600)
    throw new CliError(
      'invalid_timeout',
      '--timeout must be between 0 and 3600 seconds.',
    );
  const profile = text('profile');
  if (
    profile !== undefined &&
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(profile)
  )
    throw invalid('Invalid profile name.');
  if (v.config === '') throw invalid('--config must not be empty.');
  return {
    operation,
    id,
    slug,
    ttlSeconds: expiresIn === undefined ? undefined : lifetime(expiresIn),
    limit: Number(limit),
    cursor,
    platform,
    json: v.json === true,
    timeoutMs: Math.ceil(seconds * 1000),
    config: text('config'),
    profile,
  };
}

/** The tested App and the end of a test App, from a resource view. */
export function testOf(
  view: ResourceView,
): { source: { id: string; slug: string }; expiresAt: string } | null {
  return (view.test ?? null) as ReturnType<typeof testOf>;
}

/** Every identifier a follow-up command needs. */
export function testAppText(view: ResourceView): string {
  const test = testOf(view);
  return `${view.id} (${view.slug}) tests ${test?.source.id} (${test?.source.slug}), ${view.status === 'draft' ? 'not deployed yet' : view.status}, at /app/${view.slug}, deleted at ${test?.expiresAt}`;
}

/** A page in the order of the ids, newest first, so that it stays put. */
export function testAppPage<T extends { id: string }>(
  apps: T[],
  { limit, cursor }: { limit: number; cursor?: string },
): { apps: T[]; nextCursor: string | null } {
  const rest = apps
    .filter((app) => cursor === undefined || app.id < cursor)
    .sort((a, b) => (a.id < b.id ? 1 : -1));
  const page = rest.slice(0, limit);
  return {
    apps: page,
    nextCursor: rest.length > limit ? (page.at(-1)?.id ?? null) : null,
  };
}

/**
 * A link on the address this CLI uses, which its machine can reach. In an
 * Agent Run the browser may know that address by another name.
 */
export function linkUrl(
  path: string,
  platformUrl: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const browserUrl =
    platformUrl === env.HATCH_CLI_URL ? env.HATCH_CLI_BROWSER_URL : undefined;
  return new URL(path, browserUrl || platformUrl).href;
}

export async function runTestApp(
  args: readonly string[],
  offset: number,
  signal: AbortSignal,
) {
  const command = parseTestAppCommand(args, offset);
  const credential = await resolveCredential(
    process.env,
    configPath(process.env, command.config),
    command.profile,
  );
  const print = (view: object, text: string) =>
    process.stdout.write(`${command.json ? JSON.stringify(view) : text}\n`);
  await withDeadline(signal, command.timeoutMs, async (deadline) => {
    const { apps } = platformClient(credential, command.timeoutMs, deadline);
    const id = command.id ?? '';
    if (command.operation === 'create') {
      const view = await apps.test.create({
        sourceId: id,
        slug: command.slug,
        ttlSeconds: command.ttlSeconds,
      });
      print(view, testAppText(view));
    } else if (command.operation === 'extend') {
      const view = await apps.test.setLifetime({
        id,
        ttlSeconds: command.ttlSeconds ?? 0,
      });
      print(view, testAppText(view));
    } else if (command.operation === 'link') {
      const { path, expiresAt } = await apps.test.link({
        id,
        platform: command.platform,
      });
      const link = { url: linkUrl(path, credential.url), expiresAt };
      print(link, `${link.url}\nOpens until ${link.expiresAt}.`);
    } else if (command.operation === 'list') {
      const source = command.id ? await apps.get({ id: command.id }) : null;
      const found = (await apps.list({})).filter((view) => {
        const test = testOf(view);
        return test && (!source || test.source.id === source.id);
      });
      const page = testAppPage(found, command);
      print(
        page,
        [
          ...(page.apps.length
            ? page.apps.map(testAppText)
            : ['No test Apps.']),
          ...(page.nextCursor ? [`next cursor: ${page.nextCursor}`] : []),
        ].join('\n'),
      );
    } else {
      // Neither an App's id nor what it tests ever changes, so what this
      // check allows is what gets deleted.
      const view = await apps.get({ id });
      if (!testOf(view))
        throw new CliError(
          'not_a_test_app',
          `${view.id} (${view.slug}) is not a test App, so app test delete leaves it alone.`,
          6,
        );
      const deleted = await apps.delete({ id: view.id });
      print(deleted, `Deleted test App ${deleted.id} (${deleted.slug}).`);
    }
  });
}
