/** The run_command shell tool with bounded, throttled live output. */
import { z } from 'zod';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import type { ExecutionEnv } from '../execution-env';
import type {
  CommandCredentials,
  CommandCredentialEnvironment,
} from '../command-credentials';
import { readEnvFile } from '../env-file';
import { ENV_KEY_PATTERN, requireEnvKey } from '../env-keys';
import { MAX_FILE_CHARS, text, tool } from './shared';
import { wrapShellCommand } from '../shell-sandbox';

/** Bounded tail of a running command's output kept in memory / per update. */
const MAX_LIVE_OUTPUT = 16_000;
/** Per-stream cap on captured stdout/stderr returned to the model. */
const MAX_COMMAND_OUTPUT = MAX_FILE_CHARS;
/** Hard cap on total command output; the child is killed past this. */
const HARD_OUTPUT_LIMIT = 5_000_000;
/** Minimum gap between streamed run_command updates. */
const COMMAND_UPDATE_INTERVAL_MS = 100;
/** Default command timeout when the Agent does not request an override. */
const DEFAULT_COMMAND_TIMEOUT_SECONDS = 120;
/** Keep one tool call bounded even when a longer command is expected. */
const MAX_COMMAND_TIMEOUT_SECONDS = 3600;

export type CommandResultDetails = { exitCode: number };

export function isCommandResultDetails(
  details: unknown,
): details is CommandResultDetails {
  return (
    typeof details === 'object' &&
    details !== null &&
    typeof (details as { exitCode?: unknown }).exitCode === 'number'
  );
}

/** Cap a captured stream for the tool result, keeping the (more useful) tail. */
function capCommandStream(label: string, value: string): string | null {
  if (!value) return null;
  if (value.length <= MAX_COMMAND_OUTPUT) return `${label}:\n${value}`;
  return (
    `${label} (truncated to last ${MAX_COMMAND_OUTPUT} chars):\n` +
    value.slice(-MAX_COMMAND_OUTPUT)
  );
}

function commandTimeoutSeconds(value: number | undefined): number {
  const timeout = value ?? DEFAULT_COMMAND_TIMEOUT_SECONDS;
  if (
    !Number.isSafeInteger(timeout) ||
    timeout < 1 ||
    timeout > MAX_COMMAND_TIMEOUT_SECONDS
  ) {
    throw new Error(
      `timeout_seconds must be an integer between 1 and ` +
        `${MAX_COMMAND_TIMEOUT_SECONDS}.`,
    );
  }
  return timeout;
}

export function createCommandTool(
  env: ExecutionEnv,
  sessionId?: string,
  credentials?: CommandCredentials,
): AgentTool {
  return tool({
    name: 'run_command',
    label: 'Run command',
    description:
      'Run a shell command in the workspace root. Use env_keys to inject only ' +
      'named values previously saved with request_env.',
    selectStreamDetails: (details) =>
      isCommandResultDetails(details) ? details : undefined,
    parameters: z.object({
      purpose: z
        .string()
        .min(1)
        .regex(/\S/)
        .describe(
          'Very brief purpose for running this command, shown as its UI ' +
            'title. Keep it concise.',
        ),
      command: z.string().describe('Shell command to run.'),
      timeout_seconds: z
        .int()
        .min(1)
        .max(MAX_COMMAND_TIMEOUT_SECONDS)
        .describe(
          `Maximum runtime in seconds. Defaults to ` +
            `${DEFAULT_COMMAND_TIMEOUT_SECONDS}. Set this only after a ` +
            'command timed out at the default, or when you already know it ' +
            'is long-running and likely to exceed the default.',
        )
        .optional(),
      env_keys: z
        .array(
          z
            .string()
            .max(64)
            .regex(new RegExp(ENV_KEY_PATTERN))
            .describe('A saved environment key to inject into this command.'),
        )
        .max(10)
        .optional(),
    }),
    execute: async (_id, params, signal, onUpdate) => {
      const timeoutSeconds = commandTimeoutSeconds(params.timeout_seconds);
      const requestedKeys = params.env_keys ?? [];
      if (new Set(requestedKeys).size !== requestedKeys.length) {
        throw new Error('env_keys must be unique.');
      }
      for (const key of requestedKeys) requireEnvKey(key);

      let selectedEnv: Record<string, string> | undefined;
      if (requestedKeys.length > 0) {
        const stored = await readEnvFile(env.cwd);
        const missing = requestedKeys.filter((key) => !stored.has(key));
        if (missing.length > 0) {
          throw new Error(
            `Missing environment keys: ${missing.join(', ')}. ` +
              'Request them with request_env first.',
          );
        }
        selectedEnv = Object.fromEntries(
          requestedKeys.map((key) => [key, stored.get(key)!]),
        );
      }

      const execute = async (credential?: CommandCredentialEnvironment) => {
        // Keep only a bounded tail of the live stream and throttle updates so a
        // chatty command can't grow `live` (and every persisted update event)
        // without bound. Past a hard total, throw from the callback:
        // NodeExecutionEnv catches it, kills the whole process tree, and settles
        // with that error — so a runaway command can't keep filling the env's
        // internal stdout/stderr buffers either.
        let live = '';
        let total = 0;
        let lastEmit = 0;
        let pending: ReturnType<typeof setTimeout> | undefined;
        const update = () => {
          clearTimeout(pending);
          pending = undefined;
          lastEmit = Date.now();
          onUpdate?.(live);
        };
        const stream = (chunk: string) => {
          total += chunk.length;
          if (total > HARD_OUTPUT_LIMIT) {
            throw new Error(
              `Command exceeded the ${HARD_OUTPUT_LIMIT}-byte output limit; ` +
                'aborted. Redirect bulk output to a file instead.',
            );
          }
          live = (live + chunk).slice(-MAX_LIVE_OUTPUT);
          // What comes within the interval shows at its end, also when the
          // command prints nothing more for a while.
          const wait = lastEmit + COMMAND_UPDATE_INTERVAL_MS - Date.now();
          if (wait <= 0) update();
          else pending ??= setTimeout(update, wait);
        };
        // wrapShellCommand adds the macOS seatbelt deny-list (platform env
        // files, host credential dirs); the env allowlist alone doesn't stop a
        // command from reading those by path.
        const stdoutStream = credential?.stream(stream);
        const stderrStream = credential?.stream(stream);
        const redact = credential?.redact ?? ((value: string) => value);
        let res: Awaited<ReturnType<ExecutionEnv['exec']>>;
        try {
          res = await env.exec(wrapShellCommand(params.command, sessionId), {
            env: { ...selectedEnv, ...credential?.env },
            timeout: timeoutSeconds,
            abortSignal: credential?.signal ?? signal,
            onStdout: stdoutStream?.write ?? stream,
            onStderr: stderrStream?.write ?? stream,
          });
          stdoutStream?.flush();
          stderrStream?.flush();
        } finally {
          // The result takes over: no update may come after it.
          clearTimeout(pending);
        }
        if (!res.ok) throw new Error(redact(res.error.message));
        const { stdout, stderr, exitCode } = res.value;
        const body = [
          capCommandStream('stdout', redact(stdout)),
          capCommandStream('stderr', redact(stderr)),
          `exit code: ${exitCode}`,
        ]
          .filter(Boolean)
          .join('\n\n');
        return text(body, { exitCode });
      };
      return credentials
        ? credentials.withEnvironment(signal, execute)
        : execute();
    },
  });
}
