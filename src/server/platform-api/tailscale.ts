/** TailscaleService: the manager behind Settings → Tailscale, over RPC. */
import type { ServiceImpl } from '@connectrpc/connect';
import type { TailscaleService } from '../../../packages/hatch-platform-api/gen/hatch/platform/v1/tailscale_pb';
import type { TailscaleStatus } from '~/tailscale';
import { getTailscaleManager } from '~server/tailscale-manager';

const statusMessage = (status: TailscaleStatus) => ({
  enabled: status.enabled,
  hostname: status.hostname,
  available: status.available,
  state: status.state,
  loginUrl: status.loginUrl ?? undefined,
  origin: status.origin ?? undefined,
  message: status.message ?? undefined,
  magicDnsEnabled: status.dns?.magicDnsEnabled ?? undefined,
  httpsCertificatesEnabled: status.dns?.httpsCertificatesEnabled ?? undefined,
  https: status.https
    ? {
        phase: status.https.phase,
        retryAt: status.https.retryAt ?? undefined,
      }
    : undefined,
});

export const tailscaleHandlers: ServiceImpl<typeof TailscaleService> = {
  getTailscaleStatus: async () => ({
    status: statusMessage(await getTailscaleManager().getStatus()),
  }),
  connectTailscale: async (input) => {
    const manager = getTailscaleManager();
    return {
      status: statusMessage(
        await manager.configure({
          enabled: true,
          hostname: input.hostname ?? (await manager.getStatus()).hostname,
          ...(input.authKey === undefined ? {} : { authKey: input.authKey }),
        }),
      ),
    };
  },
  disconnectTailscale: async () => {
    const manager = getTailscaleManager();
    return {
      status: statusMessage(
        await manager.configure({
          enabled: false,
          hostname: (await manager.getStatus()).hostname,
        }),
      ),
    };
  },
};
