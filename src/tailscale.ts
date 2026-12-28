import { z } from 'zod';

export const tailscaleConfigSchema = z.object({
  enabled: z.boolean(),
  hostname: z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/),
});

export type TailscaleConfig = z.infer<typeof tailscaleConfigSchema>;

export const tailscaleAuthKeySchema = z
  .string()
  .trim()
  .min(1, 'Enter an auth key')
  .max(4096, 'Auth key is too long')
  .regex(/^[!-~]+$/, 'Enter an auth key without spaces');

// Enrollment credentials belong to one request, never persisted configuration.
export const tailscaleConfigureSchema = tailscaleConfigSchema
  .extend({ authKey: tailscaleAuthKeySchema.optional() })
  .refine((input) => input.enabled || input.authKey === undefined, {
    message: 'Auth keys can only be used when connecting',
  });

export type TailscaleConfigureInput = z.infer<typeof tailscaleConfigureSchema>;

export const tailscaleDnsStatusSchema = z.object({
  magicDnsEnabled: z.boolean().nullable(),
  httpsCertificatesEnabled: z.boolean().nullable(),
});

export const tailscaleHttpsStatusSchema = z.object({
  phase: z.enum([
    'certificate',
    'certificate-delayed',
    'rate-limited',
    'listener-error',
    'ready',
  ]),
  retryAt: z.iso.datetime({ offset: true }).nullable(),
});

/**
 * Problems that neither `dns` nor `https` of a status identifies. The Web UI
 * translates `error.<code>`; `message` keeps the English sentence.
 */
export const tailscaleStatusCodeSchema = z.enum([
  // Reported by the helper (packages/tailscale/main.go).
  'tailscale.status.authKeyUnreadable',
  'tailscale.status.authKeyRejected',
  'tailscale.status.signedOut',
  'tailscale.status.startFailed',
  'tailscale.status.statusUnreadable',
  'tailscale.status.listenerStopped',
  // Found by the manager that runs the helper.
  'tailscale.unavailable',
  'tailscale.status.settingsNotSent',
  'tailscale.status.invalidStatus',
  'tailscale.status.helperNotStarted',
  'tailscale.status.stopped',
  'tailscale.status.notResponding',
]);

export type TailscaleStatusCode = z.infer<typeof tailscaleStatusCodeSchema>;

export type TailscaleStatus = TailscaleConfig & {
  available: boolean;
  state:
    | 'disconnected'
    | 'starting'
    | 'preparing-https'
    | 'needs-login'
    | 'needs-approval'
    | 'connected'
    | 'error';
  loginUrl: string | null;
  origin: string | null;
  message: string | null;
  code?: TailscaleStatusCode | null;
  dns?: z.infer<typeof tailscaleDnsStatusSchema> | null;
  https?: z.infer<typeof tailscaleHttpsStatusSchema> | null;
};

/** A problem that `dns` or `https` of a status identifies. */
type TailscaleSettingsProblem =
  | 'tailscale.status.certificateDelayed'
  | 'tailscale.status.rateLimited'
  | 'tailscale.status.listenerError'
  | 'tailscale.status.magicDnsUnknown'
  | 'tailscale.status.dnsSettingsDisabled'
  | 'tailscale.status.magicDnsDisabled'
  | 'tailscale.status.httpsCertificatesDisabled';

/**
 * Which problem a status in `error` is about: its own code, or what its typed
 * HTTPS phase and DNS settings identify. `undefined` for a message without
 * any, from another version of the helper.
 */
export function tailscaleProblem(
  status: TailscaleStatus,
): TailscaleStatusCode | TailscaleSettingsProblem | undefined {
  if (status.state !== 'error') return undefined;
  if (status.code) return status.code;
  switch (status.https?.phase) {
    case 'certificate-delayed':
      return 'tailscale.status.certificateDelayed';
    case 'rate-limited':
      return 'tailscale.status.rateLimited';
    case 'listener-error':
      return 'tailscale.status.listenerError';
  }
  if (status.https || !status.dns) return undefined;
  const { magicDnsEnabled, httpsCertificatesEnabled } = status.dns;
  if (magicDnsEnabled === null) return 'tailscale.status.magicDnsUnknown';
  if (magicDnsEnabled === false && httpsCertificatesEnabled === false)
    return 'tailscale.status.dnsSettingsDisabled';
  if (magicDnsEnabled === false) return 'tailscale.status.magicDnsDisabled';
  if (httpsCertificatesEnabled === false)
    return 'tailscale.status.httpsCertificatesDisabled';
  return undefined;
}

export const tailscaleOriginSchema = z.string().refine((value) => {
  try {
    const url = new URL(value);
    return (
      url.origin === value &&
      url.protocol === 'https:' &&
      !url.port &&
      /^[a-z0-9-]+\.[a-z0-9.-]+\.ts\.net$/.test(url.hostname)
    );
  } catch {
    return false;
  }
});

export const tailscaleLoginUrlSchema = z.string().refine((value) => {
  try {
    const url = new URL(value);
    return (
      url.origin === 'https://login.tailscale.com' &&
      !url.username &&
      !url.password &&
      url.pathname.startsWith('/a/')
    );
  } catch {
    return false;
  }
});
