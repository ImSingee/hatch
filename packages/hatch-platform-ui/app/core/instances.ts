/**
 * Instance addresses as the picker reads and shows them. Pure: no `nsh`
 * import, so it runs in unit tests.
 */
import { instanceOrigin } from '../host/contract';

/**
 * The origin of an address the user typed, as `instanceOrigin` writes it,
 * or `null`. Surrounding spaces go; an address without a scheme is
 * `https://` (`hatch.example.com`, `hatch.example.com:8443`). Anything
 * else must already be an origin `instanceOrigin` takes: `http://` only on
 * loopback, no path, query, fragment or credentials.
 */
export function typedOrigin(input: string): string | null {
  const value = input.trim();
  if (!value) return null;
  return instanceOrigin(
    /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(value) ? value : `https://${value}`,
  );
}

/** An origin as the picker names it: without `https://`, which every
 * instance but a loopback one has. */
export function instanceLabel(origin: string): string {
  return origin.replace(/^https:\/\//, '');
}
