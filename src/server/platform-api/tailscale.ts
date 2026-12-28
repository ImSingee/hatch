/** TailscaleService: the manager behind Settings → Tailscale, over RPC. */
import type { ServiceImpl } from '@connectrpc/connect';
import type { TailscaleService } from '../../../packages/hatch-platform-api/gen/hatch/platform/v1/tailscale_pb';
import { tailscaleProblem, type TailscaleStatus } from '~/tailscale';
import {
  configureTailscaleConnection,
  getTailscaleManager,
} from '~server/tailscale-manager';

/** `tailscale.status.authKeyRejected` as `auth-key-rejected`. */
const problemName = (status: TailscaleStatus) =>
  tailscaleProblem(status)
    ?.split('.')
    .at(-1)
    ?.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

const statusMessage = (status: TailscaleStatus) => ({
  enabled: status.enabled,
  hostname: status.hostname,
  available: status.available,
  state: status.state,
  loginUrl: status.loginUrl ?? undefined,
  origin: status.origin ?? undefined,
  message: status.message ?? undefined,
  problem: problemName(status),
  magicDnsEnabled: status.dns?.magicDnsEnabled ?? undefined,
  httpsCertificatesEnabled: status.dns?.httpsCertificatesEnabled ?? undefined,
  https: status.https
    ? {
        phase: status.https.phase,
        retryAt: status.https.retryAt ?? undefined,
      }
    : undefined,
});

const currentHostname = async () =>
  (await getTailscaleManager().getStatus()).hostname;

export const tailscaleHandlers: ServiceImpl<typeof TailscaleService> = {
  getTailscaleStatus: async () => ({
    status: statusMessage(await getTailscaleManager().getStatus()),
  }),
  connectTailscale: async ({ hostname, authKey }) => ({
    status: statusMessage(
      await configureTailscaleConnection({
        enabled: true,
        hostname: hostname ?? (await currentHostname()),
        ...(authKey === undefined ? {} : { authKey }),
      }),
    ),
  }),
  disconnectTailscale: async () => ({
    status: statusMessage(
      await configureTailscaleConnection({
        enabled: false,
        hostname: await currentHostname(),
      }),
    ),
  }),
};
