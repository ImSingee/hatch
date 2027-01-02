/**
 * Agent tool definitions backed by the execution environment and the
 * platform's internal API (via the injected PlatformClient). Runs inside the
 * Agent Runner process — never import `~server/*` values here.
 */
import type { CommandCredentials } from '../command-credentials';
import type { ExecutionEnv } from '../execution-env';
import type { PlatformClient } from '../platform-client';
import { createAttachmentTool } from './attachments';
import { createAskTool, type AskBridge } from './ask';
import { createCommandTool } from './command';
import { createDeployedAppsTool } from './deployed-apps';
import { createFileTools } from './files';
import { createRequestEnvTool, type EnvBridge } from './request-env';
import type { AgentToolWithStreamDetails } from './shared';
import { createWebTools } from './web';

export type { AskBridge, EnvBridge };

export type CreateToolsOptions = {
  commandCredentials?: CommandCredentials;
  platform: PlatformClient;
  ask?: AskBridge;
  requestEnv?: EnvBridge;
  readOnlyRoots?: string[];
  sessionId?: string;
  tavilyApiKey?: string | null;
  nativeWebSearch?: boolean;
};

export function createTools(
  env: ExecutionEnv,
  options: CreateToolsOptions,
): AgentToolWithStreamDetails[] {
  const { sessionId } = options;
  const shared = {
    platform: options.platform,
    ...(sessionId ? { sessionId } : {}),
  };
  const tools = [
    ...createFileTools(env, {
      ...(options.readOnlyRoots
        ? { readOnlyRoots: options.readOnlyRoots }
        : {}),
      ...(sessionId
        ? {
            storePicture: (picture, signal) =>
              options.platform.storePicture(sessionId, picture, signal),
          }
        : {}),
    }),
    createCommandTool(env, options.sessionId, options.commandCredentials),
    createAttachmentTool(shared),
    createDeployedAppsTool(),
    ...createWebTools({
      tavilyApiKey: options.tavilyApiKey,
      nativeWebSearch: options.nativeWebSearch,
    }),
  ];
  if (options.ask) tools.push(createAskTool(options.ask));
  if (options.requestEnv) {
    tools.push(createRequestEnvTool(options.requestEnv));
  }
  return tools;
}
