/**
 * Instance addresses as the picker reads and shows them, and how long a
 * sign-in may run. Pure: no `nsh` import, so it runs in unit tests.
 */
import { SIGN_IN_MAX_MS, instanceOrigin } from '../host/contract';

/** What the user typed in the address field, read:
 * - `origin`: the address as `instanceOrigin` writes it, with
 *   `schemeAssumed` when the user typed no scheme (read as `https://`) and
 *   `loopback` for this device's own addresses, which may serve plain
 *   `http://`;
 * - `insecure`: an `http://` address on another device: the apps reach an
 *   instance over HTTPS, and plain HTTP only on loopback;
 * - `invalid`: not an instance address (a path, a query, credentials, no
 *   host). */
export type TypedAddress =
  | {
      kind: 'origin';
      origin: string;
      schemeAssumed: boolean;
      loopback: boolean;
    }
  | { kind: 'insecure' }
  | { kind: 'invalid' };

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export function typedAddress(input: string): TypedAddress {
  const value = input.trim();
  if (!value) return { kind: 'invalid' };
  const schemeAssumed = !/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(value);
  const written = schemeAssumed ? `https://${value}` : value;
  const origin = instanceOrigin(written);
  if (origin)
    return {
      kind: 'origin',
      origin,
      schemeAssumed,
      loopback: LOOPBACK_HOSTS.has(new URL(origin).hostname),
    };
  // Refused only for its scheme: the same address over HTTPS is one.
  if (
    /^http:\/\//i.test(written) &&
    instanceOrigin(`https://${written.slice(7)}`)
  )
    return { kind: 'insecure' };
  return { kind: 'invalid' };
}

/** An origin as the picker names it: without `https://`, which every
 * instance but a loopback one has. */
export function instanceLabel(origin: string): string {
  return origin.replace(/^https:\/\//, '');
}

/** How long after a sign-in's `expiresAt` the UI stops waiting for the
 * host to say it ended. */
const EXPIRY_GRACE_MS = 15_000;

/** How long the sign-in page waits for a sign-in that expires at
 * `expiresAt`: until then, at most the 30 minutes a device login lasts,
 * and a little more. */
export function expiryDelay(expiresAt: number, now: number): number {
  return (
    Math.min(Math.max(0, expiresAt - now), SIGN_IN_MAX_MS) + EXPIRY_GRACE_MS
  );
}
