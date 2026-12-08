/**
 * RFC 3339 date-times, as read positions carry them: a calendar date, a
 * time of day (any fraction of a second, read to the millisecond) and an
 * explicit offset (`Z` or `±hh:mm`; `T` and `Z` in either case). A date JavaScript
 * would roll into the next month (`2026-02-30`), a time with no offset
 * (read in the host's time zone), a date alone, a leap second (`:60`;
 * JavaScript times have none) and an instant outside years 1 to 9999 in
 * UTC are refused: an offset can move a date past either end, where
 * PostgreSQL cannot store it (before year 1) or RFC 3339 cannot write it
 * (after 9999).
 */
const RFC3339 =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(\.\d+)?([Zz]|[+-](\d{2}):(\d{2}))$/;

const daysIn = (year: number, month: number) =>
  new Date(Date.UTC(year, month, 0)).getUTCDate();

/** The instant `value` names, or `null` when it is not an RFC 3339
 * date-time. */
export function parseRfc3339(value: string): Date | null {
  const match = RFC3339.exec(value);
  if (!match) return null;
  const [year, month, day, hour, minute, second] = match
    .slice(1, 7)
    .map(Number) as [number, number, number, number, number, number];
  const offsetHour = match[9] === undefined ? 0 : Number(match[9]);
  const offsetMinute = match[10] === undefined ? 0 : Number(match[10]);
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysIn(year, month) ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    offsetHour > 23 ||
    offsetMinute > 59
  )
    return null;
  // RFC 3339 allows `t` and `z`; JavaScript reads them only in capitals.
  const at = new Date(value.toUpperCase());
  if (Number.isNaN(at.getTime())) return null;
  // Years 1 to 9999 in UTC: four digits, after any offset is applied.
  const utcYear = at.getUTCFullYear();
  return utcYear < 1 || utcYear > 9999 ? null : at;
}
