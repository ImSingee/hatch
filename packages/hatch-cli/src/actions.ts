/**
 * The actions Apps offer in Siri, Shortcuts and behind the client's icon.
 * They come with a deployment (`app.actions`), so this only reads them.
 */
import { parseArgs } from 'node:util';
import { isValidAppId } from '../../hatch-manifest/src/identifiers.js';
import { configPath, resolveCredential } from './config';
import { platformClient } from './client';
import { CliError, argumentsError, withDeadline } from './error';

export type ActionsCommand = {
  /** App id or slug; unset lists every App's. */
  id?: string;
  limit?: number;
  cursor?: string;
  json: boolean;
  timeoutMs: number;
  config?: string;
  profile?: string;
};

function invalid(message: string): CliError {
  return new CliError('invalid_arguments', message);
}

/** Validate arguments locally; nothing is sent until this succeeds. */
export function parseActionsCommand(
  args: readonly string[],
  offset: number,
): ActionsCommand {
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
        limit: { type: 'string' },
        cursor: { type: 'string' },
      },
      allowPositionals: true,
    });
  } catch (error) {
    throw argumentsError(error, 'app actions');
  }
  const { values: v, positionals } = parsed;
  if (positionals.length > 1 || positionals.some((value) => !value))
    throw invalid('Supply at most one App ID or slug to app actions.');
  const [id] = positionals;
  if (id !== undefined && (v.limit !== undefined || v.cursor !== undefined))
    throw invalid(
      '--limit and --cursor apply only to app actions without an App.',
    );
  let limit: number | undefined;
  if (v.limit !== undefined) {
    limit = Number(v.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw invalid('--limit must be a whole number from 1 to 100.');
  }
  if (v.cursor !== undefined && !isValidAppId(v.cursor))
    throw invalid('--cursor must be the nextCursor a previous page printed.');
  const seconds = v.timeout === undefined ? 60 : Number(v.timeout);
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
    id,
    limit,
    cursor: v.cursor,
    json: v.json === true,
    timeoutMs: Math.ceil(seconds * 1000),
    config: v.config,
    profile: v.profile,
  };
}

type ActionsView = Awaited<
  ReturnType<ReturnType<typeof platformClient>['apps']['actions']>
>;

export function actionsText(id: string | undefined, view: ActionsView): string {
  const lines = view.apps.flatMap((app) => [
    `${app.name} (${app.slug}, ${app.appId})`,
    ...app.actions.flatMap((action) => [
      `  ${action.name}  ${JSON.stringify(action.title)}${action.icon ? `  icon ${action.icon}` : ''}`,
      ...action.inputs.map((input) =>
        [
          `    ${input.name}`,
          input.type,
          JSON.stringify(input.title),
          ...(input.options
            ? [`options ${JSON.stringify(input.options)}`]
            : []),
          input.default === null
            ? `asks ${JSON.stringify(input.ask ?? input.title)}`
            : `default ${JSON.stringify(input.default)}`,
        ].join('  '),
      ),
    ]),
  ]);
  if (lines.length === 0)
    lines.push(
      id === undefined
        ? 'No App offers actions.'
        : `${id}: no actions (they are listed while the live deployment declares app.actions, the actions capability is granted and the App is not archived; see hatch app native list ${id}).`,
    );
  if (view.nextCursor) lines.push(`Next page: --cursor ${view.nextCursor}`);
  return lines.join('\n');
}

export async function runActions(
  args: readonly string[],
  offset: number,
  signal: AbortSignal,
) {
  const command = parseActionsCommand(args, offset);
  const credential = await resolveCredential(
    process.env,
    configPath(process.env, command.config),
    command.profile,
  );
  await withDeadline(signal, command.timeoutMs, async (deadline) => {
    const view = await platformClient(
      credential,
      command.timeoutMs,
      deadline,
    ).apps.actions({
      id: command.id,
      limit: command.limit,
      cursor: command.cursor,
    });
    process.stdout.write(
      command.json
        ? `${JSON.stringify(view)}\n`
        : `${actionsText(command.id, view)}\n`,
    );
  });
}
