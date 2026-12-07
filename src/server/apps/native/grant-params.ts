import { z } from 'zod';

const paramEntriesSchema = z
  .array(z.tuple([z.string().max(64), z.array(z.string().max(64)).max(64)]))
  .max(64);

/**
 * Grant params from a request body's record, as the domain takes them: the
 * record's own entries in a map without a prototype, as the RPC builds it.
 * A param named `__proto__` stays a param (which the domain then refuses as
 * undeclared), and a record whose prototype a deserializer replaced is
 * refused, so neither turns silently into a grant of no params.
 */
export function nativeGrantParamsFromRecord(
  raw: unknown,
): Record<string, string[]> {
  const prototype =
    raw !== null && typeof raw === 'object' ? Object.getPrototypeOf(raw) : 0;
  if (prototype !== Object.prototype && prototype !== null) {
    throw new Error('params must be a plain object of param name to values.');
  }
  const params: Record<string, string[]> = Object.create(null);
  for (const [name, values] of paramEntriesSchema.parse(
    Object.entries(raw as object),
  )) {
    params[name] = values;
  }
  return params;
}
