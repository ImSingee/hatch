/**
 * An App's native capability grants: which capabilities its live deployment
 * declares (`app.native`), which are granted, and granting or revoking one.
 */
import { parseArgs } from 'node:util';
import {
  NATIVE_CAPABILITY_IDS,
  isNativeCapabilityId,
  normalizeNativeCapabilityParams,
} from '../../hatch-manifest/src/native-capabilities.js';
import { configPath, type Profile, resolveCredential } from './config';
import { type AppNativeGrantsView, platformClient } from './client';
import { CliError, argumentsError, withDeadline } from './error';

const ACTIONS = ['list', 'grant', 'revoke'] as const;
type Action = (typeof ACTIONS)[number];

export type NativeGrantsCommand = {
  action: Action;
  /** App id or slug. */
  id: string;
  capability?: string;
  /** Params to grant; undefined grants every declared param value. */
  params?: Record<string, string[]>;
  json: boolean;
  timeoutMs: number;
  config?: string;
  profile?: string;
};

function invalid(message: string): CliError {
  return new CliError('invalid_arguments', message);
}

/** `--param <name>=<value>[,<value>...]`, repeatable. */
function parseParams(
  capability: string,
  values: readonly string[],
): Record<string, string[]> {
  const params: Record<string, string[]> = {};
  for (const value of values) {
    const match = /^([a-z][a-z0-9-]*)=(.*)$/.exec(value);
    if (!match)
      throw invalid(
        `--param must be <name>=<value>[,<value>...]; got "${value}".`,
      );
    const [, name, list] = match;
    if (Object.hasOwn(params, name))
      throw invalid(
        `--param ${name} is given twice; list all its values in one --param.`,
      );
    const items = list.split(',').map((item) => item.trim());
    if (items.some((item) => !item))
      throw invalid(`--param ${name} has an empty value.`);
    params[name] = items;
  }
  return checked(capability, params, '--param');
}

function checked(
  capability: string,
  params: Record<string, string[]>,
  flag: string,
): Record<string, string[]> {
  if (!isNativeCapabilityId(capability)) return params;
  const normalized = normalizeNativeCapabilityParams(capability, params);
  if (!normalized.ok)
    throw invalid(`${flag}: ${normalized.errors.join('; ')}.`);
  return params;
}

/** Validate arguments locally; nothing is sent until this succeeds. */
export function parseNativeGrantsCommand(
  args: readonly string[],
  offset: number,
): NativeGrantsCommand {
  const action = args[offset + 2] as Action | undefined;
  if (!action || !ACTIONS.includes(action))
    throw invalid(
      'Use hatch app native list, grant or revoke. See hatch help app native.',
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
        param: { type: 'string', multiple: true },
        'no-params': { type: 'boolean' },
      },
      allowPositionals: true,
    });
  } catch (error) {
    throw argumentsError(error, `app native ${action}`);
  }
  const v = parsed.values;
  const positionals = parsed.positionals;
  const wanted = action === 'list' ? 1 : 2;
  if (positionals.length !== wanted || positionals.some((value) => !value))
    throw invalid(
      action === 'list'
        ? 'Supply exactly one App ID or slug to app native list.'
        : `Supply an App ID or slug and one capability to app native ${action}.`,
    );
  if (action !== 'grant' && (v.param !== undefined || v['no-params']))
    throw invalid('--param and --no-params apply only to app native grant.');
  if (v.param !== undefined && v['no-params'])
    throw invalid('Supply either --param or --no-params, not both.');

  const capability = action === 'list' ? undefined : positionals[1];
  if (capability !== undefined && !isNativeCapabilityId(capability))
    throw invalid(
      `"${capability}" is not a native capability; use one of: ${NATIVE_CAPABILITY_IDS.join(', ')}.`,
    );
  const params =
    action !== 'grant'
      ? undefined
      : v['no-params']
        ? checked(capability as string, {}, '--no-params')
        : v.param !== undefined
          ? parseParams(capability as string, v.param)
          : undefined;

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
    action,
    id: positionals[0],
    capability,
    params,
    json: v.json === true,
    timeoutMs: Math.ceil(seconds * 1000),
    config: v.config,
    profile: v.profile,
  };
}

const paramsText = (params: Record<string, string[]>) =>
  Object.entries(params)
    .map(([name, values]) => `${name}=${values.join(',')}`)
    .join(' ');

/** One capability per line, with every identifier a follow-up needs. */
export function nativeGrantsText(view: AppNativeGrantsView): string {
  const lines = [`${view.appId}  catalog v${view.catalogVersion}`];
  if (!view.native) lines.push('  The live deployment has no native frontend.');
  if (!view.capabilities.length) {
    if (view.native)
      lines.push('  No native capabilities (app.native declares none).');
    return lines.join('\n');
  }
  for (const entry of view.capabilities) {
    const parts = [entry.capability, entry.state];
    if (entry.sensitive) parts.push('sensitive');
    const declared = paramsText(entry.declaredParams);
    if (declared) parts.push(`declared: ${declared}`);
    if (entry.grant) {
      // The stored params too: an undeclared or lapsed grant has none in
      // effect, and they are what a deployment would bring back.
      const granted = paramsText(entry.grant.params);
      if (granted) parts.push(`granted: ${granted}`);
      const inEffect = paramsText(entry.grant.effectiveParams);
      if (inEffect) parts.push(`in effect: ${inEffect}`);
      const by =
        entry.grant.grantedBy === 'agent'
          ? 'the Agent'
          : `${entry.grant.grantedByName ?? 'a deleted user'} (${entry.grant.grantedBy})`;
      parts.push(`granted by ${by} at ${entry.grant.grantedAt}`);
    }
    lines.push(`  ${parts.join('  ')}`);
  }
  return lines.join('\n');
}

export async function runNativeGrants(
  args: readonly string[],
  offset: number,
  signal: AbortSignal,
) {
  const command = parseNativeGrantsCommand(args, offset);
  const credential = await resolveCredential(
    process.env,
    configPath(process.env, command.config),
    command.profile,
  );
  await withDeadline(signal, command.timeoutMs, (deadline) =>
    requestNativeGrants(command, credential, deadline),
  );
}

async function requestNativeGrants(
  command: NativeGrantsCommand,
  credential: Profile,
  deadline: AbortSignal,
) {
  const { native } = platformClient(
    credential,
    command.timeoutMs,
    deadline,
  ).apps;
  const view =
    command.action === 'list'
      ? await native.list({ id: command.id })
      : command.action === 'grant'
        ? await native.grant({
            id: command.id,
            capability: command.capability as string,
            params: command.params,
          })
        : await native.revoke({
            id: command.id,
            capability: command.capability as string,
          });
  process.stdout.write(
    command.json ? `${JSON.stringify(view)}\n` : `${nativeGrantsText(view)}\n`,
  );
}
