/** Server-only: what an App's shared webhook secret is for. */
import type { AppCapabilities } from '~/db/schema';
import type { NormalizedManifest } from './manifest';

/**
 * Which webhooks of an App ask for its shared secret. The row keeps a secret
 * no webhook asks for (a rollback may need it again): that one is not shown.
 */
export function webhookSecretUse(
  capabilities: Pick<AppCapabilities, 'webhook'> | null,
  manifest: Pick<NormalizedManifest, 'webhook' | 'tasks'> | null,
): { app: boolean; tasks: boolean } {
  return {
    app:
      Boolean(capabilities?.webhook) &&
      (manifest?.webhook?.auth ?? 'platform') === 'platform',
    tasks: Boolean(manifest?.tasks?.definitions.some((task) => task.webhook)),
  };
}
