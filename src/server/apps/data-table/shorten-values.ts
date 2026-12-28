/** Long values cut to their start, for an answer that has to stay small. */
import type { JsonValue } from '~/db/schema';

export type ShortenedValue = { id: string; field: string; length: number };

type Row = Record<string, JsonValue>;

/** The first `max` UTF-16 units, without half of a pair at the end. */
function start(text: string, max: number): string {
  const last = text.charCodeAt(max - 1);
  return text.slice(0, last >= 0xd8_00 && last <= 0xdb_ff ? max - 1 : max);
}

/**
 * Cuts each text longer than `max` to its start, and each JSON value whose
 * text is longer to the start of that text. `shortened` names every one with
 * its whole length, so that none is taken for the value itself. An `id` stays
 * whole: the value is read, and the row changed, by it.
 */
export function shortenValues(
  row: Row,
  max: number,
): { row: Row; shortened: ShortenedValue[] } {
  const shortened: ShortenedValue[] = [];
  const cut = Object.fromEntries(
    Object.entries(row).map(([field, value]) => {
      if (field === 'id' || value === null) return [field, value];
      const text =
        typeof value === 'string'
          ? value
          : typeof value === 'object'
            ? JSON.stringify(value)
            : null;
      if (text === null || text.length <= max) return [field, value];
      shortened.push({ id: String(row.id), field, length: text.length });
      return [field, start(text, max)];
    }),
  );
  return { row: cut, shortened };
}
