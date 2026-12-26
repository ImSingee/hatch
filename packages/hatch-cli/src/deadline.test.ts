import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runAi } from './ai';
import { runArchive } from './archive';
import { runCron } from './cron';
import { runDeleteDatabase } from './delete-database';
import { runActions } from './actions';
import { runGlance } from './glance';
import { runBackendInvocation } from './invoke';
import { runNativeGrants } from './native-grants';
import { runRename } from './rename';
import { runTask } from './task';

const COMMANDS = [
  [runActions, 'app actions todo'],
  [runAi, 'app ai show todo'],
  [runArchive, 'app archive todo'],
  [runCron, 'app cron runs todo'],
  [runDeleteDatabase, 'app db delete todo --delete-sql-data --yes'],
  [runGlance, 'app glance widgets todo'],
  [runBackendInvocation, 'app invoke backend todo hatch.v1.Todo/List'],
  [runNativeGrants, 'app native list todo'],
  [runRename, 'app rename todo --slug tasks'],
  [runTask, 'app task list todo'],
] as const;

beforeEach(() => {
  vi.stubEnv('HATCH_CLI_URL', 'https://hatch.example.com');
  vi.stubEnv('HATCH_CLI_API_KEY', 'key');
  vi.stubEnv('HATCH_CLI_TOKEN', undefined);
  vi.stubEnv('HATCH_CLI_RUN_ENDPOINT', undefined);
  // An instance that never answers.
  vi.stubGlobal(
    'fetch',
    (_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        const stopped = init.signal!;
        const stop = () => reject(stopped.reason as Error);
        if (stopped.aborted) stop();
        else stopped.addEventListener('abort', stop);
      }),
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('tells an instance that takes too long from Ctrl-C', async () => {
  const outcomes = (signal: AbortSignal, seconds: string) =>
    Promise.all(
      COMMANDS.map(async ([run, words]) => {
        const args = [...words.split(' '), '--timeout', seconds];
        const error = await run(args, 0, signal).then(
          () => null,
          (thrown: { code: string; exitCode: number }) => thrown,
        );
        return `${words}: ${error?.code} ${error?.exitCode}`;
      }),
    );
  const all = (outcome: string) =>
    COMMANDS.map(([, words]) => `${words}: ${outcome}`);
  expect(await outcomes(new AbortController().signal, '1')).toEqual(
    all('outcome_unknown 7'),
  );
  expect(await outcomes(AbortSignal.abort(), '30')).toEqual(
    all('cancelled 130'),
  );
});
