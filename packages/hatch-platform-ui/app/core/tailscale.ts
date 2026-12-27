/** The instance's own device in a Tailscale network (`TailscaleService`): what
 * its status says, and what the user can do then. */
import { UiError } from './errors';
import type { Instance } from './instance';
import { record } from './types';

const STATES = [
  'disconnected',
  'starting',
  'preparing-https',
  'needs-login',
  'needs-approval',
  'connected',
  'error',
] as const;
export type TailscaleState = (typeof STATES)[number];

export const TAILSCALE_PROBLEMS = [
  'auth-key-unreadable',
  'auth-key-rejected',
  'signed-out',
  'start-failed',
  'status-unreadable',
  'listener-stopped',
  'unavailable',
  'settings-not-sent',
  'invalid-status',
  'helper-not-started',
  'stopped',
  'not-responding',
  'certificate-delayed',
  'rate-limited',
  'listener-error',
  'magic-dns-unknown',
  'dns-settings-disabled',
  'magic-dns-disabled',
  'https-certificates-disabled',
] as const;
export type TailscaleProblem = (typeof TAILSCALE_PROBLEMS)[number];

export type TailscaleStatus = {
  /** Turned on; it starts again with the platform. */
  enabled: boolean;
  hostname: string;
  /** The instance has the Tailscale program. */
  available: boolean;
  state: TailscaleState;
  /** Where a person signs the device in. */
  loginUrl: string | null;
  /** The private address, once connected. */
  origin: string | null;
  /** What is wrong, in English, and its name where this UI knows it. */
  message: string | null;
  problem: TailscaleProblem | null;
  /** The settings of the network the address needs; `null`: not known. */
  magicDns: boolean | null;
  httpsCertificates: boolean | null;
  /** When the certificate is asked for again. */
  retryAt: string | null;
};

const text = (value: unknown): string | null =>
  typeof value === 'string' && value ? value : null;
const known = (value: unknown): boolean | null =>
  typeof value === 'boolean' ? value : null;

export function readTailscale(value: unknown): TailscaleStatus {
  const status = record(value) ? value.status : null;
  if (!record(status) || !text(status.state))
    throw new UiError(
      'invalid_response',
      'The instance sent no Tailscale status.',
    );
  return {
    enabled: status.enabled === true,
    hostname: text(status.hostname) ?? '',
    available: status.available === true,
    // One this UI does not know is worth a look.
    state: STATES.find((one) => one === status.state) ?? 'error',
    loginUrl: text(status.loginUrl),
    origin: text(status.origin),
    message: text(status.message),
    problem: TAILSCALE_PROBLEMS.find((one) => one === status.problem) ?? null,
    magicDns: known(status.magicDnsEnabled),
    httpsCertificates: known(status.httpsCertificatesEnabled),
    retryAt: record(status.https) ? text(status.https.retryAt) : null,
  };
}

/** A setting of the network, or its certificate: the device is connected, and
 * signing in again changes nothing. */
const SETTINGS_PROBLEMS: readonly (TailscaleProblem | null)[] = [
  'certificate-delayed',
  'rate-limited',
  'listener-error',
  'magic-dns-unknown',
  'dns-settings-disabled',
  'magic-dns-disabled',
  'https-certificates-disabled',
];

/** The device can sign in now. */
export const canSignIn = (status: TailscaleStatus): boolean =>
  !status.enabled ||
  status.state === 'needs-login' ||
  (status.state === 'error' && !SETTINGS_PROBLEMS.includes(status.problem));

/** The network's DNS settings may help. */
export const needsDnsSettings = (status: TailscaleStatus): boolean =>
  status.state === 'error' &&
  status.problem !== 'rate-limited' &&
  status.problem !== 'listener-error' &&
  SETTINGS_PROBLEMS.includes(status.problem);

/** What connecting is now. `null`: it goes on by itself, waits for the user's
 * sign-in, or asking again would not help. */
export function connectStep(
  status: TailscaleStatus,
  withKey: boolean,
): 'connect' | 'reconnect' | null {
  if (!status.enabled) return 'connect';
  if (status.state === 'needs-login') return withKey ? 'reconnect' : null;
  return status.state === 'error' && status.problem !== 'rate-limited'
    ? 'reconnect'
    : null;
}

export const MAX_HOSTNAME = 63;
export const isHostname = (value: string): boolean =>
  /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(value);

export const MAX_AUTH_KEY = 4096;
export const isAuthKey = (value: string): boolean =>
  value.length <= MAX_AUTH_KEY && /^[!-~]+$/.test(value);

export function tailscaleRequests(instance: Pick<Instance, 'rpc'>) {
  const call = async (
    method: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ) =>
    readTailscale(await instance.rpc('TailscaleService', method, body, signal));
  return {
    read: (signal?: AbortSignal) => call('GetTailscaleStatus', {}, signal),
    /** Also when it is on: it starts anew. */
    connect: (device: { hostname: string; authKey?: string }) =>
      call('ConnectTailscale', device),
    disconnect: () => call('DisconnectTailscale', {}),
  };
}
