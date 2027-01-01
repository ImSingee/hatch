import manifest from '../package.json' with { type: 'json' };
import { buildInfo } from '../../../src/build-info';
import { commandDefinitions, globalOptions } from './commands';
import { helpFor, helpText, namesGroup, resolveHelpScope } from './help';
import { runAuth } from './auth';
import { runLifecycle } from './lifecycle';
import { runGitCredential } from './git-credential';
import { runData } from './data';
import { runBackend } from './backend';
import { parseTaskCommand, runTask } from './task';
import { parseAiCommand, runAi } from './ai';
import { parseNativeGrantsCommand, runNativeGrants } from './native-grants';
import { parseActionsCommand, runActions } from './actions';
import { parseGlanceCommand, runGlance } from './glance';
import { parseDeploymentsCommand, runDeployments } from './deployments';
import { parseDocsCommand, runDocs } from './docs';
import { isArchiveOperation, parseArchiveCommand, runArchive } from './archive';
import { parseCronCommand, runCron } from './cron';
import {
  isDeleteDatabase,
  parseDeleteDatabaseCommand,
  runDeleteDatabase,
} from './delete-database';
import { parseRenameCommand, runRename } from './rename';
import { parseTestAppCommand, runTestApp } from './test-app';
import { parseStandaloneCommand, runStandalone } from './standalone';
import {
  NATIVE_PACKAGE_OPERATIONS,
  parseNativePackageCommand,
  runNativePackage,
} from './native-package';
import { runBackendInvocation, BackendInvocationError } from './invoke';
import { runWebhook } from './webhook';
import { parsePreferencesCommand, runPreferences } from './preferences';
import { runNotification } from './notifications';
import { runImage } from './image';
import { parseShortcutCommand, runShortcut } from './shortcut';
import { runTheme } from './theme';
import { parseServerCommand, runServer } from './server';
import { parseAccountCommand, runAccount } from './account';
import { parseHomepageCommand, runHomepage } from './homepage';
import { parseModelCommand, runModel } from './model';
import { parseProviderCommand, runProvider } from './provider';
import { runDashboard } from './dashboard';
import { parseUserCommand, runUser } from './user';
import { runPin } from './pin';
import { parseAgentCommand, runAgent } from './agent';
import { publicError } from './client';
import { refreshRunEnvironment } from './run-credential';
import { CliError } from './error';

const controller = new AbortController();
const cancel = () => controller.abort();
process.once('SIGINT', cancel);
process.once('SIGTERM', cancel);
const args = process.argv.slice(2);
const json = args.includes('--json');
const output = (value: unknown, text: string) =>
  process.stdout.write(json ? `${JSON.stringify(value)}\n` : `${text}\n`);
