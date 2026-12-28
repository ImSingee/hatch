/** Envelope helpers shared by the native bridge entries. */
import { host } from 'nsh';

/** Every `hatch.*` host call answers with one of these. */
export type HostAnswer<T extends object = object> =
  | ({ ok: true } & T)
  | { ok: false; code: string; message: string };

/** `host.params.surface` of an engine with no window. */
export const GLANCE_ACTION = 'glance-action';
export const BACKGROUND_TASK = 'background-task';
export const APP_ACTION = 'app-action';

/** A rejected host call, carrying the Connect code the shell reported. */
export class HostCallError extends Error {
  constructor(
    message: string,
    /** A Connect code name (`invalid_argument`), or an NSH code. */
    readonly code: string,
    /** What the App's backend answered, when it `refused` a file. */
    backend?: { status: number; body: string },
  ) {
    super(message);
    this.name = 'HostCallError';
    this.status = backend?.status;
    this.body = backend?.body;
  }

  /** The backend's HTTP status, with the code `refused`. */
  readonly status?: number;
  /** What the backend said, with the code `refused`. */
  readonly body?: string;
}

/**
 * Percent-encodes what an address may not hold as it is: spaces, letters
 * beyond ASCII and some signs. The device takes the strict form only and
 * checks it. `%`, `?`, `#`, `/` and `\` keep their meaning, right or wrong.
 */
export function encodedAddress(address: string): string {
  const [, origin = '', rest] = /^(https?:\/\/[^/?#]*)?([^]*)$/i.exec(address)!;
  return (
    origin +
    rest
      .replace(/[^\x21-\x7e]+|["<>[\]^`{|}]/gu, encodeURIComponent)
      .replaceAll("'", '%27')
  );
}

/**
 * Call a `hatch.*` host function and unwrap its envelope. A host call NSH
 * itself refuses (not granted, timed out) rejects with its own error.
 */
export async function callHost<T extends object>(
  name: string,
  args: unknown,
  timeout?: number,
): Promise<T> {
  const answer = await host.call<HostAnswer<T>>(
    name,
    args,
    timeout === undefined ? undefined : { timeout },
  );
  if (!answer || typeof answer !== 'object') {
    throw new HostCallError(`${name} returned no answer`, 'internal');
  }
  if (!answer.ok) throw new HostCallError(answer.message, answer.code);
  return answer;
}
