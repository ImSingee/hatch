import { describe, expect, it } from 'vitest';
import { dayOf } from '../app/core/days';

describe('dayOf', () => {
  // A Sunday, just after midnight.
  const now = new Date(2026, 2, 8, 0, 5);
  const kind = (date: Date) => dayOf(date, now).kind;

  it('counts calendar days, not hours', () => {
    expect(kind(new Date(2026, 2, 8, 0, 0))).toBe('today');
    expect(kind(new Date(2026, 2, 7, 23, 59))).toBe('yesterday');
    expect(kind(new Date(2026, 2, 7, 0, 0))).toBe('yesterday');
    expect(kind(new Date(2026, 2, 6, 23, 59))).toBe('weekday');
  });

  it('puts what lies ahead under today', () => {
    expect(kind(new Date(2026, 2, 9, 12))).toBe('today');
  });

  it('names a weekday only while it means one day', () => {
    expect(kind(new Date(2026, 2, 2, 12))).toBe('weekday');
    expect(kind(new Date(2026, 2, 1, 12))).toBe('date');
  });

  it('asks for the year of another year', () => {
    expect(dayOf(new Date(2026, 0, 1), now)).toMatchObject({ withYear: false });
    expect(dayOf(new Date(2025, 11, 31), now)).toMatchObject({
      withYear: true,
    });
  });
});