function commandOffset() {
  let index = 0;
  while (args[index]?.startsWith('--')) {
    const [flag, inline] = args[index].split('=');
    if (flag === '--json') index++;
    else if (
      ['--profile', '--config', '--timeout', '--workdir'].includes(flag)
    ) {
      if (
        inline === undefined &&
        (!args[index + 1] || args[index + 1].startsWith('--'))
      )
        throw new CliError('invalid_arguments', `Missing value for ${flag}.`);
      index += inline === undefined ? 2 : 1;
    } else break;
  }
  return index;
}
const originalToken = process.env.HATCH_CLI_TOKEN;
try {
  const offset = commandOffset();
  const name = args[offset];
  const operation = args[offset + 1];
  // A bare group such as `hatch auth` lists its commands, like --help.
  const showHelp =
    !name ||
    name === 'help' ||
    args.includes('--help') ||
    namesGroup(args.slice(offset));
  if (
    !showHelp &&
    !['version', '--version'].includes(name) &&
    !commandDefinitions.some((definition) =>
      definition.path.every((part, index) => args[offset + index] === part),
    )
  )
    throw new CliError('unknown_command', 'Unknown command. Use hatch help.');
  // Every online command accepts Run credentials; help, version and
  // `notification card check|catalog` are offline.
  const offline =
    ['version', '--version'].includes(name) ||
    (name === 'notification' && operation === 'card');
  // Reject bad arguments before a Run credential refresh can mask them.
  if (!showHelp && name === 'preferences')
    parsePreferencesCommand(args, offset);
  if (!showHelp && name === 'model') parseModelCommand(args, offset);
  if (!showHelp && name === 'provider') parseProviderCommand(args, offset);
  if (!showHelp && name === 'server') parseServerCommand(args, offset);
  if (!showHelp && name === 'account') parseAccountCommand(args, offset);
  if (!showHelp && name === 'homepage') parseHomepageCommand(args, offset);
  if (!showHelp && name === 'user') parseUserCommand(args, offset);
  // Reject malformed task arguments locally, before any network request.
  if (!showHelp && name === 'app' && args[offset + 1] === 'task')
    parseTaskCommand(args, offset);
  if (!showHelp && name === 'app' && args[offset + 1] === 'docs')
    parseDocsCommand(args, offset);
  if (!showHelp && name === 'app' && args[offset + 1] === 'ai')
    parseAiCommand(args, offset);
  if (!showHelp && name === 'app' && args[offset + 1] === 'native')
    parseNativeGrantsCommand(args, offset);
  if (!showHelp && name === 'app' && args[offset + 1] === 'actions')
    parseActionsCommand(args, offset);
  if (!showHelp && name === 'app' && args[offset + 1] === 'glance')
    parseGlanceCommand(args, offset);
  if (!showHelp && name === 'app' && args[offset + 1] === 'shortcut')
    parseShortcutCommand(args, offset);
  if (!showHelp && name === 'app' && args[offset + 1] === 'deployments')
    parseDeploymentsCommand(args, offset);
  if (!showHelp && name === 'app' && args[offset + 1] === 'rename')
    parseRenameCommand(args, offset);
  if (!showHelp && name === 'app' && operation === 'test')
    parseTestAppCommand(args, offset);
  if (!showHelp && name === 'app' && args[offset + 1] === 'standalone')
    parseStandaloneCommand(args, offset);
  if (!showHelp && name === 'app' && isArchiveOperation(operation))
    parseArchiveCommand(args, offset);
  if (!showHelp && name === 'app' && operation === 'cron')
    parseCronCommand(args, offset);
  const deleteDatabase =
    name === 'app' && isDeleteDatabase(operation, args[offset + 2]);
  if (!showHelp && deleteDatabase) parseDeleteDatabaseCommand(args, offset);
  if (
    !showHelp &&
    name === 'app' &&
    NATIVE_PACKAGE_OPERATIONS.includes(args[offset + 1])
  )
    parseNativePackageCommand(args, offset);
  const agentCommand =
    !showHelp && name === 'agent' ? parseAgentCommand(args, offset) : undefined;
  if (!showHelp && !offline)
    await refreshRunEnvironment(process.env, controller.signal);
  if (showHelp) {
    const words = args.slice(offset + (name === 'help' ? 1 : 0));
    const help = helpFor(name === '--help' ? [] : resolveHelpScope(words));
    output(
      {
        name: 'hatch',
        version: manifest.version,
        scope: help.scope,
        commands: help.commands,
        groups: help.groups,
        globalOptions,
      },
      helpText(manifest.version, help),
    );
  } else if (name === 'version' || name === '--version') {
    if (args.some((arg) => !['version', '--version', '--json'].includes(arg)))
      throw new CliError('invalid_arguments', 'Version accepts only --json.');
    output(
      { version: manifest.version, ...buildInfo },
      `${manifest.version}\nCommit: ${buildInfo.commit?.slice(0, 12) ?? 'Unknown'}\nCommit time: ${buildInfo.commitTime ?? 'Unknown'}`,
    );
  } else if (name === 'git-credential') {
    await runGitCredential(args, offset, controller.signal);
  } else if (name === 'auth') {
    await runAuth(args, offset, controller.signal);
  } else if (name === 'app' && operation === 'invoke') {
    if (args[offset + 2] === 'backend')
      await runBackendInvocation(args, offset, controller.signal);
    else if (args[offset + 2] === 'webhook')
      await runWebhook(args, offset, controller.signal);
    else
      throw new CliError(
        'invalid_arguments',
        'Use hatch app invoke backend or hatch app invoke webhook.',
      );
  } else if (name === 'app' && operation === 'backend')
    await runBackend(args, offset, controller.signal);
  else if (name === 'app' && operation === 'task')
    await runTask(args, offset, controller.signal);
  else if (name === 'app' && operation === 'docs')
    await runDocs(args, offset, controller.signal);
  else if (name === 'app' && operation === 'ai')
    await runAi(args, offset, controller.signal);
  else if (name === 'app' && operation === 'native')
    await runNativeGrants(args, offset, controller.signal);
  else if (name === 'app' && operation === 'actions')
    await runActions(args, offset, controller.signal);
  else if (name === 'app' && operation === 'glance')
    await runGlance(args, offset, controller.signal);
  else if (name === 'app' && operation === 'deployments')
    await runDeployments(args, offset, controller.signal);
  else if (name === 'app' && operation === 'rename')
    await runRename(args, offset, controller.signal);
  else if (name === 'app' && operation === 'test')
    await runTestApp(args, offset, controller.signal);
  else if (name === 'app' && operation === 'standalone')
    await runStandalone(args, offset, controller.signal);
  else if (name === 'app' && isArchiveOperation(operation))
    await runArchive(args, offset, controller.signal);
  else if (name === 'app' && operation === 'cron')
    await runCron(args, offset, controller.signal);
  else if (deleteDatabase)
    await runDeleteDatabase(args, offset, controller.signal);
  else if (
    name === 'image-model' ||
    name === 'image' ||
    (name === 'app' && operation === 'icon')
  )
    await runImage(args, offset, controller.signal);
  else if (name === 'app' && operation === 'shortcut')
    await runShortcut(args, offset, controller.signal);
  else if (name === 'app' && NATIVE_PACKAGE_OPERATIONS.includes(operation))
    await runNativePackage(args, offset, controller.signal);
  else if (name === 'app' && ['kv', 'data-table', 'db'].includes(operation))
    await runData(args, offset, controller.signal);
  else if (name === 'app') await runLifecycle(args, offset, controller.signal);
  else if (name === 'notification')
    await runNotification(args, offset, controller.signal);
  else if (name === 'theme') await runTheme(args, offset, controller.signal);
  else if (name === 'server') await runServer(args, offset, controller.signal);
  else if (name === 'account')
    await runAccount(args, offset, controller.signal);
  else if (name === 'homepage')
    await runHomepage(args, offset, controller.signal);
  else if (name === 'user') await runUser(args, offset, controller.signal);
  else if (name === 'model') await runModel(args, offset, controller.signal);
  else if (name === 'provider')
    await runProvider(args, offset, controller.signal);
  else if (name === 'pin') await runPin(args, offset, controller.signal);
  else if (agentCommand) await runAgent(agentCommand, controller.signal);
  else if (name === 'dashboard')
    await runDashboard(args, offset, controller.signal);
  else if (name === 'preferences')
    await runPreferences(args, offset, controller.signal);
  else
    throw new CliError('unknown_command', 'Unknown command. Use hatch help.');
} catch (error) {
  const known = publicError(error);
  const secrets = [
    originalToken,
    process.env.HATCH_CLI_RUN_SECRET,
    process.env.HATCH_CLI_TOKEN,
    process.env.HATCH_CLI_API_KEY,
  ].filter((value): value is string => !!value);
  let message = known.message;
  for (const secret of secrets)
    message = message.replaceAll(secret, '[redacted]');
  if (json) {
    const detail = {
      code: known.code,
      message,
      ...(known.httpStatus === undefined
        ? {}
        : { httpStatus: known.httpStatus }),
      ...(known instanceof BackendInvocationError
        ? { response: known.response }
        : {}),
      ...(known instanceof CliError && known.details !== undefined
        ? { details: known.details }
        : {}),
    };
    process.stdout.write(`${JSON.stringify({ ok: false, error: detail })}\n`);
  } else process.stderr.write(`${message}\n`);
  process.exitCode = known.exitCode;
} finally {
  process.removeListener('SIGINT', cancel);
  process.removeListener('SIGTERM', cancel);
}
