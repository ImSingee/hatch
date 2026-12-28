/** The day something happened, as a list of things by day names it. */
export type Day =
  | { kind: 'today' | 'yesterday' }
  /** One of the five days before yesterday: its weekday says enough. */
  | { kind: 'weekday'; date: Date }
  | { kind: 'date'; date: Date; withYear: boolean };

const DAY_MS = 86_400_000;
/** The number of a day in the device's calendar. Counted in UTC, where no
 * day is an hour shorter or longer. */
const dayNumber = (date: Date) =>
  Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS;

/** One that lies ahead (the instance's clock runs fast) is today's. */
export function dayOf(date: Date, now: Date): Day {
  const ago = dayNumber(now) - dayNumber(date);
  if (ago <= 0) return { kind: 'today' };
  if (ago === 1) return { kind: 'yesterday' };
  if (ago < 7) return { kind: 'weekday', date };
  return {
    kind: 'date',
    date,
    withYear: date.getFullYear() !== now.getFullYear(),
  };
}

/** Roughly when something happened, for a list that goes far back. */
export type Period = 'today' | 'week' | 'month' | 'earlier';

export function periodOf(date: Date, now: Date): Period {
  const ago = dayNumber(now) - dayNumber(date);
  if (ago <= 0) return 'today';
  if (ago < 7) return 'week';
  return ago < 31 ? 'month' : 'earlier';
}
